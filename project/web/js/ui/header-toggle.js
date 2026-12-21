// Header collapse toggle. A small chevron tab at the far right of the
// app header hides everything but itself (css: body.header-hidden), so
// the header never fully disappears - the tab is always there to bring
// it back with a click, no hover-dependence. The choice persists in
// ui-prefs.json as `header_hidden` via prefs.js (merged save, same as
// theme/session fields).

import { getPrefs, savePrefs } from '../prefs.js';
import { icon } from './icons.js';

// Clicks only persist once the boot-time prefs fetch has landed
// (applyHeaderPrefs flips this) - saving earlier would write a mostly
// empty prefs object and clobber theme/session fields.
let prefsReady = false;

export function initHeaderToggle() {
  const btn = document.getElementById('headerToggle');
  if (!btn) return;
  btn.innerHTML = icon('chevron');
  btn.onclick = () => {
    const hidden = !document.body.classList.contains('header-hidden');
    apply(hidden);
    if (prefsReady) savePrefs({ header_hidden: hidden });
  };
  apply(false); // visible default until (or unless) prefs say otherwise
}

// Called once prefs are loaded at boot (main.js, after loadTheme) to
// restore the saved choice and unlock persistence.
export function applyHeaderPrefs() {
  prefsReady = true;
  apply(getPrefs().header_hidden === true);
}

function apply(hidden) {
  const btn = document.getElementById('headerToggle');
  const header = document.getElementById('appHeader');
  document.body.classList.toggle('header-hidden', hidden);
  // The collapsed header is display:none, which would take the button
  // with it - position:fixed does not escape a display:none ancestor.
  // So while collapsed the button physically lives on <body> as the
  // floating pull-tab; expanding moves it back into the header row.
  if (hidden && btn && btn.parentElement !== document.body) document.body.appendChild(btn);
  if (!hidden && header && btn && btn.parentElement !== header) header.appendChild(btn);
  if (btn) {
    btn.title = hidden ? 'Show header' : 'Hide header';
    btn.setAttribute('aria-expanded', String(!hidden));
  }
}
