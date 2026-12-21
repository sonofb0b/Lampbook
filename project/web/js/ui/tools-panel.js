// Dedicated "Tools" modal: opt-in native LLM tool calling during play,
// including built-in tools and user-created custom tools (HTTP endpoints
// or random roll tables). Separate from the automatic post-turn image
// pipeline.

import { BUILTIN_TOOLS, getToolsConfig, saveToolsConfig } from '../tools.js';
import { getImageGenConfig } from '../image-gen.js';
import { icon } from './icons.js';
import { toast } from './toast.js';

const NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;

export function initToolsPanel(body) {
  const cfg = getToolsConfig();
  const ig = getImageGenConfig();
  let customTools = (cfg.custom || []).map((t) => ({ ...t }));
  let editingId = null;

  body.innerHTML = `
    <div class="imggen-panel">
      <div class="imggen-section">
        <label class="imggen-check imggen-master">
          <input type="checkbox" class="tl-enabled" ${cfg.enabled ? 'checked' : ''}>
          <span><strong>Enable LLM tool calling during play</strong> — sends the selected tool definitions to <code>/v1/chat/completions</code> and runs a tool-call loop if the model invokes one.</span>
        </label>
        <p class="imggen-hint">Requires a model and <code>llama-server</code> setup (<code>--jinja</code>) that supports OpenAI-style tool calls. Keep off for older RP finetunes without tool templates.</p>
      </div>

      <div class="imggen-section">
        <div class="imggen-heading">Built-in tools</div>
        <div class="imggen-checks tl-list"></div>
      </div>

      <div class="imggen-section">
        <div class="imggen-row" style="justify-content: space-between;">
          <div class="imggen-heading">Custom tools</div>
          <button type="button" class="btn tl-add">${icon('plus')}<span>New custom tool</span></button>
        </div>
        <p class="imggen-hint">Create your own tools: call a local/remote HTTP endpoint (proxied through the Go backend, no CORS issues) or roll from a custom random table.</p>
        <div class="tl-custom-list"></div>
        <div class="tl-editor" hidden>
          <div class="imggen-grid-2">
            <label class="field">
              <span class="field-label">Function name</span>
              <input type="text" class="tl-ed-name" placeholder="e.g. lookup_lore">
            </label>
            <label class="field">
              <span class="field-label">Tool type</span>
              <select class="tl-ed-kind">
                <option value="http">HTTP endpoint (POST / GET)</option>
                <option value="table">Random roll table (one entry per line)</option>
              </select>
            </label>
          </div>
          <label class="field">
            <span class="field-label">Description (shown to the model)</span>
            <input type="text" class="tl-ed-desc" placeholder="Explain when and how the model should call this tool">
          </label>
          <div class="imggen-grid-2 tl-ed-http-row">
            <label class="field">
              <span class="field-label">Endpoint URL</span>
              <input type="text" class="tl-ed-url" placeholder="http://127.0.0.1:5000/tool">
            </label>
            <label class="field">
              <span class="field-label">HTTP Method</span>
              <select class="tl-ed-method">
                <option value="POST">POST (JSON body)</option>
                <option value="GET">GET (query params)</option>
              </select>
            </label>
          </div>
          <label class="field tl-ed-table-row" hidden>
            <span class="field-label">Table entries (one outcome per line)</span>
            <textarea class="tl-ed-entries" rows="4" placeholder="A rusted key&#10;A folded letter&#10;Nothing but dust"></textarea>
          </label>
          <label class="field">
            <span class="field-label">Parameters JSON Schema (optional)</span>
            <textarea class="tl-ed-schema" rows="4" placeholder='{"type":"object","properties":{"query":{"type":"string"}},"required":["query"]}'></textarea>
          </label>
          <div class="form-actions">
            <button type="button" class="btn btn-primary tl-ed-save">Save tool</button>
            <button type="button" class="btn tl-ed-cancel">Cancel</button>
          </div>
        </div>
      </div>

      <div class="imggen-section">
        <label class="field" style="max-width: 220px;">
          <span class="field-label">Max tool rounds per turn</span>
          <input type="number" class="tl-rounds" min="1" max="8" value="${Number(cfg.max_rounds) || 3}">
        </label>
      </div>
    </div>
  `;

  const $ = (sel) => body.querySelector(sel);
  const listEl = $('.tl-list');
  const customListEl = $('.tl-custom-list');
  const editorEl = $('.tl-editor');

  const autoImageOn = ig.enabled && (ig.auto_background || ig.auto_action || ig.auto_character);
  const autoWeatherOn = ig.enabled && ig.auto_weather;

  for (const t of BUILTIN_TOOLS) {
    let overlap = '';
    if (t.id === 'generate_image' && autoImageOn) {
      overlap = ' <em class="tl-overlap-note">(Auto image checks are also on — if the model calls this tool on a turn, the post-turn check for that layer is skipped automatically.)</em>';
    } else if (t.id === 'set_weather' && autoWeatherOn) {
      overlap = ' <em class="tl-overlap-note">(Auto weather check is also on — if the model calls this tool on a turn, the post-turn weather check is skipped automatically.)</em>';
    }
    const label = document.createElement('label');
    label.className = 'imggen-check';
    label.innerHTML = `
      <input type="checkbox" class="tl-tool-cb" data-id="${t.id}" ${cfg.tools[t.id] ? 'checked' : ''}>
      <span><strong>${t.title}</strong> (<code>${t.definition.function.name}</code>) — ${t.description}${overlap}</span>
    `;
    listEl.appendChild(label);
  }

  function persistAll() {
    const tools = {};
    body.querySelectorAll('.tl-tool-cb').forEach((cb) => {
      tools[cb.dataset.id] = cb.checked;
    });
    saveToolsConfig({
      enabled: $('.tl-enabled').checked,
      max_rounds: Math.min(8, Math.max(1, Number($('.tl-rounds').value) || 3)),
      tools,
      custom: customTools,
    });
  }

  function syncEditorKind() {
    const isTable = $('.tl-ed-kind').value === 'table';
    $('.tl-ed-http-row').hidden = isTable;
    $('.tl-ed-table-row').hidden = !isTable;
  }

  function openEditor(tool) {
    editingId = tool?.id || null;
    $('.tl-ed-name').value = tool?.name || '';
    $('.tl-ed-kind').value = tool?.kind || 'http';
    $('.tl-ed-desc').value = tool?.description || '';
    $('.tl-ed-url').value = tool?.url || '';
    $('.tl-ed-method').value = tool?.method || 'POST';
    $('.tl-ed-entries').value = tool?.entries || '';
    $('.tl-ed-schema').value = tool?.parameters || '';
    syncEditorKind();
    editorEl.hidden = false;
    $('.tl-ed-name').focus();
  }

  function renderCustomList() {
    customListEl.innerHTML = '';
    if (!customTools.length) {
      customListEl.innerHTML = '<div class="char-img-empty">No custom tools yet.</div>';
      return;
    }
    for (const ct of customTools) {
      const row = document.createElement('div');
      row.className = 'tl-custom-row';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = ct.enabled !== false;
      cb.onchange = () => {
        ct.enabled = cb.checked;
        persistAll();
      };

      const info = document.createElement('div');
      info.className = 'tl-custom-info';
      const title = document.createElement('div');
      const strong = document.createElement('strong');
      const code = document.createElement('code');
      code.textContent = ct.name || '';
      strong.appendChild(code);
      const kindTag = document.createElement('span');
      kindTag.className = 'tl-kind-tag';
      kindTag.textContent = ct.kind === 'table'
        ? 'random table'
        : `${ct.method || 'POST'} ${ct.url || ''}`;
      title.append(strong, ' ', kindTag);
      const desc = document.createElement('div');
      desc.className = 'imggen-hint';
      desc.textContent = ct.description || '';
      info.append(title, desc);

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn btn-icon btn-icon-sm';
      editBtn.title = 'Edit custom tool';
      editBtn.innerHTML = icon('pencil');
      editBtn.onclick = () => openEditor(ct);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-icon btn-icon-sm';
      delBtn.title = 'Delete custom tool';
      delBtn.innerHTML = icon('trash');
      delBtn.onclick = () => {
        customTools = customTools.filter((item) => item.id !== ct.id);
        if (editingId === ct.id) editorEl.hidden = true;
        persistAll();
        renderCustomList();
      };

      row.append(cb, info, editBtn, delBtn);
      customListEl.appendChild(row);
    }
  }

  $('.tl-add').onclick = () => openEditor(null);
  $('.tl-ed-kind').onchange = syncEditorKind;
  $('.tl-ed-cancel').onclick = () => { editorEl.hidden = true; editingId = null; };

  $('.tl-ed-save').onclick = () => {
    const name = $('.tl-ed-name').value.trim();
    if (!NAME_RE.test(name)) {
      toast('Tool name must be 1–64 letters, numbers, underscores, or hyphens', 'error');
      return;
    }
    if (BUILTIN_TOOLS.some((b) => b.definition.function.name === name)) {
      toast(`"${name}" is already a built-in tool name`, 'error');
      return;
    }
    if (customTools.some((c) => c.name === name && c.id !== editingId)) {
      toast(`A custom tool named "${name}" already exists`, 'error');
      return;
    }
    const kind = $('.tl-ed-kind').value;
    const url = $('.tl-ed-url').value.trim();
    const entries = $('.tl-ed-entries').value;
    if (kind === 'http' && !/^https?:\/\//i.test(url)) {
      toast('Endpoint URL must start with http:// or https://', 'error');
      return;
    }
    if (kind === 'table' && !entries.split('\n').some((l) => l.trim())) {
      toast('Add at least one entry to the random table', 'error');
      return;
    }
    const schemaText = $('.tl-ed-schema').value.trim();
    if (schemaText) {
      try {
        const parsed = JSON.parse(schemaText);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Schema must be a JSON object');
        }
      } catch (e) {
        toast('Invalid Parameters JSON Schema: ' + e.message, 'error');
        return;
      }
    }

    const record = {
      id: editingId || ('custom_' + Date.now().toString(36)),
      enabled: true,
      name,
      kind,
      description: $('.tl-ed-desc').value.trim(),
      url,
      method: $('.tl-ed-method').value,
      entries,
      parameters: schemaText,
    };

    if (editingId) {
      const prev = customTools.find((c) => c.id === editingId);
      if (prev) record.enabled = prev.enabled;
      customTools = customTools.map((c) => (c.id === editingId ? record : c));
    } else {
      customTools.push(record);
    }

    editorEl.hidden = true;
    editingId = null;
    persistAll();
    renderCustomList();
    toast(`Saved custom tool "${name}"`);
  };

  $('.tl-enabled').onchange = persistAll;
  $('.tl-rounds').onchange = persistAll;
  listEl.addEventListener('change', persistAll);

  renderCustomList();
}
