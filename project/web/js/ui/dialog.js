// Styled replacement for native confirm(). Promise-based: the caller
// awaits a boolean. Uses the shared modal stack (modal.js), so a confirm
// can appear on top of another modal - e.g. deleting an item from a panel
// that is itself inside a modal - and backdrop/ESC cancel correctly.

import { showModal, hideModal } from './modal.js';

export function confirmDialog({ title, message, confirmText = 'Confirm', cancelText = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'confirm';
    wrap.innerHTML = `
      <h3 class="confirm-title"></h3>
      <p class="confirm-message"></p>
      <div class="confirm-actions">
        <button class="btn confirm-cancel"></button>
        <button class="btn ${danger ? 'btn-danger' : 'btn-primary'} confirm-ok"></button>
      </div>
    `;
    wrap.querySelector('.confirm-title').textContent = title;
    wrap.querySelector('.confirm-message').textContent = message;
    wrap.querySelector('.confirm-cancel').textContent = cancelText;
    wrap.querySelector('.confirm-ok').textContent = confirmText;

    function done(result) {
      hideModal();
      resolve(result);
    }

    wrap.querySelector('.confirm-cancel').onclick = () => done(false);
    wrap.querySelector('.confirm-ok').onclick = () => done(true);
    showModal(wrap, () => done(false)); // backdrop click / ESC = cancel
  });
}
