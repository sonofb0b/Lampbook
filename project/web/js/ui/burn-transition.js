/* ---- surface transition: burning through the page (live) ----
 *
 * Load once (plain <script> or a module import - it has no exports).
 * Pairs with animation-burn.css, which owns the variables and keeps the
 * entering surface opaque.
 *
 * How it works, per transition:
 *  - A new `.surface-enter` appears (inserted, or given the class). Before
 *    the first paint it is clipped to nothing, so the old page stays put.
 *  - A fire front opens from the point you clicked (or the focused
 *    element, or a default) and grows outward. The new page is clipped to
 *    a polygon that follows the front, so the old page is eaten exactly
 *    where the fire is and nowhere else. The polygon is rebuilt every
 *    frame from a noise field, so each burn is different and the edge is
 *    crisp at any resolution.
 *  - A canvas laid over the surface paints the scorch band, the glowing
 *    rim and heat bloom along the front, and the embers.
 *  - Embers spawn at random points on the front, each with its own life,
 *    drift, flicker and size, and keep rising after the front has passed.
 *  - When the front clears the surface, the clip is removed. Embers finish
 *    on their own, then the canvas is removed.
 *
 * Duration comes from --surface-in-dur, the same value the shell reads.
 * Honors prefers-reduced-motion (no effect: the page just appears).
 */
(() => {
  'use strict';
  if (window.__grimoireBurn) return;

  const SURFACE = '.surface-enter';
  const THEME = 'grimoire';
  const TAU = Math.PI * 2;

  /* ---- tunables ---- */
  const CFG = {
    ease: [0.55, 0.0, 0.6, 0.75], // slow ignition, then a steady, widening spread
    ragged: { big: 22, mid: 1, fray: 4, fine: 2 }, // px of front displacement per scale
    charMin: 2.5, charVar: 9,     // scorch band width (px)
    emberRate: 0.12,              // spawn attempts per px of front per second
    emberCap: 420,                // attempts per second, max
    flecks: 10,                   // glowing crumbs on the scorch band, per frame
    originFallback: [0.5, 0.28],  // fraction of the surface, when no click is known
    pointerMaxAge: 2500,          // ms a click stays "the origin of the next transition"
  };

  /* ---- helpers ---- */
  const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  function makeRng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hash2(x, y, s) {
    let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(s, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  }
  function vnoise(x, y, s) {
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const fx = x - x0, fy = y - y0;
    const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
    const a = hash2(x0, y0, s), b = hash2(x0 + 1, y0, s);
    const c = hash2(x0, y0 + 1, s), d = hash2(x0 + 1, y0 + 1, s);
    return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 2 - 1;
  }
  function bezier(x1, y1, x2, y2) {
    const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
    const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    const sx = (t) => ((ax * t + bx) * t + cx) * t;
    const sy = (t) => ((ay * t + by) * t + cy) * t;
    return (x) => {
      if (x <= 0) return 0;
      if (x >= 1) return 1;
      let lo = 0, hi = 1, t = x;
      for (let i = 0; i < 24; i++) {
        const v = sx(t);
        if (Math.abs(v - x) < 1e-5) break;
        if (v < x) lo = t; else hi = t;
        t = (lo + hi) / 2;
      }
      return sy(t);
    };
  }
  const easeFn = bezier(...CFG.ease);

  function readDuration() {
    const raw = getComputedStyle(document.documentElement).getPropertyValue('--surface-in-dur').trim();
    const n = parseFloat(raw);
    if (!isFinite(n) || n <= 0) return 1100;
    return /ms$/.test(raw) ? n : n * 1000;
  }

  function emberColor(a) {
    let r, g, b;
    if (a < 0.25) { const k = a / 0.25; r = 255; g = 240 - 35 * k; b = 165 - 85 * k; }
    else if (a < 0.7) { const k = (a - 0.25) / 0.45; r = 255 - 40 * k; g = 205 - 65 * k; b = 80 - 50 * k; }
    else { const k = (a - 0.7) / 0.3; r = 215 - 95 * k; g = 140 - 65 * k; b = 30 - 12 * k; }
    return [r | 0, g | 0, b | 0];
  }

  /* Batched halo pass: embers are grouped by colour step and size bucket,
     and one wide stroke is made per group instead of one per ember. */
  const EMBER_STEPS = 12;
  const EMBER_SIZE = [0.9, 1.5, 2.3]; // px, the three size buckets
  const EMBER_HALO_A = []; // halo alpha at the middle of each colour step
  for (let s = 0; s < EMBER_STEPS; s++)
    EMBER_HALO_A.push(Math.pow(1 - (s + 0.5) / EMBER_STEPS, 1.25) * 0.16);

  // clip-path gets a decimated copy of the front: the 15px rim glow covers
  // the seam, and the browser rasterises a far smaller polygon each frame.
  const CLIP_MIN_PX = 5;
  function clipPoly(pts) {
    const min2 = CLIP_MIN_PX * CLIP_MIN_PX;
    let out = 'polygon(' + pts[0].toFixed(1) + 'px ' + pts[1].toFixed(1) + 'px';
    let lx = pts[0], ly = pts[1];
    for (let i = 3; i < pts.length; i += 3) {
      const dx = pts[i] - lx, dy = pts[i + 1] - ly;
      if (dx * dx + dy * dy < min2) continue;
      out += ',' + pts[i].toFixed(1) + 'px ' + pts[i + 1].toFixed(1) + 'px';
      lx = pts[i]; ly = pts[i + 1];
    }
    return out + ')';
  }

  /* ---- where the fire starts ---- */
  let lastPointer = null;
  addEventListener('pointerdown', (e) => {
    lastPointer = { x: e.clientX, y: e.clientY, t: performance.now() };
  }, true);
  addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const el = document.activeElement;
    const r = el && el.getBoundingClientRect && el.getBoundingClientRect();
    if (r && r.width) lastPointer = { x: r.left + r.width / 2, y: r.top + r.height / 2, t: performance.now() };
  }, true);

  /* ---- one transition ---- */
  const running = new WeakSet();

  function burn(el) {
    if (running.has(el)) return;
    if (document.documentElement.dataset.theme !== THEME) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const rect = el.getBoundingClientRect();
    const W = rect.width, H = rect.height;
    if (W < 8 || H < 8) return;
    running.add(el);

    const seed = (window.__burnSeed != null ? window.__burnSeed : Math.random() * 4294967296) >>> 0;
    const rnd = makeRng(seed);
    const S1 = 1 + ((rnd() * 1e4) | 0), S2 = 1 + ((rnd() * 1e4) | 0), S3 = 1 + ((rnd() * 1e4) | 0);
    const S4 = 1 + ((rnd() * 1e4) | 0), S5 = 1 + ((rnd() * 1e4) | 0);

    const t0 = performance.now();
    const dur = readDuration();

    // origin, in the surface's own coordinates
    let ox = W * CFG.originFallback[0], oy = H * CFG.originFallback[1];
    if (lastPointer && t0 - lastPointer.t < CFG.pointerMaxAge) {
      ox = clamp(lastPointer.x - rect.left, 0, W);
      oy = clamp(lastPointer.y - rect.top, 0, H);
    }
    const cornerFar = Math.max(
      Math.hypot(ox, oy), Math.hypot(W - ox, oy), Math.hypot(ox, H - oy), Math.hypot(W - ox, H - oy));
    const Rmax = cornerFar + 90;

    // hidden before the first paint
    el.style.clipPath = `circle(0px at ${ox.toFixed(1)}px ${oy.toFixed(1)}px)`;

    // overlay canvas (fixed, so it is not clipped with the surface)
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cv = document.createElement('canvas');
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    Object.assign(cv.style, {
      position: 'fixed', left: rect.left + 'px', top: rect.top + 'px',
      width: W + 'px', height: H + 'px', pointerEvents: 'none', zIndex: '1000',
    });
    cv.setAttribute('aria-hidden', 'true');
    document.body.appendChild(cv);
    const ctx = cv.getContext('2d');

    /* -- geometry -- */
    const { big, mid, fray, fine } = CFG.ragged;
    const field = (x, y, R) =>
      smooth(R / 160) * (big * vnoise(x / 280, y / 280, S1) + mid * vnoise(x / 80, y / 80, S2)) +
      fray * vnoise(x / 26, y / 26, S2 + 7) +
      fine * vnoise(x / 11, y / 11, S3);
    const span = big + mid + fray + fine;

    // radius of the front along angle th, for a nominal radius R
    function frontR(th, R) {
      const dx = Math.cos(th), dy = Math.sin(th);
      let lo = Math.max(0, R - span), hi = R + span;
      for (let i = 0; i < 7; i++) {
        const m = (lo + hi) / 2;
        if (m + field(ox + dx * m, oy + dy * m, R) - R < 0) lo = m; else hi = m;
      }
      return (lo + hi) / 2;
    }

    // flat [x, y, theta, ...] around the front; fine steps only near the surface
    function build(R) {
      const pts = [];
      const fineStep = 3.2 / Math.max(R, 40);
      const coarseStep = Math.min(TAU / 48, fineStep * 14);
      const m = span + 110;
      let th = 0;
      while (th < TAU) {
        const c = Math.cos(th), s = Math.sin(th);
        const px = ox + c * R, py = oy + s * R;
        const near = px > -m && px < W + m && py > -m && py < H + m;
        const r = near ? frontR(th, R) : R;
        pts.push(ox + c * r, oy + s * r, th);
        th += near ? fineStep : coarseStep;
      }
      return pts;
    }

    const inside = (x, y, pad) => x > -pad && x < W + pad && y > -pad && y < H + pad;

    function drawFront(pts, R, now) {
      const n = pts.length / 3;
      const front = new Path2D();
      const charP = new Path2D();
      const wk = smooth(R / 60);
      for (let i = 0; i < n; i++) {
        const x = pts[i * 3], y = pts[i * 3 + 1], th = pts[i * 3 + 2];
        if (i === 0) front.moveTo(x, y); else front.lineTo(x, y);
        const w = wk * (CFG.charMin + CFG.charVar * (0.5 + 0.5 * vnoise(x / 30, y / 30, S4)));
        const cx = x + Math.cos(th) * w, cy = y + Math.sin(th) * w;
        if (i === 0) charP.moveTo(cx, cy); else charP.lineTo(cx, cy);
      }
      front.closePath();
      charP.closePath();

      ctx.lineJoin = 'round';
      ctx.lineCap = 'butt';

      // heat bloom: a faint warm haze either side of the front. A few wide
      // additive strokes instead of many - the glow must not own the frame.
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = 'rgba(255,176,40,0.022)'; ctx.lineWidth = 64; ctx.stroke(front);
      ctx.strokeStyle = 'rgba(255,176,40,0.028)'; ctx.lineWidth = 44; ctx.stroke(front);
      ctx.strokeStyle = 'rgba(255,176,40,0.036)'; ctx.lineWidth = 28; ctx.stroke(front);
      ctx.strokeStyle = 'rgba(255,176,40,0.045)'; ctx.lineWidth = 16; ctx.stroke(front);

      // scorch band, only outside the hole (the old page is what gets burnt)
      ctx.globalCompositeOperation = 'source-over';
      ctx.save();
      const outside = new Path2D();
      outside.rect(-300, -300, W + 600, H + 600);
      outside.addPath(front);
      ctx.clip(outside, 'evenodd');
      ctx.fillStyle = 'rgba(9,6,3,0.96)';
      ctx.fill(charP);
      ctx.strokeStyle = 'rgba(9,6,3,0.35)'; ctx.lineWidth = 14; ctx.stroke(charP);
      ctx.restore();

      // glowing crumbs in the scorch band
      ctx.globalCompositeOperation = 'lighter';
      for (let k = 0; k < CFG.flecks; k++) {
        const i = (rnd() * n) | 0;
        const x = pts[i * 3], y = pts[i * 3 + 1], th = pts[i * 3 + 2];
        if (!inside(x, y, 2)) continue;
        const d = rnd() * rnd() * (CFG.charMin + CFG.charVar) * wk;
        const fx = x + Math.cos(th) * d, fy = y + Math.sin(th) * d;
        ctx.fillStyle = `rgba(255,${(170 + rnd() * 50) | 0},${(40 + rnd() * 50) | 0},${(0.25 + rnd() * 0.6).toFixed(2)})`;
        ctx.fillRect(fx, fy, 1, 1);
      }

      // the rim: hot spots wander along it
      const STEP = 10;
      for (let i = 0; i < n; i += STEP) {
        const x0 = pts[i * 3], y0 = pts[i * 3 + 1];
        if (!inside(x0, y0, 30)) continue;
        const I = clamp(0.62 + 0.4 * vnoise(x0 / 40, y0 / 40 + now * 0.008, S5), 0.15, 1);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        const end = Math.min(i + STEP, n);
        for (let j = i + 1; j <= end; j++) {
          const jj = j % n;
          ctx.lineTo(pts[jj * 3], pts[jj * 3 + 1]);
        }
        ctx.strokeStyle = `rgba(255,140,25,${(0.10 * I).toFixed(3)})`;  ctx.lineWidth = 15;  ctx.stroke();
        ctx.strokeStyle = `rgba(255,185,55,${(0.28 * I).toFixed(3)})`;  ctx.lineWidth = 7;   ctx.stroke();
        ctx.strokeStyle = `rgba(255,215,110,${(0.85 * I).toFixed(3)})`; ctx.lineWidth = 3.2; ctx.stroke();
        ctx.strokeStyle = `rgba(255,245,205,${(0.95 * I).toFixed(3)})`; ctx.lineWidth = 1.3; ctx.stroke();
      }
    }

    /* -- embers -- */
    const embers = [];
    function spawn(R, dt, speed) {
      let attempts = Math.min(TAU * R, 1600) * CFG.emberRate * dt * (0.4 + speed);
      attempts = Math.floor(attempts) + (rnd() < attempts % 1 ? 1 : 0);
      for (let k = 0; k < attempts; k++) {
        const th = rnd() * TAU;
        const r = frontR(th, R) + (rnd() - 0.6) * 5;
        const c = Math.cos(th), s = Math.sin(th);
        const x = ox + c * r, y = oy + s * r;
        if (!inside(x, y, 0)) continue;
        const pop = rnd() < 0.04 ? 3 + ((rnd() * 3) | 0) : 1; // occasional spark pop
        for (let q = 0; q < pop; q++) {
          const out = rnd() < 0.3 ? 90 + rnd() * 230 : 5 + rnd() * 50; // some are thrown ahead of the front
          embers.push({
            x: x + (rnd() - 0.5) * 4, y: y + (rnd() - 0.5) * 4, px: x, py: y,
            vx: c * out + (rnd() - 0.5) * 50,
            vy: s * out - (20 + rnd() * 90),
            age: 0,
            life: 0.14 + 0.85 * Math.pow(rnd(), 2.8),
            size: 0.7 + rnd() * 0.9 + (rnd() < 0.03 ? 1.2 : 0),
            ph: rnd() * TAU,
          });
        }
      }
    }
    const haloSegs = Array.from({ length: EMBER_STEPS * 3 }, () => []);
    function drawEmbers(dt) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round';
      for (let b = 0; b < haloSegs.length; b++) haloSegs[b].length = 0;
      for (let i = embers.length - 1; i >= 0; i--) {
        const e = embers[i];
        e.age += dt;
        const a = e.age / e.life;
        if (a >= 1 || !inside(e.x, e.y, 12)) { embers.splice(i, 1); continue; }
        e.vx += Math.sin(e.age * 9 + e.ph) * 50 * dt;
        e.vy -= 70 * dt * (0.5 + 0.5 * Math.sin(e.ph));
        e.vx *= 1 - 1.4 * dt;
        e.vy *= 1 - 1.1 * dt;
        e.px = e.x; e.py = e.y;
        e.x += e.vx * dt; e.y += e.vy * dt;
        const [r, g, b] = emberColor(a);
        const al = Math.pow(1 - a, 1.25) * (0.75 + 0.25 * Math.sin(e.age * 38 + e.ph));
        // core: one small stroke per ember, so each keeps its own flicker
        ctx.beginPath();
        ctx.moveTo(e.px, e.py);
        ctx.lineTo(e.x + 0.01, e.y + 0.01);
        ctx.strokeStyle = `rgba(${r},${g},${b},${al.toFixed(3)})`;
        ctx.lineWidth = e.size; ctx.stroke();
        // halo: remember the segment; stroked once per (colour, size) bucket
        const step = Math.min(EMBER_STEPS - 1, (a * EMBER_STEPS) | 0);
        const bkt = e.size < 1.1 ? 0 : e.size < 1.7 ? 1 : 2;
        haloSegs[step * 3 + bkt].push(e.px, e.py, e.x + 0.01, e.y + 0.01);
      }
      for (let s = 0; s < EMBER_STEPS; s++) {
        const [r, g, b] = emberColor(s / (EMBER_STEPS - 1));
        const al = EMBER_HALO_A[s];
        if (al < 0.004) continue;
        for (let bkt = 0; bkt < 3; bkt++) {
          const seg = haloSegs[s * 3 + bkt];
          if (!seg.length) continue;
          ctx.beginPath();
          for (let k = 0; k < seg.length; k += 4) {
            ctx.moveTo(seg[k], seg[k + 1]);
            ctx.lineTo(seg[k + 2], seg[k + 3]);
          }
          ctx.strokeStyle = `rgba(${r},${g},${b},${al.toFixed(3)})`;
          ctx.lineWidth = EMBER_SIZE[bkt] * 3.2;
          ctx.stroke();
        }
      }
    }

    /* -- loop -- */
    let last = t0, prevR = 0, clipCleared = false, raf = 0;
    function cleanup() {
      cancelAnimationFrame(raf);
      el.style.removeProperty('clip-path');
      cv.remove();
      running.delete(el);
    }
    function tick() {
      const now = performance.now();
      if (!el.isConnected) { cleanup(); return; }
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      const t = Math.max(0, (now - t0) / dur);

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      if (t < 1) {
        const R = Rmax * easeFn(t);
        if (R < 0.6) {
          el.style.clipPath = `circle(0px at ${ox.toFixed(1)}px ${oy.toFixed(1)}px)`;
        } else {
          const pts = build(R);
          el.style.clipPath = clipPoly(pts);
          drawFront(pts, R, now);
          const speed = clamp(((R - prevR) / dt) / (Rmax / (dur / 1000)), 0, 2.2);
          spawn(R, dt, speed);
        }
        prevR = R;
      } else if (!clipCleared) {
        el.style.removeProperty('clip-path'); // the front already covers the whole surface
        clipCleared = true;
      }

      drawEmbers(dt);

      if (t >= 1 && embers.length === 0) { cleanup(); return; }
      raf = requestAnimationFrame(tick);
    }
    raf = requestAnimationFrame(tick);
  }

  /* ---- wiring: catch a surface the moment it appears, before first paint ---- */
  const scan = (node) => {
    if (node.nodeType !== 1) return;
    if (node.matches(SURFACE)) burn(node);
    else node.querySelectorAll && node.querySelectorAll(SURFACE).forEach(burn);
  };
  new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === 'childList') m.addedNodes.forEach(scan);
      else if (m.type === 'attributes' && m.target.matches(SURFACE) &&
               !(m.oldValue || '').split(/\s+/).includes('surface-enter')) burn(m.target);
    }
  }).observe(document.documentElement, {
    childList: true, subtree: true, attributes: true,
    attributeFilter: ['class'], attributeOldValue: true,
  });

  window.__grimoireBurn = { burn }; // manual trigger: __grimoireBurn.burn(element)
})();
