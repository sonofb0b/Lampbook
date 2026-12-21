// Lightweight atmospheric weather overlay rendered on a single fixed
// <canvas id="weatherLayer"> (pointer-events: none). Supports:
//   none | rain | snow | fog | embers | storm
// Zero CPU when kind === 'none', when the tab is hidden, or when the user
// prefers reduced motion.

let canvas = null;
let ctx = null;
let currentKind = 'none';
let rafId = 0;
let particles = [];
let lastTime = 0;
let flashAlpha = 0;
let nextFlash = 0;

function reducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

function ensureCanvas() {
  if (canvas) return canvas;
  canvas = document.getElementById('weatherLayer');
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.id = 'weatherLayer';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.appendChild(canvas);
  }
  ctx = canvas.getContext('2d');
  resize();
  window.addEventListener('resize', resize);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopLoop();
    else if (currentKind !== 'none') startLoop();
  });
  return canvas;
}

function resize() {
  if (!canvas) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.floor(window.innerWidth * dpr);
  canvas.height = Math.floor(window.innerHeight * dpr);
  canvas.style.width = window.innerWidth + 'px';
  canvas.style.height = window.innerHeight + 'px';
  if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function seedParticles(kind) {
  const w = window.innerWidth;
  const h = window.innerHeight;
  particles = [];
  if (kind === 'rain' || kind === 'storm') {
    const count = kind === 'storm' ? 95 : 65;
    for (let i = 0; i < count; i++) {
      particles.push({
        x: Math.random() * w,
        y: Math.random() * h,
        len: 12 + Math.random() * 14,
        vx: kind === 'storm' ? -140 - Math.random() * 80 : -45 - Math.random() * 35,
        vy: kind === 'storm' ? 620 + Math.random() * 240 : 440 + Math.random() * 180,
        a: 0.14 + Math.random() * 0.18,
      });
    }
    nextFlash = performance.now() + 4000 + Math.random() * 7000;
    flashAlpha = 0;
  } else if (kind === 'snow') {
    for (let i = 0; i < 65; i++) {
      particles.push({
        x: Math.random() * w,
        y: Math.random() * h,
        r: 1.3 + Math.random() * 2.4,
        vy: 26 + Math.random() * 38,
        drift: Math.random() * Math.PI * 2,
        amp: 12 + Math.random() * 22,
        a: 0.25 + Math.random() * 0.35,
      });
    }
  } else if (kind === 'fog') {
    for (let i = 0; i < 14; i++) {
      particles.push({
        x: Math.random() * w,
        y: Math.random() * h,
        r: 140 + Math.random() * 180,
        vx: 8 + Math.random() * 14,
        a: 0.035 + Math.random() * 0.04,
      });
    }
  } else if (kind === 'embers') {
    for (let i = 0; i < 45; i++) {
      particles.push({
        x: Math.random() * w,
        y: Math.random() * h,
        r: 1.2 + Math.random() * 2.1,
        vy: -(24 + Math.random() * 42),
        drift: Math.random() * Math.PI * 2,
        a: 0.35 + Math.random() * 0.45,
        hue: 16 + Math.random() * 26,
      });
    }
  }
}

function tick(now) {
  if (currentKind === 'none' || !ctx) {
    rafId = 0;
    return;
  }
  const dt = Math.min((now - (lastTime || now)) / 1000, 0.05);
  lastTime = now;
  const w = window.innerWidth;
  const h = window.innerHeight;
  ctx.clearRect(0, 0, w, h);

  if (currentKind === 'rain' || currentKind === 'storm') {
    ctx.lineWidth = 1.1;
    for (const p of particles) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.y > h + 20) { p.y = -20; p.x = Math.random() * (w + 140); }
      if (p.x < -40) { p.x = w + 20; }
      ctx.strokeStyle = `rgba(195, 215, 235, ${p.a})`;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x + p.vx * 0.025, p.y + p.len);
      ctx.stroke();
    }
    if (currentKind === 'storm') {
      if (now >= nextFlash) {
        flashAlpha = 0.22;
        nextFlash = now + 6000 + Math.random() * 11000;
      }
      if (flashAlpha > 0.004) {
        ctx.fillStyle = `rgba(225, 235, 255, ${flashAlpha})`;
        ctx.fillRect(0, 0, w, h);
        flashAlpha *= Math.pow(0.06, dt);
      }
    }
  } else if (currentKind === 'snow') {
    for (const p of particles) {
      p.drift += dt * 1.1;
      p.y += p.vy * dt;
      p.x += Math.sin(p.drift) * p.amp * dt;
      if (p.y > h + 10) { p.y = -10; p.x = Math.random() * w; }
      if (p.x < -10) p.x = w + 10;
      if (p.x > w + 10) p.x = -10;
      ctx.fillStyle = `rgba(235, 242, 250, ${p.a})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (currentKind === 'fog') {
    for (const p of particles) {
      p.x += p.vx * dt;
      if (p.x - p.r > w) p.x = -p.r;
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r);
      g.addColorStop(0, `rgba(210, 220, 228, ${p.a})`);
      g.addColorStop(1, 'rgba(210, 220, 228, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (currentKind === 'embers') {
    for (const p of particles) {
      p.drift += dt * 1.8;
      p.y += p.vy * dt;
      p.x += Math.sin(p.drift) * 22 * dt;
      if (p.y < -10) { p.y = h + 10; p.x = Math.random() * w; }
      ctx.fillStyle = `hsla(${p.hue}, 95%, 62%, ${p.a})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  rafId = requestAnimationFrame(tick);
}

function startLoop() {
  if (rafId || currentKind === 'none' || document.hidden || reducedMotion()) return;
  lastTime = 0;
  rafId = requestAnimationFrame(tick);
}

function stopLoop() {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
}

export function applyWeather(kind) {
  const next = kind || 'none';
  if (next === currentKind) return;
  currentKind = next;
  if (next === 'none' || reducedMotion()) {
    stopLoop();
    if (canvas) {
      if (ctx) ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      canvas.hidden = true;
    }
    return;
  }
  ensureCanvas();
  canvas.hidden = false;
  seedParticles(next);
  startLoop();
}

export function getActiveWeather() {
  return currentKind;
}
