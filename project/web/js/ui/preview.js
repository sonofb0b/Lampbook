// Live preview widget for AI generation calls. A scrolling pane that shows
// the model's output as it streams in - the same tokens, the same transport
// as the play stage's streaming (SSE via /api/chat/stream), just rendered
// where the user can watch it (onboarding, ladder wizard, slop
// detection, ...). The user can see what the model is actually writing
// and cut it off if it goes off the rails.
//
// The pane does NOT live inside the modal's content. A growing pane inside
// a scrolling panel pushes everything else out of view, so the first thing
// that happens during a generation is that the controls and drafts need
// scrolling to reach. Instead the pane is docked beside the modal (a
// sibling of the modal panel - see mountModalSide in modal.js): it gets
// its own full-height column, it never affects the modal's layout, and it
// is visible the whole time without scrolling.
//
// Thinking gets its own dimmed section: llama-server (default
// --reasoning-format auto) routes a reasoning model's thoughts to
// delta.reasoning_content, and for thinking models that's where MOST of
// the tokens go - without showing it, the pane sits empty for minutes and
// the user has no idea anything is happening. Once real content starts
// arriving the thinking section collapses to a few lines (thinking is over
// by then; the content is what matters). The streamed text is shown
// verbatim: generation and refinement calls are schema-constrained, so the
// content section is the raw JSON being built up. That's deliberate - this
// is an observability window, not a polished preview.

import { mountModalSide, unmountModalSide, hasModal } from './modal.js';

// Non-modal dock: when the caller runs on a full-page surface (no modal
// open - e.g. slop detection on the library's slop surface) there is no
// modal-side column to dock into, so the pane gets a fixed right-side
// host on the body instead, styled like .modal-side (see base.css). It
// behaves identically: full-height column, never affects the surface's
// layout, stays mounted across shows until explicitly unmounted.
let floatHost = null;
function mountFloat(el, onUnmount) {
  if (!floatHost) {
    floatHost = document.createElement('div');
    floatHost.id = 'previewFloat';
    document.body.appendChild(floatHost);
  }
  if (el.parentElement !== floatHost) floatHost.appendChild(el);
  return onUnmount || null;
}
function unmountFloat(el) {
  if (el.parentNode) el.parentNode.removeChild(el);
  if (floatHost && !floatHost.childElementCount) {
    floatHost.remove();
    floatHost = null;
  }
}

// Returns { el, show, unmount, start, onDelta, onReasoning }:
//   el      - the pane's DOM node (docked on first show; callers don't
//             place it themselves)
//   show()  - dock the pane (first use) and un-hide it
//   unmount() - take the pane back out of the dock (e.g. when the caller
//             swaps its content away and the pane is no longer relevant)
//   start() - un-hide, clear both sections and the counter (call at the
//             start of each API call - wire it as onCallStart in
//             generate.js opts)
//   onReasoning(piece, full, stats) - thinking-stream callback; pass
//             directly as opts.onReasoning
//   onDelta(piece, full, stats)     - content-stream callback; pass
//             directly as opts.onDelta
//
// stats.tokens (from api.streamChat) is the real generated-token count
// reported by llama-server, so the counter shows tokens rather than a
// character count - a character count says nothing about context usage or
// how far into a token budget the model is.

function tokenLabel(stats) {
  const n = stats?.tokens ?? 0;
  return `${n} ${n === 1 ? 'token' : 'tokens'}`;
}

export function createLivePreview() {
  const wrap = document.createElement('div');
  wrap.className = 'gm-live';
  wrap.innerHTML =
    '<div class="gm-live-head"><span>model output - live</span><span class="gm-live-count"></span></div>' +
    '<pre class="gm-live-reasoning" style="display:none"></pre>' +
    '<pre class="gm-live-text"></pre>';
  const thinkEl = wrap.querySelector('.gm-live-reasoning');
  const textEl = wrap.querySelector('.gm-live-text');
  const countEl = wrap.querySelector('.gm-live-count');

  let mounted = false;   // modal-side dock
  let floated = false;   // non-modal fixed dock
  let dismissed = false; // surface mode: set by unmount(), cleared by start()

  function show() {
    if (hasModal()) {
      // A modal is up - use its side dock, and get out of the float dock
      // if we were there (e.g. a modal opened over the surface mid-run).
      dismissed = false;
      if (floated) { unmountFloat(wrap); floated = false; }
      if (!mounted) {
        mounted = true;
        // The dock drops the pane when its modal layer closes; reset our own
        // state then, so a later generation starts from a clean mount.
        mountModalSide(wrap, () => {
          mounted = false;
          wrap.classList.remove('is-open');
        });
      }
    } else {
      // Surface context: fixed right-side host instead of the modal dock.
      // The dismissed flag is what keeps stray late stream callbacks from
      // resurrecting the pane after an explicit unmount (the old guard was
      // simply "no modal, don't dock" - in surface mode the pane is
      // supposed to live without one, so unmount() has to opt out
      // explicitly and start() back in).
      if (dismissed) return;
      if (mounted) { unmountModalSide(wrap); mounted = false; }
      if (!floated) {
        floated = true;
        mountFloat(wrap, () => {
          floated = false;
          wrap.classList.remove('is-open');
        });
      }
    }
    wrap.classList.add('is-open');
  }

  function unmount() {
    dismissed = true;
    if (mounted) {
      mounted = false;
      unmountModalSide(wrap);
    }
    if (floated) {
      floated = false;
      unmountFloat(wrap);
    }
    wrap.classList.remove('is-open');
  }

  return {
    el: wrap,
    show,
    unmount,
    start() {
      dismissed = false;
      show();
      thinkEl.style.display = 'none';
      thinkEl.classList.remove('gm-live-collapsed');
      thinkEl.textContent = '';
      textEl.textContent = '';
      countEl.textContent = 'waiting...';
    },
    onReasoning(piece, full, stats) {
      show();
      thinkEl.style.display = 'block';
      thinkEl.textContent = full;
      thinkEl.scrollTop = thinkEl.scrollHeight;
      countEl.textContent = `${tokenLabel(stats)} - thinking...`;
    },
    onDelta(piece, full, stats) {
      show();
      if (thinkEl.textContent) thinkEl.classList.add('gm-live-collapsed');
      textEl.textContent = full;
      countEl.textContent = tokenLabel(stats);
      textEl.scrollTop = textEl.scrollHeight;
    },
  };
}
