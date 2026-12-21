// The single owner of UI preferences (theme choice, last-played session).
// The backend stores them as one JSON file, so every partial update has to
// be merged into the whole record before saving - savePrefs() is the only
// writer, and it always POSTs the complete merged prefs object. This is
// what lets theme.js and resume.js update different fields without
// clobbering each other.

import { api } from './api.js';
import { emit } from './store.js';

let prefs = { theme: '' };

export async function loadPrefs() {
  try {
    prefs = await api.getUiPrefs();
  } catch (e) {
    console.error('failed to load UI prefs, using defaults', e);
  }
  emit('prefs:mature-changed', matureModeEnabled());
  return prefs;
}

export function getPrefs() {
  return prefs;
}

export function savePrefs(partial) {
  Object.assign(prefs, partial);
  return api.saveUiPrefs(prefs).catch((e) => console.error('failed to save UI prefs', e));
}

export const GENDER_OPTIONS = [
  { id: 'man', label: 'Man', plural: 'Men' },
  { id: 'woman', label: 'Woman', plural: 'Women' },
  { id: 'mixed gender', label: 'Mixed gender', plural: 'Mixed gender' },
  { id: 'genderless', label: 'Genderless', plural: 'Genderless' },
  { id: 'alien / shifting', label: 'Alien / shifting', plural: 'Alien / shifting' },
];

const VALID_GENDERS = new Set(GENDER_OPTIONS.map((g) => g.id));

export function matureModeEnabled() {
  return !!prefs.mature_mode;
}

export function setMatureModeEnabled(enabled) {
  const next = !!enabled;
  const ladders = { ...(prefs.ladders || {}) };
  // Flip built-in defaults automatically on toggle, while keeping any custom
  // user ladders untouched.
  for (const kind of ['setting', 'premise', 'adventure']) {
    if (next && (!ladders[kind] || ladders[kind] === 'default')) {
      ladders[kind] = 'mature';
    } else if (!next && ladders[kind] === 'mature') {
      ladders[kind] = 'default';
    }
  }
  const p = savePrefs({ mature_mode: next, ladders });
  emit('prefs:mature-changed', next);
  return p;
}

export function getPartnerPrefs() {
  const arr = Array.isArray(prefs.mature_partner_prefs) ? prefs.mature_partner_prefs : [];
  return arr.filter((g) => VALID_GENDERS.has(g));
}

export function setPartnerPrefs(list) {
  const clean = (Array.isArray(list) ? list : []).filter((g) => VALID_GENDERS.has(g));
  return savePrefs({ mature_partner_prefs: clean });
}

// Pool used by the premise ladders' companion_gender rung. Partner
// preferences apply while mature mode is on; otherwise - or when nothing
// is checked - all options stay in the pool.
export function getPartnerGenderPool() {
  if (matureModeEnabled()) {
    const chosen = getPartnerPrefs();
    if (chosen.length) return chosen;
  }
  return GENDER_OPTIONS.map((g) => g.id);
}