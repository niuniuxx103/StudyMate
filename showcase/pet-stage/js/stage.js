/**
 * 展示台入口：装载背景、三个场景、确定性时间轴与导出用 API。
 * 用法：
 *   index.html?scene=floats|pet|space|full&t=3.2&capture=1&hud=1
 *   window.Stage.seek(3.2)        // 精确定格
 *   window.Stage.play()/pause()   // 实时预览
 *   window.Stage.rig.set('eyeL', { sy: 0.4 })  // 骨骼 pose 覆盖示例
 */
import {
  TIMELINE,
  clamp,
  easeOutCubic,
  formatTime,
  pulse,
  sceneDuration,
  smoothstep
} from './timeline.js';
import { createBackground } from './background.js';
import { createPet } from './pet.js';
import { createFx } from './fx.js';
import { createFloats } from './floats.js';

const params = new URLSearchParams(location.search);
const capture = params.get('capture') === '1';
const showHud = params.get('hud') === '1';
const showLabels = params.get('labels') === '1';
const requestedScene = params.get('scene') || 'floats';

const stage = document.getElementById('stage');
const bgCanvas = document.getElementById('bg');
const fxCanvas = document.getElementById('fx');
const petFloatsCanvas = document.getElementById('petFloatsCanvas');
const petHeroCanvas = document.getElementById('petHeroCanvas');
const petSilhouetteCanvas = document.getElementById('petSilhouetteCanvas');

const sceneFloats = document.getElementById('sceneFloats');
const scenePet = document.getElementById('scenePet');
const sceneSpace = document.getElementById('sceneSpace');
const hud = document.getElementById('hud');
const hudScene = document.getElementById('hudScene');
const hudTime = document.getElementById('hudTime');
const hudFrame = document.getElementById('hudFrame');
const hudPlayhead = document.getElementById('hudPlayhead');
const hudMarkers = document.getElementById('hudMarkers');
const captionHost = document.getElementById('combinedCaptions');
const veil = document.getElementById('veil');

document.body.dataset.labels = showLabels ? '1' : '0';

const background = createBackground(bgCanvas);
const fx = createFx(fxCanvas);
const petFloats = createPet(petFloatsCanvas, { seed: 0x3201, trailCount: 34 });
const petHero = createPet(petHeroCanvas, { seed: 0x3202, trailCount: 58 });
const petSilhouette = createPet(petSilhouetteCanvas, { seed: 0x3203, trailCount: 30 });
const floats = createFloats({ pet: petFloats });

const PET_HERO_CENTER = { x: 966, y: 500 };
const PET_SPACE_CENTER = { x: 1500, y: 760 };

let currentScene = TIMELINE.scenes[requestedScene] ? requestedScene : 'floats';
let duration = sceneDuration(currentScene);
let currentT = 0;
let playing = !capture && params.get('pause') !== '1';
let lastFrameTime = 0;
let frameCount = 0;

const captionEls = [];

function buildCaptions() {
  for (const item of TIMELINE.captions) {
    const node = document.createElement('div');
    node.className = `caption${item.center ? ' is-center' : ''}`;
    node.innerHTML = `
      <span class="cap-kicker">${item.kicker}</span>
      <span class="cap-title">${item.title}</span>
      <span class="cap-rule"></span>
      <span class="cap-sub">${item.sub}</span>
    `;
    captionHost.appendChild(node);
    captionEls.push({ item, node });
  }
}

function buildHudMarkers() {
  hudMarkers.replaceChildren();
  const markers = TIMELINE.scenes[currentScene]?.markers ?? [];
  for (const [at, label] of markers) {
    const mark = document.createElement('div');
    mark.className = 'hud-mark';
    mark.style.left = `${(at / duration) * 100}%`;
    const span = document.createElement('span');
    span.textContent = label;
    mark.appendChild(span);
    hudMarkers.appendChild(mark);
  }
}

function setScene(name) {
  if (!TIMELINE.scenes[name]) return;
  currentScene = name;
  duration = sceneDuration(name);
  document.body.dataset.scene = name;
  buildHudMarkers();
  currentT = 0;
  renderAt(0);
}

function fullWeights(t) {
  return {
    floats: smoothstep(2.2, 3.4, t) * (1 - smoothstep(18.2, 19.3, t)),
    pet: smoothstep(18.7, 19.9, t) * (1 - smoothstep(29.9, 31.0, t)),
    space: smoothstep(30.3, 31.5, t) * (1 - smoothstep(36.6, 37.7, t))
  };
}

function setSceneVisibility(f, p, s) {
  sceneFloats.style.opacity = String(f);
  scenePet.style.opacity = String(p);
  sceneSpace.style.opacity = String(s);
  sceneFloats.classList.toggle('is-active', f > 0.001);
  scenePet.classList.toggle('is-active', p > 0.001);
  sceneSpace.classList.toggle('is-active', s > 0.001);
}

function renderFloats(t) {
  const ops = floats.render(t);
  fx.draw(t, ops);
  background.draw(t, {
    period: 18,
    energy: 1.0 + 0.06 * pulse(t, 5.2, 0.7) + 0.08 * pulse(t, 14.7, 0.7),
    rim: { x: 1760, y: 730, r: 280 }
  });
}

function renderPetScene(t, weight = 1) {
  const mood = t >= 9.2 && t < 10.6 ? 'happy' : t >= 5.6 && t < 8.6 ? 'thinking' : 'listening';
  const energy = 1 + 0.22 * pulse(t, 9.6, 1.2) + 0.12 * pulse(t, 6.8, 0.9);
  petHeroCanvas.style.opacity = '1';
  petHero.draw(t, {
    key: `hero-${Math.round(t * 30)}`,
    mood,
    gazeX: Math.sin((t / 14) * Math.PI * 2) * 0.62,
    gazeY: Math.cos((t / 14) * Math.PI * 2 + 1.1) * 0.3,
    energy,
    trail: 1,
    floatAmp: 13,
    period: 14,
    petScale: 1.12,
    blinkTimes: [2.6, 8.2, 11.4]
  });
  background.draw(t, {
    period: 14,
    energy: 1.06 + 0.16 * pulse(t, 9.6, 1.3),
    rim: { x: PET_HERO_CENTER.x, y: PET_HERO_CENTER.y, r: 340 }
  });
}

function renderSpaceScene(t, weight = 1) {
  petSilhouetteCanvas.style.opacity = '1';
  petSilhouette.draw(t, {
    key: `sil-${Math.round(t * 30)}`,
    mood: 'idle',
    gazeX: 0,
    gazeY: 0,
    energy: 1.1,
    trail: 0.45,
    floatAmp: 10,
    period: 12,
    silhouette: true,
    petScale: 1.04
  });
  background.draw(t, {
    period: 12,
    energy: 1.16 + 0.08 * pulse(t, 6.0, 2.0) + 0.06 * pulse(t, 9.0, 1.0),
    rim: { x: PET_SPACE_CENTER.x, y: PET_SPACE_CENTER.y, r: 360 }
  });
}

function updateCaptions(t) {
  for (const { item, node } of captionEls) {
    const fadeIn = clamp((t - item.start) / 0.5);
    const fadeOut = clamp((item.end - t) / 0.5);
    const opacity = Math.min(fadeIn, fadeOut);
    const y = (1 - easeOutCubic(fadeIn)) * 14;
    node.style.opacity = String(opacity);
    node.style.transform = item.center
      ? `translate(-50%, -50%) translateY(${y}px)`
      : `translateY(${y}px)`;
  }
}

function renderAt(rawT) {
  const t = clamp(rawT, 0, duration);
  currentT = t;
  frameCount = Math.round(t * TIMELINE.fps);
  syncCssAnimations(t);

  if (currentScene === 'full') {
    const w = fullWeights(t);
    setSceneVisibility(w.floats, w.pet, w.space);
    let ops = null;
    if (w.floats > 0.001) ops = floats.render(clamp(t - 2.0, 0, 18));
    if (w.pet > 0.001) renderPetScene(clamp(t - 18.5, 0, 14), w.pet);
    if (w.space > 0.001) renderSpaceScene(clamp(t - 29.8, 0, 12), w.space);

    if (!ops) fx.draw(t, {});
    else {
      // 综合片里背景由各场景分别绘制，这里只补 fx
      fx.draw(clamp(t - 2.0, 0, 18), ops);
    }
    if (w.floats <= 0.001) {
      // 背景交给宠物/深空场景；片头片尾用低能量深空
      if (w.pet <= 0.001 && w.space <= 0.001) {
        background.draw(t, {
          period: 40,
          energy: t > 37.6 ? 0.82 : 0.78,
          rim: null
        });
      }
    }
    // 浮窗场景的 renderFloats 已画过背景；为了不让 pet/space 的背景被覆盖，
    // 这里根据主场景重新画一次（顺序：场景元素在 canvas 之上，背景只影响光感）
    if (w.pet > 0.001 || w.space > 0.001) {
      const localPet = clamp(t - 18.5, 0, 14);
      const localSpace = clamp(t - 29.8, 0, 12);
      if (w.pet >= w.space) {
        background.draw(localPet, {
          period: 14,
          energy: 1.02 + 0.18 * w.pet,
          rim: { x: PET_HERO_CENTER.x, y: PET_HERO_CENTER.y, r: 340 }
        });
      } else {
        background.draw(localSpace, {
          period: 12,
          energy: 1.08 + 0.14 * w.space,
          rim: { x: PET_SPACE_CENTER.x, y: PET_SPACE_CENTER.y, r: 360 }
        });
      }
    }
    const veilAmount = Math.max(
      pulse(t, 19.05, 0.52),
      pulse(t, 30.7, 0.58),
      pulse(t, 37.2, 0.48)
    );
    veil.style.opacity = String(veilAmount * 0.62);
    updateCaptions(t);
  } else if (currentScene === 'floats') {
    setSceneVisibility(1, 0, 0);
    veil.style.opacity = '0';
    renderFloats(t);
    for (const { node } of captionEls) node.style.opacity = '0';
  } else if (currentScene === 'pet') {
    setSceneVisibility(0, 1, 0);
    veil.style.opacity = '0';
    renderPetScene(t, 1);
    fx.draw(t, {});
    for (const { node } of captionEls) node.style.opacity = '0';
  } else {
    setSceneVisibility(0, 0, 1);
    veil.style.opacity = '0';
    renderSpaceScene(t, 1);
    fx.draw(t, {});
    for (const { node } of captionEls) node.style.opacity = '0';
  }

  hudScene.textContent = currentScene;
  hudTime.textContent = `t ${formatTime(t)}s`;
  hudFrame.textContent = `frame ${frameCount}`;
  hudPlayhead.style.left = `${(t / duration) * 100}%`;
}

function syncCssAnimations(t) {
  // 让产品自带的 bubble sheen / orbit / mark-breathe 也跟随时间轴
  let animations = [];
  try {
    animations = document.getAnimations();
  } catch {
    return;
  }
  for (const animation of animations) {
    try {
      animation.pause();
      animation.currentTime = t * 1000;
    } catch {
      /* 某些动画不可 seek 时忽略 */
    }
  }
}

function fitStage() {
  const scale = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
  stage.style.transform = `translate(-50%, -50%) scale(${scale})`;
}

function loop(now) {
  if (!playing) return;
  if (!lastFrameTime) lastFrameTime = now;
  const dt = Math.min(0.1, (now - lastFrameTime) / 1000);
  lastFrameTime = now;
  let next = currentT + dt;
  if (next > duration) next %= duration;
  renderAt(next);
  requestAnimationFrame(loop);
}

function play() {
  if (playing) return;
  playing = true;
  lastFrameTime = 0;
  requestAnimationFrame(loop);
}

function pause() {
  playing = false;
}

function seek(t) {
  pause();
  renderAt(t);
}

function toggleHud() {
  hud.hidden = !hud.hidden;
}

buildCaptions();
setScene(currentScene);
fitStage();
window.addEventListener('resize', fitStage);
hud.hidden = !showHud;
document.body.dataset.scene = currentScene;

const initialT = Number(params.get('t'));
if (Number.isFinite(initialT) && params.has('t')) {
  pause();
  renderAt(initialT);
} else {
  renderAt(0);
  if (playing) requestAnimationFrame(loop);
}

window.addEventListener('keydown', (event) => {
  if (event.key === ' ') {
    event.preventDefault();
    if (playing) pause();
    else play();
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    seek(currentT - 1 / TIMELINE.fps);
  } else if (event.key === 'ArrowRight') {
    event.preventDefault();
    seek(currentT + 1 / TIMELINE.fps);
  } else if (event.key.toLowerCase() === 'h') {
    toggleHud();
  } else if (event.key >= '1' && event.key <= '4') {
    const names = ['floats', 'pet', 'space', 'full'];
    pause();
    setScene(names[Number(event.key) - 1]);
  } else if (event.key === '0') {
    seek(0);
  }
});

const rig = {
  bones: petHero.rig.bones,
  set(name, patch, which = 'hero') {
    const target = which === 'floats' ? petFloats : which === 'space' ? petSilhouette : petHero;
    target.rig.set(name, patch);
    renderAt(currentT);
  },
  reset(name, which = 'hero') {
    const target = which === 'floats' ? petFloats : which === 'space' ? petSilhouette : petHero;
    target.rig.reset(name);
    renderAt(currentT);
  },
  get(which = 'hero') {
    const target = which === 'floats' ? petFloats : which === 'space' ? petSilhouette : petHero;
    return target.rig.get();
  },
  describe: () => petHero.rig.describe()
};

window.Stage = {
  timeline: TIMELINE,
  scene: () => currentScene,
  duration: () => duration,
  t: () => currentT,
  seek,
  play,
  pause,
  setScene,
  renderAt,
  rig,
  ready: document.fonts.ready.then(() => true)
};
