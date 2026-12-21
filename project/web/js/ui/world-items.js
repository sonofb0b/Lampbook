// Shared building blocks for the three world surfaces (settings,
// premises, adventures): the item row builder, the editor drawer
// factory, selection data loads, and the delete flows. Each surface
// module composes these into its own full page; nothing here owns or
// renders a surface of its own - the surface modules decide layout,
// which actions each row gets, and where "select" navigates to.

import { api } from '../api.js';
import {
  store, isLocked,
  setSettings, setPremises, setAdventures,
  setCurrentSetting, setCurrentPremise, setCurrentAdventure,
} from '../store.js';
import { deleteAdventure } from '../chat.js';
import { renderEntityEditor } from './entity-editor.js';
import { setControlsDisabled } from './dom-lock.js';
import { icon } from './icons.js';
import { toast } from './toast.js';
import { confirmDialog } from './dialog.js';

// ---- selection (data only; surfaces decide whether to advance) ----

export async function selectSetting(item) {
  setCurrentSetting(item);
  setPremises(await api.listPremises(item.id));
}

export async function selectPremise(item) {
  setCurrentPremise(item);
  setAdventures(await api.listAdventures(store.currentSetting.id, item.id));
}

export async function selectAdventure(id) {
  const s = await api.loadAdventure(store.currentSetting.id, store.currentPremise.id, id);
  setCurrentAdventure(s);
}

// Freshly rendered DOM must respect the current lock - renders happen
// during busy operations (list refreshes after a save, branch switches
// mid-stream), and without this the rebuilt rows would come back
// clickable while an operation is in flight.
export function lockIfBusy(el) {
  if (isLocked()) setControlsDisabled(el, true);
}

// Native double-click detection cannot work on these rows. Selecting a
// row re-renders the list synchronously (the store setters emit before
// their await), which replaces every row node - and Chromium dispatches
// dblclick to the second click's own target node. When that node was
// replaced during the click handler, the dblclick lands on a detached
// node whose ancestor chain no longer reaches the list, so neither
// per-row handlers on the new row nor delegation on the persistent body
// can ever see it. Verified in headless Chromium against the live app:
// two clicks 80ms apart on a re-rendered row produce no dblclick visible
// outside the detached subtree. So double-clicks are detected manually:
// two clicks on the same row within a normal double-click window.
// Returns true on the second click of a pair.
export function createDoubleClickTracker(windowMs = 500) {
  let lastId = null;
  let lastTime = 0;
  return (id) => {
    const now = performance.now();
    if (id === lastId && now - lastTime <= windowMs) {
      lastId = null;
      lastTime = 0;
      return true;
    }
    lastId = id;
    lastTime = now;
    return false;
  };
}

// ---- row builder ----

// Shared row. Two layouts:
//
// - default (adventures until their redesign): compact row, main content
//   + hover icon rail on the right. `actions` order: select (advance to
//   the next surface; settings/premises only), play (adventures only -
//   it IS the advance there), edit, delete.
// - rich (`rich: true`, settings/premises): taller card-style row.
//   Title with optional meta (right-aligned) beside it, a multi-line
//   clamped description, then an optional count column as a vertical
//   separator, and a vertical stack of labeled action buttons on the
//   right.
export function baseItem(item, { selected, name, desc, meta, count, rich, onClick, onSelect, onPlay, onEdit, onDelete }) {
  const li = document.createElement('li');
  li.className = 'bitem' + (rich ? ' bitem-rich' : '') + (selected ? ' selected' : '');
  li.tabIndex = 0; // keyboard reachable, matches hover rail visibility via :focus-within
  li.onclick = onClick;
  li.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); onClick(); } };

  const main = document.createElement('div');
  main.className = 'bitem-main';

  const head = document.createElement('div');
  head.className = 'bitem-head';
  const nameEl = document.createElement('div');
  nameEl.className = 'bitem-name';
  nameEl.textContent = name;
  head.appendChild(nameEl);
  // Rich rows: meta sits beside the title. Default rows keep it at the
  // right edge of the row (appended below).
  if (meta && rich) {
    const metaEl = document.createElement('span');
    metaEl.className = 'bitem-meta';
    metaEl.textContent = meta;
    head.appendChild(metaEl);
  }
  main.appendChild(head);

  if (desc) {
    const descEl = document.createElement('div');
    descEl.className = 'bitem-desc';
    descEl.textContent = desc;
    main.appendChild(descEl);
  }
  li.appendChild(main);

  // Rich rows: the child count sits between the text block and the
  // button stack as a vertical separator - short line above the label,
  // short line below.
  if (count != null && rich) {
    const sep = document.createElement('div');
    sep.className = 'bitem-sep';
    const countEl = document.createElement('span');
    countEl.className = 'bitem-sep-label';
    countEl.textContent = count;
    sep.appendChild(countEl);
    li.appendChild(sep);
  }

  if (meta && !rich) {
    const metaEl = document.createElement('span');
    metaEl.className = 'bitem-meta';
    metaEl.textContent = meta;
    li.appendChild(metaEl);
  }

  const actions = document.createElement('div');
  actions.className = 'bitem-actions';
  if (onSelect) {
    const selBtn = rich ? labeledBtn('chevron', 'Select', onSelect.title) : iconBtn('chevron', onSelect.title);
    selBtn.onclick = (e) => { e.stopPropagation(); onSelect.go(); };
    actions.appendChild(selBtn);
  }
  if (onPlay) {
    const playBtn = rich ? labeledBtn('play', 'Play', 'Open this adventure and start playing') : iconBtn('play', 'Open this adventure and start playing');
    playBtn.onclick = (e) => { e.stopPropagation(); onPlay(); };
    actions.appendChild(playBtn);
  }
  if (onEdit) {
    const editBtn = rich ? labeledBtn('pencil', 'Edit', `Edit ${name}`) : iconBtn('pencil', `Edit ${name}`);
    editBtn.onclick = (e) => { e.stopPropagation(); onEdit(); };
    actions.appendChild(editBtn);
  }
  if (onDelete) {
    const delBtn = rich ? labeledBtn('trash', 'Delete', 'Delete') : iconBtn('trash', 'Delete');
    delBtn.onclick = (e) => { e.stopPropagation(); onDelete(); };
    actions.appendChild(delBtn);
  }
  li.appendChild(actions);
  return li;
}

export function iconBtn(name, title) {
  const btn = document.createElement('button');
  btn.className = 'btn btn-icon btn-icon-sm';
  btn.title = title;
  btn.innerHTML = icon(name);
  return btn;
}

// Icon + text action button for the rich row layout - taller than the
// icon-only rail buttons so they are harder to misclick.
export function labeledBtn(name, label, title) {
  const btn = document.createElement('button');
  btn.className = 'btn bitem-btn';
  btn.title = title;
  btn.innerHTML = icon(name) + `<span>${label}</span>`;
  return btn;
}

// ---- editor drawer ----

// Builds the shared editor drawer (aside.beditor) inside a surface and
// returns { open, close }. open() takes everything renderEntityEditor
// needs, so each surface wires its own kind's context and save.
//
// Unsaved changes are designed to be hard to miss: the editor shows a sticky
// danger banner and the header carries a marker while dirty, and both the
// close button and a refill via open() ask before throwing edits away.
// Only the header button and open() guard - surfaces call close()
// directly after a successful save, when the form is clean by definition.
export function createDrawer(surfaceEl) {
  const drawer = document.createElement('aside');
  drawer.className = 'beditor';
  drawer.hidden = true;
  drawer.innerHTML = `
    <header class="beditor-head">
      <h2 class="beditor-title"></h2>
      <button class="btn btn-icon beditor-close" title="Close editor">${icon('close')}</button>
    </header>
    <div class="beditor-body"></div>
  `;
  surfaceEl.appendChild(drawer);
  const titleEl = drawer.querySelector('.beditor-title');
  const bodyEl = drawer.querySelector('.beditor-body');
  let dirtyCheck = null; // set by open() - the editor's isDirty handle

  async function requestClose() {
    if (dirtyCheck && dirtyCheck()) {
      const ok = await confirmDialog({
        title: 'Discard unsaved changes?',
        message: 'This editor has changes that were never saved. Closing now throws them away.',
        confirmText: 'Discard',
        cancelText: 'Keep editing',
        danger: true,
      });
      if (!ok) return;
    }
    close();
  }

  async function requestOpen(args) {
    if (!drawer.hidden && dirtyCheck && dirtyCheck()) {
      const ok = await confirmDialog({
        title: 'Discard unsaved changes?',
        message: 'This editor has changes that were never saved. Opening something else throws them away.',
        confirmText: 'Discard',
        cancelText: 'Keep editing',
        danger: true,
      });
      if (!ok) return;
    }
    open(args);
  }

  function close() {
    drawer.hidden = true;
    drawer.classList.remove('is-dirty');
    dirtyCheck = null;
    bodyEl.innerHTML = '';
  }

  function open({ title, kind, entity, getContextText, getSeed, saveFn }) {
    titleEl.textContent = title;
    bodyEl.innerHTML = '';
    drawer.hidden = false;
    drawer.classList.remove('is-dirty');
    dirtyCheck = renderEntityEditor(bodyEl, {
      kind,
      initial: entity,
      getContextText,
      getSeed,
      saveFn,
      onDirty: (dirty) => drawer.classList.toggle('is-dirty', dirty),
    }).isDirty;
    lockIfBusy(drawer);
  }

  drawer.querySelector('.beditor-close').onclick = requestClose;

  return { open: requestOpen, close };
}

// ---- deletes ----

export async function doDeleteSetting(item) {
  const ok = await confirmDialog({
    title: `Delete "${item.name}"?`,
    message: 'This also deletes every premise and adventure inside it. There is no undo.',
    confirmText: 'Delete',
    danger: true,
  });
  if (!ok) return;
  try {
    await api.deleteSetting(item.id);
    if (store.currentSetting?.id === item.id) setCurrentSetting(null);
    setSettings(await api.listSettings());
    toast('Setting deleted');
  } catch (e) {
    toast(e.message, 'error');
  }
}

export async function doDeletePremise(item) {
  const ok = await confirmDialog({
    title: `Delete "${item.name}"?`,
    message: 'This also deletes every adventure inside it. There is no undo.',
    confirmText: 'Delete',
    danger: true,
  });
  if (!ok) return;
  try {
    await api.deletePremise(store.currentSetting.id, item.id);
    if (store.currentPremise?.id === item.id) setCurrentPremise(null);
    setPremises(await api.listPremises(store.currentSetting.id));
    toast('Premise deleted');
  } catch (e) {
    toast(e.message, 'error');
  }
}

export async function doDeleteAdventure(node) {
  const childCount = store.adventures.filter((s) => s.is_branch && s.parent_file === node.id).length;
  // Adventures with a byte-identical message history are the same story
  // saved twice, and the adventures surface shows them as one row - so say
  // so here rather than letting a delete look like it removed the story.
  const duplicates = node.duplicates || [];
  const duplicateNote = duplicates.length
    ? ` This scene is also saved as ${duplicates.length} other file${duplicates.length > 1 ? 's' : ''} with an identical transcript, and those stay put.`
    : '';
  const ok = await confirmDialog({
    title: `Delete "${node.name}"?`,
    message: (childCount > 0
      ? `"${node.name}" has ${childCount} branch(es) attached. You'll be asked what to do with them next.`
      : 'Nothing here is destroyed elsewhere - every other branch keeps its full history.') + duplicateNote,
    confirmText: 'Delete',
    danger: true,
  });
  if (!ok) return;
  let cascade = false;
  if (childCount > 0) {
    cascade = await confirmDialog({
      title: 'Branches attached',
      message: `Delete the ${childCount} branch(es) attached to "${node.name}" as well? Keep them and they reattach to this branch's parent.`,
      confirmText: 'Delete them too',
      cancelText: 'Keep them',
      danger: true,
    });
  }
  try {
    await deleteAdventure(node.id, cascade);
    toast('Adventure deleted');
  } catch (e) {
    toast(e.message, 'error');
  }
}
