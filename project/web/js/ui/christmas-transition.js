/* ---- Christmas theme FX: Winter Gust surface transition + ambient snow ----
 *
 * Self-contained side-effect module (imported once in main.js, no exports).
 * Pairs with css/theme-christmas.css.
 *
 * 1. Surface transition ("Winter Gust & Frost-Crystal Sweep"):
 *    - Watches `.surface-enter` when `data-theme="christmas"`.
 *    - Before first paint, clips the entering surface to nothing and gives
 *      it an opaque night-pine backing for the duration of the sweep so the
 *      outgoing page never ghosts through (backing is cleared once done so
 *      user background images remain visible).
 *    - A diagonal winter wind-front with organic multi-octave snowdrift
 *      billows sweeps across the viewport, revealing the new surface behind
 *      it via clip-path.
 *    - An overlay canvas paints the translucent frost-ice mist ribbon along
 *      the moving front and spawns tumbling snowflakes, 6-pointed ice
 *      crystals, and warm golden starlight sparks that ride the gust and
 *      gently drift down after the reveal finishes.
 *
 * 2. Organic ambient snowfall:
 *    - Single lightweight fixed canvas active ONLY while the Christmas
 *      theme is selected and the tab is visible. Three depth layers of
 *      soft, non-repeating snow + rare warm candle-gold motes.
 *    - Completely torn down when another theme is selected or under
 *      `prefers-reduced-motion: reduce`.
 */
(() => {
  'use strict';
  if (window.__christmasFx) return;
  window.__christmasFx = true;

  const THEME = 'christmas';
  const TAU = Math.PI * 2;
  const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const isChristmas = () => document.documentElement.dataset.theme === THEME;

  /* ---- math & noise helpers ---- */
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const smoothstep = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

  function hash1(n, s) {
    let h = Math.imul(n, 374761393) ^ Math.imul(s, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  }

  function noise1(x, s) {
    const i = Math.floor(x);
    const f = x - i;
    const u = f * f * (3 - 2 * f);
    return (hash1(i, s) + (hash1(i + 1, s) - hash1(i, s)) * u) * 2 - 1;
  }

  function easeOutCubic(t) {
    const k = 1 - clamp(t, 0, 1);
    return 1 - k * k * k;
  }

  function readDuration() {
    const raw = getComputedStyle(document.documentElement)
      .getPropertyValue('--surface-in-dur').trim();
    const n = parseFloat(raw);
    if (!isFinite(n) || n <= 0) return 780;
    return /ms$/.test(raw) ? n : n * 1000;
  }

  /* ---- pointer origin tracking (chooses gust direction) ---- */
  let lastPointer = null;
  addEventListener('pointerdown', (e) => {
    lastPointer = { x: e.clientX, y: e.clientY, t: performance.now() };
  }, true);
  addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const el = document.activeElement;
    const r = el && el.getBoundingClientRect && el.getBoundingClientRect();
    if (r && r.width) {
      lastPointer = { x: r.left + r.width / 2, y: r.top + r.height / 2, t: performance.now() };
    }
  }, true);

  /* ---- draw a crisp 6-pointed frost crystal ---- */
  function drawCrystal(ctx, x, y, r, rot, alpha, color) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.strokeStyle = color;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = Math.max(0.75, r * 0.16);
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < 3; i++) {
      const a = (i * Math.PI) / 3;
      const ca = Math.cos(a), sa = Math.sin(a);
      ctx.moveTo(-ca * r, -sa * r);
      ctx.lineTo(ca * r, sa * r);
      // tiny chevron barbs on larger crystals
      if (r >= 4.5) {
        const b = r * 0.56;
        const arm = r * 0.28;
        const a1 = a + 0.55, a2 = a - 0.55;
        ctx.moveTo(ca * b, sa * b);
        ctx.lineTo(ca * b + Math.cos(a1) * arm, sa * b + Math.sin(a1) * arm);
        ctx.moveTo(ca * b, sa * b);
        ctx.lineTo(ca * b + Math.cos(a2) * arm, sa * b + Math.sin(a2) * arm);
        ctx.moveTo(-ca * b, -sa * b);
        ctx.lineTo(-ca * b - Math.cos(a1) * arm, -sa * b - Math.sin(a1) * arm);
        ctx.moveTo(-ca * b, -sa * b);
        ctx.lineTo(-ca * b - Math.cos(a2) * arm, -sa * b - Math.sin(a2) * arm);
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  /* =====================================================================
   * 1. WINTER GUST & FROST-CRYSTAL SURFACE TRANSITION
   * ===================================================================== */
  const running = new WeakSet();

  function runGust(el) {
    if (running.has(el)) return;
    if (!isChristmas() || reducedMotion()) return;

    const rect = el.getBoundingClientRect();
    const W = rect.width;
    const H = rect.height;
    if (W < 8 || H < 8) return;
    running.add(el);

    const t0 = performance.now();
    const dur = readDuration();
    const seed = (Math.random() * 1e6) | 0;

    // Sweep left-to-right by default, or right-to-left if the click came
    // from the right half of the surface.
    let dir = 1; // +1 = left->right, -1 = right->left
    if (lastPointer && t0 - lastPointer.t < 2500) {
      const rx = (lastPointer.x - rect.left) / W;
      if (rx > 0.62) dir = -1;
    }

    // Diagonal tilt: wind blows gently downward along the sweep.
    const tilt = H * 0.22;
    const margin = 95;
    const startX = dir === 1 ? -margin - tilt : W + margin + tilt;
    const endX = dir === 1 ? W + margin + tilt : -margin - tilt;

    // Opaque backing only while sweeping so the old page never ghosts
    // through; cleared as soon as the sweep completes.
    const bgToken = getComputedStyle(document.documentElement)
      .getPropertyValue('--bg').trim() || '#091410';
    el.style.backgroundColor = bgToken;
    el.style.clipPath = 'polygon(0px 0px, 0px 0px, 0px 0px)';

    // Fixed overlay canvas matching the surface bounds
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cv = document.createElement('canvas');
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    Object.assign(cv.style, {
      position: 'fixed',
      left: rect.left + 'px',
      top: rect.top + 'px',
      width: W + 'px',
      height: H + 'px',
      pointerEvents: 'none',
      zIndex: '1000',
    });
    cv.setAttribute('aria-hidden', 'true');
    document.body.appendChild(cv);
    const ctx = cv.getContext('2d');

    const SEGMENTS = 28;
    const particles = [];
    let clipCleared = false;
    let bgCleared = false;
    let lastNow = t0;

    // Compute organic billowing X coordinate of the wind front at row frac [0..1]
    function frontX(frac, baseX, progress) {
      const y = frac * H;
      const diag = (frac - 0.5) * tilt * dir;
      const wave =
        Math.sin(frac * Math.PI * 2.2 + progress * 4.5 + seed) * 24 +
        noise1(y / 110 + progress * 2.1, seed + 11) * 34 +
        noise1(y / 38 - progress * 3.4, seed + 37) * 14;
      // Taper wave slightly at very start/end so corners clear cleanly
      const amp = smoothstep(Math.min(progress * 5, (1 - progress) * 5, 1));
      return baseX - diag + wave * (0.45 + 0.55 * amp);
    }

    function spawnParticles(pts, dt, speedPx) {
      // Spawn rate scales with height and frame delta
      const count = Math.min(22, Math.floor((H / 42) * (dt * 60)));
      for (let i = 0; i < count; i++) {
        const idx = (Math.random() * pts.length) | 0;
        const p = pts[idx];
        const kindRoll = Math.random();
        // 0: soft snow puff, 1: 6-pointed frost crystal, 2: warm gold starlight mote
        const kind = kindRoll < 0.66 ? 0 : kindRoll < 0.88 ? 1 : 2;
        const spread = (Math.random() - 0.45) * 48;
        const life = kind === 1 ? 0.55 + Math.random() * 0.45 : 0.42 + Math.random() * 0.48;
        particles.push({
          kind,
          x: p.x + spread * dir,
          y: p.y + (Math.random() - 0.5) * 24,
          vx: dir * (speedPx * (0.14 + Math.random() * 0.24) + 35 + Math.random() * 65),
          vy: 18 + Math.random() * 58 + (Math.random() - 0.35) * 30,
          r: kind === 1 ? 3.2 + Math.random() * 4.4 : kind === 2 ? 1.3 + Math.random() * 2.1 : 1.6 + Math.random() * 3.4,
          rot: Math.random() * TAU,
          vrot: (Math.random() - 0.5) * 4.2,
          age: 0,
          life,
          alpha: kind === 2 ? 0.85 : 0.65 + Math.random() * 0.3,
        });
      }
    }

    function cleanup() {
      el.style.clipPath = '';
      el.style.backgroundColor = '';
      cv.remove();
      running.delete(el);
    }

    function frame(now) {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
      lastNow = now;
      const elapsed = now - t0;
      const rawP = elapsed / dur;
      const p = easeOutCubic(rawP);

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      if (rawP < 1) {
        const baseX = startX + (endX - startX) * p;
        const pts = [];
        for (let i = 0; i <= SEGMENTS; i++) {
          const frac = i / SEGMENTS;
          pts.push({ x: frontX(frac, baseX, p), y: frac * H });
        }

        // Update clip-path to reveal everything behind the wind front
        let poly = 'polygon(';
        if (dir === 1) {
          poly += '0px 0px, ';
          for (let i = 0; i < pts.length; i++) {
            poly += `${clamp(pts[i].x, -2, W + 2).toFixed(1)}px ${pts[i].y.toFixed(1)}px, `;
          }
          poly += `0px ${H.toFixed(1)}px)`;
        } else {
          poly += `${W.toFixed(1)}px 0px, `;
          for (let i = 0; i < pts.length; i++) {
            poly += `${clamp(pts[i].x, -2, W + 2).toFixed(1)}px ${pts[i].y.toFixed(1)}px, `;
          }
          poly += `${W.toFixed(1)}px ${H.toFixed(1)}px)`;
        }
        el.style.clipPath = poly;

        // Paint layered frost-ice & wind-mist sheen along the moving front
        const edgeFade = smoothstep(Math.min(rawP * 8, (1 - rawP) * 5, 1));
        if (edgeFade > 0.01) {
          ctx.save();
          ctx.lineJoin = 'round';
          ctx.lineCap = 'round';

          const strokeFront = () => {
            ctx.beginPath();
            ctx.moveTo(pts[0].x, pts[0].y);
            for (let i = 1; i < pts.length; i++) {
              const prev = pts[i - 1];
              const curr = pts[i];
              ctx.quadraticCurveTo(prev.x, prev.y, (prev.x + curr.x) * 0.5, (prev.y + curr.y) * 0.5);
            }
            ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
            ctx.stroke();
          };

          // Wide cool-frost mist aura
          ctx.strokeStyle = `rgba(186, 224, 255, ${(0.18 * edgeFade).toFixed(3)})`;
          ctx.lineWidth = 68;
          strokeFront();

          // Mid snow-squall veil
          ctx.strokeStyle = `rgba(232, 245, 255, ${(0.34 * edgeFade).toFixed(3)})`;
          ctx.lineWidth = 26;
          strokeFront();

          // Crisp frosty core edge
          ctx.strokeStyle = `rgba(255, 255, 255, ${(0.72 * edgeFade).toFixed(3)})`;
          ctx.lineWidth = 5;
          strokeFront();

          // Delicate warm hearth-gold shimmer trailing just behind the frost
          ctx.translate(-dir * 10, 0);
          ctx.strokeStyle = `rgba(240, 202, 114, ${(0.22 * edgeFade).toFixed(3)})`;
          ctx.lineWidth = 10;
          strokeFront();
          ctx.restore();
        }

        const speedPx = Math.abs(endX - startX) / (dur / 1000);
        if (rawP < 0.92) spawnParticles(pts, dt, speedPx);
      } else if (!clipCleared) {
        clipCleared = true;
        el.style.clipPath = '';
      }

      // Keep the opaque backing past main.js's outgoing-surface dismiss timer
      // (dur + 60ms) so the previous surface can never flicker through before
      // it is hidden.
      if (clipCleared && !bgCleared && elapsed >= dur + 120) {
        bgCleared = true;
        el.style.backgroundColor = '';
      }

      // Advance & draw swirling snow, crystals, and gold starlight motes
      for (let i = particles.length - 1; i >= 0; i--) {
        const pt = particles[i];
        pt.age += dt;
        if (pt.age >= pt.life) {
          particles.splice(i, 1);
          continue;
        }
        const t = pt.age / pt.life;
        // Air drag slows the horizontal gust so flakes settle softly
        const drag = Math.pow(0.18, dt);
        pt.vx *= drag;
        pt.x += pt.vx * dt + Math.sin(pt.age * 7 + pt.rot) * 14 * dt;
        pt.y += pt.vy * dt;
        pt.rot += pt.vrot * dt;

        const fade = smoothstep(Math.min(t * 7, 1)) * (1 - t * t);
        const a = pt.alpha * fade;
        if (a <= 0.01) continue;

        if (pt.kind === 1) {
          drawCrystal(ctx, pt.x, pt.y, pt.r, pt.rot, a, '#EBF6FF');
        } else if (pt.kind === 2) {
          // Warm candle-gold glint
          ctx.save();
          ctx.globalAlpha = a;
          ctx.fillStyle = '#F7D786';
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, pt.r, 0, TAU);
          ctx.fill();
          ctx.globalAlpha = a * 0.35;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, pt.r * 2.4, 0, TAU);
          ctx.fill();
          ctx.restore();
        } else {
          // Soft snow flake
          ctx.save();
          ctx.globalAlpha = a;
          ctx.fillStyle = '#F5FAFF';
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, pt.r, 0, TAU);
          ctx.fill();
          ctx.restore();
        }
      }

      if (!clipCleared || !bgCleared || particles.length > 0) {
        requestAnimationFrame(frame);
      } else {
        cleanup();
      }
    }

    requestAnimationFrame(frame);
  }

  // Watch for `.surface-enter` added to any surface element
  const surfaceObserver = new MutationObserver((mutations) => {
    if (!isChristmas()) return;
    for (const m of mutations) {
      if (m.type === 'attributes' && m.attributeName === 'class') {
        const el = m.target;
        if (
          el.classList.contains('surface-enter') &&
          !(m.oldValue || '').split(/\s+/).includes('surface-enter')
        ) {
          runGust(el);
        }
      }
    }
  });

  function startSurfaceObserver() {
    const pane = document.getElementById('mainPane') || document.body;
    surfaceObserver.observe(pane, {
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
      attributeOldValue: true,
    });
  }

  /* =====================================================================
   * 2. ORGANIC AMBIENT SNOWFALL (replaces tiled CSS dot grid)
   * ===================================================================== */
  let snowCanvas = null;
  let snowCtx = null;
  let snowRaf = 0;
  let snowFlakes = [];
  let snowLast = 0;
  let snowW = 0;
  let snowH = 0;

  function seedFlakes() {
    const count = Math.min(56, Math.max(32, Math.floor((snowW * snowH) / 34000)));
    snowFlakes = [];
    for (let i = 0; i < count; i++) {
      // 3 depth strata: far (0), mid (1), near bokeh / gold mote (2)
      const layer = i < count * 0.5 ? 0 : i < count * 0.86 ? 1 : 2;
      const isGold = layer === 2 && Math.random() < 0.22;
      snowFlakes.push({
        layer,
        isGold,
        x: Math.random() * snowW,
        y: Math.random() * snowH,
        r: layer === 0 ? 0.9 + Math.random() * 0.9 : layer === 1 ? 1.5 + Math.random() * 1.4 : 2.3 + Math.random() * 2.1,
        vy: layer === 0 ? 11 + Math.random() * 10 : layer === 1 ? 20 + Math.random() * 18 : 30 + Math.random() * 22,
        phase: Math.random() * TAU,
        swayAmp: layer === 0 ? 6 + Math.random() * 8 : layer === 1 ? 12 + Math.random() * 14 : 18 + Math.random() * 18,
        swayFreq: 0.35 + Math.random() * 0.45,
        alpha: isGold
          ? 0.16 + Math.random() * 0.16
          : layer === 0
            ? 0.14 + Math.random() * 0.16
            : layer === 1
              ? 0.22 + Math.random() * 0.22
              : 0.16 + Math.random() * 0.18,
      });
    }
  }

  function resizeSnow() {
    if (!snowCanvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    snowW = window.innerWidth;
    snowH = window.innerHeight;
    snowCanvas.width = Math.floor(snowW * dpr);
    snowCanvas.height = Math.floor(snowH * dpr);
    snowCanvas.style.width = snowW + 'px';
    snowCanvas.style.height = snowH + 'px';
    if (snowCtx) snowCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function tickSnow(now) {
    if (!snowCanvas || !isChristmas() || reducedMotion() || document.hidden) {
      snowRaf = 0;
      return;
    }
    const dt = Math.min(0.05, Math.max(0.001, (now - snowLast) / 1000));
    snowLast = now;

    snowCtx.clearRect(0, 0, snowW, snowH);
    const wind = Math.sin(now * 0.00022) * 8;

    for (let i = 0; i < snowFlakes.length; i++) {
      const f = snowFlakes[i];
      f.phase += f.swayFreq * dt;
      f.y += f.vy * dt;
      f.x += (Math.sin(f.phase) * f.swayAmp + wind) * dt;

      if (f.y > snowH + 10) {
        f.y = -10;
        f.x = Math.random() * snowW;
      }
      if (f.x < -16) f.x = snowW + 16;
      else if (f.x > snowW + 16) f.x = -16;

      if (f.isGold) {
        snowCtx.fillStyle = `rgba(244, 212, 130, ${f.alpha.toFixed(3)})`;
      } else if (f.layer === 2) {
        // Soft bokeh halo for nearest flakes
        snowCtx.fillStyle = `rgba(235, 246, 255, ${(f.alpha * 0.35).toFixed(3)})`;
        snowCtx.beginPath();
        snowCtx.arc(f.x, f.y, f.r * 2.0, 0, TAU);
        snowCtx.fill();
        snowCtx.fillStyle = `rgba(244, 250, 255, ${f.alpha.toFixed(3)})`;
      } else {
        snowCtx.fillStyle = `rgba(236, 246, 255, ${f.alpha.toFixed(3)})`;
      }

      snowCtx.beginPath();
      snowCtx.arc(f.x, f.y, f.r, 0, TAU);
      snowCtx.fill();
    }

    snowRaf = requestAnimationFrame(tickSnow);
  }

  function mountSnow() {
    if (snowCanvas || reducedMotion()) return;
    snowCanvas = document.createElement('canvas');
    snowCanvas.id = 'christmasSnow';
    snowCanvas.setAttribute('aria-hidden', 'true');
    Object.assign(snowCanvas.style, {
      position: 'fixed',
      inset: '0',
      pointerEvents: 'none',
      zIndex: '900',
    });
    document.body.appendChild(snowCanvas);
    snowCtx = snowCanvas.getContext('2d');
    resizeSnow();
    seedFlakes();
    snowLast = performance.now();
    if (!document.hidden) snowRaf = requestAnimationFrame(tickSnow);
  }

  function unmountSnow() {
    if (snowRaf) {
      cancelAnimationFrame(snowRaf);
      snowRaf = 0;
    }
    if (snowCanvas) {
      snowCanvas.remove();
      snowCanvas = null;
      snowCtx = null;
    }
    snowFlakes = [];
  }

  function syncSnow() {
    if (isChristmas() && !reducedMotion()) mountSnow();
    else unmountSnow();
  }

  window.addEventListener('resize', () => {
    if (snowCanvas) {
      resizeSnow();
      seedFlakes();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!snowCanvas) return;
    if (document.hidden) {
      if (snowRaf) { cancelAnimationFrame(snowRaf); snowRaf = 0; }
    } else if (isChristmas() && !reducedMotion() && !snowRaf) {
      snowLast = performance.now();
      snowRaf = requestAnimationFrame(tickSnow);
    }
  });

  // Watch `data-theme` on <html> so switching themes starts/stops snow immediately
  const themeObserver = new MutationObserver(syncSnow);
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      startSurfaceObserver();
      syncSnow();
    });
  } else {
    startSurfaceObserver();
    syncSnow();
  }
})();
