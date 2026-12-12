/**
 * 隐藏采集页：持有一条窗口视频流，收到 grab 请求时取当前帧并回传 RGBA。
 * 由主进程 capture-stream.ts 控制启停；不渲染 UI。
 *
 * 取帧用 ImageCapture.grabFrame()，不再挂 <video> 元素：
 * 实测 video 元素会按帧率缓存一长串解码帧（5fps 下渲染进程 RSS 会涨到 ~600MB），
 * ImageCapture 按需取单帧，内存随取帧次数平稳。
 */
interface CaptureApi {
  onCaptureCtrl: (cb: (payload: { action: 'start' | 'stop' }) => void) => () => void;
  onCaptureGrab: (cb: (payload: { id: number }) => void) => () => void;
  captureReady: (payload: { ok: boolean; message?: string; width?: number; height?: number }) => void;
  captureStopped: () => void;
  captureFrame: (payload: {
    id: number;
    ok: boolean;
    reason?: string;
    width?: number;
    height?: number;
    buffer?: ArrayBuffer;
    ms?: number;
  }) => void;
}

/** 当前 TS DOM 库未声明 ImageCapture.grabFrame，按实际浏览器 API 补一个最小接口 */
interface FrameGrabber extends ImageCapture {
  grabFrame(): Promise<ImageBitmap>;
}

const api = (window as unknown as { cc: CaptureApi }).cc;

let stream: MediaStream | null = null;
let capture: FrameGrabber | null = null;
let canvas: HTMLCanvasElement | null = null;
let ctx: CanvasRenderingContext2D | null = null;
let running = false;
let width = 0;
let height = 0;

async function stopInternal(notify = true) {
  running = false;
  try {
    stream?.getTracks().forEach((track) => track.stop());
  } catch {
    /* 忽略 */
  }
  stream = null;
  capture = null;
  canvas = null;
  ctx = null;
  width = 0;
  height = 0;
  if (notify) api.captureStopped();
}

async function start() {
  if (running) return;
  await stopInternal(false);
  try {
    // 驱动侧会在裁剪后把边长压到 MAX_EDGE=1280，采集端直接按 1280×720 取流即可：
    // 少掉一次 1080p→1280 缩放，帧缓冲内存也减半。
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: 2, width: { max: 1280 }, height: { max: 720 } },
      audio: false
    });
    const track = stream.getVideoTracks()[0];
    if (!track) throw new Error('no-video-track');
    if (typeof ImageCapture === 'undefined') throw new Error('ImageCapture-unavailable');
    const grabber = new ImageCapture(track) as FrameGrabber;
    // 先取一帧拿到真实分辨率，顺便验证轨道可用
    const probe = await grabber.grabFrame();
    width = probe.width || 0;
    height = probe.height || 0;
    probe.close();
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const context = c.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('canvas-2d-unavailable');
    capture = grabber;
    canvas = c;
    ctx = context;
    running = true;
    api.captureReady({ ok: true, width, height });
  } catch (err) {
    await stopInternal(false);
    api.captureReady({ ok: false, message: String((err as Error)?.message || err) });
  }
}

async function grab(id: number) {
  const started = Date.now();
  const grabber = capture;
  const c = canvas;
  const context = ctx;
  if (!running || !grabber || !c || !context) {
    api.captureFrame({ id, ok: false, reason: 'video-not-ready' });
    return;
  }
  try {
    const bitmap = await grabber.grabFrame();
    if (bitmap.width !== c.width || bitmap.height !== c.height) {
      c.width = bitmap.width;
      c.height = bitmap.height;
      width = bitmap.width;
      height = bitmap.height;
    }
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const image = context.getImageData(0, 0, c.width, c.height);
    api.captureFrame({
      id,
      ok: true,
      width: c.width,
      height: c.height,
      buffer: image.data.buffer as ArrayBuffer,
      ms: Date.now() - started
    });
  } catch (err) {
    api.captureFrame({ id, ok: false, reason: `grab-failed:${String((err as Error)?.message || err).slice(0, 60)}` });
  }
}

api.onCaptureCtrl((payload) => {
  if (payload?.action === 'start') void start();
  else if (payload?.action === 'stop') void stopInternal(true);
});
api.onCaptureGrab((payload) => {
  if (payload && Number.isFinite(payload.id)) void grab(payload.id);
});

// 显式标记为模块：避免与 asr.ts 的顶层变量/函数在全局脚本作用域里重名
export {};
