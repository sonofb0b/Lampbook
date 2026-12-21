// Inline SVG icon set. No emoji, no external icon library, no network -
// every glyph is a hand-authored stroke path rendered with currentColor so
// it inherits the theme's text color like any other element. icon(name)
// returns an SVG string; callers insert it via innerHTML and it picks up
// sizing from CSS (.icon / .icon-lg).

const ICONS = {
  // fork: a single stem splitting smoothly into two diverging arrows.
  // Used for "fork a new branch here" on messages and the branch-count
  // badges. Same stroke weight and open arrowheads as regen/download so
  // it sits naturally alongside edit/delete/regenerate and stays crisp
  // down to 11px.
  fork: '<path d="M12 3v7q0 2-1.4 3.4L4 20"/><path d="M12 10q0 2 1.4 3.4L20 20"/><path d="M4 15V20h5"/><path d="M20 15V20h-5"/>',
  // delete: trash can
  trash: '<path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>',
  // regenerate: circular arrow
  regen: '<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/>',
  // edit: pencil
  pencil: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
  plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
  // warn: triangle with exclamation - unsaved-changes banner in the editor drawer
  warn: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  close: '<path d="M18 6 6 18"/><path d="M6 6l12 12"/>',
  // send: paper plane
  send: '<path d="M22 2 11 13"/><path d="M22 2 15 22 11 13 2 9z"/>',
  // world browser: globe
  world: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a13.5 13.5 0 0 1 4 9 13.5 13.5 0 0 1-4 9 13.5 13.5 0 0 1-4-9 13.5 13.5 0 0 1 4-9z"/>',
  person: '<circle cx="12" cy="7" r="4"/><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/>',
  // parameters: sliders
  sliders: '<path d="M4 21v-7"/><path d="M4 10V3"/><path d="M12 21v-9"/><path d="M12 8V3"/><path d="M20 21v-5"/><path d="M20 12V3"/><path d="M1 14h6"/><path d="M9 8h6"/><path d="M17 16h6"/>',
  // creative library: book
  library: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  // back: mirror of chevron - the giant BACK button on premise/adventure surfaces
  back: '<path d="m15 18-6-6 6-6"/>',
  // enter play
  play: '<path d="M7 4l13 8-13 8z"/>',
  // map / chart, used by the field-notes map extra
  map: '<path d="M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2z"/><path d="M9 3v16"/><path d="M15 7v16"/>',
  // export transcript: arrow into tray
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5"/><path d="M12 15V3"/>',
  // check mark, for progress states
  check: '<path d="M20 6 9 17l-5-5"/>',
  // stop generation
  stop: '<rect x="6" y="6" width="12" height="12"/>',
  // conjure: a four-point star with sparks
  sparkle: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 3v4"/><path d="M17 5h4"/><path d="M5 17v4"/><path d="M3 19h4"/>',
  // compass rose, for the map extra
  compass: '<circle cx="12" cy="12" r="9"/><path d="M16 8l-2.5 5.5L8 16l2.5-5.5z"/>',
  // visuals: framed picture (mountains + sun)
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-4-4-9 9"/>',
  // upload: arrow out of tray
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M17 8l-5-5-5 5"/><path d="M12 3v12"/>',
  // copy: two overlapping rectangles
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
  // compare: two arrows around a center line (before/after)
  compare: '<path d="m8 8-4 4 4 4"/><path d="m16 8 4 4-4 4"/><path d="M12 4v16"/>',
  // view prompt/context: eye
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  // help: question mark in a circle - surface definitions
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.3 9a2.7 2.7 0 0 1 5.2.9c0 1.8-2.5 2.1-2.5 3.6"/><path d="M12 17h.01"/>',
  // tool calling: wrench
  wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
};

export function icon(name, cls = '') {
  const body = ICONS[name];
  if (!body) return '';
  const klass = cls ? ` ${cls}` : '';
  return `<svg class="icon${klass}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}
