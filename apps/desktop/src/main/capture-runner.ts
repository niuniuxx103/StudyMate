/**
 * P1 课件截帧（桌面主进程）
 * 链路：capture.check 门控 → desktopCapturer 取屏 → 按 videoRect 裁剪 → 质量门/dHash/多帧确认
 *      → 本地落盘（@cc/capture）→ slide.report 交给 core 落库。
 * 只在"已授权会话 + 播放中 + 满屏滞回命中"时取帧，取不到就按 dropped 记原因。
 */
import { app, desktopCapturer, screen, type Display, type NativeImage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {
  FullscreenTracker,
  SlideStore,
  createSlidePipeline,
  encodePng,
  judgeGeometry,
  qualityGate,
  resizeBitmap,
  type Bitmap,
  type PipelineResult
} from '@cc/capture';
import { getBridgeState, requestCore, type PageSnapshot } from './core-client';
import { BASE_DIR, log } from './logger';
import { desktopCapture } from './desktop-client/driver';

const MAX_EDGE = 1280;
const CAPTURE_TICK_MS = 1000;
const CAPTURE_INTERVAL_MS = 2000;

interface CaptureCheck {
  active: boolean;
  courseId?: number;
  sessionId?: number;
  title?: string;
  intervalMs?: number;
  hideDanmaku?: boolean;
  reason?: string;
}

interface Shot {
  ok: boolean;
  reason?: string;
  bitmap?: Bitmap;
  meta?: Record<string, unknown>;
}

/** NativeImage 的 getBitmap 是 BGRA，这里转成管线要求的 RGBA */
function imageToBitmap(image: NativeImage): Bitmap {
  const size = image.getSize();
  const raw = image.getBitmap();
  const data = Buffer.alloc(raw.length);
  for (let i = 0; i + 3 < raw.length; i += 4) {
    data[i] = raw[i + 2];
    data[i + 1] = raw[i + 1];
    data[i + 2] = raw[i];
    data[i + 3] = raw[i + 3];
  }
  return { width: size.width, height: size.height, data };
}

/**
 * 手工按行裁剪并转 RGBA。
 * NativeImage.crop 在部分 DPI 缩放下会返回行跨度不一致的位图，
 * 直接按 width 解释像素会整体斜切；这里显式用源图宽度算行首偏移。
 */
function cropToBitmap(image: NativeImage, x: number, y: number, width: number, height: number): Bitmap | null {
  const size = image.getSize();
  const raw = image.getBitmap();
  if (raw.length < size.width * size.height * 4) return null;
  const data = Buffer.alloc(width * height * 4);
  for (let row = 0; row < height; row += 1) {
    const src = ((y + row) * size.width + x) * 4;
    const dst = row * width * 4;
    raw.copy(data, dst, src, src + width * 4);
  }
  for (let i = 0; i + 3 < data.length; i += 4) {
    const b = data[i];
    data[i] = data[i + 2];
    data[i + 2] = b;
  }
  return { width, height, data };
}

function pickDisplay(page: PageSnapshot) {
  const x = Number(page.screen?.x || 0);
  const y = Number(page.screen?.y || 0);
  return screen.getDisplayNearestPoint({ x: Math.round(x), y: Math.round(y) });
}

async function grabDisplay(display: Display): Promise<NativeImage | null> {
  const scale = display.scaleFactor || 1;
  const thumbnailSize = {
    width: Math.min(3840, Math.round(display.size.width * scale)),
    height: Math.min(2160, Math.round(display.size.height * scale))
  };
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize });
  if (!sources.length) return null;
  const hit =
    sources.find((s) => String(s.display_id) === String(display.id)) ||
    sources.find((s) => s.id.includes(String(display.id))) ||
    sources[0];
  return hit.thumbnail && !hit.thumbnail.isEmpty() ? hit.thumbnail : null;
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

/** 按扩展上报的 videoRect + 窗口屏幕坐标 + 显示器 DPI 换算出物理像素裁剪框 */
async function captureVideoRegion(page: PageSnapshot): Promise<Shot> {
  const rect = page.videoRect;
  if (!rect || !page.hasVideo) return { ok: false, reason: 'no-video-rect' };
  if (rect.width < 40 || rect.height < 40) return { ok: false, reason: 'rect-too-small' };

  const display = pickDisplay(page);
  const scale = display.scaleFactor || 1;
  const image = await grabDisplay(display);
  if (!image) return { ok: false, reason: 'capture-empty' };

  const bounds = image.getSize();
  const screenX = Number(page.screen?.x || 0);
  const screenY = Number(page.screen?.y || 0);
  // 满屏时视口尺寸等于显示器 DIP 尺寸；此时扩展上报的 screenX/screenY 在分数缩放
  // （125%/150%/175%/200%）下会出现 7~13px 取整偏差，按它定位会把裁剪框顶出屏幕。
  // 用"视口/显示器"的尺寸比值判断是否铺满，命中就直接按整屏裁剪，与缩放比无关。
  const viewport = page.viewport;
  const fullscreenVideo =
    Boolean(page.fullscreen) ||
    page.playerMode === 'fullscreen' ||
    String(page.playerMode || '').includes('full');
  // 浏览器全屏（含 B 站自带全屏 / Edge 视频全屏 / 页面缩放不是 100%）时，
  // 扩展上报的视口 CSS 尺寸和 screenX/screenY 与 Electron display.bounds 可能对不上
  // （例如视口 1536×864、bounds 1463×914、scale 1.75），按坐标换算会把裁剪框顶出屏幕。
  // 全屏时改为：用 videoRect 的宽高比在整屏截图里居中裁出最大同比例矩形（自动去掉上下/左右黑边），
  // 坐标一律以真实截图像素为准。
  if (fullscreenVideo && rect.width >= 40 && rect.height >= 40) {
    const aspect = rect.width / rect.height;
    if (Number.isFinite(aspect) && aspect >= 0.2 && aspect <= 5) {
      let fitWidth = bounds.width;
      let fitHeight = Math.round(fitWidth / aspect);
      if (fitHeight > bounds.height) {
        fitHeight = bounds.height;
        fitWidth = Math.round(fitHeight * aspect);
      }
      const fitX = Math.max(0, Math.floor((bounds.width - fitWidth) / 2));
      const fitY = Math.max(0, Math.floor((bounds.height - fitHeight) / 2));
      const croppedFit = cropToBitmap(image, fitX, fitY, fitWidth, fitHeight);
      if (croppedFit) {
        let fitBitmap = croppedFit;
        if (fitBitmap.width > MAX_EDGE || fitBitmap.height > MAX_EDGE) {
          fitBitmap = resizeBitmap(fitBitmap, MAX_EDGE);
        }
        return {
          ok: true,
          bitmap: fitBitmap,
          meta: {
            displayId: String(display.id),
            scale,
            crop: { x: fitX, y: fitY, width: fitWidth, height: fitHeight },
            fullscreenFit: true,
            size: { width: fitBitmap.width, height: fitBitmap.height },
            dpr: page.screen?.dpr || scale
          }
        };
      }
    }
  }
  const fillsDisplay =
    !!viewport &&
    Math.abs(viewport.width / display.bounds.width - 1) <= 0.01 &&
    Math.abs(viewport.height / display.bounds.height - 1) <= 0.01;
  const physical = fillsDisplay
    ? { x: 0, y: 0, width: bounds.width, height: bounds.height }
    : {
        x: Math.round((screenX + rect.x - display.bounds.x) * scale),
        y: Math.round((screenY + rect.y - display.bounds.y) * scale),
        width: Math.round(rect.width * scale),
        height: Math.round(rect.height * scale)
      };
  const x = clamp(physical.x, 0, Math.max(0, bounds.width - 1));
  const y = clamp(physical.y, 0, Math.max(0, bounds.height - 1));
  const width = Math.min(physical.width, bounds.width - x);
  const height = Math.min(physical.height, bounds.height - y);
  if (width < 40 || height < 40) return { ok: false, reason: 'crop-out-of-bounds' };
  // 被屏幕边缘截断说明只截到了视频的一部分，不能当完整课件页
  // 允许 2px 的取整误差：videoRect 在满屏时常见 0.x CSS px 的偏移
  const clipped = Math.abs(x - physical.x) > 2 || Math.abs(y - physical.y) > 2;
  if (clipped || physical.width - width > 2 || physical.height - height > 2) {
    log('capture', '裁剪越界', { x, y, width, height, physical, bounds });
    return { ok: false, reason: 'crop-clipped' };
  }
  // 裁剪框与视频元素的宽高比必须一致（像素级完整性校验的几何前提）
  const aspectDrift = Math.abs((width / height) / (rect.width / rect.height) - 1);
  if (aspectDrift > 0.02) return { ok: false, reason: 'crop-aspect' };

  const cropped = cropToBitmap(image, x, y, width, height);
  if (!cropped) return { ok: false, reason: 'bitmap-mismatch' };
  let bitmap = cropped;
  if (bitmap.width > MAX_EDGE || bitmap.height > MAX_EDGE) {
    bitmap = resizeBitmap(bitmap, MAX_EDGE);
  }
  return {
    ok: true,
    bitmap,
    meta: {
      displayId: String(display.id),
      scale,
      crop: { x, y, width, height },
      fullscreenFill: fillsDisplay,
      size: { width: bitmap.width, height: bitmap.height },
      dpr: page.screen?.dpr || scale
    }
  };
}

export class CaptureRunner {
  private store = new SlideStore({ rootDir: path.join(BASE_DIR, 'captures') });
  private pipeline = createSlidePipeline({ store: this.store });
  private tracker = new FullscreenTracker();
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private lastShotAt = 0;
  private lastResult: PipelineResult | null = null;
  private lastShot: Record<string, unknown> | null = null;

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), CAPTURE_TICK_MS);
    log('capture', '截帧循环已启动', { tickMs: CAPTURE_TICK_MS, root: this.store.rootDir });
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  status() {
    return {
      geometry: this.tracker.state(),
      lastResult: this.lastResult,
      lastShot: this.lastShot
    };
  }

  private async tick() {
    if (this.busy) return;
    // 桌面客户端采集进行中时，屏幕采集整体让位，避免两套逻辑抢同一课程
    if (desktopCapture.isSessionActive()) {
      this.tracker.reset();
      this.lastShot = { skipped: 'desktop-active', at: Date.now() };
      return;
    }
    const page = getBridgeState().page;
    if (!page || !page.hasVideo) {
      this.tracker.reset();
      return;
    }

    const geo = this.tracker.push(page);
    if (geo.changed.includes('enter')) log('capture', '进入满屏', { ratio: geo.ratio });
    if (geo.changed.includes('exit')) log('capture', '退出满屏', { ratio: geo.ratio });

    const res = await requestCore('capture.check', {}, 3000);
    const check = (res && res.result) as CaptureCheck | undefined;
    if (!check || !check.active) {
      const reason = check?.reason || 'core-offline';
      const pausedMsg = (check as { paused?: { message?: string } } | undefined)?.paused?.message || null;
      if (this.lastShot?.skipped !== reason) {
        log('capture', '暂停抓帧', { reason, paused: pausedMsg });
      }
      this.lastShot = { skipped: reason, paused: pausedMsg, at: Date.now() };
      return;
    }
    if (!this.tracker.active) {
      this.lastShot = { skipped: `not-fullbleed:${geo.reason}`, ratio: geo.ratio, at: Date.now() };
      return;
    }

    const now = Date.now();
    const interval = Number(check.intervalMs || CAPTURE_INTERVAL_MS);
    if (now - this.lastShotAt < interval) return;

    this.busy = true;
    this.lastShotAt = now;
    try {
      const shot = await captureVideoRegion(page);
      this.lastShot = { ...(shot.meta || {}), reason: shot.reason || null, at: now };
      if (!shot.ok || !shot.bitmap) {
        await this.report({ action: 'dropped', reason: shot.reason || 'capture-failed', timeMs: this.timeMs(page) });
        return;
      }
      const result = this.pipeline.push({
        courseId: check.courseId as number,
        bitmap: shot.bitmap,
        timeMs: this.timeMs(page)
      });
      this.lastResult = result;

      if (result.action === 'new') {
        const entry = this.store
          .list(check.courseId as number)
          .find((s) => s.pageNo === result.pageNo);
        const absolute = entry
          ? path.join(this.store.rootDir, 'courses', String(check.courseId), entry.imagePath)
          : null;
        await this.report({
          action: 'new',
          pageNo: result.pageNo,
          phash: result.phash,
          imagePath: absolute,
          width: entry?.width || shot.bitmap.width,
          height: entry?.height || shot.bitmap.height,
          quality: 'ok',
          timeMs: result.timeMs
        });
        log('capture', '新增课件页', { pageNo: result.pageNo, file: absolute, confirms: result.confirms });
      } else if (result.action === 'same') {
        await this.report({ action: 'same', pageNo: result.pageNo, phash: result.phash, timeMs: result.timeMs });
      } else if (result.action === 'dropped') {
        await this.report({ action: 'dropped', reason: result.reason || 'quality', timeMs: result.timeMs });
        log('capture', '丢弃帧', { reason: result.reason });
      }
    } catch (err) {
      log('capture', '截帧异常', { message: (err as Error).message });
    } finally {
      this.busy = false;
    }
  }

  private timeMs(page: PageSnapshot) {
    return Math.round(Number(page.currentTime || 0) * 1000);
  }

  private async report(payload: Record<string, unknown>) {
    const res = await requestCore('slide.report', payload, 5000);
    if (res && res.error) log('capture', 'slide.report 失败', res.error);
  }

  /**
   * 自检：抓主屏并跑质量门，用来验证 desktopCapturer 链路可用（不依赖 B 站页面）。
   */
  async selfTest() {
    const display = screen.getPrimaryDisplay();
    const image = await grabDisplay(display);
    if (!image) return { ok: false, error: 'capture-empty' };
    const bitmap = imageToBitmap(image);
    const quality = qualityGate(bitmap);
    const page = getBridgeState().page;
    const geometry = page ? judgeGeometry(page) : null;
    const outDir = app.isPackaged
      ? path.join(app.getPath('userData'), 'verify', 'p1')
      : path.join(app.getAppPath(), '..', '..', 'work', 'verify', 'p1');
    fs.mkdirSync(outDir, { recursive: true });
    const file = path.join(outDir, 'desktop-capture.png');
    fs.writeFileSync(file, encodePng(bitmap));
    const result = {
      ok: quality.ok,
      file,
      display: { id: String(display.id), scale: display.scaleFactor, bounds: display.bounds },
      size: { width: bitmap.width, height: bitmap.height },
      quality,
      geometry
    };
    log('capture', '自检完成', { ok: result.ok, file, quality: quality.reason });
    return result;
  }
}
