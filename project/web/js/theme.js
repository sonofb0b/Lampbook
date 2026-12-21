// Theme selection logic. Adding a theme means adding it to THEMES
// here and shipping a matching css/theme-<id>.css that redefines the
// token set from css/base.css - no other file needs to change.
//
// The prefs file is now shared with session tracking (prefs.js owns the
// merge-and-save), so theme changes go through savePrefs to avoid
// clobbering last_setting/last_premise/last_adventure.

import { setCurrentTheme } from './store.js';
import { loadPrefs, savePrefs, getPrefs } from './prefs.js';
import { applyBackground } from './visuals.js';

export const THEMES = [
  { id: 'field-notes', label: 'Field Notes' },
  { id: 'amber-terminal', label: 'Amber Terminal' },
  { id: 'grimoire', label: 'Grimoire' },
  { id: 'christmas', label: 'Christmas' },
];

const DEFAULT_THEME = 'amber-terminal'; // matches index.html's default data-theme attribute, to avoid a flash on load

export async function loadTheme() {
  // loadPrefs is the one boot-time fetch of the prefs file; theme just
  // reads what came back.
  const prefs = await loadPrefs();
  migrateBackgrounds(prefs);
  applyTheme(prefs.theme || DEFAULT_THEME);
}

// One-time migration: the first cut of the visuals feature stored one
// global background image; per-theme storage replaced it. Seed every
// theme with the old image so nothing disappears on upgrade.
function migrateBackgrounds(prefs) {
  if (!prefs.background_image) return;
  if (!prefs.backgrounds || !Object.keys(prefs.backgrounds).length) {
    prefs.backgrounds = {};
    for (const t of THEMES) {
      prefs.backgrounds[t.id] = { url: prefs.background_image, opacity: 1 };
    }
  }
  delete prefs.background_image;
  savePrefs({}); // persist the normalized shape (drops the old field)
}

function applyTheme(themeId) {
  document.documentElement.dataset.theme = themeId;
  // Mirror into localStorage: the boot splash needs the right theme at
  // FIRST paint, before the async prefs fetch resolves (see the inline
  // script in index.html). Best-effort - private modes may refuse storage.
  try { localStorage.setItem('lampbook-theme', themeId); } catch (e) { /* ignore */ }
  setCurrentTheme(themeId);
  // Each theme carries its own background image (if any); switching
  // themes swaps it automatically. No image -> layer stays hidden.
  applyBackground(getPrefs().backgrounds?.[themeId]);
}

export async function setTheme(themeId) {
  applyTheme(themeId); // instant - no flash, no waiting on the network
  savePrefs({ theme: themeId });
}