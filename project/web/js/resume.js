// Session tracking and boot-time resume. Every time an adventure becomes
// current (selected in the browser, entered for play, or reached through
// any branch operation - regenerate/delete/fork all switch the current
// adventure to a new branch), its position in the hierarchy is written to
// the prefs file, and every surface switch writes last_surface alongside
// it. On boot, restoreLastSession() walks that path back down
// (setting -> premise -> adventure) and drops you straight back onto the
// surface you were on - play if you were playing, otherwise wherever you
// last were. Any broken link (something was deleted) degrades gracefully
// to the deepest level that still resolves.

import { api } from './api.js';
import {
  store, on,
  setSettings, setPremises, setAdventures,
  setCurrentSetting, setCurrentPremise, setCurrentAdventure, setCurrentSurface,
} from './store.js';
import { savePrefs } from './prefs.js';

// The library sections initLibrarySection is called with (main.js) - a
// saved library surface is only honored for one of these.
const LIBRARY_SECTIONS = ['voices', 'directives', 'seeds', 'openings', 'refine', 'reference', 'slop'];

// Guards against a stale/garbled last_surface value: anything unknown
// falls back to the world browser's front door.
function validSurface(s) {
  if (s === 'settings' || s === 'premises' || s === 'adventures' || s === 'play') return s;
  if (typeof s === 'string' && s.startsWith('library:') && LIBRARY_SECTIONS.includes(s.slice('library:'.length))) return s;
  return 'settings';
}

export function initSessionTracking() {
  on('adventure:selected', (adventure) => {
    // Fires with null during cascade clears (ancestor change) - only a
    // real adventure is a session checkpoint.
    if (!adventure) return;
    savePrefs({
      last_setting: store.currentSetting?.id || '',
      last_premise: store.currentPremise?.id || '',
      last_adventure: adventure.id,
    });
  });
  on('surface:changed', (surface) => savePrefs({ last_surface: surface }));
}

export async function restoreLastSession() {
  const prefs = await api.getUiPrefs().catch(() => null);
  if (!prefs?.last_setting) {
    // No session checkpoint (nothing ever selected). Library surfaces need
    // no selection, so a saved library surface still restores; anything
    // else falls back to wherever boot put us (the settings surface).
    if (typeof prefs?.last_surface === 'string' && prefs.last_surface.startsWith('library:')) {
      setCurrentSurface(validSurface(prefs.last_surface));
    }
    return false;
  }

  const settings = await api.listSettings().catch(() => null);
  if (!settings) return false;
  setSettings(settings);
  const setting = settings.find((s) => s.id === prefs.last_setting);
  if (!setting) { setCurrentSurface('settings'); return false; }
  setCurrentSetting(setting);

  const premises = await api.listPremises(setting.id).catch(() => null);
  if (!premises) { setCurrentSurface('settings'); return false; }
  setPremises(premises);
  const premise = premises.find((s) => s.id === prefs.last_premise);
  if (!premise) { setCurrentSurface('premises'); return false; }
  setCurrentPremise(premise);

  const adventures = await api.listAdventures(setting.id, premise.id).catch(() => null);
  if (!adventures) { setCurrentSurface('premises'); return false; }
  setAdventures(adventures);
  const adventure = adventures.find((s) => s.id === prefs.last_adventure);
  if (!adventure) { setCurrentSurface('adventures'); return false; }

  const full = await api.loadAdventure(setting.id, premise.id, adventure.id).catch(() => null);
  if (!full) { setCurrentSurface('adventures'); return false; }
  setCurrentAdventure(full);
  // The full chain resolved - land wherever the user actually was. If the
  // saved surface needs an adventure (play) this is fine: we have one. If
  // they were mid-browse, they go back to browsing. Prefs saved before
  // last_surface existed had only ever resumed into play - keep that as
  // the default when the field is missing.
  setCurrentSurface(validSurface(prefs.last_surface || 'play'));
  return true;
}
