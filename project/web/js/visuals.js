// Global visuals: user-tunable look layered on top of whichever theme is
// active. Currently one setting - a per-theme background image with an
// opacity control, persisted in ui-prefs.json under `backgrounds`
// (keyed by theme ID) and rendered into #backgroundLayer, a fixed
// element behind all content (z-index -1). A dedicated element rather
// than a body pseudo-element, because themes own those (amber-terminal's
// CRT scanlines live on body::before). Opaque theme surfaces simply
// cover the layer, so a theme needs no awareness of it.

let layer = null;
let themeBg = null;
let sceneBg = null;

function ensureLayer() {
  if (layer) return layer;
  layer = document.getElementById('backgroundLayer');
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'backgroundLayer';
    document.body.prepend(layer);
  }
  return layer;
}

function renderBg() {
  const el = ensureLayer();
  const active = sceneBg?.url ? sceneBg : themeBg;
  if (active && active.url) {
    el.style.backgroundImage = `url("${active.url}")`;
    el.style.opacity = Math.min(1, Math.max(0, active.opacity ?? 1));
    el.hidden = false;
  } else {
    el.style.backgroundImage = '';
    el.hidden = true;
  }
}

// Theme-level background (from ui-prefs.json).
export function applyBackground(bg) {
  themeBg = bg && bg.url ? bg : null;
  renderBg();
}

// Temporary play-stage scene background override. Pass null to restore
// the active theme's saved background.
export function applySceneBackground(bg) {
  sceneBg = bg && bg.url ? bg : null;
  renderBg();
}
