// The field-notes region map - the demonstration theme extra.
// A deterministic, hand-sketched map of the current setting, drawn as
// SVG from a seed hash of the setting's description: the same setting
// always charts the same region. Fully self-contained - no image
// generation, no network, no assets - while leaving room for a future
// image-generator backend to swap into the same panel.
//
// Registered for the 'field-notes' theme only. Adding extras to another
// theme means writing a file like this one and importing it in main.js.

import { registerThemeExtra } from '../theme-extras.js';
import { store, on } from '../../store.js';
import { icon } from '../icons.js';

// xmur3 string hash -> seed, then mulberry32 PRNG. Deterministic per
// setting: identical descriptions always produce the identical chart.
function seedFrom(text) {
  let h = 1779033703 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return function next() {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return h >>> 0;
  };
}
function mulberry32(a) {
  return function next() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const W = 260;
const H = 310;
const CX = W / 2;
const CY = H / 2 + 12;

function buildMap(setting) {
  const rand = mulberry32(seedFrom(setting?.description || setting?.name || 'uncharted')());
  const svg = [];

  // Chart frame - double ruled border, like a printed survey.
  svg.push(`<rect class="map-frame" x="8" y="8" width="${W - 16}" height="${H - 16}"/>`);
  svg.push(`<rect class="map-frame" x="13" y="13" width="${W - 26}" height="${H - 26}"/>`);

  // Coastline: a closed irregular polygon around the center, smoothed
  // with quadratic curves through edge midpoints.
  const points = [];
  const n = 15;
  for (let i = 0; i < n; i++) {
    const angle = (i / n) * Math.PI * 2;
    const r = 62 + rand() * 55;
    points.push([CX + Math.cos(angle) * r * 1.05, CY + Math.sin(angle) * r * 0.85]);
  }
  let path = `M ${(points[0][0] + points[n - 1][0]) / 2} ${(points[0][1] + points[n - 1][1]) / 2}`;
  for (let i = 0; i < n; i++) {
    const cur = points[i];
    const next = points[(i + 1) % n];
    path += ` Q ${cur[0].toFixed(1)} ${cur[1].toFixed(1)} ${((cur[0] + next[0]) / 2).toFixed(1)} ${((cur[1] + next[1]) / 2).toFixed(1)}`;
  }
  svg.push(`<path class="map-coast" d="${path} Z"/>`);

  // A river, wandering from the interior to the coast.
  let rx = CX + (rand() - 0.5) * 50;
  let ry = CY + (rand() - 0.5) * 40;
  let river = `M ${rx.toFixed(1)} ${ry.toFixed(1)}`;
  for (let i = 0; i < 3; i++) {
    rx += (rand() - 0.35) * 55;
    ry += (rand() - 0.2) * 45;
    river += ` L ${rx.toFixed(1)} ${ry.toFixed(1)}`;
  }
  svg.push(`<path class="map-river" d="${river}"/>`);

  // Mountain marks - small peaks, kept inside the landmass.
  const peaks = 4 + Math.floor(rand() * 4);
  for (let i = 0; i < peaks; i++) {
    const px = CX + (rand() - 0.5) * 95;
    const py = CY + (rand() - 0.5) * 75;
    const s = 5 + rand() * 4;
    svg.push(`<path class="map-mount" d="M ${(px - s).toFixed(1)} ${(py + s * 0.6).toFixed(1)} L ${px.toFixed(1)} ${py.toFixed(1)} L ${(px + s).toFixed(1)} ${(py + s * 0.6).toFixed(1)}"/>`);
  }

  // Forest clusters - stippled dots.
  const clusters = 2 + Math.floor(rand() * 3);
  for (let i = 0; i < clusters; i++) {
    const fx = CX + (rand() - 0.5) * 90;
    const fy = CY + (rand() - 0.5) * 70;
    for (let j = 0; j < 7; j++) {
      svg.push(`<circle class="map-forest" cx="${(fx + (rand() - 0.5) * 22).toFixed(1)}" cy="${(fy + (rand() - 0.5) * 16).toFixed(1)}" r="1.3"/>`);
    }
  }

  // A few wave hatches in the sea, compass rose in the corner.
  for (let i = 0; i < 5; i++) {
    const wx = 26 + rand() * (W - 52);
    const wy = 26 + rand() * 22;
    svg.push(`<path class="map-wave" d="M ${wx.toFixed(1)} ${wy.toFixed(1)} l 8 0"/>`);
  }
  const roseX = W - 38, roseY = 36;
  svg.push(`<g class="map-rose">
    <path d="M ${roseX} ${roseY - 11} L ${roseX + 3} ${roseY} L ${roseX} ${roseY + 11} L ${roseX - 3} ${roseY} Z"/>
    <path d="M ${roseX - 11} ${roseY} L ${roseX} ${roseY - 3} L ${roseX + 11} ${roseY} L ${roseX} ${roseY + 3} Z"/>
    <circle cx="${roseX}" cy="${roseY}" r="2.5"/>
  </g>`);

  const title = setting ? setting.name : '';
  svg.push(`<text class="map-title" x="${CX}" y="${H - 26}">${escapeXml(title)}</text>`);
  if (title) {
    svg.push(`<text class="map-sub" x="${CX}" y="${H - 42}">region sketch</text>`);
  }
  return `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="region map of ${escapeXml(title || 'uncharted region')}">${svg.join('')}</svg>`;
}

function escapeXml(s) {
  return String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
}

registerThemeExtra('field-notes', {
  id: 'region-map',
  title: 'Region map',
  description: 'A hand-sketched map of the current setting, charted from its description. The same setting always draws the same region.',
}, (panel) => {
  panel.innerHTML = `
    <div class="field-map">
      <div class="field-map-head">${icon('map')}<span>Region</span></div>
      <div class="field-map-body"></div>
    </div>
  `;
  const body = panel.querySelector('.field-map-body');

  function render() {
    if (!store.currentSetting) {
      body.innerHTML = '<p class="field-map-hint">Chart a setting and its region appears here.</p>';
      return;
    }
    body.innerHTML = buildMap(store.currentSetting);
  }

  render();
  const unsub = on('setting:selected', render);
  return unsub;
});