// Visuals: header entry button + the customization panel-modal. One
// setting per theme - a background image (chosen by uploading a file,
// stored server-side under data/uploads/, or picked from the gallery of
// already-uploaded images) plus an opacity slider. Values persist in
// ui-prefs.json under `backgrounds`, keyed by theme ID, and are applied
// by visuals.js via #backgroundLayer; theme.js swaps backgrounds
// automatically when the theme changes. Uploaded images are deletable;
// deleting the one currently in use also clears the background.

import { store } from '../store.js';
import { getPrefs, savePrefs } from '../prefs.js';
import { api } from '../api.js';
import { applyBackground } from '../visuals.js';
import { getThemeExtras, isExtraEnabled, setExtraEnabled } from './theme-extras.js';
import { openPanelModal } from './panel-modal.js';
import { icon } from './icons.js';
import { toast } from './toast.js';
import { confirmDialog } from './dialog.js';

// Header chrome: the "Visuals" button, rendered into its own slot just
// left of the theme picker. Not part of the nav toolbar and never
// locked - like the theme picker, it only changes presentation.
export function initVisualsEntry(container) {
  container.innerHTML = `
    <button class="btn btn-ghost tool-visuals" title="Customize background and theme extras">
      ${icon('image')}<span>Visuals</span>
    </button>`;
  container.querySelector('.tool-visuals').onclick = () => openPanelModal('Visuals', initVisualsPanel);
}

export function initVisualsPanel(body) {
  body.innerHTML = `
    <div class="visuals-panel">
      <div class="field">
        <span class="field-label">Background image <span class="visuals-theme-tag"></span></span>
        <p class="visuals-hint">One image behind everything, per theme - switching themes switches
        the image with it. Theme surfaces keep their colors, so it shows through wherever the
        theme is transparent.</p>
      </div>
      <div class="visuals-current"></div>
      <input type="file" class="visuals-file" accept="image/png,image/jpeg,image/gif,image/webp" hidden>
      <div class="form-actions">
        <button class="btn visuals-upload">${icon('upload')}<span>Upload image&hellip;</span></button>
        <button class="btn btn-danger visuals-clear" title="Remove this theme's background image">Remove</button>
      </div>
      <div class="field visuals-opacity-field">
        <span class="field-label">Image opacity</span>
        <div class="visuals-opacity-row">
          <input type="range" class="visuals-opacity" min="0" max="100" step="1">
          <span class="visuals-opacity-val"></span>
        </div>
      </div>
      <div class="field visuals-extras-field">
        <span class="field-label">Theme extras</span>
        <p class="visuals-hint">Panels that mount beside the transcript on the play stage, per theme.
        Switched-on extras appear (and disappear) immediately; the choice is saved per theme.</p>
        <div class="visuals-extras"></div>
      </div>
      <div class="field visuals-gallery-field">
        <span class="field-label">Uploaded images</span>
        <div class="visuals-gallery"></div>
      </div>
    </div>
  `;

  const current = body.querySelector('.visuals-current');
  const fileInput = body.querySelector('.visuals-file');
  const uploadBtn = body.querySelector('.visuals-upload');
  const clearBtn = body.querySelector('.visuals-clear');
  const opacityField = body.querySelector('.visuals-opacity-field');
  const opacityInput = body.querySelector('.visuals-opacity');
  const opacityVal = body.querySelector('.visuals-opacity-val');
  const gallery = body.querySelector('.visuals-gallery');

  body.querySelector('.visuals-theme-tag').textContent = `(${store.theme})`;
  const extrasList = body.querySelector('.visuals-extras');

  function renderExtras() {
    const metas = getThemeExtras(store.theme);
    if (!metas.length) {
      extrasList.innerHTML = `<div class="visuals-empty">This theme has no extras</div>`;
      return;
    }
    extrasList.innerHTML = metas.map((meta) => `
      <label class="visuals-extra">
        <input type="checkbox" data-id="${meta.id}" ${isExtraEnabled(store.theme, meta.id) ? 'checked' : ''}>
        <span class="visuals-extra-text">
          <span class="visuals-extra-title">${meta.title}</span>
          <span class="visuals-extra-desc">${meta.description}</span>
        </span>
      </label>
    `).join('');
    for (const check of extrasList.querySelectorAll('input[type="checkbox"]')) {
      check.onchange = () => setExtraEnabled(check.dataset.id, check.checked);
    }
  }
  renderExtras();

  // This theme's background config, or a default-shaped one.
  function getBg() {
    return getPrefs().backgrounds?.[store.theme] || {};
  }

  function currentName() {
    // Uploads are named /api/uploads/<name>; keep the tail for
    // selection highlighting and delete-confirmation wording.
    const url = getBg().url || '';
    return url.startsWith('/api/uploads/') ? url.slice('/api/uploads/'.length) : '';
  }

  // Set (or clear) this theme's image, keeping whatever opacity the theme
  // already had - opacity is a per-theme tuning, not tied to the image.
  function setUrl(url) {
    const cfg = url ? { url, opacity: getBg().opacity ?? 1 } : null;
    persist(cfg);
  }

  function persist(cfg) {
    const prefs = getPrefs();
    const backgrounds = { ...(prefs.backgrounds || {}) };
    if (cfg && cfg.url) backgrounds[store.theme] = cfg;
    else delete backgrounds[store.theme];
    savePrefs({ backgrounds });
    applyBackground(cfg);
    render();
  }

  function render() {
    const cfg = getBg();
    const url = cfg.url || '';
    current.innerHTML = url
      ? `<img class="visuals-thumb" src="${url}" alt="Current background image">`
      : `<div class="visuals-empty">No background image set</div>`;
    clearBtn.disabled = !url;
    opacityField.hidden = !url;
    if (url) {
      opacityInput.value = Math.round((cfg.opacity ?? 1) * 100);
      opacityVal.textContent = `${opacityInput.value}%`;
    }
    renderGallery();
  }

  async function renderGallery() {
    gallery.innerHTML = `<div class="visuals-empty">Loading…</div>`;
    let images = [];
    try {
      ({ images } = await api.listUploads());
    } catch (e) {
      console.error('failed to list uploads', e);
      gallery.innerHTML = `<div class="visuals-empty">Failed to load uploaded images</div>`;
      return;
    }
    if (!images.length) {
      gallery.innerHTML = `<div class="visuals-empty">Nothing uploaded yet</div>`;
      return;
    }
    const active = currentName();
    gallery.innerHTML = images.map((name) => `
      <div class="visuals-pick${name === active ? ' is-active' : ''}" data-name="${name}">
        <img class="visuals-thumb" src="/api/uploads/${name}" alt="${name}" title="${name}">
        <button class="btn btn-icon visuals-delete" title="Delete this image">${icon('trash')}</button>
      </div>
    `).join('');
    for (const item of gallery.querySelectorAll('.visuals-pick')) {
      const name = item.dataset.name;
      item.querySelector('img').onclick = () => setUrl(`/api/uploads/${name}`);
      item.querySelector('.visuals-delete').onclick = async () => {
        const usingIt = name === currentName();
        const ok = await confirmDialog({
          title: 'Delete image',
          message: usingIt
            ? 'This is the current background image. Delete it and clear the background?'
            : 'Delete this uploaded image? This cannot be undone.',
          confirmText: 'Delete',
          danger: true,
        });
        if (!ok) return;
        try {
          await api.deleteUpload(name);
          if (usingIt) persist(null);
          renderGallery();
        } catch (e) {
          console.error('upload delete failed', e);
          toast(`Delete failed: ${e.message}`, 'error');
        }
      };
    }
  }

  uploadBtn.onclick = () => fileInput.click();

  fileInput.onchange = async () => {
    const file = fileInput.files[0];
    fileInput.value = '';
    if (!file) return;
    uploadBtn.disabled = true;
    try {
      const { url } = await api.uploadImage(file);
      setUrl(url);
    } catch (e) {
      console.error('image upload failed', e);
      toast(`Upload failed: ${e.message}`, 'error');
    } finally {
      uploadBtn.disabled = false;
    }
  };

  clearBtn.onclick = () => setUrl('');

  // Live-preview while dragging; persist on release (change fires on
  // keyboard arrows too).
  opacityInput.oninput = () => {
    const url = getBg().url;
    if (!url) return;
    opacityVal.textContent = `${opacityInput.value}%`;
    applyBackground({ url, opacity: opacityInput.value / 100 });
  };
  opacityInput.onchange = () => {
    const url = getBg().url;
    if (!url) return;
    applyBackground({ url, opacity: opacityInput.value / 100 });
    savePrefs({ backgrounds: { ...(getPrefs().backgrounds || {}), [store.theme]: { url, opacity: opacityInput.value / 100 } } });
  };

  render();
}
