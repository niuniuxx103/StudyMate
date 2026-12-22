/**
 * 轻量 Canvas2D 粒子：爆散 / 拖动拖尾。
 * - 30fps 节流；无粒子时停止 rAF；
 * - 透明窗口只 clearRect，不填底色；
 * - reduced-motion 下所有发射直接跳过。
 */
export type BurstOptions = {
  count?: number;
  speed?: number;
  life?: number;
  size?: number;
  colors?: string[];
};

type Particle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  born: number;
  life: number;
  color: string;
  gravity: number;
};

const DEFAULT_COLORS = ['#c8e96b', '#ffffff', '#9fd6b2', '#2f9e63'];

function reducedMotion() {
  return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

export function createParticleSystem(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d');
  let parts: Particle[] = [];
  let raf = 0;
  let last = 0;
  let width = 0;
  let height = 0;
  let dpr = 1;

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function tick(now: number) {
    raf = 0;
    if (!ctx) return;
    if (now - last < 33) {
      raf = requestAnimationFrame(tick);
      return;
    }
    const dt = Math.min(40, now - (last || now)) / 1000;
    last = now;
    ctx.clearRect(0, 0, width, height);
    const alive: Particle[] = [];
    for (const p of parts) {
      const age = now - p.born;
      if (age >= p.life) continue;
      p.vy += p.gravity * dt;
      p.vx *= 0.99;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      const alpha = Math.max(0, 1 - age / p.life);
      ctx.globalAlpha = alpha * 0.9;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
      alive.push(p);
    }
    ctx.globalAlpha = 1;
    parts = alive;
    if (parts.length) raf = requestAnimationFrame(tick);
  }

  function start() {
    if (!raf && !document.hidden) raf = requestAnimationFrame(tick);
  }

  function onVisibility() {
    if (document.hidden) {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    } else if (parts.length) {
      start();
    }
  }
  document.addEventListener('visibilitychange', onVisibility);

  function burst(x: number, y: number, options: BurstOptions = {}) {
    if (reducedMotion()) return;
    const count = options.count ?? 28;
    const speed = options.speed ?? 150;
    const life = options.life ?? 460;
    const size = options.size ?? 1.8;
    const colors = options.colors || DEFAULT_COLORS;
    for (let i = 0; i < count; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const v = speed * (0.35 + Math.random() * 0.9);
      parts.push({
        x,
        y,
        vx: Math.cos(angle) * v,
        vy: Math.sin(angle) * v - 20,
        size: size * (0.5 + Math.random()),
        born: performance.now(),
        life: life * (0.7 + Math.random() * 0.5),
        color: colors[Math.floor(Math.random() * colors.length)],
        gravity: 40
      });
    }
    start();
  }

  /** 拖动拖尾：反向喷出 2–3 个细尘，生命周期短 */
  function trail(x: number, y: number, dx: number, dy: number) {
    if (reducedMotion()) return;
    if (Math.hypot(dx, dy) < 2) return;
    const count = 2 + Math.round(Math.random());
    for (let i = 0; i < count; i += 1) {
      parts.push({
        x: x + (Math.random() - 0.5) * 18,
        y: y + (Math.random() - 0.5) * 18,
        vx: -dx * 1.4 + (Math.random() - 0.5) * 18,
        vy: -dy * 1.4 + (Math.random() - 0.5) * 18,
        size: 1 + Math.random() * 1.4,
        born: performance.now(),
        life: 380 + Math.random() * 180,
        color: DEFAULT_COLORS[Math.floor(Math.random() * DEFAULT_COLORS.length)],
        gravity: 12
      });
    }
    // 拖尾粒子控制在 80 个以内
    if (parts.length > 80) parts = parts.slice(parts.length - 80);
    start();
  }

  /** 窗口跟随拖动时，把已有粒子在窗口坐标系里反向平移，形成“留在屏幕原位”的拖尾 */
  function shift(dx: number, dy: number) {
    if (!dx && !dy) return;
    for (const p of parts) {
      p.x -= dx;
      p.y -= dy;
    }
  }

  function dispose() {
    document.removeEventListener('visibilitychange', onVisibility);
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    parts = [];
    ctx?.clearRect(0, 0, width, height);
  }

  resize();
  return { resize, burst, trail, shift, dispose };
}

export type ParticleSystem = ReturnType<typeof createParticleSystem>;
