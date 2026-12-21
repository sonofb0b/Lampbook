// Boot sequence. Everything is initialized exactly once, in dependency
// order; the modules themselves subscribe to store events and keep
// their own views fresh. The four surfaces toggle on 'surface:changed'
// here rather than inside any surface module - the shell owns which
// surface is showing, each surface only owns its own contents.

import { api } from './api.js';
import { store, on, emit, setCharacters, pushBusy, popBusy } from './store.js';
import { initChatPanel } from './ui/chat-panel.js';
import { initStageArtPane } from './ui/stage-art.js';
import { initNavBar } from './ui/nav-bar.js';
import { initCrumbBar } from './ui/crumb-bar.js';
import { initVisualsEntry } from './ui/visuals-panel.js';
import { initHeaderToggle, applyHeaderPrefs } from './ui/header-toggle.js';
import { initThemeSwitcher } from './ui/theme-switcher.js';
import { initSettingsSurface } from './ui/settings-surface.js';
import { initPremisesSurface } from './ui/premises-surface.js';
import { initAdventuresSurface } from './ui/adventures-surface.js';
import { initLibrarySection, initLibraryNav } from './ui/library-surface.js';
import { initThemeExtras } from './ui/theme-extras.js';
import { loadTheme } from './theme.js';
import { loadCreativeLibrary } from './creative-library.js';
import { loadSlopProfiles } from './slop-profiles.js';
import { initSessionTracking, restoreLastSession } from './resume.js';

// Just gonna slap this bad boy right here
import './ui/burn-transition.js';
import './ui/christmas-transition.js';

// Characters are needed globally (the adventure editor's cast picker,
// the scene header) even before any character is ever edited, so load
// them at boot.
api.listCharacters().then(setCharacters);

// Custom decision-ladder definitions - loaded at boot; ladder.js
// validates them and falls back to the immutable defaults when absent.
import { setLadders } from './store.js';
import { initLadders } from './ladder.js';
api.listLadders().then(setLadders);
initLadders();

const worldSurfaces = {
  settings: document.getElementById('settingsSurface'),
  premises: document.getElementById('premisesSurface'),
  adventures: document.getElementById('adventuresSurface'),
};
const librarySurfaces = {
  'library:voices': document.getElementById('libraryVoices'),
  'library:directives': document.getElementById('libraryDirectives'),
  'library:seeds': document.getElementById('librarySeedGroups'),
  'library:openings': document.getElementById('libraryOpenings'),
  'library:refine': document.getElementById('libraryRefine'),
  'library:reference': document.getElementById('libraryReference'),
  'library:slop': document.getElementById('librarySlop'),
};
const playSurface = document.getElementById('playSurface');

// Surface switching with overlap. Both surfaces stay mounted during a
// transition: the outgoing one keeps rendering underneath while the
// incoming one covers it, then it's dismissed. The incoming surface is
// z-raised (.surface-enter); the outgoing gets .surface-exit, which
// themes may animate (a CRT power-down, a fade under, ...) or set to
// none to simply be covered.
// index.html boots with the settings surface visible, so that is also the
// state the shell starts in - otherwise the first navigation takes the
// "nothing to overlap with" path and the initial surface vanishes instantly.
let shownSurface = store.surface;  // name of the surface currently on top
let outgoingEl = null;    // surface still mounted underneath during a transition
let hideTimer = null;

function dismissOutgoing() {
  if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
  if (outgoingEl) {
    const dismissed = outgoingEl;
    dismissed.hidden = true;
    dismissed.classList.remove('surface-exit');
    outgoingEl = null;
    // Let panels that depend on a surface actually being off screen
    // (the play stage's art pane / scene background / weather) tear down
    // now, rather than at the start of the transition.
    emit('surface:settled', dismissed);
  }
}

on('surface:changed', (surface) => {
  if (shownSurface === surface) return;
  const prevName = shownSurface;
  shownSurface = surface;

  const el = worldSurfaces[surface] || librarySurfaces[surface] || playSurface;
  const prevEl = worldSurfaces[prevName] || librarySurfaces[prevName] || playSurface;

  // Reduced motion: the themes disable the animations anyway, so swap
  // instantly instead of holding the input lock and the outgoing surface.
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    dismissOutgoing();
    prevEl.hidden = true;
    prevEl.classList.remove('surface-enter', 'surface-exit');
    el.classList.remove('surface-exit');
    el.hidden = false;
    emit('surface:settled', prevEl);
    return;
  }

  // A rapid re-switch while a transition is still in flight: reassign
  // roles instead of hiding mid-animation. An intermediate surface that
  // never got fully covered is dismissed immediately; the surface being
  // returned to just drops its exit state and re-enters.
  if (outgoingEl && outgoingEl !== el) {
    dismissOutgoing();
  } else if (outgoingEl === el) {
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
    el.classList.remove('surface-exit');
    outgoingEl = null;
  }

  el.hidden = false;
  el.classList.remove('surface-enter');
  void el.offsetWidth; // restart the animation even on repeat visits
  el.classList.add('surface-enter');

  prevEl.classList.remove('surface-enter');
  prevEl.classList.add('surface-exit');
  outgoingEl = prevEl;

  // The outgoing surface is dismissed once the entering animation has
  // had time to cover it. The duration is read from the entering
  // surface's computed animation (themes may lengthen it via
  // --surface-in-dur); a theme exit longer than its entry just gets cut
  // short - it's covered by then anyway.
  const dur = parseFloat(getComputedStyle(el).animationDuration) || 0.22;
  hideTimer = setTimeout(dismissOutgoing, dur * 1000 + 60);

  // Hold the input lock across the whole overlap so nothing on either
  // surface is clickable mid-transition.
  pushBusy();
  setTimeout(popBusy, Math.max(240, dur * 1000 + 40));
});

initNavBar(document.getElementById('navBar'));
initVisualsEntry(document.getElementById('visualsEntry'));
initHeaderToggle();
initThemeSwitcher(document.getElementById('themeSwitcher'));
const initWorldSurfaces = {
  settings: initSettingsSurface,
  premises: initPremisesSurface,
  adventures: initAdventuresSurface,
};
for (const [name, el] of Object.entries(worldSurfaces)) initWorldSurfaces[name](el);
for (const [name, el] of Object.entries(librarySurfaces)) initLibrarySection(name.slice('library:'.length), el);
initCrumbBar();
initLibraryNav();
initChatPanel(document.getElementById('chatPanel')); // NOT playSurface - the panel must not clobber #stageExtras
initStageArtPane(document.getElementById('stageArt'));

// Extra registration happens via import side effects: importing a file
// in ui/extras/ registers its panels with its theme. field-map is the
// field-notes region sketch; sysmon is the amber-terminal status readout.
import './ui/extras/field-map.js';
import './ui/extras/sysmon.js';
initThemeExtras(document.getElementById('stageExtras'));

// loadTheme applies the theme and its background image (per-theme, from
// prefs) as part of the same boot-time prefs fetch. The header toggle
// restores its saved collapsed/expanded state from that same fetch.
loadTheme().then(applyHeaderPrefs);
loadCreativeLibrary();
loadSlopProfiles(); // slop profiles: measured model-habit records, used by ladder assembly enforcement

// Resume where the last session left off (also loads the prefs file via
// loadTheme). Tracking starts before restore so the restored adventure
// re-saves as a no-op checkpoint rather than being treated specially.
initSessionTracking();

// The boot splash (index.html) covers the app until the restore has
// picked the starting surface, so a refresh never flashes the settings
// list before landing where the user was. If the restore switched
// surfaces, wait out the overlap transition (see the 'surface:changed'
// handler's timing) before fading, so the splash never lifts mid-animation.
const bootSplash = document.getElementById('bootSplash');
const surfaceBeforeRestore = store.surface;
function dropBootSplash() {
  if (!bootSplash || !bootSplash.isConnected) return;
  bootSplash.classList.add('boot-done');
  setTimeout(() => bootSplash.remove(), 250); // match the CSS fade
}
restoreLastSession()
  .catch((e) => { console.error('session restore failed', e); return false; })
  .then(() => {
    const switched = store.surface !== surfaceBeforeRestore;
    // 500ms covers the default 0.22s transition and most theme-lengthened ones.
    setTimeout(dropBootSplash, switched ? 500 : 0);
  });
// Safety valve: whatever happens above, never hold the splash past 4s.
setTimeout(dropBootSplash, 4000);