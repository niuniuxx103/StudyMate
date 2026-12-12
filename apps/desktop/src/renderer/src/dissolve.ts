/**
 * 浮窗「碎散」退场：整窗截图 → 按不规则沙粒向右散去。
 * - 截图走主进程 capturePage，失败由页面回退到爆散；
 * - 原图保留在 base canvas 上，从右往左以不规则边缘剥落；
 * - 每剥落一粒就从原图取色，生成 1–2 颗大小不一的沙粒向右漂；
 * - 30fps、DPR≤2、reduced-motion 直接结束；1.7s 看门狗兜底。
 */
type Grain = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  color: string;
  born: number;
  life: number;
};

export type SandDissolveOptions = {
  canvas: HTMLCanvasElement;
  shell: HTMLElement;
  onDone: () => void;
  onFallback: () => void;
};

const PEEL_MS = 560;
const MAX_LIFE_MS = 820;
const WATCHDOG_MS = 1700;
const CELL = 4;

function reducedMotion() {
  return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      }
    );
  });
}

function easeInOutCubic(t: number) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function jitterColor(r: number, g: number, b: number) {
  const k = 0.92 + Math.random() * 0.16;
  return `rgb(${Math.round(r * k)},${Math.round(g * k)},${Math.round(b * k)})`;
}

export async function runSandDissolve(options: SandDissolveOptions): Promise<void> {
  const { canvas, shell, onDone, onFallback } = options;
  if (reducedMotion()) {
    onDone();
    return;
  }
  // 上一次退场若还在清理，先保证当前内容可见再截图
  shell.style.visibility = '';

  const shot = await withTimeout(window.cc.floatCapture(), 600);
  if (!shot?.ok || !shot.dataUrl) {
    onFallback();
    return;
  }

  let image: HTMLImageElement;
  try {
    image = new Image();
    image.src = shot.dataUrl;
    await image.decode();
  } catch {
    onFallback();
    return;
  }

  const width = window.innerWidth;
  const height = window.innerHeight;
  if (!width || !height) {
    onFallback();
    return;
  }
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  const base = document.createElement('canvas');
  base.width = Math.round(width * dpr);
  base.height = Math.round(height * dpr);
  const baseCtx = base.getContext('2d');
  const ctx = canvas.getContext('2d');
  if (!baseCtx || !ctx) {
    onFallback();
    return;
  }
  const bctx = baseCtx;
  const vctx = ctx;
  bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  bctx.drawImage(image, 0, 0, width, height);

  // 取色用的原始画面（CSS 像素）
  const sample = document.createElement('canvas');
  sample.width = width;
  sample.height = height;
  const sampleCtx = sample.getContext('2d', { willReadFrequently: true });
  if (!sampleCtx) {
    onFallback();
    return;
  }
  sampleCtx.drawImage(image, 0, 0, width, height);
  let pixels: Uint8ClampedArray;
  try {
    pixels = sampleCtx.getImageData(0, 0, width, height).data;
  } catch {
    onFallback();
    return;
  }

  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  vctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  vctx.clearRect(0, 0, width, height);
  vctx.drawImage(base, 0, 0, width, height);
  shell.style.visibility = 'hidden';

  type Cell = { x: number; y: number; at: number; r: number; g: number; b: number };
  const cells: Cell[] = [];
  for (let x = CELL / 2; x < width; x += CELL) {
    for (let y = CELL / 2; y < height; y += CELL) {
      const px = Math.min(width - 1, Math.round(x));
      const py = Math.min(height - 1, Math.round(y));
      const idx = (py * width + px) * 4;
      const alpha = pixels[idx + 3];
      if (alpha < 16) continue;
      const rowNoise = Math.sin(y * 0.07) * 26 + Math.random() * 34;
      const at = (1 - x / width) * PEEL_MS + rowNoise;
      cells.push({ x, y, at, r: pixels[idx], g: pixels[idx + 1], b: pixels[idx + 2] });
    }
  }
  cells.sort((a, b) => a.at - b.at);

  let grains: Grain[] = [];
  const started = performance.now();
  let cursor = 0;
  let raf = 0;
  let last = 0;
  let finished = false;

  function finish() {
    if (finished) return;
    finished = true;
    if (raf) cancelAnimationFrame(raf);
    // 先隐藏窗口，再恢复 DOM/清画布，避免恢复瞬间闪回完整画面
    onDone();
    window.setTimeout(() => {
      canvas.getContext('2d')?.clearRect(0, 0, width, height);
      shell.style.visibility = '';
    }, 200);
  }

  const watchdog = window.setTimeout(finish, WATCHDOG_MS);

  function frame(now: number) {
    raf = 0;
    const elapsed = now - started;
    // last 存的是 rAF 绝对时间戳，这里必须用绝对时间比较；混用 elapsed 会永远命中节流
    if (now - last < 30) {
      raf = requestAnimationFrame(frame);
      return;
    }
    const dt = Math.min(50, now - (last || now)) / 1000;
    last = now;

    // 1) 从右往左剥落：不规则圆斑擦除，并在擦除处生成沙粒
    const newCells: Cell[] = [];
    while (cursor < cells.length && cells[cursor].at <= elapsed) {
      newCells.push(cells[cursor]);
      cursor += 1;
    }
    if (newCells.length) {
      bctx.save();
      bctx.globalCompositeOperation = 'destination-out';
      bctx.beginPath();
      for (const cell of newCells) {
        const cx = cell.x + (Math.random() - 0.5) * 2.6;
        const cy = cell.y + (Math.random() - 0.5) * 2.6;
        const r = 2.8 + Math.random() * 2.4;
        bctx.moveTo(cx + r, cy);
        bctx.arc(cx, cy, r, 0, Math.PI * 2);
      }
      bctx.fill();
      bctx.restore();
      for (const cell of newCells) {
        if (grains.length > 7200) break;
        const count = Math.random() < 0.35 ? 2 : 1;
        for (let i = 0; i < count; i += 1) {
          const roll = Math.random();
          const size = roll < 0.7 ? 1.2 + Math.random() * 1.2 : roll < 0.95 ? 2.4 + Math.random() * 1.1 : 3.5 + Math.random() * 1.2;
          grains.push({
            x: cell.x + (Math.random() - 0.5) * 3,
            y: cell.y + (Math.random() - 0.5) * 3,
            vx: 110 + Math.random() * 150 + (cell.x / width) * 40,
            vy: (Math.random() - 0.5) * 50,
            w: size * (0.7 + Math.random() * 0.7),
            h: size * (0.7 + Math.random() * 0.7),
            color: jitterColor(cell.r, cell.g, cell.b),
            born: now,
            life: 560 + Math.random() * 260
          });
        }
      }
    }

    // 2) 重绘：底图（已剥落）+ 沙粒；顺手剔除已死沙粒，避免死对象越攒越多
    vctx.clearRect(0, 0, width, height);
    vctx.drawImage(base, 0, 0, width, height);
    const nextGrains: Grain[] = [];
    for (const grain of grains) {
      const age = now - grain.born;
      if (age >= grain.life) continue;
      grain.vx *= 0.988;
      grain.vy *= 0.99;
      grain.x += grain.vx * dt;
      grain.y += grain.vy * dt;
      const alpha = age < grain.life * 0.55 ? 1 : Math.max(0, 1 - (age - grain.life * 0.55) / (grain.life * 0.45));
      vctx.globalAlpha = alpha * 0.94;
      vctx.fillStyle = grain.color;
      vctx.fillRect(grain.x - grain.w / 2, grain.y - grain.h / 2, grain.w, grain.h);
      nextGrains.push(grain);
    }
    grains = nextGrains;
    vctx.globalAlpha = 1;
    if (elapsed > PEEL_MS + MAX_LIFE_MS + 100 && grains.length === 0) {
      window.clearTimeout(watchdog);
      finish();
      return;
    }
    raf = requestAnimationFrame(frame);
  }

  raf = requestAnimationFrame(frame);
}
