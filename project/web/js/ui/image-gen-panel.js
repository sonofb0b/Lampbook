// Dedicated "Images" modal: configures the optional image generation
// server (OpenAI-compatible / A1111 / ComfyUI), cutout/transparency
// settings, style/size defaults, and independent auto-generation toggles
// for play (background, weather, action, character).

import { api } from '../api.js';
import { getImageGenConfig, saveImageGenConfig } from '../image-gen.js';
import { toast } from './toast.js';

const BACKEND_DEFAULTS = {
  a1111: 'http://127.0.0.1:7860',
  openai: 'http://127.0.0.1:8081',
  comfyui: 'http://127.0.0.1:8188',
};

function escAttr(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

export function initImageGenPanel(body) {
  const cfg = getImageGenConfig();

  body.innerHTML = `
    <div class="imggen-panel">
      <div class="imggen-section">
        <label class="imggen-check imggen-master">
          <input type="checkbox" class="ig-enabled" ${cfg.enabled ? 'checked' : ''}>
          <span><strong>Enable play image generation</strong> — adds the Stage Art Pane, manual image drawer on messages, and optional auto-checks after each turn.</span>
        </label>
      </div>

      <div class="imggen-section">
        <div class="imggen-heading">Image Server</div>
        <div class="imggen-grid-2">
          <label class="field">
            <span class="field-label">Backend</span>
            <select class="ig-backend">
              <option value="a1111" ${cfg.backend === 'a1111' ? 'selected' : ''}>Automatic1111 / Forge</option>
              <option value="openai" ${cfg.backend === 'openai' ? 'selected' : ''}>OpenAI-compatible / sd-server</option>
              <option value="comfyui" ${cfg.backend === 'comfyui' ? 'selected' : ''}>ComfyUI (API workflow)</option>
            </select>
          </label>
          <label class="field">
            <span class="field-label">Server URL</span>
            <input type="text" class="ig-url" value="${escAttr(cfg.server_url)}" placeholder="http://127.0.0.1:7860">
          </label>
        </div>

        <div class="imggen-row">
          <button type="button" class="btn ig-test">Test connection</button>
          <span class="ig-test-status"></span>
        </div>

        <div class="imggen-grid-2 ig-only-openai">
          <label class="field">
            <span class="field-label">Model (optional)</span>
            <input type="text" class="ig-model" value="${escAttr(cfg.model)}" placeholder="Leave blank for server default">
          </label>
          <label class="field">
            <span class="field-label">API key (optional)</span>
            <input type="password" class="ig-apikey" value="${escAttr(cfg.api_key)}" placeholder="Bearer token if required">
          </label>
        </div>

        <div class="imggen-grid-3 ig-only-a1111">
          <label class="field">
            <span class="field-label">Steps</span>
            <input type="number" class="ig-steps" min="1" max="150" value="${Number(cfg.steps) || 25}">
          </label>
          <label class="field">
            <span class="field-label">CFG Scale</span>
            <input type="number" class="ig-cfg" min="1" max="30" step="0.5" value="${Number(cfg.cfg_scale) || 7}">
          </label>
          <label class="field">
            <span class="field-label">Sampler (optional)</span>
            <input type="text" class="ig-sampler" value="${escAttr(cfg.sampler)}" placeholder="e.g. Euler a">
          </label>
        </div>

        <div class="imggen-grid-2 ig-ref-row">
          <label class="field">
            <span class="field-label">Character reference image mode</span>
            <select class="ig-ref-mode">
              <option value="auto" ${cfg.ref_mode === 'auto' ? 'selected' : ''}>Auto (ComfyUI {{ref_image}}, text-only on others)</option>
              <option value="img2img" ${cfg.ref_mode === 'img2img' ? 'selected' : ''}>A1111 img2img (init_images)</option>
              <option value="edits" ${cfg.ref_mode === 'edits' ? 'selected' : ''}>OpenAI /v1/images/edits</option>
              <option value="none" ${cfg.ref_mode === 'none' ? 'selected' : ''}>Text description only (never upload ref)</option>
            </select>
          </label>
          <label class="field ig-denoise-wrap">
            <span class="field-label">img2img Denoising</span>
            <input type="number" class="ig-denoising" min="0.1" max="1" step="0.05" value="${Number(cfg.denoising) || 0.65}">
          </label>
        </div>

        <div class="ig-only-comfy">
          <label class="field">
            <span class="field-label">ComfyUI Workflow JSON (API format)</span>
            <p class="imggen-hint">Export via ComfyUI "Save (API Format)". Use placeholders <code>{{prompt}}</code>, <code>{{negative_prompt}}</code>, <code>{{seed}}</code>, <code>{{width}}</code>, <code>{{height}}</code>, and <code>{{ref_image}}</code>.</p>
            <textarea class="ig-comfy-wf" rows="6" placeholder='{"3": {"class_type": "KSampler", ...}}'></textarea>
          </label>
          <label class="field">
            <span class="field-label">ComfyUI Reference-Image Workflow JSON (optional)</span>
            <p class="imggen-hint">If provided, used instead of the default workflow whenever a character has a reference image (uploads the image and fills <code>{{ref_image}}</code>).</p>
            <textarea class="ig-comfy-ref-wf" rows="4" placeholder="Optional workflow with LoadImage + IP-Adapter / Kontext / PulID"></textarea>
          </label>
        </div>
      </div>

      <div class="imggen-section">
        <div class="imggen-heading">Auto-generation during play</div>
        <p class="imggen-hint">Each enabled option runs a small focused check after an assistant reply finishes. Action takes priority over Character portrait on the same turn.</p>
        <div class="imggen-checks">
          <label class="imggen-check">
            <input type="checkbox" class="ig-auto-bg" ${cfg.auto_background ? 'checked' : ''}>
            <span><strong>Auto-generate backgrounds</strong> when the scene location changes</span>
          </label>
          <label class="imggen-check">
            <input type="checkbox" class="ig-auto-weather" ${cfg.auto_weather ? 'checked' : ''}>
            <span><strong>Auto-update weather overlay</strong> (rain, snow, fog, embers, storm)<br><span class="hint">Weather overlay auto-update does not require an image server.</span></span>
          </label>
          <label class="imggen-check">
            <input type="checkbox" class="ig-auto-action" ${cfg.auto_action ? 'checked' : ''}>
            <span><strong>Auto-generate action art</strong> when a noteworthy physical action or interaction occurs</span>
          </label>
          <label class="imggen-check">
            <input type="checkbox" class="ig-auto-char" ${cfg.auto_character ? 'checked' : ''}>
            <span><strong>Auto-generate character art</strong> when another named character is present (and no action art was generated)</span>
          </label>
        </div>
      </div>

      <div class="imggen-section">
        <div class="imggen-heading">Dimensions &amp; Style</div>
        <div class="imggen-grid-4">
          <label class="field">
            <span class="field-label">BG Width</span>
            <input type="number" class="ig-bg-w" min="256" max="2048" step="64" value="${Number(cfg.bg_width) || 1024}">
          </label>
          <label class="field">
            <span class="field-label">BG Height</span>
            <input type="number" class="ig-bg-h" min="256" max="2048" step="64" value="${Number(cfg.bg_height) || 576}">
          </label>
          <label class="field">
            <span class="field-label">FG Width</span>
            <input type="number" class="ig-fg-w" min="256" max="2048" step="64" value="${Number(cfg.fg_width) || 640}">
          </label>
          <label class="field">
            <span class="field-label">FG Height</span>
            <input type="number" class="ig-fg-h" min="256" max="2048" step="64" value="${Number(cfg.fg_height) || 896}">
          </label>
        </div>
        <div class="imggen-grid-2">
          <label class="field">
            <span class="field-label">Style prefix (prepended to all prompts)</span>
            <input type="text" class="ig-style" value="${escAttr(cfg.style_prefix)}" placeholder="e.g. painterly illustration, soft lighting">
          </label>
          <label class="field">
            <span class="field-label">Negative prompt</span>
            <input type="text" class="ig-neg" value="${escAttr(cfg.negative_prompt)}" placeholder="e.g. text, watermark, blurry">
          </label>
        </div>
      </div>

      <div class="imggen-section">
        <div class="imggen-heading">Foreground Transparency &amp; Layout</div>
        <label class="imggen-check">
          <input type="checkbox" class="ig-cutout" ${cfg.cutout ? 'checked' : ''}>
          <span><strong>Auto-cutout foreground images</strong> — strips solid backdrop via corner flood-fill so action &amp; character art overlays cleanly on the background. Images that already have transparency (e.g. ComfyUI RMBG) are kept untouched.</span>
        </label>
        <div class="imggen-grid-3 ig-cutout-opts">
          <label class="field">
            <span class="field-label">Backdrop prompt suffix</span>
            <input type="text" class="ig-cutout-prompt" value="${escAttr(cfg.cutout_prompt)}" placeholder="solid bright green background, isolated subject">
          </label>
          <label class="field">
            <span class="field-label">Key color (#rrggbb or auto)</span>
            <input type="text" class="ig-cutout-color" value="${escAttr(cfg.cutout_color)}" placeholder="#00ff00 or auto">
          </label>
          <label class="field">
            <span class="field-label">Color tolerance (<span class="ig-tol-val">${Number(cfg.cutout_tolerance) || 48}</span>)</span>
            <input type="range" class="ig-cutout-tol" min="10" max="120" step="2" value="${Number(cfg.cutout_tolerance) || 48}">
          </label>
        </div>
        <div class="imggen-grid-2">
          <label class="field">
            <span class="field-label">Stage Art Pane position</span>
            <select class="ig-pane-side">
              <option value="left" ${cfg.pane_side !== 'right' ? 'selected' : ''}>Left of transcript</option>
              <option value="right" ${cfg.pane_side === 'right' ? 'selected' : ''}>Right of transcript</option>
            </select>
          </label>
        </div>
      </div>
    </div>
  `;

  const $ = (sel) => body.querySelector(sel);
  $('.ig-comfy-wf').value = cfg.comfy_workflow || '';
  $('.ig-comfy-ref-wf').value = cfg.comfy_ref_workflow || '';

  function syncVisibility() {
    const b = $('.ig-backend').value;
    $('.ig-only-openai').hidden = b !== 'openai';
    $('.ig-only-a1111').hidden = b !== 'a1111';
    $('.ig-only-comfy').hidden = b !== 'comfyui';
    $('.ig-denoise-wrap').hidden = $('.ig-ref-mode').value !== 'img2img';
    $('.ig-cutout-opts').hidden = !$('.ig-cutout').checked;
  }
  syncVisibility();

  let saveTimer = null;
  function collectAndSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveImageGenConfig({
        enabled: $('.ig-enabled').checked,
        backend: $('.ig-backend').value,
        server_url: $('.ig-url').value.trim(),
        api_key: $('.ig-apikey').value,
        model: $('.ig-model').value.trim(),
        steps: Number($('.ig-steps').value) || 25,
        cfg_scale: Number($('.ig-cfg').value) || 7,
        sampler: $('.ig-sampler').value.trim(),
        comfy_workflow: $('.ig-comfy-wf').value,
        comfy_ref_workflow: $('.ig-comfy-ref-wf').value,
        ref_mode: $('.ig-ref-mode').value,
        denoising: Number($('.ig-denoising').value) || 0.65,
        bg_width: Number($('.ig-bg-w').value) || 1024,
        bg_height: Number($('.ig-bg-h').value) || 576,
        fg_width: Number($('.ig-fg-w').value) || 640,
        fg_height: Number($('.ig-fg-h').value) || 896,
        style_prefix: $('.ig-style').value,
        negative_prompt: $('.ig-neg').value,
        cutout: $('.ig-cutout').checked,
        cutout_color: $('.ig-cutout-color').value.trim() || 'auto',
        cutout_prompt: $('.ig-cutout-prompt').value,
        cutout_tolerance: Number($('.ig-cutout-tol').value) || 48,
        auto_background: $('.ig-auto-bg').checked,
        auto_weather: $('.ig-auto-weather').checked,
        auto_action: $('.ig-auto-action').checked,
        auto_character: $('.ig-auto-char').checked,
        pane_side: $('.ig-pane-side').value,
      });
    }, 150);
  }

  $('.ig-backend').onchange = () => {
    const b = $('.ig-backend').value;
    const urlInput = $('.ig-url');
    const cur = urlInput.value.trim();
    if (!cur || Object.values(BACKEND_DEFAULTS).includes(cur)) {
      urlInput.value = BACKEND_DEFAULTS[b] || '';
    }
    syncVisibility();
    collectAndSave();
  };

  $('.ig-ref-mode').onchange = () => { syncVisibility(); collectAndSave(); };
  $('.ig-cutout').onchange = () => { syncVisibility(); collectAndSave(); };
  $('.ig-cutout-tol').oninput = () => {
    $('.ig-tol-val').textContent = $('.ig-cutout-tol').value;
    collectAndSave();
  };

  body.addEventListener('change', collectAndSave);
  body.addEventListener('input', collectAndSave);

  $('.ig-test').onclick = async () => {
    const status = $('.ig-test-status');
    status.textContent = 'Testing...';
    status.className = 'ig-test-status';
    try {
      const res = await api.testImageBackend({
        backend: $('.ig-backend').value,
        server_url: $('.ig-url').value.trim(),
        api_key: $('.ig-apikey').value,
      });
      if (res.ok) {
        status.textContent = res.detail || 'Connected';
        status.className = 'ig-test-status ok';
      } else {
        status.textContent = res.error || 'Connection failed';
        status.className = 'ig-test-status err';
      }
    } catch (e) {
      status.textContent = e.message;
      status.className = 'ig-test-status err';
      toast('Image server test failed: ' + e.message, 'error');
    }
  };
}
