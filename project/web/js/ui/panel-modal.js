// Wraps any initXPanel(container) function in a titled modal with a Close
// button. initFn may optionally return a cleanup function (an event-listener
// unsubscribe) - called automatically on close, since panels are recreated
// fresh each time their modal opens.

import { showModal, hideModal } from './modal.js';
import { icon } from './icons.js';

export function openPanelModal(title, initFn) {
  const wrap = document.createElement('div');
  wrap.className = 'panel-modal';
  wrap.innerHTML = `
    <div class="panel-modal-header">
      <h3 class="panel-modal-title"></h3>
      <button class="btn btn-icon panel-modal-close" title="Close">${icon('close')}</button>
    </div>
    <div class="panel-modal-body"></div>
  `;
  wrap.querySelector('.panel-modal-title').textContent = title;
  const body = wrap.querySelector('.panel-modal-body');

  function close() {
    if (typeof cleanup === 'function') cleanup();
    hideModal();
  }

  const cleanup = initFn(body);
  wrap.querySelector('.panel-modal-close').onclick = close;
  showModal(wrap, close);
}
