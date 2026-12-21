// Theme extras - the mechanism that lets a theme be more than a token
// swap. Each theme can register bespoke panels that mount into the play
// stage's #stageExtras slot (a right-hand column beside the transcript),
// and that slot simply doesn't exist for themes with no registered
// extras. This is the generalization of the field-notes "map area"
// idea: an extra can be anything a theme wants - a region map, a
// session clock, a mood board - because it's just a factory that fills
// a container and returns a cleanup function.
//
// Contract:
//   registerThemeExtra(themeId, meta, factory)
//     meta: { id, title, description } - id must be unique within the
//       theme; title and description are shown in the Visuals panel
//       where the user can switch the extra on and off.
//     factory(panelEl) -> optional cleanup function
//   The factory builds its own DOM inside panelEl, subscribes to store
//   events as it likes, and returns a cleanup that unsubscribes. Extras
//   mount on boot and remount instantly on theme change or toggle.
//
// Extras register themselves via import side effects (main.js imports
// './ui/extras/field-map.js') - adding an extra to a theme means writing
// one file and one import line. Nothing else changes. Users can't author
// new extras at runtime (they're code, loaded at boot), but any extra
// can be turned on and off per theme from the Visuals panel; the choice
// persists in ui-prefs.json under `extras`, keyed by theme ID. Disabled
// ids are stored, so anything not listed is on - old prefs files and
// future extras both default to visible.

import { store, on } from '../store.js';
import { getPrefs, savePrefs } from '../prefs.js';

const registry = new Map(); // themeId -> [{ meta, factory }, ...]

export function registerThemeExtra(themeId, meta, factory) {
  if (!registry.has(themeId)) registry.set(themeId, []);
  registry.get(themeId).push({ meta, factory });
}

// Metadata of every extra registered for a theme (for the Visuals panel
// listing), regardless of enabled state.
export function getThemeExtras(themeId) {
  return (registry.get(themeId) || []).map((entry) => entry.meta);
}

// Per-theme disabled list from prefs. Anything not listed is enabled.
function disabledFor(themeId) {
  return getPrefs().extras?.[themeId] || [];
}

export function isExtraEnabled(themeId, extraId) {
  return !disabledFor(themeId).includes(extraId);
}

// Flip one extra for the current theme, persist, remount the slot.
export function setExtraEnabled(extraId, enabled) {
  const disabled = new Set(disabledFor(store.theme));
  if (enabled) disabled.delete(extraId);
  else disabled.add(extraId);
  const extras = { ...(getPrefs().extras || {}) };
  extras[store.theme] = [...disabled];
  savePrefs({ extras });
  remountExtras();
}

let remountExtras = null;

export function initThemeExtras(slotEl) {
  let cleanups = [];

  function mount() {
    cleanups.forEach((fn) => { try { fn(); } catch (e) { console.error('theme extra cleanup failed', e); } });
    cleanups = [];
    slotEl.innerHTML = '';

    const disabled = new Set(disabledFor(store.theme));
    const entries = (registry.get(store.theme) || []).filter((entry) => !disabled.has(entry.meta.id));
    entries.forEach(({ factory }) => {
      const panel = document.createElement('div');
      panel.className = 'extra-panel';
      slotEl.appendChild(panel);
      const cleanup = factory(panel);
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    });

    slotEl.hidden = entries.length === 0;
  }

  remountExtras = mount;
  mount();
  on('theme:changed', mount);
}
