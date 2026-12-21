// Minimal generic modal: a backdrop + a content panel, with a simple
// stack so one modal can open another on top of it (e.g. "Generate with
// AI" opened from within an editor) - closing the top layer reveals
// whatever was beneath it instead of closing everything. Owns
// store.modalOpen directly, tied to stack depth (0->1 opens it, 1->0
// closes it) rather than leaving each caller to manage that flag -
// that's what makes nesting safe: an inner modal closing doesn't
// prematurely unlock the background while an outer one is still showing.

import { setModalOpen } from '../store.js';

let backdropEl = null;
let panelEl = null;
let sideEl = null; // side dock: column beside the panel for live model output
let stack = []; // [{ contentEl, onCancel }], top of stack = last element
let sideMounts = []; // [{ el, depth }] - side-docked nodes and the layer that owns them

function ensureBuilt() {
  if (backdropEl) return;
  backdropEl = document.createElement('div');
  backdropEl.className = 'modal-backdrop';
  backdropEl.style.display = 'none';
  backdropEl.onclick = (e) => {
    if (e.target === backdropEl) {
      const top = stack[stack.length - 1];
      if (top?.onCancel) top.onCancel();
    }
  };

  panelEl = document.createElement('div');
  panelEl.className = 'modal-panel';
  backdropEl.appendChild(panelEl);

  document.body.appendChild(backdropEl);

  // ESC closes the topmost layer the same way a backdrop click does -
  // through the layer's own onCancel, so explicit and dismissive closes
  // behave identically for every caller.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !stack.length) return;
    const top = stack[stack.length - 1];
    if (top?.onCancel) top.onCancel();
  });
}

function ensureSide() {
  if (sideEl) return sideEl;
  sideEl = document.createElement('div');
  sideEl.className = 'modal-side';
  backdropEl.appendChild(sideEl);
  return sideEl;
}

function syncSide() {
  if (backdropEl) backdropEl.classList.toggle('has-side', sideMounts.length > 0);
}

// Docks a node in the side column next to the modal panel. Ownership is
// recorded against the current stack depth, so a modal that opens on top
// of another cleans up only its own side nodes when it closes.
// onUnmount (optional) fires when the dock itself drops the node - i.e.
// when its layer closes - so the owner can reset its own state.
// Used by the live model-output preview (preview.js).
export function mountModalSide(el, onUnmount) {
  ensureBuilt();
  const dock = ensureSide();
  if (el.parentElement !== dock) dock.appendChild(el);
  sideMounts = sideMounts.filter((m) => m.el !== el);
  sideMounts.push({ el, depth: stack.length, onUnmount: onUnmount || null });
  syncSide();
}

// Takes a node back out of the side column (the caller no longer needs it).
export function unmountModalSide(el) {
  sideMounts = sideMounts.filter((m) => m.el !== el);
  if (el.parentNode) el.parentNode.removeChild(el);
  syncSide();
}

// Drops every side node belonging to a layer deeper than `depth` - i.e.
// the nodes of the layer that is closing.
function pruneSide(depth) {
  const keep = [];
  for (const m of sideMounts) {
    if (m.depth > depth) {
      m.el.remove();
      if (m.onUnmount) m.onUnmount();
    } else {
      keep.push(m);
    }
  }
  sideMounts = keep;
  syncSide();
}

function renderTop() {
  panelEl.innerHTML = '';
  const top = stack[stack.length - 1];
  if (top) panelEl.appendChild(top.contentEl);
}

// onCancel fires on backdrop click or ESC - callers pass their own cancel
// handler so closing this way behaves the same as an explicit Cancel/
// Close button inside the content.
export function showModal(contentEl, onCancel) {
  ensureBuilt();
  if (stack.length === 0) setModalOpen(true);
  stack.push({ contentEl, onCancel: onCancel || null });
  renderTop();
  backdropEl.style.display = 'flex';
}

// True while any modal layer is open. Side-docked widgets (the live model
// output preview) only belong beside a modal, so they check this before
// mounting - a stray late stream callback must not resurrect a pane after
// its modal is gone.
export function hasModal() {
  return stack.length > 0;
}

// Closes only the topmost layer. Callers that only ever open one modal
// at a time (the common case) see no change - this just means "close
// whatever's currently on top," and with a stack depth of 1 that's
// still "close everything," same as before.
export function hideModal() {
  if (!backdropEl || !stack.length) return;
  stack.pop();
  pruneSide(stack.length);
  if (stack.length) {
    renderTop();
  } else {
    backdropEl.style.display = 'none';
    panelEl.innerHTML = '';
    setModalOpen(false);
  }
}
