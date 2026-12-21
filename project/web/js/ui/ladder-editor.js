// The ladder EDITOR: lists the ladders (the four immutable defaults plus
// the player's saved files), and edits custom ones. Defaults are viewable
// (full transparency - every rung's prompt is readable) but never
// editable; a custom ladder starts life as a DUPLICATE of a default (or
// of another custom), so the player always has something to fall back on.
//
// Editing covers what a ladder IS: rename, reorder rungs, remove rungs,
// add rungs (copied from a palette of rungs across the kind's ladders,
// or a blank simple rung), and edit the rung's own data - label, prompt
// templates, pick bounds, escape options, chances. Structural plumbing
// (sel keys, decision groups, run conditions, locks) travels with a
// copied rung and is exposed in a per-rung "advanced" section.
//
// Saving validates through the engine (validateLadderDef) and POSTs the
// file; the store reload triggers the open wizards to rebind.

import { api } from '../api.js';
import { store, setLadders } from '../store.js';
import { DEFAULT_LADDERS, MATURE_LADDERS, getLadder, listLaddersFor, validateLadderDef } from '../ladder.js';
import { matureModeEnabled } from '../prefs.js';
import { renderPromptPreview } from '../ladder-engine.js';
import { showModal, hideModal } from './modal.js';
import { confirmDialog } from './dialog.js';
import { toast } from './toast.js';
import { icon } from './icons.js';
import { slug } from '../id.js';

const KINDS = ['setting', 'premise', 'adventure', 'character'];

// Which fields the editor exposes per rung kind. Everything else a rung
// carries (keys, groups, locks, pins, filters) either travels with a
// copied rung unchanged or lives in the advanced section below.
const KIND_FIELDS = {
  list: [
    ['prompt', 'Prompt (what is asked of the model)', 'area'],
    ['bounds', 'Pick bounds (min / max picks)', 'bounds'],
    ['prepend', 'Client-prepended escape options (one per line)', 'lines'],
    ['excludeNames', 'Drop already-taken names from the list', 'check'],
    ['preferPool', 'Roll this sel pool instead of asking (when it exists)', 'text'],
    ['poolFor', 'Record the list into the decisions as', 'text'],
    ['recordItemsAs', 'Record the list items as', 'text'],
    ['ensureFrom', 'Guarantee decided values in (sel paths, one per line)', 'lines'],
    ['properNounFilter', 'Drop invented proper nouns (checked against context)', 'check'],
  ],
  names: [
    ['corpusPrompt', 'Corpus prompt (optional first call: naming tradition, ordinary names, and overused names - empty means one call)', 'area'],
    ['prompt', 'Prompt (the invent step; with a corpus prompt it sees only that list)', 'area'],
    ['excludeRecent', 'Exclude recently used names', 'check'],
    ['excludeSel', 'Exclude these sel values (paths, one per line)', 'lines'],
    ['excludePools', 'Exclude names from these sel pools (one per line)', 'lines'],
    ['roleFilter', 'Drop names carrying a role word (sel path of the role text)', 'text'],
    ['poolFor', 'Record the real-name corpus into the decisions as', 'text'],
  ],
  text: [
    ['prompt', 'Prompt (one prose output)', 'area'],
  ],
  rank: [
    ['prompt', 'Prompt (ranks the closed dimension pool)', 'area'],
  ],
  narrow: [
    ['enumerate', 'Enumerate prompt (asks for the pool)', 'area'],
    ['narrow', 'Narrow prompt (model picks labels from the pool)', 'area'],
    ['max', 'Keep at most', 'number'],
    ['matchWithin', 'Trust the narrowing only if it stayed within max', 'check'],
    ['fromPool', 'Narrow this sel pool instead of enumerating', 'text'],
    ['excludePick', 'Exclude this sel value from the pool', 'text'],
    ['samePick', 'Chance to just reuse this sel value', 'text'],
    ['sameChance', 'Reuse chance (0-1)', 'number'],
  ],
  pool: [
    ['fromPool', 'Roll this sel pool', 'text'],
    ['fromScale', 'Or roll the levels of this scale', 'text'],
  ],
  chance: [
    ['chance', 'Chance of "yes" (0-1)', 'number'],
  ],
  presence: [], // toggles get their own editor below
  assembly: [
    ['prompt', 'Prompt (prose-shaped material)', 'area'],
    ['promptList', 'Prompt (list-shaped material - the wizard\'s material toggle)', 'area'],
    ['profileContext', 'Slop-profile scan context', 'area'],
  ],
  style_pass: [
    ['prompt', 'Rewrite prompt', 'area'],
    ['profileContext', 'Slop-profile scan context', 'area'],
    ['styleSource', 'Style material', 'select', [
      ['voice+directives', 'voice + directives'],
      ['voice+openings', 'voice + sample openings'],
    ]],
  ],
};

// Blank-rung templates for "add rung > new" (the complex kinds are
// copy-only: authoring a narrow/assembly/presence from nothing buys
// nothing over duplicating a working one).
const BLANK_RUNGS = {
  list: { kind: 'list', bounds: [1, 1], prompt: '' },
  names: { kind: 'names', prompt: '' },
  text: { kind: 'text', prompt: '' },
  chance: { kind: 'chance', chance: 0.5 },
};

function labelFor(kind) { return DEFAULT_LADDERS[kind].label; }

export function openLadderEditor({ kind: initialKind } = {}) {
  let kind = KINDS.includes(initialKind) ? initialKind : 'setting';
  let editing = null; // the def under edit (mutated in place, saved on demand)
  let cancelled = false;

  const content = document.createElement('div');
  content.innerHTML = `
    <div class="le-list">
      <h3 class="gm-title">Ladders</h3>
      <p class="hint">A ladder decides one thing at a time, rung by rung, and the final
      text is assembled from those decisions only. The defaults are built in and always
      available; your own ladders are saved as files and can be reordered, edited, or
      deleted freely. Everything a rung asks of the model is viewable on its card.</p>
      <div class="gm-row le-kinds"></div>
      <div class="le-rows"></div>
      <div class="gm-actions">
        <button class="btn le-new">${icon('plus')}<span>New ladder</span></button>
        <button class="btn le-close-editor">Close</button>
      </div>
    </div>
    <div class="le-edit" style="display:none">
      <div class="gm-row le-edit-head">
        <button class="btn le-back">${icon('chevron')}<span>Ladders</span></button>
        <input class="le-name gm-prompt" placeholder="ladder name">
      </div>
      <p class="hint">Drag-free reordering: the arrows move a rung, the trash removes it,
      "add rung" copies one in from any ladder of this kind. A template may reference
      anything earlier rungs decided ({{sel.genre}}) plus the ladder's macros. Validate
      previews the templates; save writes the file.</p>
      <div class="le-rungs"></div>
      <div class="gm-actions">
        <button class="btn le-add-rung">${icon('plus')}<span>Add rung</span></button>
        <span class="le-spacer"></span>
        <button class="btn le-validate">Validate</button>
        <button class="btn btn-primary le-save">Save</button>
      </div>
    </div>
  `;

  const listView = content.querySelector('.le-list');
  const editView = content.querySelector('.le-edit');
  const kindsRow = content.querySelector('.le-kinds');
  const rowsEl = content.querySelector('.le-rows');
  const nameEl = content.querySelector('.le-name');
  const rungsEl = content.querySelector('.le-rungs');
  const addRungBtn = content.querySelector('.le-add-rung');
  const backBtn = content.querySelector('.le-back');

  function close() {
    cancelled = true;
    hideModal();
  }

  function showList() {
    editing = null;
    editView.style.display = 'none';
    listView.style.display = '';
    renderKinds();
    renderList();
  }

  function showEdit(def) {
    editing = def;
    listView.style.display = 'none';
    editView.style.display = '';
    nameEl.value = def.name || '';
    renderRungs();
  }

  // ---- list view ----

  function renderKinds() {
    kindsRow.innerHTML = '';
    for (const k of KINDS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn' + (k === kind ? ' btn-primary' : '');
      b.textContent = `${labelFor(k)} ladders`;
      b.onclick = () => { kind = k; renderKinds(); renderList(); };
      kindsRow.appendChild(b);
    }
  }

  function renderList() {
    rowsEl.innerHTML = '';
    for (const l of listLaddersFor(kind)) {
      const row = document.createElement('div');
      row.className = 'le-row' + (l.isDefault ? ' is-default' : '');
      const name = document.createElement('span');
      name.className = 'le-row-name';
      name.textContent = l.name;
      const badge = document.createElement('span');
      badge.className = 'le-row-badge';
      badge.textContent = l.isDefault ? 'built-in - always available, read-only' : l.id;
      row.append(name, badge);

      const view = document.createElement('button');
      view.type = 'button';
      view.className = 'btn btn-ghost btn-icon-sm';
      view.textContent = l.isDefault ? 'view prompts' : 'view';
      view.onclick = () => {
        const def = getLadder(kind, l.id).def;
        openRungViewer(def, l.name);
      };
      row.appendChild(view);

      const dup = document.createElement('button');
      dup.type = 'button';
      dup.className = 'btn btn-ghost btn-icon-sm';
      dup.textContent = l.isDefault ? 'duplicate to edit' : 'duplicate';
      dup.onclick = () => duplicateLadder(l.id, l.name);
      row.appendChild(dup);

      if (!l.isDefault) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'btn btn-ghost btn-icon-sm';
        del.textContent = 'delete';
        del.onclick = async () => {
          const ok = await confirmDialog({
            title: `Delete "${l.name}"?`,
            message: 'The ladder file is removed. Anything generated with it keeps its decisions record and falls back to the default when reopened. This cannot be undone.',
            confirmText: 'Delete', danger: true,
          });
          if (!ok || cancelled) return;
          try {
            await api.deleteLadder(l.id);
            await reload();
            toast(`Deleted "${l.name}"`);
          } catch (e) { toast(`Failed to delete: ${e.message}`, 'error'); }
        };
        row.appendChild(del);
      }
      rowsEl.appendChild(row);
    }
  }

  content.querySelector('.le-new').onclick = () => duplicateLadder('default', `Default ${labelFor(kind)}`);
  content.querySelector('.le-close-editor').onclick = close;

  async function duplicateLadder(sourceId, sourceName) {
    const src = getLadder(kind, sourceId).def;
    const name = `${sourceName} copy`;
    const def = {
      id: uniqueFileId(name),
      kind,
      name,
      based_on: src.id,
      rungs: structuredClone(src.rungs),
      templates: structuredClone(src.templates || {}),
    };
    showEdit(def);
  }

  function uniqueFileId(base) {
    let id = slug(base) || 'ladder';
    let n = 2;
    while ((store.ladders || []).some((l) => l.id === id)) id = `${slug(base)}-${n++}`;
    return id;
  }

  // ---- read-only prompt viewer for any ladder (defaults included) ----

  function openRungViewer(def, ladderName) {
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <h3 class="gm-title">${ladderName} - rungs</h3>
      <p class="hint">Exactly what each rung asks of the model, in order. Macros are
      expanded where they stand; sel references show as {{sel.field}} until the wizard
      renders them against real decisions.</p>
      <div class="le-view-rungs"></div>
      <div class="gm-actions">
        <button class="btn btn-primary le-view-close">Close</button>
      </div>
    `;
    const holder = wrap.querySelector('.le-view-rungs');
    for (const block of def.rungs) {
      const card = document.createElement('details');
      card.className = 'ld-rung le-view-rung';
      const sum = document.createElement('summary');
      sum.className = 'ld-rung-label';
      sum.textContent = `${block.label} (${block.kind})`;
      const pre = document.createElement('pre');
      pre.className = 'le-prompt-pre';
      try {
        pre.textContent = renderPromptPreview(def, block, '', {}, { materialStyle: 'prose' })
          || describeNoCall(block);
      } catch (e) {
        pre.textContent = `(prompt failed to render: ${e.message})`;
      }
      card.append(sum, pre);
      holder.appendChild(card);
    }
    wrap.querySelector('.le-view-close').onclick = () => hideModal();
    showModal(wrap, () => {});
  }

  function describeNoCall(block) {
    if (block.kind === 'chance') return `No model call - a client coin flip, ${Math.round((block.chance ?? 0.5) * 100)}% yes.`;
    if (block.kind === 'presence') return 'No model call - a client roll over scene-presence outcomes, weights from the toggles.';
    return 'No model call.';
  }

  // ---- edit view ----

  function renderRungs() {
    rungsEl.innerHTML = '';
    editing.rungs.forEach((rung, i) => {
      rungsEl.appendChild(renderRungRow(rung, i));
    });
  }

  function renderRungRow(rung, i) {
    const card = document.createElement('div');
    card.className = 'ld-rung le-rung';

    const head = document.createElement('div');
    head.className = 'ld-rung-head';
    const label = document.createElement('span');
    label.className = 'ld-rung-label';
    label.textContent = `${i + 1}. ${rung.label || rung.id}`;
    const kindEl = document.createElement('span');
    kindEl.className = 'ld-rung-state';
    kindEl.textContent = rung.kind;
    head.append(label, kindEl);
    card.appendChild(head);

    const actions = document.createElement('div');
    actions.className = 'ld-rung-actions';
    actions.append(
      smallBtn('move up', () => moveRung(i, -1)),
      smallBtn('move down', () => moveRung(i, 1)),
      smallBtn('remove', () => {
        if (rung.kind === 'assembly') { toast('The assembly rung cannot be removed - it is what writes the final text'); return; }
        editing.rungs.splice(i, 1);
        renderRungs();
      }),
    );
    card.appendChild(actions);

    const det = document.createElement('details');
    det.className = 'le-rung-fields';
    const sum = document.createElement('summary');
    sum.textContent = 'edit rung';
    det.appendChild(sum);
    const body = document.createElement('div');
    body.className = 'le-fields';
    det.appendChild(body);

    // label + kind-specific fields
    addField(body, ['label', 'Label (shown on the rung card)', 'text'], rung);
    for (const f of KIND_FIELDS[rung.kind] || []) addField(body, f, rung);
    if (rung.kind === 'presence') addTogglesEditor(body, rung);

    // advanced: the structural plumbing a copied rung carries
    const adv = document.createElement('details');
    adv.className = 'le-adv';
    const advSum = document.createElement('summary');
    advSum.textContent = 'advanced (sel keys, conditions)';
    adv.appendChild(advSum);
    const advBody = document.createElement('div');
    advBody.className = 'le-fields';
    adv.appendChild(advBody);
    addField(advBody, ['id', 'Rung id (state key - unique in the ladder)', 'text'], rung);
    addField(advBody, ['key', 'sel field the pick lands in (blank = id)', 'text'], rung);
    addField(advBody, ['decisionsKey', 'decisions-record key (blank = sel field)', 'text'], rung);
    addJson(advBody, 'when', 'Run condition (JSON: {"field": "...", "equals": "..."} | any | all | not)', rung);
    addJson(advBody, 'strip', 'Escape stripping (JSON: {"prefix": "..."} or {"suffix": "..."})', rung);
    addJson(advBody, 'lock', 'Pre-made-cast lock (JSON: {"when": {...}, "valueFrom": "sel.path"} or {"value": "..."})', rung);
    addJson(advBody, 'pin', 'Pre-made-cast pin (JSON string: "presets.player.fields.x")', rung);
    body.appendChild(adv);

    // template syntax + shape preview against an empty sel
    const pv = document.createElement('details');
    pv.className = 'le-adv';
    const pvSum = document.createElement('summary');
    pvSum.textContent = 'preview prompt (empty sel - syntax check)';
    const pvPre = document.createElement('pre');
    pvPre.className = 'le-prompt-pre';
    pv.ontoggle = () => {
      if (!pv.open) return;
      try {
        pvPre.textContent = renderPromptPreview(editing, rung, '', {}, { materialStyle: 'prose' })
          || describeNoCall(rung);
      } catch (e) {
        pvPre.textContent = `(prompt failed to render: ${e.message})`;
      }
    };
    pv.append(pvSum, pvPre);
    body.appendChild(pv);

    card.appendChild(det);
    return card;
  }

  function moveRung(i, delta) {
    const j = i + delta;
    if (j < 0 || j >= editing.rungs.length) return;
    const [rung] = editing.rungs.splice(i, 1);
    editing.rungs.splice(j, 0, rung);
    renderRungs();
  }

  function smallBtn(text, onclick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn btn-ghost btn-icon-sm';
    b.textContent = text;
    b.onclick = onclick;
    return b;
  }

  // One [key, label, type] field wired into the rung object. Mutates the
  // rung in place - the object IS the edit buffer, saved on demand.
  function addField(container, [key, labelText, type, options], rung) {
    const row = document.createElement('label');
    row.className = 'le-field';
    const lab = document.createElement('span');
    lab.className = 'le-field-label';
    lab.textContent = labelText;
    row.appendChild(lab);
    let el;
    if (type === 'area') {
      el = document.createElement('textarea');
      el.className = 'le-area';
      el.rows = Math.min(14, Math.max(4, String(rung[key] ?? '').split('\n').length + 1));
      el.value = rung[key] ?? '';
      el.onchange = () => { rung[key] = el.value; };
    } else if (type === 'lines') {
      el = document.createElement('textarea');
      el.className = 'le-area';
      el.rows = 3;
      el.value = (rung[key] || []).join('\n');
      el.onchange = () => {
        rung[key] = el.value.split('\n').map((s) => s.trim()).filter(Boolean);
      };
    } else if (type === 'bounds') {
      const wrap = document.createElement('div');
      wrap.className = 'le-bounds';
      const lo = document.createElement('input');
      lo.type = 'number'; lo.min = 0; lo.value = rung[key]?.[0] ?? 1;
      const hi = document.createElement('input');
      hi.type = 'number'; hi.min = 0; hi.value = rung[key]?.[1] ?? 1;
      const apply = () => {
        const l = Math.max(0, parseInt(lo.value, 10) || 0);
        const h = Math.max(l, parseInt(hi.value, 10) || l);
        rung[key] = [l, h];
      };
      lo.onchange = apply;
      hi.onchange = apply;
      wrap.append(lo, hi);
      row.appendChild(wrap);
      container.appendChild(row);
      return;
    } else if (type === 'check') {
      el = document.createElement('input');
      el.type = 'checkbox';
      el.checked = !!rung[key];
      el.onchange = () => {
        if (!el.checked) delete rung[key];
        else rung[key] = true;
      };
    } else if (type === 'select') {
      el = document.createElement('select');
      el.className = 'ld-material-select';
      el.innerHTML = options.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
      el.value = rung[key] ?? options[0][0];
      el.onchange = () => { rung[key] = el.value; };
    } else if (type === 'number') {
      el = document.createElement('input');
      el.type = 'number';
      el.step = 'any';
      el.value = rung[key] ?? '';
      el.onchange = () => { rung[key] = parseFloat(el.value); };
    } else {
      el = document.createElement('input');
      el.type = 'text';
      el.className = 'ld-material-select';
      el.value = rung[key] ?? '';
      el.onchange = () => { rung[key] = el.value || undefined; if (rung[key] === undefined) delete rung[key]; };
    }
    if (type !== 'check') el.className += el.className ? ` le-input` : 'le-input';
    row.appendChild(el);
    container.appendChild(row);
  }

  // A JSON-valued field (when conditions, locks, pins) - textarea parsed
  // on change, blank clears.
  function addJson(container, key, labelText, rung) {
    const row = document.createElement('label');
    row.className = 'le-field';
    const lab = document.createElement('span');
    lab.className = 'le-field-label';
    lab.textContent = labelText;
    const el = document.createElement('textarea');
    el.className = 'le-area le-json';
    el.rows = 2;
    el.value = rung[key] === undefined ? '' : JSON.stringify(rung[key]);
    el.onchange = () => {
      const v = el.value.trim();
      if (!v) { delete rung[key]; return; }
      try {
        rung[key] = JSON.parse(v);
        el.classList.remove('is-bad');
      } catch (e) {
        el.classList.add('is-bad');
      }
    };
    row.append(lab, el);
    container.appendChild(row);
  }

  // Presence toggles: label and default editable; ids are fixed (the
  // weight formula reads them).
  function addTogglesEditor(container, rung) {
    const wrap = document.createElement('div');
    wrap.className = 'le-field';
    const lab = document.createElement('span');
    lab.className = 'le-field-label';
    lab.textContent = 'Roll bias toggles (shown on the rung card; ids feed the weight formula)';
    wrap.appendChild(lab);
    rung.toggles = rung.toggles || [];
    rung.toggles.forEach((t, idx) => {
      const row = document.createElement('div');
      row.className = 'le-toggle-row';
      const idEl = document.createElement('span');
      idEl.className = 'le-toggle-id';
      idEl.textContent = t.id;
      const label = document.createElement('input');
      label.type = 'text';
      label.value = t.label;
      label.onchange = () => { t.label = label.value; };
      const def = document.createElement('input');
      def.type = 'checkbox';
      def.checked = !!t.default;
      def.title = 'On by default';
      def.onchange = () => { t.default = def.checked; };
      row.append(idEl, label, def);
      wrap.appendChild(row);
    });
    container.appendChild(wrap);
  }

  // ---- add rung (palette) ----

  addRungBtn.onclick = () => {
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <h3 class="gm-title">Add a rung to "${editing.name}"</h3>
      <p class="hint">Copy a rung in from any ladder of this kind (its prompts and
      mechanics come along), or start a blank one. Rungs are inserted where the picker
      says and can be reordered after.</p>
      <div class="le-palette"></div>
      <div class="gm-actions"><button class="btn btn-primary le-palette-close">Cancel</button></div>
    `;
    const holder = wrap.querySelector('.le-palette');

    // insertion point choice: after rung N (the list reorders after)
    const where = document.createElement('div');
    where.className = 'gm-row';
    const wlab = document.createElement('span');
    wlab.className = 'le-field-label';
    wlab.textContent = 'Insert:';
    const wsel = document.createElement('select');
    wsel.className = 'ld-material-select';
    wsel.innerHTML = '<option value="-1">at the top (before rung 1)</option>' +
      editing.rungs.map((r, i) => `<option value="${i}">after rung ${i + 1} (${r.label})</option>`).join('');
    where.append(wlab, wsel);
    wrap.insertBefore(where, holder);

    // palette: every rung of this kind across defaults + customs
    const sources = [{ ladderName: `Default ${labelFor(kind)}`, def: DEFAULT_LADDERS[kind] }];
    if (matureModeEnabled() && MATURE_LADDERS[kind]) {
      sources.push({ ladderName: MATURE_LADDERS[kind].name, def: MATURE_LADDERS[kind] });
    }
    for (const file of store.ladders || []) {
      if (file.kind !== kind) continue;
      sources.push({ ladderName: file.name || file.id, def: { ...file, id: file.id } });
    }
    for (const src of sources) {
      const groupLabel = document.createElement('div');
      groupLabel.className = 'le-palette-group';
      groupLabel.textContent = src.ladderName;
      holder.appendChild(groupLabel);
      for (const block of src.def.rungs) {
        if (block.kind === 'assembly' || block.kind === 'style_pass') continue;
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'btn btn-ghost btn-icon-sm le-palette-row';
        const strong = document.createElement('strong');
        strong.textContent = block.label || block.id;
        const kindSpan = document.createElement('span');
        kindSpan.className = 'ld-rung-state';
        kindSpan.textContent = block.kind;
        row.append(strong, ' ', kindSpan);
        row.onclick = () => {
          insertRung(structuredClone(block));
          hideModal();
        };
        holder.appendChild(row);
      }
    }
    // blanks
    const groupLabel = document.createElement('div');
    groupLabel.className = 'le-palette-group';
    groupLabel.textContent = 'blank rungs';
    holder.appendChild(groupLabel);
    for (const [name, tmpl] of Object.entries(BLANK_RUNGS)) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'btn btn-ghost btn-icon-sm le-palette-row';
      const strong = document.createElement('strong');
      strong.textContent = `new ${name} rung`;
      const kindSpan = document.createElement('span');
      kindSpan.className = 'ld-rung-state';
      kindSpan.textContent = tmpl.kind;
      row.append(strong, ' ', kindSpan);
      row.onclick = () => {
        const rung = { ...structuredClone(tmpl), id: uniqueId(name), label: `New ${name}` };
        insertRung(rung);
        hideModal();
      };
      holder.appendChild(row);
    }

    function insertRung(rung) {
      const at = parseInt(wsel.value, 10);
      editing.rungs.splice(at + 1, 0, rung);
      renderRungs();
    }

    wrap.querySelector('.le-palette-close').onclick = () => hideModal();
    showModal(wrap, () => {});
  };

  function uniqueId(base) {
    let id = slug(base);
    let n = 2;
    while (editing.rungs.some((r) => r.id === id)) id = `${slug(base)}-${n++}`;
    return id;
  }

  // ---- save ----

  async function save() {
    if (!editing) return;
    editing.name = nameEl.value.trim() || editing.id;
    const errors = validateLadderDef(editing);
    if (errors.length) {
      toast(`Cannot save - ${errors.length} problem(s):\n${errors.join('\n')}`, 'error');
      return;
    }
    try {
      await api.saveLadder({
        id: editing.id,
        kind: editing.kind,
        name: editing.name,
        based_on: editing.based_on,
        rungs: editing.rungs,
        ...(editing.templates && Object.keys(editing.templates).length ? { templates: editing.templates } : {}),
      });
      await reload();
      toast(`Saved "${editing.name}"`);
      showList();
    } catch (e) {
      toast(`Failed to save: ${e.message}`, 'error');
    }
  }

  async function reload() {
    try {
      const files = await api.listLadders();
      setLadders(files);
    } catch (e) {
      console.error('failed to reload ladders', e);
    }
  }

  content.querySelector('.le-save').onclick = save;
  content.querySelector('.le-validate').onclick = () => {
    if (!editing) return;
    editing.name = nameEl.value.trim() || editing.id;
    const errors = validateLadderDef(editing);
    if (errors.length) toast(`Problems:\n${errors.join('\n')}`, 'error');
    else toast('No problems found');
  };
  backBtn.onclick = () => {
    if (!editing) { close(); return; }
    confirmDialog({
      title: 'Leave the editor?',
      message: 'Unsaved changes to this ladder are dropped.',
      confirmText: 'Leave',
    }).then((ok) => { if (ok && !cancelled) showList(); });
  };
  nameEl.onchange = () => { if (editing) editing.name = nameEl.value.trim(); };

  showModal(content, () => { cancelled = true; });
  showList();
}