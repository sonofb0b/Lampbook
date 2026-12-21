// The single source of truth for app state, plus a tiny pub/sub bus.
// UI modules read `store` and subscribe via `on(event, cb)`; they never
// reach into each other directly. This is what makes panels swappable.

const listeners = new Map();

export function on(event, cb) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(cb);
  return () => listeners.get(event).delete(cb);
}

export function emit(event, payload) {
  (listeners.get(event) || []).forEach((cb) => cb(payload));
}

export const store = {
  characters: [],
  settings: [],
  premises: [],
  adventures: [],   // summaries only (id, name, branch info) for the current premise
  presets: [],
  currentSetting: null,
  currentPremise: null,
  currentAdventure: null, // full record including messages, when one is loaded
  ladders: [],            // custom decision-ladder definition files, loaded at boot
  busy: false,            // true while any generation/streaming/mutating operation is in flight
  modalOpen: false,       // true while any modal (e.g. the ladder wizard) is open
  surface: 'settings',    // which app surface is showing: 'settings' | 'premises' | 'adventures' (the world), 'play' (chat stage), or 'library:<section>' (creative library)
  lastNonLibrarySurface: 'settings', // most recent non-library surface - the Back target from the library surfaces
  lastLibrarySection: 'voices',      // most recently visited library section - the header Library button's target
  playContext: null,      // { settingId, premiseId, adventureId } - what was last entered for play. "Return to play" restores from this snapshot, NOT from the live setting/premise/adventure selection, which browsing keeps moving. Taken in setCurrentSurface on every 'play' entry.
  creativeLibrary: { voices: [], directives: [], seed_groups: [], refinement_steps: [] }, // loaded from backend at boot
  slopProfiles: { version: 1, profiles: [], active_id: null }, // loaded from backend at boot - see slop-profiles.js
  theme: 'amber-terminal', // matches index.html's default data-theme, kept in sync by theme.js
};

export function setCurrentSurface(surface) {
  // Track the two "return to" memories alongside the switch: the header
  // Library button reopens the last library section, and the library
  // surfaces' Back button returns to the last non-library surface.
  if (typeof surface === 'string' && surface.startsWith('library:')) {
    store.lastLibrarySection = surface.slice('library:'.length);
  } else {
    store.lastNonLibrarySurface = surface;
  }
  // Entering play is when the "Return to play" snapshot (see crumb-bar.js)
  // is taken: the id chain of what was actually entered. Browsing the world
  // surfaces afterwards can move the live selection all it wants - this
  // snapshot only changes the next time play is entered.
  if (surface === 'play' && store.currentSetting && store.currentPremise && store.currentAdventure) {
    store.playContext = {
      settingId: store.currentSetting.id,
      premiseId: store.currentPremise.id,
      adventureId: store.currentAdventure.id,
    };
  }
  store.surface = surface;
  emit('surface:changed', surface);
}

export function setCharacters(list) { store.characters = list; emit('characters:changed', list); }
export function setSettings(list) { store.settings = list; emit('settings:changed', list); }
export function setPremises(list) { store.premises = list; emit('premises:changed', list); }
export function setAdventures(list) { store.adventures = list; emit('adventures:changed', list); }
export function setPresets(list) { store.presets = list; emit('presets:changed', list); }

// Custom ladder files. Fires 'ladders:changed' - ladder.js re-validates
// and re-binds on this event, so saves from the editor apply live.
export function setLadders(list) {
  store.ladders = list;
  emit('ladders:changed', list);
}

export function setCurrentTheme(theme) {
  store.theme = theme;
  emit('theme:changed', theme);
}

// Used only when the async load from the backend completes (main.js calls
// this once at boot) - fires 'creative-library:changed' so the panel can
// pick up real data once it arrives. In-panel edits update store.creativeLibrary
// directly instead of going through this setter, specifically to AVOID
// re-emitting on every keystroke - see creative-library.js for why.
export function setCreativeLibrary(lib) {
  store.creativeLibrary = lib;
  emit('creative-library:changed', lib);
}

// Fired once at boot when the async load resolves (see slop-profiles.js).
// In-panel edits update store.slopProfiles directly, same reasoning as
// the creative library: no re-emission on every keystroke.
export function setSlopProfiles(data) {
  store.slopProfiles = data;
  emit('slop-profiles:changed', data);
}

// Two separate lock sources: busy covers in-flight network calls (streaming,
// generation, saves), modalOpen covers a modal simply being open (blocking
// the background even before the user has triggered anything inside it).
// Panels only need to care about the combined result, so both funnel into
// one 'lock:changed' event - this is what every panel actually subscribes
// to, rather than tracking busy and modalOpen separately.
function emitLockChanged() {
  emit('lock:changed', store.busy || store.modalOpen);
}

// Reference-counted rather than a plain boolean: refinement pipelines call
// generation functions that each lock/unlock themselves, nested inside an
// outer batch (e.g. a ladder wizard or conjure flow) that also wants the whole thing
// locked for its duration. A plain boolean would have the innermost call's
// unlock prematurely release the lock while the outer batch is still
// running. pushBusy/popBusy make nesting safe regardless of call depth.
let busyCount = 0;

export function pushBusy() {
  busyCount++;
  if (busyCount === 1) {
    store.busy = true;
    emit('busy:changed', true);
    emitLockChanged();
  }
}

export function popBusy() {
  if (busyCount === 0) return;
  busyCount--;
  if (busyCount === 0) {
    store.busy = false;
    emit('busy:changed', false);
    emitLockChanged();
  }
}

export function setModalOpen(value) {
  store.modalOpen = value;
  emit('modal:changed', value);
  emitLockChanged();
}

export function isLocked() {
  return store.busy || store.modalOpen;
}

// Each setter below emits its OWN level's event even when the value it's
// clearing is a cascade from an ancestor change - e.g. setCurrentSetting
// clears currentPremise/currentAdventure and emits 'premise:selected'
// and 'adventure:selected' with null, not just 'setting:selected'. This
// is what lets every panel listen only to its own level's event: an
// adventure-panel never has to know a SETTING changed, only that its own
// "selected premise" became null.
export function setCurrentSetting(setting) {
  store.currentSetting = setting;
  store.currentPremise = null;
  store.currentAdventure = null;
  store.premises = [];
  store.adventures = [];
  emit('setting:selected', setting);
  emit('premise:selected', null);
  emit('adventure:selected', null);
}

export function setCurrentPremise(premise) {
  store.currentPremise = premise;
  store.currentAdventure = null;
  store.adventures = [];
  emit('premise:selected', premise);
  emit('adventure:selected', null);
}

export function setCurrentAdventure(adventure) {
  store.currentAdventure = adventure;
  emit('adventure:selected', adventure);
}

// Recently generated names per entity kind, used to steer future AI
// generation away from repeating the same theme. Deliberately not an
// emit()-backed setter - nothing in the UI needs to react to it, it's
// just shared memory between generation calls. Lives here rather than in
// generate.js because store.js is the one place app state (even small,
// ephemeral state like this) is supposed to live.
store.recentNames = {}; // kind -> array of names, most recent last

export function recordRecentName(kind, name) {
  if (!name) return;
  const list = store.recentNames[kind] || [];
  list.push(name);
  if (list.length > 8) list.shift();
  store.recentNames[kind] = list;
}

export function getRecentNames(kind) {
  return store.recentNames[kind] || [];
}

// Mutate the current adventure in place (messages, variables, etc.) and
// notify listeners. Kept as a mutator rather than a setter because
// messages/variables are appended to incrementally during streaming.
export function touchCurrentAdventure() {
  emit('adventure:changed', store.currentAdventure);
}
