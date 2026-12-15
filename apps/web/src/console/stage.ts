/** 舞台与桌宠：直接挂产品的 moling 渲染层（真 GLB + 真 shader）。 */

import { mountMoling, type MolingAvatar, type MolingHandle } from '@renderer/moling';

/** 球体在舞台里的 CSS 直径（产品固定 117px）。 */
export const BALL_PX = 117;

/**
 * 提升渲染倍率，只影响本页。
 * 产品 pipeline 用 min(DPR,3)*1.5 出画布，本页要让球放大到 260–420px 显示，
 * 必须把源分辨率也拉高，否则近景是糊的。这里直接改写 devicePixelRatio 读数。
 */
export const RENDER_DPR = 3;

export function boostPixelRatio(): boolean {
  try {
    Object.defineProperty(window, 'devicePixelRatio', {
      configurable: true,
      get: () => RENDER_DPR
    });
    return true;
  } catch {
    return false;
  }
}

export type ZoomPreset = 'far' | 'mid' | 'near';

export const ZOOM: Record<ZoomPreset, number> = {
  far: 150,
  mid: 264,
  near: 404
};

export class PetStage {
  readonly slot: HTMLElement;
  readonly host: HTMLElement;
  private handle: MolingHandle | null = null;
  private avatar: MolingAvatar = 'momo';
  private zoom = ZOOM.mid;
  private pos = { x: 1290, y: 640 };
  private generation = 0;

  constructor(slot: HTMLElement, host: HTMLElement) {
    this.slot = slot;
    this.host = host;
    this.applyZoom();
    this.bindPointer();
  }

  /**
   * 把产品的指针反馈接上：按下压扁、抬起回弹 + 墨花 + 冲击环、悬停上浮、拖拽倾斜。
   * 这些都在 MolingHandle 里，不接就等于 3D 只播待机。
   */
  private bindPointer() {
    const slot = this.slot;
    let down = false;
    let dragging = false;
    let sx = 0;
    let sy = 0;
    let lx = 0;
    let ly = 0;

    slot.addEventListener('pointerdown', (e) => {
      down = true;
      dragging = false;
      sx = lx = e.clientX;
      sy = ly = e.clientY;
      this.handle?.press(e.clientX, e.clientY);
      slot.setPointerCapture?.(e.pointerId);
    });

    slot.addEventListener('pointermove', (e) => {
      if (!this.handle) return;
      if (!down) {
        this.handle.hover(true);
        return;
      }
      const dx = e.clientX - lx;
      const dy = e.clientY - ly;
      lx = e.clientX;
      ly = e.clientY;
      if (!dragging && Math.hypot(e.clientX - sx, e.clientY - sy) > 5) dragging = true;
      if (dragging) this.handle.drag(dx, dy);
    });

    const up = (e: PointerEvent) => {
      if (!down) return;
      down = false;
      if (dragging) this.handle?.dragEnd();
      else this.handle?.release();
      dragging = false;
      slot.releasePointerCapture?.(e.pointerId);
    };
    slot.addEventListener('pointerup', up);
    slot.addEventListener('pointercancel', up);
    slot.addEventListener('pointerleave', () => this.handle?.hover(false));
  }

  get get(): MolingHandle | null {
    return this.handle;
  }

  get current(): MolingAvatar {
    return this.avatar;
  }

  get ballPx(): number {
    return this.zoom;
  }

  async mount(avatar: MolingAvatar = this.avatar): Promise<MolingHandle | null> {
    const gen = ++this.generation;
    this.handle?.dispose();
    this.handle = null;
    this.host.innerHTML = '';
    this.avatar = avatar;

    const handle = mountMoling(this.host, {
      avatar,
      theme: 'moon',
      // 与产品 overlay.tsx 的调用保持一字不差：faceStyle 是 'ring'，不是 'gold'
      faceStyle: 'ring'
    });
    if (gen !== this.generation) {
      handle.dispose();
      return null;
    }
    this.handle = handle;
    // GLB/贴图就绪：加一道超时，避免资源异常时整页挂起
    try {
      await Promise.race([
        handle.ready?.() ?? Promise.resolve(),
        new Promise((r) => setTimeout(r, 8000))
      ]);
    } catch {
      /* 资源失败时保留 handle，交给上层提示 */
    }
    if (gen !== this.generation) return null;
    return handle;
  }

  setZoom(z: ZoomPreset | number) {
    this.zoom = typeof z === 'number' ? z : ZOOM[z];
    this.applyZoom();
  }

  /** 桌宠球心在舞台坐标里的位置。 */
  setPosition(x: number, y: number) {
    this.pos.x = x;
    this.pos.y = y;
    this.slot.style.left = `${x}px`;
    this.slot.style.top = `${y}px`;
    this.applyZoom();
  }

  private applyZoom() {
    const k = this.zoom / BALL_PX;
    if (this.slot) this.slot.style.transform = `scale(${k.toFixed(4)})`;
    const ground = document.getElementById('ground');
    if (ground) {
      const w = this.zoom * 1.72;
      ground.style.width = `${w.toFixed(0)}px`;
      ground.style.height = `${(w * 0.2).toFixed(0)}px`;
      ground.style.left = `${this.pos.x}px`;
      // 接地阴影要坐在球底，不能悬空
      ground.style.top = `${(this.pos.y + this.zoom / 2 + 6).toFixed(0)}px`;
    }
  }
}