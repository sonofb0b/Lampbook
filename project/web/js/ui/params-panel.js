import { api } from '../api.js';
import {
  getGenderOptions, getCustomGenders, addCustomGender, removeCustomGender,
  matureModeEnabled, setMatureModeEnabled,
  getPartnerPrefs, setPartnerPrefs,
} from '../prefs.js';
import { NARRATIVE_XTC } from '../samplers.js';
import { store, on } from '../store.js';
import { setControlsDisabled } from './dom-lock.js';
import { icon } from './icons.js';
import { toast } from './toast.js';

const HARDCODED = [
  'temperature', 'top_k', 'top_p', 'min_p', 'repeat_penalty', 'max_tokens',
  'xtc_probability', 'xtc_threshold', 'min_keep', 'top_n_sigma',
  'reasoning_effort', // string param, not numeric - rendered as a dropdown below
];

// Thinking-level knob. The Go backend is a transparent proxy to llama.cpp's
// OpenAI-compatible /v1/chat/completions endpoint, so per the server's
// contract: "none" disables thinking outright, any other value is forwarded
// to the model's jinja template. Empty string = field not sent at all, so
// llama.cpp uses its own default (and non-thinking models are untouched).
const REASONING_LEVELS = ['', 'none', 'low', 'medium', 'high'];
const DEFAULTS = {
  temperature: 0.8, top_k: 40, top_p: 0.95, min_p: 0.05, repeat_penalty: 1.1, max_tokens: 512,
  reasoning_effort: 'none', // default thinking off - user changes it per-session far less often than not
  ...NARRATIVE_XTC, // roleplay chat is narrative generation - defaults to variety on, same as entity/character generation
};

// Module-level state, independent of the DOM entirely. This panel is now
// created and destroyed each time the Parameters modal opens and closes
// (it's no longer a permanently-mounted column) - getCurrentParams() has
// to keep working from chat-panel.js regardless of whether the modal
// happens to be open, and values have to survive closing/reopening it
// rather than resetting to defaults every time. The DOM, when mounted,
// is just a view onto this state - never the source of truth.
let currentValues = { ...DEFAULTS };
let customParams = []; // [{ key, value }] - value kept as a raw string, coerced at read time
let presetsCache = [];

// Working params persist to localStorage so edits survive a relaunch even
// when they were never saved as a preset. Presets on disk stay the
// shareable/curated copy; this is just the user's current working set.
const PARAMS_STORAGE_KEY = 'lampbook-params';

function persistParams() {
  try {
    localStorage.setItem(PARAMS_STORAGE_KEY, JSON.stringify({ values: currentValues, customParams }));
  } catch (e) { console.error('failed to persist params to localStorage', e); }
}

// Restore the last working set over the defaults (if any was saved).
try {
  const saved = JSON.parse(localStorage.getItem(PARAMS_STORAGE_KEY) || 'null');
  if (saved && typeof saved === 'object') {
    if (saved.values && typeof saved.values === 'object') Object.assign(currentValues, saved.values);
    if (Array.isArray(saved.customParams)) customParams = saved.customParams;
  }
} catch (e) { /* corrupt or missing storage - fall back to defaults */ }

function coerceNumericParam(raw) {
  if (raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  return isNaN(n) ? raw : n; // non-numeric strings (reasoning_effort) pass through untouched
}

function parseVal(raw) {
  const t = (raw || '').trim();
  if (t === '') return undefined;
  try { return JSON.parse(t); } catch (e) { return t; }
}

export function initParamsPanel(container) {
  container.innerHTML =
    '<div class="params-grid">' +
    HARDCODED.map((k) => k === 'reasoning_effort'
      ? `<label class="p-field"><span>${k}</span><select class="p-${k}">` +
        REASONING_LEVELS.map((v) => `<option value="${v}">${v === '' ? '(not sent)' : v}</option>`).join('') +
        '</select></label>'
      : `<label class="p-field"><span>${k}</span><input class="p-${k}" type="number" step="0.01"></label>`
    ).join('') +
    `</div>
     <div class="customParams"></div>
     <button class="btn addCustom">${icon('plus')}<span>Add custom param</span></button>
     <div class="presets-row">
       <select class="presetSelect"><option value="">-- load preset --</option></select>
       <input class="presetName" placeholder="preset name">
       <button class="btn savePreset">Save preset</button>
     </div>
     <div class="server-config imggen-panel">
       <div class="imggen-section">
         <div class="imggen-heading">Server connection</div>
         <div class="imggen-grid-2">
           <label class="field">
             <span class="field-label">LLM server host</span>
             <input type="text" class="sc-llama-host" placeholder="localhost" spellcheck="false" autocomplete="off">
           </label>
           <label class="field">
             <span class="field-label">LLM server port</span>
             <input type="number" class="sc-llama-port" min="1" max="65535" placeholder="9931">
           </label>
         </div>
         <div class="imggen-grid-2">
           <label class="field">
             <span class="field-label">Model (router mode / multi-model)</span>
             <div class="imggen-row">
               <select class="sc-llama-model">
                 <option value="">Server default (auto)</option>
               </select>
               <button type="button" class="btn sc-refresh-models" title="Fetch available models from /v1/models">Refresh</button>
             </div>
           </label>
           <label class="field">
             <span class="field-label">Lampbook port</span>
             <input type="number" class="sc-bind-port" min="1" max="65535" placeholder="8000">
           </label>
         </div>
         <p class="imggen-hint">Connects to any local OpenAI-compatible server (/v1/chat/completions), such as llama.cpp. Leave Model on "Server default (auto)" for single-model servers, or pick a specific model when using llama.cpp router mode (model.ini). Host, port, and model changes apply right away; Lampbook's own port takes effect after restarting the app.</p>
         <div class="imggen-row">
           <button type="button" class="btn btn-primary sc-save">Save server settings</button>
           <button type="button" class="btn sc-test">Test connection</button>
           <span class="sc-status"></span>
         </div>
       </div>
       <div class="imggen-section">
         <div class="imggen-heading">Content options</div>
         <div class="field">
           <span class="field-label">Custom genders</span>
           <div class="imggen-row">
             <input type="text" class="sc-custom-gender-input" placeholder="e.g. hermaphrodite, trap, etc.">
             <button type="button" class="btn sc-add-gender">${icon('plus')}<span>Add</span></button>
           </div>
           <div class="imggen-checks sc-custom-genders-list"></div>
           <p class="imggen-hint">Added alongside the built-in options in gender dropdowns and random ladder rolls.</p>
         </div>
         <label class="imggen-check">
           <input type="checkbox" class="sc-mature-mode">
           <span><strong>Enable mature / romance options</strong></span>
         </label>
         <p class="imggen-hint">Off by default. Switches the default ladders to the built-in mature/romance versions, unlocks Slow burn and Escalate pacing modes for Vary beats, and adds a mature/romance probe pack to Slop Profiles.</p>
         <div class="sc-mature-prefs" hidden>
           <div class="field">
             <span class="field-label">Partner / companion preference(s)</span>
             <div class="imggen-checks sc-partner-prefs"></div>
             <p class="imggen-hint">Filters the companion's gender (and so their name and appearance) while mature options are on. Leave all unchecked to allow any.</p>
           </div>
         </div>
       </div>
     </div>`;

  // Populate from current in-memory state, not hardcoded defaults.
  HARDCODED.forEach((k) => {
    const el = container.querySelector(`.p-${k}`);
    el.value = currentValues[k] ?? '';
    // oninput fires on <select> too in every modern browser, so one handler
    // covers both the number inputs and the reasoning_effort dropdown.
    el.oninput = () => { currentValues[k] = el.value; persistParams(); };
  });
  renderCustomParams(container);

  container.querySelector('.addCustom').onclick = () => {
    customParams.push({ key: '', value: '' });
    persistParams();
    renderCustomParams(container);
  };
  container.querySelector('.presetSelect').onchange = (e) => loadPreset(container, e.target.value);
  container.querySelector('.savePreset').onclick = () => savePreset(container);

  refreshPresets(container);
  loadServerConfig(container);
  container.querySelector('.sc-save').onclick = () => saveServerConfig(container);
  container.querySelector('.sc-test').onclick = () => testLlamaServer(container);
  container.querySelector('.sc-refresh-models').onclick = () => refreshServerModels(container, { showStatus: true });

  const matureCb = container.querySelector('.sc-mature-mode');
  const maturePrefsEl = container.querySelector('.sc-mature-prefs');
  const partnerPrefsEl = container.querySelector('.sc-partner-prefs');
  const customGenderInput = container.querySelector('.sc-custom-gender-input');
  const customGendersListEl = container.querySelector('.sc-custom-genders-list');

  function renderPartnerPrefs() {
    const savedPartners = new Set(getPartnerPrefs());
    partnerPrefsEl.innerHTML = '';
    for (const g of getGenderOptions()) {
      const lbl = document.createElement('label');
      lbl.className = 'imggen-check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'sc-partner-cb';
      cb.value = g.id;
      cb.checked = savedPartners.has(g.id);
      cb.onchange = () => {
        const selected = Array.from(partnerPrefsEl.querySelectorAll('.sc-partner-cb'))
          .filter((x) => x.checked).map((x) => x.value);
        setPartnerPrefs(selected);
      };
      const span = document.createElement('span');
      span.textContent = g.plural;
      lbl.append(cb, span);
      partnerPrefsEl.appendChild(lbl);
    }
  }

  function renderCustomGenders() {
    const list = getCustomGenders();
    customGendersListEl.innerHTML = '';
    for (const g of list) {
      const chip = document.createElement('span');
      chip.className = 'var-chip';
      chip.textContent = g + ' ';
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'btn btn-icon btn-icon-sm';
      rm.title = `Remove "${g}"`;
      rm.innerHTML = icon('close');
      rm.onclick = () => {
        removeCustomGender(g);
        renderCustomGenders();
        renderPartnerPrefs();
      };
      chip.appendChild(rm);
      customGendersListEl.appendChild(chip);
    }
  }

  function doAddCustomGender() {
    const val = customGenderInput.value.trim();
    if (!val) return;
    addCustomGender(val);
    customGenderInput.value = '';
    renderCustomGenders();
    renderPartnerPrefs();
  }
  container.querySelector('.sc-add-gender').onclick = doAddCustomGender;
  customGenderInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); doAddCustomGender(); }
  });

  matureCb.checked = matureModeEnabled();
  maturePrefsEl.hidden = !matureCb.checked;
  renderCustomGenders();
  renderPartnerPrefs();

  matureCb.onchange = () => {
    setMatureModeEnabled(matureCb.checked);
    maturePrefsEl.hidden = !matureCb.checked;
    toast(matureCb.checked ? 'Mature / romance options enabled' : 'Mature / romance options hidden');
  };
  // busy alone, not isLocked() - this panel lives inside a modal, and
  // modalOpen becomes true the moment its own modal opens.
  setControlsDisabled(container, store.busy);
  const unsubBusy = on('busy:changed', (busy) => setControlsDisabled(container, busy));
  const unsubGenders = on('prefs:genders-changed', () => { renderCustomGenders(); renderPartnerPrefs(); });
  return () => { unsubBusy(); unsubGenders(); };
}

function renderCustomParams(container) {
  const el = container.querySelector('.customParams');
  el.innerHTML = '';
  customParams.forEach((row, i) => {
    const div = document.createElement('div');
    div.className = 'cp-row';
    const k = document.createElement('input');
    k.placeholder = 'key'; k.value = row.key;
    k.oninput = () => { row.key = k.value; persistParams(); };
    const v = document.createElement('input');
    v.placeholder = 'value'; v.value = row.value;
    v.oninput = () => { row.value = v.value; persistParams(); };
    const rm = document.createElement('button');
    rm.className = 'btn btn-icon btn-icon-sm';
    rm.title = 'Remove';
    rm.innerHTML = icon('close');
    rm.onclick = () => { customParams.splice(i, 1); persistParams(); renderCustomParams(container); };
    div.append(k, v, rm);
    el.appendChild(div);
  });
}

// Called by chat-panel.js on every send, regardless of whether the
// Parameters modal is currently open - reads purely from module state,
// never the DOM, so it works correctly either way.
export function getCurrentParams() {
  const params = {};
  HARDCODED.forEach((k) => {
    const val = coerceNumericParam(currentValues[k]);
    if (val !== undefined) params[k] = val;
  });
  customParams.forEach((row) => {
    const key = (row.key || '').trim();
    if (!key) return;
    const val = parseVal(row.value);
    if (val !== undefined) params[key] = val;
  });
  return params;
}

function applyParams(container, params) {
  // Reset baseline: numeric params go blank (a preset that omits them means
  // "not sent", as before), but reasoning_effort falls back to its default
  // ('none') rather than blank, so loading an old preset without that field
  // doesn't silently re-enable thinking.
  HARDCODED.forEach((k) => { currentValues[k] = k === 'reasoning_effort' ? DEFAULTS.reasoning_effort : ''; });
  customParams = [];
  Object.keys(params || {}).forEach((k) => {
    if (HARDCODED.includes(k)) currentValues[k] = String(params[k]);
    else customParams.push({ key: k, value: String(params[k]) });
  });
  HARDCODED.forEach((k) => {
    const el = container.querySelector(`.p-${k}`);
    if (el) el.value = currentValues[k];
  });
  renderCustomParams(container);
  persistParams();
}

async function refreshPresets(container) {
  const presets = await api.listPresets();
  presetsCache = presets;
  const sel = container.querySelector('.presetSelect');
  sel.innerHTML = '<option value="">-- load preset --</option>' +
    presets.map((p) => `<option value="${p.id}">${p.name}</option>`).join('');
}

function loadPreset(container, id) {
  if (!id) return;
  const p = presetsCache.find((x) => x.id === id);
  if (!p) return;
  applyParams(container, p.params);
  container.querySelector('.presetName').value = p.name;
}

async function savePreset(container) {
  const name = container.querySelector('.presetName').value.trim();
  if (!name) { toast('Preset name required', 'error'); return; }
  const existing = presetsCache.find((p) => p.name === name);
  const id = existing ? existing.id : name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') + '-' + Date.now();
  await api.savePreset({ id, name, params: getCurrentParams() });
  await refreshPresets(container);
  container.querySelector('.presetSelect').value = id;
}

function readServerConfig(container) {
  return {
    llama_host: container.querySelector('.sc-llama-host').value.trim(),
    llama_port: Number(container.querySelector('.sc-llama-port').value),
    llama_model: container.querySelector('.sc-llama-model').value.trim(),
    bind_port: Number(container.querySelector('.sc-bind-port').value),
  };
}

function populateModelSelect(container, models, selectedValue) {
  const sel = container.querySelector('.sc-llama-model');
  if (!sel) return;
  const wanted = selectedValue !== undefined ? selectedValue : sel.value;
  sel.innerHTML = '';
  const autoOpt = document.createElement('option');
  autoOpt.value = '';
  autoOpt.textContent = 'Server default (auto)';
  sel.appendChild(autoOpt);

  const seen = new Set();
  for (const id of models || []) {
    const clean = String(id || '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    const opt = document.createElement('option');
    opt.value = clean;
    opt.textContent = clean;
    sel.appendChild(opt);
  }
  if (wanted && !seen.has(wanted)) {
    const opt = document.createElement('option');
    opt.value = wanted;
    opt.textContent = `${wanted} (saved)`;
    sel.appendChild(opt);
  }
  sel.value = wanted || '';
}

function setServerStatus(container, text, kind) {
  const status = container.querySelector('.sc-status');
  status.textContent = text;
  status.className = 'sc-status' + (kind ? ' ' + kind : '');
}

function validPort(v) {
  return Number.isInteger(v) && v >= 1 && v <= 65535;
}

async function loadServerConfig(container) {
  try {
    const cfg = await api.getConfig();
    const host = container.querySelector('.sc-llama-host');
    if (!host) return;
    host.value = cfg.llama_host || '';
    container.querySelector('.sc-llama-port').value = cfg.llama_port ?? '';
    container.querySelector('.sc-bind-port').value = cfg.bind_port ?? '';
    populateModelSelect(container, [], cfg.llama_model || '');
    refreshServerModels(container, { selectedValue: cfg.llama_model || '', showStatus: false });
  } catch (e) {
    setServerStatus(container, 'Could not load server settings: ' + e.message, 'err');
  }
}

async function refreshServerModels(container, { selectedValue, showStatus = false } = {}) {
  const cfg = readServerConfig(container);
  if (!cfg.llama_host || !validPort(cfg.llama_port)) return;
  if (showStatus) setServerStatus(container, 'Fetching models...', '');
  try {
    const res = await api.testLlamaServer(cfg);
    if (!res.ok) {
      if (showStatus) setServerStatus(container, res.error || 'Could not fetch models', 'err');
      return;
    }
    const list = Array.isArray(res.models) ? res.models : (res.model ? [res.model] : []);
    populateModelSelect(container, list, selectedValue !== undefined ? selectedValue : cfg.llama_model);
    if (showStatus) {
      setServerStatus(container, `Found ${list.length} model${list.length === 1 ? '' : 's'}`, 'ok');
    }
  } catch (e) {
    if (showStatus) setServerStatus(container, e.message, 'err');
  }
}

async function saveServerConfig(container) {
  const cfg = readServerConfig(container);
  if (!cfg.llama_host) { toast('LLM server host is required', 'error'); return; }
  if (!validPort(cfg.llama_port)) { toast('LLM server port must be between 1 and 65535', 'error'); return; }
  if (!validPort(cfg.bind_port)) { toast('Lampbook port must be between 1 and 65535', 'error'); return; }
  setServerStatus(container, 'Saving...', '');
  try {
    const saved = await api.saveConfig(cfg);
    container.querySelector('.sc-llama-host').value = saved.llama_host;
    container.querySelector('.sc-llama-port').value = saved.llama_port;
    container.querySelector('.sc-bind-port').value = saved.bind_port;
    const sel = container.querySelector('.sc-llama-model');
    if (sel) sel.value = saved.llama_model || '';
    setServerStatus(container, 'Saved. Restart Lampbook if you changed its port.', 'ok');
  } catch (e) {
    setServerStatus(container, e.message, 'err');
    toast('Could not save server settings: ' + e.message, 'error');
  }
}

async function testLlamaServer(container) {
  const cfg = readServerConfig(container);
  if (!cfg.llama_host) { toast('LLM server host is required', 'error'); return; }
  if (!validPort(cfg.llama_port)) { toast('LLM server port must be between 1 and 65535', 'error'); return; }
  setServerStatus(container, 'Testing...', '');
  try {
    const res = await api.testLlamaServer(cfg);
    if (res.ok) {
      const list = Array.isArray(res.models) ? res.models : (res.model ? [res.model] : []);
      populateModelSelect(container, list, cfg.llama_model);
      const summary = list.length > 1
        ? `Connected: ${list.length} models available (pick one above)`
        : `Connected: ${res.model || 'model loaded'}`;
      setServerStatus(container, summary, 'ok');
    } else {
      setServerStatus(container, res.error || 'Connection failed', 'err');
    }
  } catch (e) {
    setServerStatus(container, e.message, 'err');
  }
}
