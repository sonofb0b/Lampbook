// Toast notifications - replaces native alert() for non-blocking
// feedback (errors, save confirmations, etc). Pure DOM, no dependencies.
// Toasts stack bottom-right, auto-dismiss after `timeout` ms, and can be
// dismissed early by clicking.

let host = null;

function ensureHost() {
  if (host) return;
  host = document.getElementById('toastHost');
  if (!host) {
    host = document.createElement('div');
    host.id = 'toastHost';
    document.body.appendChild(host);
  }
}

export function toast(message, kind = 'info', timeout = 4200) {
  ensureHost();
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.textContent = message;
  el.onclick = dismiss;

  function dismiss() {
    if (!el.parentNode) return;
    el.classList.add('toast-out');
    setTimeout(() => el.remove(), 200);
  }

  host.appendChild(el);
  // Enter transition needs a frame after insertion to animate from.
  requestAnimationFrame(() => el.classList.add('toast-in'));
  if (timeout > 0) setTimeout(dismiss, timeout);
}
