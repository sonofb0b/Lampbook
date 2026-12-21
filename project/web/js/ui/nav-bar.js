// Header chrome: just the toolbar now (world, characters, parameters,
// library). The breadcrumb trail moved out of the header into the
// floating crumb bar (js/ui/crumb-bar.js), which is only visible on the
// three world surfaces - this bar is the map of destinations, the trail
// shows where you are.

import { store, on, isLocked, setCurrentSurface } from '../store.js';
import { openPanelModal } from './panel-modal.js';
import { initCharacterPanel } from './character-panel.js';
import { initParamsPanel } from './params-panel.js';
import { initImageGenPanel } from './image-gen-panel.js';
import { initToolsPanel } from './tools-panel.js';
import { icon } from './icons.js';

export function initNavBar(container) {
  container.innerHTML = `
    <div class="toolbar">
      <button class="btn btn-ghost tool-world" title="Pick a setting (top of the world hierarchy)">${icon('world')}<span>Worlds</span></button>
      <button class="btn btn-ghost tool-characters" title="Manage characters">${icon('person')}<span>Characters</span></button>
      <button class="btn btn-ghost tool-params" title="Sampling parameters, presets, and server connection">${icon('sliders')}<span>Parameters</span></button>
      <button class="btn btn-ghost tool-images" title="Optional image generation & stage visuals">${icon('image')}<span>Images</span></button>
      <button class="btn btn-ghost tool-tools" title="Opt-in native LLM tool calling">${icon('wrench')}<span>Tools</span></button>
      <button class="btn btn-ghost tool-library" title="Writing styles, anti-slop, and more">${icon('library')}<span>Library</span></button>
    </div>
  `;

  container.querySelector('.tool-world').onclick = () => setCurrentSurface('settings');
  container.querySelector('.tool-characters').onclick = () => openPanelModal('Characters', initCharacterPanel);
  container.querySelector('.tool-params').onclick = () => openPanelModal('Parameters', initParamsPanel);
  container.querySelector('.tool-images').onclick = () => openPanelModal('Images', initImageGenPanel);
  container.querySelector('.tool-tools').onclick = () => openPanelModal('Tools', initToolsPanel);
  // The library surfaces (js/ui/library-surface.js) replaced the modal:
  // this reopens the most recently visited section.
  container.querySelector('.tool-library').onclick = () => setCurrentSurface('library:' + (store.lastLibrarySection || 'voices'));

  function render() {
    container.querySelectorAll('.toolbar button').forEach((b) => { b.disabled = isLocked(); });
  }

  render();
  on('lock:changed', render);
}
