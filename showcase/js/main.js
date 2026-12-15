/* 展示台编排：确定性时间轴 + 场景 + 粒子 + HUD + 录制接口。
 * 所有画面只由 scene 与 t 决定；seek(t) 可重复渲染同一帧。 */
(function () {
  const STAGE_W = 1920;
  const STAGE_H = 1080;
  const params = new URLSearchParams(location.search);

  const dom = {
    stage: document.getElementById('stage'),
    bg: document.getElementById('bg'),
    fxBack: document.getElementById('fx-back'),
    fxFront: document.getElementById('fx-front'),
    pet: document.getElementById('pet'),
    petWrap: document.getElementById('pet-wrap'),
    petDot: document.getElementById('pet-dot'),
    captions: document.getElementById('captions'),
    captionKicker: document.querySelector('.cap-kicker'),
    captionTitle: document.querySelector('.cap-title'),
    captionDesc: document.querySelector('.cap-desc'),
    captionChips: document.querySelector('.cap-chips'),
    titlecard: document.getElementById('titlecard'),
    actLabel: document.getElementById('act-label'),
    hud: document.getElementById('hud'),
    hudPlay: document.getElementById('hud-play'),
    hudTime: document.getElementById('hud-time'),
    hudDur: document.getElementById('hud-dur'),
    hudScrub: document.getElementById('hud-scrub'),
    hudRig: document.getElementById('hud-rig'),
    hudScenes: Array.from(document.querySelectorAll('.hud-scenes button'))
  };

  const ctxBack = dom.fxBack.getContext('2d');
  const ctxFront = dom.fxFront.getContext('2d');
  const bg = window.Backdrop.create(dom.bg) || { set() {}, render() {} };
  const pet = window.Pet.create(dom.pet);
  const dotRing = document.createElement('span');
  dotRing.className = 'dot-ring';
  dom.petWrap.appendChild(dotRing);

  const state = {
    scene: 'windows',
    t: 0,
    playing: true,
    rig: params.get('rig') === '1',
    record: params.get('record') === '1',
    duration: 18
  };

  const recordMode = state.record;
  if (recordMode) document.body.classList.add('record');
  if (params.get('hud') === '0') document.body.classList.add('hud-off');

  function clamp(v, a, b) {
    return Math.max(a, Math.min(b, v));
  }

  function seg(t, a, b) {
    return clamp((t - a) / Math.max(0.0001, b - a), 0, 1);
  }

  function easeInOut(t) {
    return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  }

  function easeOut(t) {
    return 1 - Math.pow(1 - t, 3);
  }

  function hash(n) {
    const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  }

  function hashStr(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) / 4294967295;
  }

  function rnd(seed, i) {
    const x = Math.sin(seed * 917.13 + i * 78.233 + 1.7) * 43758.5453;
    return x - Math.floor(x);
  }

  // ---------------- FX ----------------

  const FX = {
    groups: new Map(),
    lastT: -1,
    lastScene: '',

    reset() {
      this.groups.clear();
      this.lastT = -1;
    },

    begin(scene, t) {
      if (scene !== this.lastScene || t < this.lastT - 0.001) this.reset();
      this.lastScene = scene;
      this.lastT = t;
    },

    spawn(o) {
      if (this.groups.has(o.key)) return;
      const seed = hashStr(o.key);
      const count = o.count || 120;
      const arr = [];
      for (let i = 0; i < count; i += 1) {
        const a = rnd(seed, i * 11 + 1);
        const b = rnd(seed, i * 11 + 2);
        const c = rnd(seed, i * 11 + 3);
        const d = rnd(seed, i * 11 + 4);
        if (o.kind === 'scrap') {
          arr.push({
            x: o.rect.x + a * o.rect.w,
            y: o.rect.y + b * o.rect.h,
            vx: (c - 0.5) * 110,
            vy: 24 + d * 90,
            g: 190,
            rot: a * Math.PI * 2,
            vr: (c - 0.5) * 8,
            w: 2 + c * 4.5,
            h: 3 + d * 7,
            color: ['#ffffff', '#f4fbf6', '#e8f6ec', '#c8e96b', '#9fd6b2', '#2f9e63'][i % 6],
            born: o.start + a * 0.06,
            life: (o.dur || 1) * (0.7 + d * 0.3)
          });
        } else if (o.kind === 'sand') {
          const edge = i % 4;
          let px = o.rect.x + a * o.rect.w;
          let py = o.rect.y + b * o.rect.h;
          if (edge === 0) py = o.rect.y + o.rect.h * (0.1 + b * 0.8);
          if (edge === 1) px = o.rect.x + o.rect.w * (0.1 + a * 0.8);
          arr.push({
            x: px,
            y: py,
            vx: (c - 0.5) * 90 + (edge === 1 ? 46 : 0),
            vy: -20 + d * 46,
            g: 34,
            w: 0.8 + c * 2.2,
            h: 1.2 + d * 2.6,
            color: i % 5 === 0 ? '159,224,228' : i % 3 === 0 ? '200,233,107' : '240,201,143',
            born: o.start + a * 0.14,
            life: (o.dur || 0.6) * (0.55 + d * 0.45)
          });
        } else {
          const ang = a * Math.PI * 2;
          const sp = 40 + b * 210;
          arr.push({
            x: o.rect.x,
            y: o.rect.y,
            vx: Math.cos(ang) * sp,
            vy: Math.sin(ang) * sp,
            g: 40,
            w: 1 + c * 2.4,
            h: 1 + d * 2.4,
            color: i % 2 === 0 ? '240,201,143' : '159,224,228',
            born: o.start + a * 0.03,
            life: 0.5 + d * 0.5
          });
        }
      }
      this.groups.set(o.key, { kind: o.kind, arr, start: o.start, dur: o.dur || 1 });
    },

    drawBack(t, shadow) {
      // 远景光斑
      ctxBack.save();
      ctxBack.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 8; i += 1) {
        const x = hash(i + 3) * STAGE_W + Math.sin(t * 0.07 + i) * 30;
        const y = hash(i + 40) * STAGE_H * 0.9 + Math.cos(t * 0.05 + i * 1.7) * 24;
        const r = 70 + hash(i + 70) * 160;
        const a = 0.014 + hash(i + 90) * 0.024;
        const g = ctxBack.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, i % 3 === 0 ? `rgba(240,201,143,${a})` : `rgba(95,200,214,${a})`);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctxBack.fillStyle = g;
        ctxBack.beginPath();
        ctxBack.arc(x, y, r, 0, Math.PI * 2);
        ctxBack.fill();
      }
      ctxBack.restore();

      // 漂浮尘埃
      ctxBack.save();
      ctxBack.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 64; i += 1) {
        const speed = 5 + hash(i + 11) * 15;
        const y = ((hash(i + 22) * (STAGE_H + 120) - t * speed) % (STAGE_H + 120) + STAGE_H + 120) % (STAGE_H + 120);
        const x = hash(i + 33) * STAGE_W + Math.sin(t * 0.25 + i) * 14;
        const tw = 0.3 + 0.7 * (0.5 + 0.5 * Math.sin(t * (0.6 + hash(i) * 1.4) + i));
        const s = 0.5 + hash(i + 55) * 1.5;
        ctxBack.fillStyle = `rgba(${i % 7 === 0 ? '159,224,228' : '240,201,143'},${0.05 + tw * 0.22})`;
        ctxBack.beginPath();
        ctxBack.arc(x, y, s, 0, Math.PI * 2);
        ctxBack.fill();
      }
      ctxBack.restore();

      // 桌宠接触阴影
      if (shadow && shadow.alpha > 0.01) {
        const cx = shadow.x;
        const cy = shadow.y;
        ctxBack.save();
        ctxBack.translate(cx, cy);
        ctxBack.scale(1, 0.24);
        const g = ctxBack.createRadialGradient(0, 0, 2, 0, 0, shadow.r);
        g.addColorStop(0, `rgba(0,0,0,${0.5 * shadow.alpha})`);
        g.addColorStop(0.55, `rgba(0,0,0,${0.22 * shadow.alpha})`);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctxBack.fillStyle = g;
        ctxBack.beginPath();
        ctxBack.arc(0, 0, shadow.r, 0, Math.PI * 2);
        ctxBack.fill();
        ctxBack.restore();
      }
    },

    drawFront(t) {
      for (const [key, group] of this.groups) {
        if (t > group.start + group.dur + 2.2) {
          this.groups.delete(key);
          continue;
        }
        for (const p of group.arr) {
          const age = t - p.born;
          if (age < 0 || age > p.life) continue;
          const a = Math.max(0, 1 - age / p.life);
          if (group.kind === 'scrap') {
            const x = p.x + p.vx * age;
            const y = p.y + p.vy * age + 0.5 * p.g * age * age;
            ctxFront.save();
            ctxFront.globalAlpha = a * 0.92;
            ctxFront.translate(x, y);
            ctxFront.rotate(p.rot + p.vr * age);
            ctxFront.fillStyle = p.color;
            ctxFront.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
            ctxFront.restore();
          } else {
            const x = p.x + p.vx * age;
            const y = p.y + p.vy * age + 0.5 * p.g * age * age;
            ctxFront.save();
            ctxFront.globalCompositeOperation = 'lighter';
            ctxFront.fillStyle = `rgba(${p.color},${a * 0.7})`;
            ctxFront.beginPath();
            ctxFront.arc(x, y, p.w * (0.6 + a * 0.6), 0, Math.PI * 2);
            ctxFront.fill();
            ctxFront.strokeStyle = `rgba(${p.color},${a * 0.32})`;
            ctxFront.lineWidth = 1;
            ctxFront.beginPath();
            ctxFront.moveTo(x, y);
            ctxFront.lineTo(x - p.vx * 0.02, y - p.vy * 0.02);
            ctxFront.stroke();
            ctxFront.restore();
          }
        }
      }

      // 前景微尘（少量，避免盖住悬浮窗文字）
      ctxFront.save();
      ctxFront.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 3; i += 1) {
        const x = (hash(i + 200) * STAGE_W + t * (4 + hash(i) * 9)) % STAGE_W;
        const y = hash(i + 300) * STAGE_H;
        const tw = 0.5 + 0.5 * Math.sin(t * 1.2 + i);
        ctxFront.fillStyle = `rgba(240,224,190,${0.04 + tw * 0.1})`;
        ctxFront.beginPath();
        ctxFront.arc(x, y, 0.7 + hash(i + 400) * 1.3, 0, Math.PI * 2);
        ctxFront.fill();
      }
      ctxFront.restore();
    }
  };

  // ---------------- 画面元素 ----------------

  function applyDot(dot, pulse, t) {
    dom.petDot.className = `pet-dot dot-${dot}`;
    dom.petDot.style.opacity = dot === 'idle' ? '0' : '1';
    dotRing.style.opacity = pulse ? String(0.25 + 0.55 * (0.5 + 0.5 * Math.sin(t * 4.2))) : '0';
    dotRing.style.transform = `scale(${pulse ? 0.9 + 0.25 * (0.5 + 0.5 * Math.sin(t * 4.2)) : 0.8})`;
    if (dot !== 'idle') {
      dotRing.style.borderColor =
        dot === 'paused'
          ? 'rgba(255,201,77,0.45)'
          : dot === 'generating'
            ? 'rgba(76,125,240,0.55)'
            : 'rgba(200,233,107,0.55)';
    }
  }

  function setPet(cfg, t, opts) {
    dom.petWrap.style.left = `${cfg.x}px`;
    dom.petWrap.style.top = `${cfg.y}px`;
    dom.petWrap.style.width = `${cfg.w}px`;
    dom.petWrap.style.height = `${cfg.w}px`;
    dom.petWrap.style.opacity = String(cfg.opacity == null ? 1 : cfg.opacity);
    currentPet = cfg;
    if (cfg.opacity == null || cfg.opacity > 0.01) {
      pet.draw(t, Object.assign({ showRig: state.rig }, opts));
    }
    const dot = opts && opts.dot ? opts.dot : 'idle';
    const dotSize = Math.max(10, Math.round(cfg.w * 0.042));
    dom.petDot.style.width = `${dotSize}px`;
    dom.petDot.style.height = `${dotSize}px`;
    dom.petDot.style.borderWidth = `${Math.max(2, Math.round(dotSize * 0.16))}px`;
    dotRing.style.width = `${dotSize * 2}px`;
    dotRing.style.height = `${dotSize * 2}px`;
    dotRing.style.right = `calc(24.2% - ${dotSize * 0.5}px)`;
    dotRing.style.bottom = `calc(22.7% - ${dotSize * 0.5}px)`;
    applyDot(dot, opts && opts.pulse, t);
  }

  function hidePet() {
    dom.petWrap.style.opacity = '0';
    dom.petDot.style.opacity = '0';
    dotRing.style.opacity = '0';
  }

  let currentPet = { x: 0, y: 0, w: 400, opacity: 1 };

  const captionCache = { key: '' };

  function setCaption(cfg) {
    if (!cfg || cfg.opacity <= 0.002) {
      dom.captions.style.opacity = '0';
      return;
    }
    const key = `${cfg.title}|${cfg.desc}|${(cfg.chips || []).join(',')}|${cfg.lower ? 1 : 0}`;
    if (key !== captionCache.key) {
      captionCache.key = key;
      dom.captionKicker.textContent = cfg.kicker || 'STUDYMATE / FLOATING WINDOWS';
      dom.captionTitle.textContent = cfg.title;
      dom.captionDesc.textContent = cfg.desc;
      dom.captionChips.innerHTML = (cfg.chips || []).map((c) => `<span>${c}</span>`).join('');
      dom.captions.style.left = cfg.left == null ? '118px' : `${cfg.left}px`;
      dom.captions.style.top = cfg.lower ? '742px' : cfg.top == null ? '288px' : `${cfg.top}px`;
      dom.captions.style.width = cfg.lower ? '640px' : '520px';
      dom.captionTitle.style.fontSize = cfg.lower ? '58px' : cfg.top != null && cfg.top < 200 ? '56px' : '72px';
      dom.captionTitle.style.marginTop = cfg.lower ? '12px' : '16px';
      dom.captionDesc.style.fontSize = cfg.lower ? '17px' : '18px';
    }
    dom.captions.style.opacity = cfg.opacity.toFixed(3);
    dom.captions.style.transform = `translateY(${((1 - cfg.opacity) * 16).toFixed(2)}px)`;
  }

  function windowCaption(t, cfg) {
    const o = seg(t, cfg.start, cfg.start + 0.45) * (1 - seg(t, cfg.end - 0.45, cfg.end));
    setCaption(Object.assign({}, cfg, { opacity: o }));
  }

  function setTitlecard(opacity, t, outro) {
    dom.titlecard.style.opacity = opacity.toFixed(3);
    if (opacity > 0.002) {
      const orb = dom.titlecard.querySelector('.tc-orb');
      orb.style.transform = `translateY(${(1 - opacity) * 14}px) scale(${0.94 + opacity * 0.06})`;
      const rings = dom.titlecard.querySelectorAll('.tc-ring');
      rings[0].style.transform = `rotate(${-18 + t * 9}deg) scaleY(0.36)`;
      rings[1].style.transform = `rotate(${16 - t * 7}deg) scaleY(0.5)`;
      dom.titlecard.querySelector('.tc-sub').textContent = outro
        ? '开始伴学 · 从这一页开始'
        : '把网课收进一页笔记';
    }
  }

  function setActLabel(text, opacity) {
    if (dom.actLabel.textContent !== text) dom.actLabel.textContent = text;
    dom.actLabel.style.opacity = String(opacity);
  }

  function claimSand(key, rect, start) {
    FX.spawn({ kind: 'sand', key, rect, start, dur: 0.9, count: 150 });
  }

  // ---------------- 场景 ----------------

  function renderWindows(t) {
    bg.set({ planet: 0.34, warm: 0.32, nebula: 1, light: [-0.62, 0.34], orbit: t * 0.25 });
    setTitlecard(0, t, false);

    if (t < 0.8) {
      hidePet();
      setActLabel('', 0);
      setCaption(null);
      return;
    }

    setPet(
      { x: 648, y: 538, w: 424, opacity: clamp(seg(t, 0.8, 1.15), 0, 1) },
      t,
      { dot: 'idle', gaze: [0.42, -0.02] }
    );

    let dot = 'idle';
    let pulse = false;
    let label = '';

    if (t < 5.15) {
      const close = seg(t, 4.72, 5.12);
      const r = window.WindowsUI.renderPanel(clamp(t - 0.8, 0, 4.72), {
        x: 1038,
        y: 246 - close * 8,
        s: 1.53 * (1 - close * 0.03),
        opacity: 1 - close
      }, { fx: FX });
      dot = r.dot;
      pulse = r.pulse;
      if (t > 4.72) claimSand('w-panel-close', window.WindowsUI.rect(window.WindowsUI.refs.panel), 4.72);
      windowCaption(t, {
        start: 0.82,
        end: 5.15,
        kicker: 'STUDYMATE / 01 · 课程重点',
        title: '课程重点',
        desc: '桌宠左键展开，重点、进度与伴学状态都在手边。',
        chips: ['出现 180ms', '状态点：采集中 / 已暂停 / 生成中', '收起：碎散粒子']
      });
      label = '01 / 课程重点';
    } else if (t < 10.15) {
      const close = seg(t, 9.78, 10.15);
      const r = window.WindowsUI.renderNote(clamp(t - 5.15, 0, 4.62), {
        x: 1038,
        y: 246 - close * 8,
        s: 1.53 * (1 - close * 0.03),
        opacity: 1 - close
      }, { fx: FX });
      dot = 'capturing';
      pulse = true;
      if (t > 9.78) claimSand('w-note-close', window.WindowsUI.rect(window.WindowsUI.refs.note), 9.78);
      windowCaption(t, {
        start: 5.18,
        end: 10.15,
        kicker: 'STUDYMATE / 02 · 笔记本',
        title: '笔记本',
        desc: '看到哪、记到哪；筛选、速记、删除都在同一块玻璃上。',
        chips: ['三档筛选', 'Ctrl+Enter 速记', '纸屑删除']
      });
      label = '02 / 笔记本';
      void r;
    } else if (t < 14.15) {
      const close = seg(t, 13.79, 14.15);
      window.WindowsUI.renderAI(clamp(t - 10.15, 0, 3.62), {
        x: 1038,
        y: 246 - close * 8,
        s: 1.53 * (1 - close * 0.03),
        opacity: 1 - close
      }, { fx: FX });
      dot = 'capturing';
      pulse = true;
      if (t > 13.79) claimSand('w-ai-close', window.WindowsUI.rect(window.WindowsUI.refs.ai), 13.79);
      windowCaption(t, {
        start: 10.18,
        end: 14.15,
        kicker: 'STUDYMATE / 03 · AI 对话',
        title: 'AI 对话',
        desc: '课程上下文直接带进来，流式回答，随时可以停。',
        chips: ['流式输出', '停止生成', '回到重点']
      });
      label = '03 / AI 对话';
    } else if (t < 17.0) {
      renderTrio(t, 14.15, 1);
      dot = 'capturing';
      pulse = true;
      windowCaption(t, {
        start: 14.2,
        end: 17.0,
        kicker: 'STUDYMATE / 04 · 三窗一体',
        title: '三窗一体',
        top: 96,
        desc: '同一套月夜玻璃，围绕桌宠排布，不打断观看。',
        chips: ['336 × 400', '透明置顶', '命中区穿透']
      });
      label = '04 / 三窗一体';
    }

    if (t > 17.0) {
      setCaption(null);
      dot = 'idle';
      pulse = false;
      label = '';
      const fade = 1 - seg(t, 17.0, 17.55);
      dom.petWrap.style.opacity = String(fade);
    }
    setActLabel(label, label ? 0.42 : 0);

    if (t > 17.0) applyDot('idle', false, t);
    else applyDot(dot, pulse, t);
  }

  function renderTrio(t, start, opacity, withPet = true) {
    const lt = t - start;
    const o = [0, 0.12, 0.24].map((d) => seg(lt, d, d + 0.45)) ;
    const bob = Math.sin(t * 0.8) * 2.5;
    window.WindowsUI.renderPanel(3.35, { x: 250, y: 350 + bob, s: 0.93, opacity: o[0] * opacity }, { fx: FX });
    window.WindowsUI.renderNote(3.1, { x: 804, y: 350 - bob, s: 0.93, opacity: o[1] * opacity }, { fx: FX });
    window.WindowsUI.renderAI(3.62, { x: 1358, y: 350 + bob * 0.6, s: 0.93, opacity: o[2] * opacity }, { fx: FX });
    if (withPet) {
      setPet(
        { x: 820, y: 786, w: 280, opacity: seg(lt, 0.1, 0.5) * opacity },
        t,
        { dot: 'capturing', pulse: true, gaze: [0, -0.1] }
      );
    }
  }

  function renderPetScene(t, duration) {
    bg.set({ planet: 1, warm: 0.56, nebula: 1, light: [-0.5, 0.28], orbit: t * 0.3 });
    setTitlecard(0, t, false);
    setActLabel('STUDYMATE / 墨墨', t > 1 ? 0.35 : 0);

    const inP = seg(t, 0.55, 1.55);
    const outP = 1 - seg(t, duration - 0.5, duration);
    const hover = Math.sin(t * 1.05) * 8;
    const expression = t > 7.5 && t < 8.7 ? 'happy' : 'idle';
    const gazeX = Math.sin(t * 0.33) * 0.45;
    const gazeY = Math.cos(t * 0.27) * 0.25;

    setPet(
      {
        x: 690,
        y: 96 + hover * 0.35,
        w: 690,
        opacity: inP * outP
      },
      t,
      { expression, gaze: [gazeX, gazeY], dot: 'idle' }
    );

    const co = seg(t, 1.0, 1.8) * (1 - seg(t, duration - 1.2, duration - 0.5));
    setCaption({
      opacity: co,
      lower: true,
      kicker: 'STUDYMATE / DESKTOP COMPANION',
      title: '星球桌宠',
      desc: '墨墨停在深空星球上，呼吸、漂浮、眨眼，尾迹跟着动作走。',
      chips: ['待机漂浮', '自动眨眼', '粒子尾迹', '轨道光效', '骨骼接口']
    });
  }

  function compositePet(t) {
    // 分段位置，边界 0.55s 平滑
    const keys = [
      { t: 0, x: 640, y: 538, w: 424, a: 0 },
      { t: 4.1, x: 640, y: 538, w: 424, a: 1 },
      { t: 13.2, x: 650, y: 132, w: 640, a: 1 },
      { t: 22.2, x: 632, y: 548, w: 400, a: 1 },
      { t: 31.6, x: 806, y: 776, w: 290, a: 1 },
      { t: 37.4, x: 806, y: 776, w: 290, a: 0 },
      { t: 42, x: 806, y: 776, w: 290, a: 0 }
    ];
    let a = keys[0];
    let b = keys[1];
    for (let i = 0; i < keys.length - 1; i += 1) {
      if (t >= keys[i].t && t <= keys[i + 1].t) {
        a = keys[i];
        b = keys[i + 1];
        break;
      }
    }
    const k = easeInOut(seg(t, b.t, b.t + 0.55));
    return {
      x: a.x + (b.x - a.x) * k,
      y: a.y + (b.y - a.y) * k,
      w: a.w + (b.w - a.w) * k,
      opacity: a.a + (b.a - a.a) * k
    };
  }

  function renderBackground(t) {
    bg.set({
      planet: 0.98,
      warm: 0.62,
      nebula: 1,
      light: [-0.48 + Math.sin(t * 0.08) * 0.05, 0.27],
      orbit: t * 0.3,
      rays: 2.4
    });
    setTitlecard(0, t, false);
    setActLabel('STUDYMATE / 深空舞台', 0.35);

    const o = seg(t, 0.6, 1.5) * (1 - seg(t, 11.2, 11.8));
    setPet(
      {
        x: 690 + Math.sin(t * 0.24) * 14,
        y: 132 + Math.sin(t * 0.8) * 5,
        w: 580,
        opacity: o * 0.94
      },
      t,
      { dot: 'idle', gaze: [Math.sin(t * 0.3) * 0.4, Math.cos(t * 0.24) * 0.2] }
    );

    setCaption({
      opacity: seg(t, 0.8, 1.7) * (1 - seg(t, 10.9, 11.5)),
      lower: true,
      kicker: 'STUDYMATE / DEEP SPACE STAGE',
      title: '深空舞台',
      desc: '星云、体积光与三层粒子退到后景，rim light 把墨墨从深空里托出来。',
      chips: ['星云分层', '体积光', '三层粒子', 'Rim Light']
    });
  }

  function renderComposite(t) {
    const introO = seg(t, 0.25, 1.2) * (1 - seg(t, 3.9, 4.6));
    const outroO = seg(t, 37.9, 38.9);
    setTitlecard(Math.max(introO, outroO), t, t > 37.6);

    const petPose = compositePet(t);
    let dot = 'idle';
    let pulse = false;

    if (t < 4.5) {
      hidePet();
      window.WindowsUI.hideAll();
      setCaption(null);
      setActLabel('STUDYMATE', 0.3);
      bg.set({ planet: 0.6 + 0.25 * Math.sin(t * 0.6), warm: 0.4, nebula: 1, light: [-0.55, 0.32], orbit: t * 0.2 });
    } else if (t < 13.2) {
      const lt = clamp(t - 4.5, 0, 4.95);
      const s = 1.52 + 0.05 * seg(t, 9.6, 13.2);
      const fade = 1 - seg(t, 12.75, 13.2);
      const r = window.WindowsUI.renderPanel(lt, { x: 1030, y: 232, s, opacity: fade }, { fx: FX });
      dot = r.dot;
      pulse = r.pulse;
      if (t > 12.75) claimSand('c-panel-close', window.WindowsUI.rect(window.WindowsUI.refs.panel), 12.75);
      if (petPose.opacity > 0.01) {
        setPet(petPose, t, { dot, pulse, gaze: [0.4, -0.02] });
      } else hidePet();
      windowCaption(t, {
        start: 4.55,
        end: 13.2,
        kicker: 'STUDYMATE / 课程重点',
        title: '课程重点',
        desc: '桌宠左键展开，重点、进度与伴学状态都在手边。',
        chips: ['出现 180ms', '状态切换', '碎散收起']
      });
      setActLabel('01 / 课程重点', 0.35);
      bg.set({ planet: 0.46, warm: 0.34, nebula: 1, light: [-0.6, 0.32], orbit: t * 0.25 });
    } else if (t < 22.2) {
      const lt = t - 13.2;
      const expression = lt > 7.4 && lt < 8.8 ? 'happy' : 'idle';
      setPet(
        {
          x: petPose.x,
          y: petPose.y + Math.sin(t * 1.05) * 4,
          w: petPose.w,
          opacity: petPose.opacity
        },
        lt + 1.2,
        {
          expression,
          dot: 'idle',
          gaze: [Math.sin(lt * 0.32) * 0.5, Math.cos(lt * 0.25) * 0.25]
        }
      );
      windowCaption(t, {
        start: 13.35,
        end: 22.2,
        kicker: 'STUDYMATE / 墨墨',
        title: '星球桌宠',
        lower: true,
        desc: '深空星球舞台，呼吸、漂浮、眨眼，尾迹与轨道光效跟着动作走。',
        chips: ['待机漂浮', '自动眨眼', '粒子尾迹', '轨道光效', '骨骼接口']
      });
      setActLabel('02 / 墨墨', 0.35);
      bg.set({ planet: 1, warm: 0.56, nebula: 1, light: [-0.5, 0.28], orbit: lt * 0.3 });
    } else if (t < 27.4) {
      const lt = clamp(t - 22.2, 0, 4.95);
      const s = 1.5;
      const fade = 1 - seg(t, 26.95, 27.4);
      window.WindowsUI.renderNote(lt, { x: 1038, y: 240, s, opacity: fade }, { fx: FX });
      if (t > 26.95) claimSand('c-note-close', window.WindowsUI.rect(window.WindowsUI.refs.note), 26.95);
      if (petPose.opacity > 0.01) setPet(petPose, t, { dot: 'capturing', pulse: true, gaze: [0.36, 0] });
      else hidePet();
      windowCaption(t, {
        start: 22.3,
        end: 27.4,
        kicker: 'STUDYMATE / 笔记本',
        title: '笔记本',
        desc: '看到哪、记到哪；筛选、速记、删除都在同一块玻璃上。',
        chips: ['三档筛选', 'Ctrl+Enter 速记', '纸屑删除']
      });
      setActLabel('03 / 笔记本', 0.35);
      bg.set({ planet: 0.5, warm: 0.36, nebula: 1, light: [-0.58, 0.32], orbit: t * 0.25 });
    } else if (t < 31.6) {
      const lt = clamp(t - 27.4, 0, 4.0);
      const fade = 1 - seg(t, 31.2, 31.6);
      window.WindowsUI.renderAI(lt, { x: 1038, y: 240, s: 1.5, opacity: fade }, { fx: FX });
      if (t > 31.2) claimSand('c-ai-close', window.WindowsUI.rect(window.WindowsUI.refs.ai), 31.2);
      if (petPose.opacity > 0.01) setPet(petPose, t, { dot: 'capturing', pulse: true, gaze: [0.35, -0.02] });
      else hidePet();
      windowCaption(t, {
        start: 27.5,
        end: 31.6,
        kicker: 'STUDYMATE / AI 对话',
        title: 'AI 对话',
        desc: '课程上下文直接带进来，流式回答，随时可以停。',
        chips: ['流式输出', '停止生成', '回到重点']
      });
      setActLabel('04 / AI 对话', 0.35);
      bg.set({ planet: 0.48, warm: 0.36, nebula: 1, light: [-0.58, 0.32], orbit: t * 0.25 });
    } else if (t < 37.6) {
      renderTrio(t, 31.6, 1, false);
      setPet(
        { x: petPose.x, y: petPose.y, w: petPose.w, opacity: petPose.opacity },
        t,
        { dot: 'capturing', pulse: true, gaze: [0, -0.1] }
      );
      dot = 'capturing';
      pulse = true;
      windowCaption(t, {
        start: 31.7,
        end: 37.6,
        kicker: 'STUDYMATE / 三窗一体',
        title: '三窗一体',
        top: 96,
        desc: '同一套月夜玻璃，围绕桌宠排布，不打断观看。',
        chips: ['336 × 400', '透明置顶', '命中区穿透']
      });
      setActLabel('05 / 三窗一体', 0.35);
      bg.set({ planet: 0.68, warm: 0.4, nebula: 1, light: [-0.55, 0.3], orbit: t * 0.25 });
    } else {
      hidePet();
      window.WindowsUI.hideAll();
      setCaption(null);
      setActLabel('', 0);
      bg.set({ planet: 0.78, warm: 0.45, nebula: 1, light: [-0.5, 0.3], orbit: t * 0.2 });
      return;
    }

    if (dot !== 'idle') {
      // 状态点跟随当前 pet 位置（petPose 已在上面绘制）
      dom.petDot.className = `pet-dot dot-${dot}`;
      dom.petDot.style.opacity = '1';
      dotRing.style.opacity = String(0.25 + 0.55 * (0.5 + 0.5 * Math.sin(t * 4.2)));
      dotRing.style.transform = `scale(${0.9 + 0.25 * (0.5 + 0.5 * Math.sin(t * 4.2))})`;
    }
  }

  // ---------------- 总渲染 ----------------

  function drawFrame(t) {
    const scene = state.scene;
    FX.begin(scene, t);
    ctxBack.clearRect(0, 0, STAGE_W, STAGE_H);
    ctxFront.clearRect(0, 0, STAGE_W, STAGE_H);
    window.WindowsUI.hideAll();

    if (scene === 'windows') renderWindows(t);
    else if (scene === 'pet') renderPetScene(t, 14);
    else if (scene === 'background') renderBackground(t);
    else if (scene === 'preview') renderPetScene(t, 10);
    else renderComposite(t);

    const shadow = {
      x: currentPet.x + currentPet.w * 0.52,
      y: currentPet.y + currentPet.w * 0.95,
      r: currentPet.w * 0.36,
      alpha: (currentPet.opacity == null ? 1 : currentPet.opacity) * 0.9
    };
    if (dom.petWrap.style.opacity === '0') shadow.alpha = 0;
    FX.drawBack(t, shadow);
    FX.drawFront(t);
    if (bg) bg.render(t);
  }

  // ---------------- 场景表 ----------------

  const SCENES = {
    windows: { duration: 18 },
    pet: { duration: 14 },
    background: { duration: 12 },
    preview: { duration: 10 },
    composite: { duration: 42 }
  };

  function setScene(name) {
    if (!SCENES[name]) return;
    state.scene = name;
    state.duration = SCENES[name].duration;
    state.t = 0;
    FX.reset();
    if (bg && bg.set) bg.set({ rays: name === 'background' ? 2.4 : 1 });
    dom.hudScrub.max = String(state.duration);
    dom.hudDur.textContent = `/ ${fmt(state.duration)}`;
    dom.hudScenes.forEach((b) => b.classList.toggle('is-on', b.dataset.scene === name));
    renderOnce();
  }

  function fmt(v) {
    const m = Math.floor(v / 60);
    const s = v - m * 60;
    return `${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`;
  }

  function updateHud() {
    if (recordMode) return;
    dom.hudTime.textContent = fmt(state.t);
    dom.hudScrub.value = String(state.t);
    dom.hudPlay.textContent = state.playing ? '❚❚' : '▶';
  }

  function renderOnce() {
    drawFrame(state.t);
    updateHud();
  }

  function seek(t) {
    state.t = clamp(t, 0, state.duration);
    renderOnce();
  }

  function play() {
    state.playing = true;
    lastTime = performance.now();
    updateHud();
  }

  function pause() {
    state.playing = false;
    updateHud();
  }

  let lastTime = performance.now();
  function loop(now) {
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;
    if (state.playing) {
      state.t += dt;
      if (state.t >= state.duration) state.t = 0;
      drawFrame(state.t);
      updateHud();
    }
    requestAnimationFrame(loop);
  }

  // ---------------- 布局 / 事件 ----------------

  function fit() {
    if (recordMode) {
      dom.stage.style.transform = 'none';
      return;
    }
    const s = Math.min(window.innerWidth / STAGE_W, window.innerHeight / STAGE_H);
    dom.stage.style.transform = `scale(${s})`;
  }

  dom.hudPlay.addEventListener('click', () => (state.playing ? pause() : play()));
  dom.hudScenes.forEach((btn) => {
    btn.addEventListener('click', () => {
      setScene(btn.dataset.scene);
      play();
    });
  });
  dom.hudScrub.addEventListener('input', () => {
    pause();
    seek(Number(dom.hudScrub.value));
  });
  dom.hudRig.addEventListener('change', () => {
    state.rig = dom.hudRig.checked;
    renderOnce();
  });
  window.addEventListener('resize', fit);
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space') {
      e.preventDefault();
      state.playing ? pause() : play();
    } else if (e.code === 'ArrowRight') {
      pause();
      seek(state.t + 1 / 30);
    } else if (e.code === 'ArrowLeft') {
      pause();
      seek(state.t - 1 / 30);
    } else if (e.key === 'r' || e.key === 'R') {
      state.rig = !state.rig;
      dom.hudRig.checked = state.rig;
      renderOnce();
    } else if (e.key === 'h' || e.key === 'H') {
      document.body.classList.toggle('hud-off');
    } else if (['1', '2', '3', '4', '5'].includes(e.key)) {
      const name = ['windows', 'pet', 'background', 'composite', 'preview'][Number(e.key) - 1];
      setScene(name);
      play();
    }
  });

  // URL 参数：scene / t / still / record / rig
  const initialScene = params.get('scene');
  if (initialScene && SCENES[initialScene]) {
    state.scene = initialScene;
    state.duration = SCENES[initialScene].duration;
  }
  const initialT = params.get('t') ? clamp(Number(params.get('t')), 0, state.duration) : 0;
  if (params.get('still') === '1' || recordMode) state.playing = false;
  if (state.rig) dom.hudRig.checked = true;

  window.__SHOWCASE__ = {
    scenes: SCENES,
    get scene() {
      return state.scene;
    },
    get duration() {
      return state.duration;
    },
    get time() {
      return state.t;
    },
    get playing() {
      return state.playing;
    },
    seek,
    play,
    pause,
    setScene,
    rig: pet.rig,
    snapshot() {
      return {
        scene: state.scene,
        t: state.t,
        duration: state.duration,
        bones: Object.keys(pet.rig.bones)
      };
    }
  };

  window.WindowsUI.init(document.getElementById('windows-layer'));

  fit();
  setScene(state.scene);
  seek(initialT);
  requestAnimationFrame(loop);

  Promise.resolve()
    .then(() => document.fonts && document.fonts.ready)
    .then(() => {
      const imgs = Array.from(document.images);
      return Promise.all(
        imgs.map((img) =>
          img.decode
            ? img.decode().catch(() => {})
            : new Promise((resolve) => {
                img.onload = resolve;
                img.onerror = resolve;
              })
        )
      );
    })
    .then(() => {
      renderOnce();
      window.__SHOWCASE_READY__ = true;
    });
})();
