/* ============================================================
   同砚 StudyMate · 官网交互
   无第三方依赖；所有动效都可被 prefers-reduced-motion 关闭
   ============================================================ */

(() => {
  'use strict';

  window.__siteReady = true;

  const body = document.body;
  const reduceQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reduced = reduceQuery.matches;
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');
  const isMobile = () => window.innerWidth <= 900;
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
  const lerp = (a, b, t) => a + (b - a) * t;

  /* ------------------------------------------------------------
     0. 首屏揭幕（含兜底，脚本异常也不会被幕布挡住）
     ------------------------------------------------------------ */
  const reveal = () => {
    if (!body.classList.contains('is-loading')) return;
    body.classList.remove('is-loading');
  };
  window.setTimeout(reveal, 1600);
  window.addEventListener('load', () => window.setTimeout(reveal, 60), { once: true });
  requestAnimationFrame(() => window.setTimeout(reveal, 200));

  /* ------------------------------------------------------------
     1. 逐字标题
     ------------------------------------------------------------ */
  function splitTitle(el) {
    if (!el || el.dataset.splitDone === 'true') return;
    const original = el.textContent.replace(/\s+/g, ' ').trim();
    let index = 0;

    const walk = (node) => {
      [...node.childNodes].forEach((child) => {
        if (child.nodeType === Node.TEXT_NODE) {
          const text = child.textContent;
          if (!text.trim()) return;
          const frag = document.createDocumentFragment();
          [...text].forEach((char) => {
            const span = document.createElement('span');
            span.className = 'ch';
            span.textContent = char;
            span.style.setProperty('--i', index++);
            frag.appendChild(span);
          });
          child.replaceWith(frag);
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          walk(child);
        }
      });
    };

    walk(el);
    el.setAttribute('aria-label', original);
    el.dataset.splitDone = 'true';
  }

  splitTitle(document.querySelector('[data-split]'));

  /* ------------------------------------------------------------
     2. 导航 / 移动菜单
     ------------------------------------------------------------ */
  const nav = document.getElementById('nav');
  const toggle = document.querySelector('.nav-toggle');
  const menu = document.getElementById('menu');
  const menuLinks = menu ? [...menu.querySelectorAll('a')] : [];

  const onScrollNav = () => {
    if (!nav) return;
    nav.classList.toggle('is-scrolled', window.scrollY > 24);
  };
  onScrollNav();

  function setMenu(open) {
    body.classList.toggle('menu-open', open);
    if (toggle) toggle.setAttribute('aria-expanded', String(open));
    if (menu) {
      menu.setAttribute('aria-hidden', String(!open));
      menu.toggleAttribute('inert', !open);
    }
    if (open) {
      window.setTimeout(() => menuLinks[0] && menuLinks[0].focus({ preventScroll: true }), 420);
    }
  }

  if (menu) menu.toggleAttribute('inert', true);

  if (toggle) {
    toggle.addEventListener('click', () => setMenu(!body.classList.contains('menu-open')));
  }

  menuLinks.forEach((link) => {
    link.addEventListener('click', () => setMenu(false));
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && body.classList.contains('menu-open')) {
      setMenu(false);
      if (toggle) toggle.focus();
    }
  });

  /* ------------------------------------------------------------
     3. 滚动进度 / 显隐 / 区块导航
     ------------------------------------------------------------ */
  const rail = document.querySelector('.scroll-rail');
  const reveals = [...document.querySelectorAll('.reveal')];

  reveals.forEach((el) => {
    const parent = el.parentElement;
    if (!parent) return;
    const siblings = [...parent.children].filter((child) => child.classList.contains('reveal'));
    const index = siblings.indexOf(el);
    if (index > 0) el.style.setProperty('--reveal-delay', `${Math.min(index, 4) * 70}ms`);
  });

  let revealObserver = null;
  if ('IntersectionObserver' in window) {
    revealObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-in');
            revealObserver.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12, rootMargin: '0px 0px -8% 0px' }
    );
    reveals.forEach((el) => revealObserver.observe(el));
  } else {
    reveals.forEach((el) => el.classList.add('is-in'));
  }

  const navAnchors = [...document.querySelectorAll('.nav-links a')];
  const navSections = navAnchors
    .map((link) => {
      const id = link.getAttribute('href');
      return { link, section: id ? document.querySelector(id) : null };
    })
    .filter((item) => item.section);

  let progressQueued = false;
  const updateScrollState = () => {
    progressQueued = false;
    const scrollable = document.documentElement.scrollHeight - window.innerHeight;
    const progress = scrollable > 0 ? clamp(window.scrollY / scrollable, 0, 1) : 0;
    if (rail) rail.style.setProperty('--scroll-progress', progress.toFixed(4));

    let activeLink = null;
    navSections.forEach(({ link, section }) => {
      const rect = section.getBoundingClientRect();
      if (rect.top <= window.innerHeight * 0.42 && rect.bottom >= window.innerHeight * 0.3) activeLink = link;
    });
    navAnchors.forEach((link) => {
      const isCurrent = link === activeLink;
      link.classList.toggle('is-current', isCurrent);
      if (isCurrent) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    });
  };

  const queueScrollState = () => {
    if (progressQueued) return;
    progressQueued = true;
    requestAnimationFrame(updateScrollState);
  };

  window.addEventListener('scroll', () => {
    onScrollNav();
    queueScrollState();
    updateDrift();
    updateRounds();
  }, { passive: true });

  window.addEventListener('resize', () => {
    if (window.innerWidth > 900 && body.classList.contains('menu-open')) setMenu(false);
    queueScrollState();
    updateDrift();
    updateRounds();
  });

  updateScrollState();

  /* ------------------------------------------------------------
     4. 首屏视差（鼠标 + 滚动，仅桌面）
     ------------------------------------------------------------ */
  const hero = document.getElementById('heroStage');
  const stage = document.getElementById('stage3d');
  let targetX = 0;
  let targetY = 0;
  let currentX = 0;
  let currentY = 0;

  if (hero && stage && !reduced && finePointer.matches) {
    window.addEventListener('pointermove', (event) => {
      if (isMobile()) return;
      targetX = clamp((event.clientX / window.innerWidth - 0.5) * 2, -1, 1);
      targetY = clamp((event.clientY / window.innerHeight - 0.5) * 2, -1, 1);
    }, { passive: true });

    const loop = () => {
      currentX = lerp(currentX, targetX, 0.075);
      currentY = lerp(currentY, targetY, 0.075);
      hero.style.setProperty('--px', currentX.toFixed(4));
      hero.style.setProperty('--py', currentY.toFixed(4));
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  /* ------------------------------------------------------------
     5. 自定义光标
     ------------------------------------------------------------ */
  const cursor = document.querySelector('.cursor');
  const cursorLabel = cursor ? cursor.querySelector('.cursor-ring b') : null;

  if (cursor && !reduced && finePointer.matches && !isMobile()) {
    let mx = window.innerWidth / 2;
    let my = window.innerHeight / 2;
    let cx = mx;
    let cy = my;
    let dotX = mx;
    let dotY = my;

    window.addEventListener('pointermove', (event) => {
      mx = event.clientX;
      my = event.clientY;
      body.classList.add('cursor-on');
    }, { passive: true });

    window.addEventListener('pointerleave', () => body.classList.remove('cursor-on'));

    document.addEventListener('pointerover', (event) => {
      const target = event.target.closest('a, button, [data-cursor], .kp-row, .scrub-track');
      if (!target) {
        cursor.classList.remove('is-active', 'is-hover');
        if (cursorLabel) cursorLabel.textContent = '';
        return;
      }
      const label = target.getAttribute('data-cursor');
      cursor.classList.add('is-hover');
      if (label) {
        cursor.classList.add('is-active');
        if (cursorLabel) cursorLabel.textContent = label;
      } else {
        cursor.classList.remove('is-active');
        if (cursorLabel) cursorLabel.textContent = '';
      }
    });

    window.addEventListener('pointerdown', () => cursor.classList.add('is-down'));
    window.addEventListener('pointerup', () => cursor.classList.remove('is-down'));

    const renderCursor = () => {
      dotX = lerp(dotX, mx, 0.55);
      dotY = lerp(dotY, my, 0.55);
      cx = lerp(cx, mx, 0.16);
      cy = lerp(cy, my, 0.16);
      const dot = cursor.querySelector('.cursor-dot');
      const ring = cursor.querySelector('.cursor-ring');
      if (dot) dot.style.transform = `translate(${dotX}px, ${dotY}px) translate(-50%, -50%)`;
      if (ring) ring.style.transform = `translate(${cx}px, ${cy}px) translate(-50%, -50%)`;
      requestAnimationFrame(renderCursor);
    };
    requestAnimationFrame(renderCursor);
  }

  /* ------------------------------------------------------------
     6. 卡片倾斜
     ------------------------------------------------------------ */
  if (!reduced && finePointer.matches) {
    document.querySelectorAll('[data-tilt]').forEach((el) => {
      let raf = 0;
      let tx = 0;
      let ty = 0;

      const apply = () => {
        raf = 0;
        el.style.transform = `perspective(1200px) rotateX(${ty.toFixed(2)}deg) rotateY(${tx.toFixed(2)}deg)`;
      };

      el.addEventListener('pointermove', (event) => {
        if (isMobile()) return;
        const rect = el.getBoundingClientRect();
        const px = (event.clientX - rect.left) / rect.width - 0.5;
        const py = (event.clientY - rect.top) / rect.height - 0.5;
        tx = px * 1.6;
        ty = -py * 1.4;
        if (!raf) raf = requestAnimationFrame(apply);
      });

      el.addEventListener('pointerleave', () => {
        el.style.transform = '';
      });
    });
  }

  /* ------------------------------------------------------------
     7. 滚动叙事（01 问题）
     ------------------------------------------------------------ */
  const drift = document.querySelector('.drift');
  const tape = document.querySelector('.tape');
  const tapeLines = [...document.querySelectorAll('.drift-line')];
  const tapeMarks = [...document.querySelectorAll('.tape-mark')];
  const capTime = document.querySelector('.tape-cap-time');
  const capText = document.querySelector('.tape-caption p');
  const capSrc = document.querySelector('.tape-cap-src');

  const captions = [
    { time: '03:41', text: '“先写终止条件，再谈递归。边界错了，后面每一步都在错。”', src: '官方字幕 · zh-CN' },
    { time: '12:08', text: '“状态定义要能覆盖所有子问题，又不能重复计算。”', src: '官方字幕 · zh-CN' },
    { time: '27:12', text: '“把二维表压成一维之前，先想清楚哪一行已经没用了。”', src: '官方字幕 · zh-CN' },
    { time: '41:55', text: '“空间压缩之后，遍历顺序就是正确性的一部分。”', src: '官方字幕 · zh-CN' }
  ];
  let driftIndex = -1;
  let driftLineIndex = -1;

  function updateDrift() {
    if (!drift || !tape) return;
    if (isMobile()) {
      tape.style.setProperty('--tape-progress', '54%');
      tapeMarks.forEach((mark, index) => mark.classList.toggle('is-on', index === 2));
      return;
    }
    const rect = drift.getBoundingClientRect();
    const total = rect.height - window.innerHeight;
    if (total <= 0) return;
    const progress = clamp(-rect.top / total, 0, 1);
    const tapeProgress = 6 + progress * 88;
    tape.style.setProperty('--tape-progress', `${tapeProgress.toFixed(2)}%`);

    const nextIndex = clamp(Math.floor(progress * 3.999), 0, 3);
    const lineIndex = clamp(Math.floor(progress * 3), 0, 2);
    if (nextIndex !== driftIndex || lineIndex !== driftLineIndex) {
      driftIndex = nextIndex;
      driftLineIndex = lineIndex;
      tapeLines.forEach((line, index) => line.classList.toggle('is-active', index === lineIndex));
      tapeMarks.forEach((mark, index) => mark.classList.toggle('is-on', index === nextIndex));
      const caption = captions[nextIndex];
      if (caption && capTime && capText && capSrc) {
        capTime.textContent = caption.time;
        capText.textContent = caption.text;
        capSrc.textContent = caption.src;
      }
    }
  }

  /* ------------------------------------------------------------
     8. 工作台演示：重点 ↔ 时间轴
     ------------------------------------------------------------ */
  const scrub = document.getElementById('scrub');
  const workbench = document.querySelector('.bench');
  if (scrub && workbench) {
    const track = scrub.querySelector('.scrub-track');
    const fill = scrub.querySelector('.scrub-now');
    const tip = scrub.querySelector('.scrub-tip');
    const nowLabel = scrub.querySelector('.scrub-time b');
    const subTime = workbench.querySelector('.sub-time');
    const subText = workbench.querySelector('.screen-sub p');
    const kpRows = [...workbench.querySelectorAll('.kp-row')];
    const play = scrub.querySelector('.play');
    const DURATION = 48 * 60 + 30;

    const toTime = (seconds) => {
      const s = Math.round(seconds);
      const m = Math.floor(s / 60);
      const r = s % 60;
      return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
    };

    const toSeconds = (label) => {
      const [m, s] = label.split(':').map(Number);
      return m * 60 + s;
    };

    let current = 27 * 60 + 12;
    let playing = false;
    let lastFrame = 0;

    const paint = (seconds) => {
      current = clamp(seconds, 0, DURATION);
      const pct = (current / DURATION) * 100;
      if (fill) fill.style.width = `${pct}%`;
      if (tip) {
        tip.style.left = `${pct}%`;
        tip.textContent = toTime(current);
      }
      if (nowLabel) nowLabel.textContent = toTime(current);
      if (subTime) subTime.textContent = toTime(current);
      if (track) track.setAttribute('aria-valuenow', String(Math.round(current)));
    };

    const setFromClientX = (clientX) => {
      const rect = track.getBoundingClientRect();
      const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
      paint(ratio * DURATION);
    };

    if (track) {
      track.addEventListener('pointermove', (event) => {
        const rect = track.getBoundingClientRect();
        const ratio = clamp((event.clientX - rect.left) / rect.width, 0, 1);
        if (tip) {
          tip.style.left = `${ratio * 100}%`;
          tip.textContent = toTime(ratio * DURATION);
        }
      });
      track.addEventListener('pointerdown', (event) => {
        setFromClientX(event.clientX);
        track.focus({ preventScroll: true });
      });
      track.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
          event.preventDefault();
          paint(current + (event.key === 'ArrowRight' ? 30 : -30));
        }
      });
    }

    kpRows.forEach((row) => {
      const activate = () => {
        kpRows.forEach((item) => item.classList.toggle('is-on', item === row));
        const label = row.getAttribute('data-time') || '00:00';
        const sub = row.getAttribute('data-sub') || '';
        if (subText && sub) subText.textContent = sub;
        paint(toSeconds(label));
      };
      row.addEventListener('pointerenter', activate);
      row.addEventListener('focus', activate);
      row.addEventListener('click', activate);
    });

    const tick = (time) => {
      if (!playing) return;
      if (!lastFrame) lastFrame = time;
      const delta = (time - lastFrame) / 1000;
      lastFrame = time;
      paint(current + delta * 60);
      if (current >= DURATION) {
        playing = false;
        if (play) play.classList.remove('is-playing');
      }
      if (playing) requestAnimationFrame(tick);
    };

    if (play) {
      play.addEventListener('click', () => {
        playing = !playing;
        play.classList.toggle('is-playing', playing);
        play.setAttribute('aria-label', playing ? '暂停示意' : '播放示意');
        if (playing) {
          lastFrame = 0;
          requestAnimationFrame(tick);
        }
      });
    }

    paint(current);
  }

  /* ------------------------------------------------------------
     9. 流程线 / 数字
     ------------------------------------------------------------ */
  const flow = document.getElementById('flow');
  if (flow) {
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) {
              flow.classList.add('is-in');
              io.disconnect();
            }
          });
        },
        { threshold: 0.2 }
      );
      io.observe(flow);
    } else {
      flow.classList.add('is-in');
    }
  }

  const counters = [...document.querySelectorAll('[data-count]')];
  const countUp = (el) => {
    if (el.dataset.counted === 'true') return;
    el.dataset.counted = 'true';
    const target = Number(el.dataset.count);
    const isRatio = el.classList.contains('stat-ratio');
    if (reduced || !Number.isFinite(target)) {
      el.textContent = isRatio ? `${target}:10` : String(target);
      return;
    }
    const duration = 1100;
    const start = performance.now();
    const step = (now) => {
      const p = clamp((now - start) / duration, 0, 1);
      const eased = 1 - Math.pow(1 - p, 3);
      const value = Math.round(target * eased);
      el.textContent = isRatio ? `${value}:10` : String(value);
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            countUp(entry.target);
            io.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.5 }
    );
    counters.forEach((el) => io.observe(el));
  } else {
    counters.forEach(countUp);
  }

  /* ------------------------------------------------------------
     10. 四轮复习：当前轮次
     ------------------------------------------------------------ */
  const rounds = [...document.querySelectorAll('.round')];
  const roundsLine = document.querySelector('.rounds-line i');

  function updateRounds() {
    if (!rounds.length) return;
    if (isMobile()) {
      rounds.forEach((round) => round.classList.add('is-on'));
      if (roundsLine) roundsLine.style.height = '100%';
      return;
    }
    const focusLine = window.innerHeight * 0.46;
    let active = 0;
    let best = Infinity;
    rounds.forEach((round, index) => {
      const rect = round.getBoundingClientRect();
      const center = rect.top + rect.height / 2;
      const distance = Math.abs(center - focusLine);
      if (distance < best) {
        best = distance;
        active = index;
      }
    });
    rounds.forEach((round, index) => round.classList.toggle('is-on', index === active));
    if (roundsLine) {
      const ratio = (active + 1) / rounds.length;
      roundsLine.style.setProperty('--rounds-progress', `${ratio * 100}%`);
      roundsLine.style.height = `${ratio * 100}%`;
    }
  }

  /* ------------------------------------------------------------
     11. 页面转场
     ------------------------------------------------------------ */
  document.querySelectorAll('[data-transition]').forEach((link) => {
    link.addEventListener('click', (event) => {
      const href = link.getAttribute('href');
      if (!href || href.startsWith('http') || event.metaKey || event.ctrlKey || event.shiftKey) return;
      event.preventDefault();
      if (reduced) {
        window.location.href = href;
        return;
      }
      body.classList.add('is-leaving');
      window.setTimeout(() => {
        window.location.href = href;
      }, 560);
    });
  });

  /* ------------------------------------------------------------
     12. 首屏墨流（WebGL，失败时退回 CSS 渐变）
     ------------------------------------------------------------ */
  function initInk() {
    const canvas = document.getElementById('ink');
    const heroEl = document.querySelector('.hero');
    if (!canvas || !heroEl) return;

    const fallback = () => heroEl.classList.add('no-webgl');

    let gl = null;
    try {
      gl = canvas.getContext('webgl', {
        alpha: false,
        antialias: false,
        depth: false,
        powerPreference: 'low-power',
        preserveDrawingBuffer: false
      });
    } catch (error) {
      gl = null;
    }
    if (!gl) {
      fallback();
      return;
    }

    const vertexSource = `
      attribute vec2 a_pos;
      void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
    `;

    const fragmentSource = `
      precision mediump float;
      uniform vec2 u_res;
      uniform float u_time;

      float hash(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash(i);
        float b = hash(i + vec2(1.0, 0.0));
        float c = hash(i + vec2(0.0, 1.0));
        float d = hash(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        for (int i = 0; i < 4; i++) {
          v += a * noise(p);
          p = p * 2.02 + vec2(17.3, 9.1);
          a *= 0.5;
        }
        return v;
      }

      void main() {
        vec2 uv = gl_FragCoord.xy / u_res.xy;
        vec2 p = (gl_FragCoord.xy * 2.0 - u_res.xy) / min(u_res.x, u_res.y);
        float t = u_time * 0.028;

        vec2 q = p * vec2(1.05, 1.0) + vec2(0.0, 0.08);
        float n1 = fbm(q + vec2(t * 0.8, -t * 0.55));
        float n2 = fbm(q * 1.65 + vec2(-t * 0.45, t * 0.32) + n1 * 0.65);
        float ink = smoothstep(0.18, 0.96, n1 * 0.62 + n2 * 0.58);

        vec3 deep = vec3(0.012, 0.030, 0.024);
        vec3 base = vec3(0.022, 0.058, 0.044);
        vec3 col = mix(deep, base, ink);

        float glow = exp(-length(p - vec2(0.62, 0.18)) * 1.15);
        col += vec3(0.30, 0.80, 0.58) * glow * 0.145;

        float cool = exp(-length(p - vec2(-0.42, 0.92)) * 1.7);
        col += vec3(0.35, 0.66, 0.82) * cool * 0.045;

        float thread = smoothstep(0.012, 0.0, abs(n1 - 0.48));
        col += vec3(0.48, 0.89, 0.70) * thread * 0.022;

        col *= 1.0 - 0.62 * smoothstep(0.55, 1.55, length(p * vec2(0.92, 1.06)));

        float grain = (hash(gl_FragCoord.xy + fract(u_time) * 37.0) - 0.5) * 0.020;
        col += grain;

        gl_FragColor = vec4(max(col, 0.0), 1.0);
      }
    `;

    const compile = (type, source) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        gl.deleteShader(shader);
        return null;
      }
      return shader;
    };

    const vs = compile(gl.VERTEX_SHADER, vertexSource);
    const fs = compile(gl.FRAGMENT_SHADER, fragmentSource);
    if (!vs || !fs) {
      fallback();
      return;
    }

    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      fallback();
      return;
    }
    gl.useProgram(program);

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

    const aPos = gl.getAttribLocation(program, 'a_pos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const uRes = gl.getUniformLocation(program, 'u_res');
    const uTime = gl.getUniformLocation(program, 'u_time');

    let width = 0;
    let height = 0;
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = Math.min(Math.round(canvas.clientWidth * dpr), 1800);
      const h = Math.min(Math.round(canvas.clientHeight * dpr), 1200);
      if (!w || !h || (w === width && h === height)) return;
      width = w;
      height = h;
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
      gl.uniform2f(uRes, w, h);
    };

    let visible = true;
    let rafId = 0;
    let lastDraw = 0;
    const start = performance.now();

    const draw = (now) => {
      rafId = 0;
      if (!visible || document.hidden) return;
      if (now - lastDraw < 33) {
        rafId = requestAnimationFrame(draw);
        return;
      }
      lastDraw = now;
      resize();
      gl.uniform1f(uTime, (now - start) / 1000);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (!reduced) rafId = requestAnimationFrame(draw);
    };

    const requestDraw = () => {
      if (!rafId && visible) rafId = requestAnimationFrame(draw);
    };

    resize();
    gl.uniform1f(uTime, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    if (!reduced) {
      if ('IntersectionObserver' in window) {
        const io = new IntersectionObserver(
          (entries) => {
            entries.forEach((entry) => {
              visible = entry.isIntersecting;
              if (visible) requestDraw();
            });
          },
          { threshold: 0.01 }
        );
        io.observe(heroEl);
      }
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) requestDraw();
      });
      requestDraw();
    }

    window.addEventListener('resize', () => {
      if (!reduced) return;
      resize();
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    });
  }

  initInk();

  /* ------------------------------------------------------------
     13. 首屏出场（滚动驱动）
     ------------------------------------------------------------ */
  const heroSection = document.querySelector('.hero');
  let heroOut = 0;

  function updateHeroExit() {
    if (!heroSection || reduced) return;
    const span = Math.max(heroSection.offsetHeight * 0.72, 1);
    const next = Math.round(clamp(window.scrollY / span, 0, 1) * 1000) / 1000;
    if (next === heroOut) return;
    heroOut = next;
    heroSection.style.setProperty('--hero-out', next.toFixed(3));
  }

  /* ------------------------------------------------------------
     14. 卡片柔光 + 磁吸按钮（仅精细指针）
     ------------------------------------------------------------ */
  if (!reduced && finePointer.matches && !isMobile()) {
    let spotQueued = false;
    let spotTarget = null;
    let spotX = 0;
    let spotY = 0;

    const paintSpot = () => {
      spotQueued = false;
      if (!spotTarget) return;
      spotTarget.style.setProperty('--mx', `${spotX.toFixed(1)}px`);
      spotTarget.style.setProperty('--my', `${spotY.toFixed(1)}px`);
    };

    document.addEventListener(
      'pointermove',
      (event) => {
        const card = event.target.closest('[data-spot]');
        if (card !== spotTarget) spotTarget = card;
        if (!card) return;
        const rect = card.getBoundingClientRect();
        spotX = event.clientX - rect.left;
        spotY = event.clientY - rect.top;
        if (!spotQueued) {
          spotQueued = true;
          requestAnimationFrame(paintSpot);
        }
      },
      { passive: true }
    );

    document.querySelectorAll('.btn').forEach((btn) => {
      btn.addEventListener('pointermove', (event) => {
        const rect = btn.getBoundingClientRect();
        const dx = clamp((event.clientX - (rect.left + rect.width / 2)) * 0.14, -6, 6);
        const dy = clamp((event.clientY - (rect.top + rect.height / 2)) * 0.2, -5, 5);
        btn.style.setProperty('--mag-x', `${dx.toFixed(1)}px`);
        btn.style.setProperty('--mag-y', `${dy.toFixed(1)}px`);
      });
      btn.addEventListener('pointerleave', () => {
        btn.style.setProperty('--mag-x', '0px');
        btn.style.setProperty('--mag-y', '0px');
      });
    });
  }

  /* ------------------------------------------------------------
     15. 复制校验值
     ------------------------------------------------------------ */
  const status = document.querySelector('.sr-status');

  function legacyCopy(text) {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (error) {
      ok = false;
    }
    area.remove();
    return ok;
  }

  document.querySelectorAll('[data-copy]').forEach((button) => {
    const initial = button.textContent;
    let timer = 0;

    button.addEventListener('click', async () => {
      const value = button.getAttribute('data-copy') || '';
      let ok = false;
      if (navigator.clipboard && window.isSecureContext) {
        try {
          await navigator.clipboard.writeText(value);
          ok = true;
        } catch (error) {
          ok = false;
        }
      }
      if (!ok) ok = legacyCopy(value);

      if (status) status.textContent = ok ? '校验值已复制到剪贴板' : '复制失败，请手动选中校验值';
      button.classList.toggle('is-ok', ok);
      button.textContent = ok ? '已复制' : '手动复制';
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        button.classList.remove('is-ok');
        button.textContent = initial;
      }, 1800);
    });
  });

  reduceQuery.addEventListener?.('change', (event) => {
    reduced = event.matches;
    if (reduced && cursor) body.classList.remove('cursor-on');
  });

  window.addEventListener('scroll', updateHeroExit, { passive: true });
  updateHeroExit();

  updateDrift();
  updateRounds();
})();
