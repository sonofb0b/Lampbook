// The Creative Library surfaces: seven full-page sections that replaced
// the single Creative Library modal. Each surface shares the world
// surface chrome (giant BACK button + full-height column header/body)
// and mounts its section content from creative-library-panel.js.
//
// Navigation:
//   - The floating bottom bar (initLibraryNav) sits in the same slot as
//     the world crumb trail but uses plain buttons, one per section.
//   - The header's Library button returns to the most recently visited
//     section (store.lastLibrarySection, tracked in setCurrentSurface).
//   - BACK returns to the last non-library surface (world or play), so
//     opening the library mid-play doesn't trap the user in the browser.

import { store, on, isLocked, setCurrentSurface } from '../store.js';
import { setControlsDisabled } from './dom-lock.js';
import { icon } from './icons.js';
import {
  initLibraryVoices, initLibraryDirectives, initLibrarySeedGroups,
  initLibraryOpenings, initLibraryRefinement, initLibraryReference, initLibrarySlop,
} from './creative-library-panel.js';

// key = store surface suffix after 'library:', in nav order. label is the
// nav button text; title is the surface heading and the button tooltip.
export const LIBRARY_SECTIONS = {
  voices:     { label: 'Voice',           title: 'Voice',            init: initLibraryVoices },
  directives: { label: 'Directives',      title: 'Directives',       init: initLibraryDirectives },
  seeds:      { label: 'Seed groups',     title: 'Seed groups',      init: initLibrarySeedGroups },
  openings:   { label: 'Openings',        title: 'Opening samples',  init: initLibraryOpenings },
  refine:     { label: 'Refinement',      title: 'Refinement steps', init: initLibraryRefinement },
  reference:  { label: 'Reference prose', title: 'Reference prose',  init: initLibraryReference },
  slop:       { label: 'Slop profiles',   title: 'Slop profiles',    init: initLibrarySlop },
};

export function initLibrarySection(section, container) {
  const def = LIBRARY_SECTIONS[section];
  container.innerHTML = `
    <div class="browser">
      <section class="bcol">
        <header class="bcol-head">
          <div class="wsurf-left">
            <button class="btn w-back" title="Back to the previous surface">${icon('back')}<span>Back</span></button>
            <h2 class="bcol-title">${def.title}</h2>
          </div>
          <div class="bcol-actions lib-head-actions"></div>
        </header>
        <div class="bcol-body"></div>
      </section>
    </div>
  `;

  container.querySelector('.w-back').onclick = () => setCurrentSurface(store.lastNonLibrarySurface);
  def.init(container.querySelector('.bcol-body'), container.querySelector('.lib-head-actions'));

  setControlsDisabled(container, isLocked());
  on('lock:changed', (locked) => setControlsDisabled(container, locked));
}

// The floating section nav: same slot as the world crumb trail
// (#crumbFloat in base.css), plain .btn buttons instead of crumbs, one
// per library section. Visible only while a library surface is showing;
// the active section is marked so the bar doubles as "where am I".
export function initLibraryNav() {
  const host = document.createElement('div');
  host.id = 'libraryFloat';
  host.hidden = true;
  const bar = document.createElement('div');
  bar.className = 'library-nav';
  const buttons = {};
  for (const [key, def] of Object.entries(LIBRARY_SECTIONS)) {
    const b = document.createElement('button');
    b.className = 'btn';
    b.title = def.title;
    b.textContent = def.label;
    b.onclick = () => setCurrentSurface('library:' + key);
    bar.appendChild(b);
    buttons[key] = b;
  }
  host.appendChild(bar);
  document.body.appendChild(host);

  function render() {
    host.hidden = !store.surface.startsWith('library:');
    const locked = isLocked();
    for (const [key, b] of Object.entries(buttons)) {
      b.disabled = locked;
      b.classList.toggle('is-active', store.surface === 'library:' + key);
    }
  }

  render();
  on('surface:changed', render);
  on('lock:changed', render);
}
