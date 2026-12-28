// The ladder editor: lists built-in and custom ladders per kind, lets
// users view prompts on any ladder, duplicate a built-in ladder to start
// customizing, and edit/reorder/delete their own saved ladders directly.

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

const KIND_LABELS = {
  list: 'Pick from list',
  names: 'Name generator',
  text: 'Short text',
  rank: 'Rank options',
  narrow: 'Narrow & pick',
  pool: 'Random roll',
  chance: 'Coin flip',
  presence: 'Scene presence',
  assembly: 'Final assembly',
  style_pass: 'Style rewrite',
};

// Core fields shown directly when a rung is expanded. Kept to what users
// actually edit day-to-day.
const BASIC_FIELDS = {
  list: [
    ['prompt', 'Prompt', 'area', 'What to ask the AI for this step. Use {{sel.<key>}} to reference earlier steps.'],
    ['bounds', 'How many options to pick (min / max)', 'bounds'],
  ],
  names: [
    ['corpusPrompt', 'Step 1 prompt: gather ordinary names (optional)', 'area', 'Leave blank to invent names in a single AI call.'],
    ['prompt', 'Step 2 prompt: invent final names', 'area'],
  ],
  text: [
    ['prompt', 'Prompt', 'area'],
  ],
  rank: [
    ['prompt', 'Prompt', 'area'],
  ],
  narrow: [
    ['enumerate', 'Step 1 prompt: generate candidate list', 'area'],
    ['narrow', 'Step 2 prompt: narrow candidates', 'area'],
  ],
  pool: [
    ['fromPool', 'List to roll from (list key)', 'text', 'Rolls randomly from an earlier step\'s saved list without calling the AI.'],
    ['fromScale', 'Or scale to roll from', 'text'],
  ],
  chance: [
    ['chance', 'Chance of "yes" (0 to 1)', 'number'],
  ],
  presence: [],
  assembly: [
    ['prompt', 'Assembly prompt (prose mode)', 'area'],
    ['promptList', 'Assembly prompt (list mode)', 'area', 'Used when the wizard\'s material toggle is set to list.'],
  ],
  style_pass: [
    ['prompt', 'Rewrite prompt', 'area'],
    ['styleSource', 'Style material', 'select', [
      ['voice+directives', 'Voice + directives'],
      ['voice+openings', 'Voice + sample openings'],
    ]],
  ],
};

// Less-common per-kind options tucked inside each rung's collapsed Advanced
// section, with plain-English labels.
const ADVANCED_FIELDS = {
  list: [
    ['prepend', 'Always-included extra choices (one per line)', 'lines', 'Added to the top of the list alongside the AI\'s options (e.g. "None").'],
    ['excludeNames', 'Avoid names already used in this story', 'check'],
    ['properNounFilter', 'Drop invented proper nouns not in context', 'check'],
    ['preferPool', 'Roll from an existing list instead of asking the AI (list key)', 'text'],
    ['poolFor', 'Save full generated list under key', 'text', 'Lets a later step roll from or narrow this list.'],
    ['recordItemsAs', 'Save list items in history under key', 'text'],
    ['ensureFrom', 'Always include picks from these steps (one key per line)', 'lines'],
  ],
  names: [
    ['excludeRecent', 'Avoid recently used names', 'check'],
    ['excludeSel', 'Avoid names picked by these steps (one key per line)', 'lines'],
    ['excludePools', 'Avoid names from these lists (one key per line)', 'lines'],
    ['roleFilter', 'Drop names that repeat this step\'s role word (step key)', 'text'],
    ['poolFor', 'Save real-name list under key', 'text'],
  ],
  narrow: [
    ['max', 'Keep at most (count)', 'number'],
    ['matchWithin', 'Only trust narrowing if it stayed within the max count', 'check'],
    ['fromPool', 'Narrow an existing list instead of running Step 1 (list key)', 'text'],
    ['excludePick', 'Exclude the pick from this step (step key)', 'text'],
    ['samePick', 'Optionally reuse this step\'s pick instead (step key)', 'text'],
    ['sameChance', 'Reuse chance (0 to 1)', 'number'],
  ],
  assembly: [
    ['profileContext', 'Slop-profile scan context', 'area'],
  ],
  style_pass: [
    ['profileContext', 'Slop-profile scan context', 'area'],
  ],
};

const BLANK_RUNGS = {
  list: { kind: 'list', bounds: [1, 1], prompt: '' },
  names: { kind: 'names', prompt: '' },
  text: { kind: 'text', prompt: '' },
  chance: { kind: 'chance', chance: 0.5 },
};

function labelFor(kind) { return DEFAULT_LADDERS[kind].label; }
function kindLabel(kind) { return KIND_LABELS[kind] || kind; }

export function openLadderEditor({ kind: initialKind } = {}) {
  let kind = KINDS.includes(initialKind) ? initialKind : 'setting';
  let editing = null; // cloned ladder def under edit; saved only on Save
  let cancelled = false;

  const content = document.createElement('div');
  content.innerHTML = `
    <div class="le-list">
      <h3 class="gm-title">Ladders</h3>
      <p class="hint">Built-in ladders are read-only. Duplicate one to create a custom ladder, or edit any of your saved ladders below.</p>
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
        <input class="le-name gm-prompt" placeholder="Ladder name">
      </div>
      <p class="hint">Reorder, add, or edit steps below. Changes are only written to disk when you click Save.</p>
      <details class="le-ref">
        <summary>Placeholders &amp; macros reference</summary>
        <div class="le-ref-body"></div>
      </details>
      <div class="le-rungs"></div>
      <div class="gm-actions">
        <button class="btn le-add-rung">${icon('plus')}<span>Add step</span></button>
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
  const refBodyEl = content.querySelector('.le-ref-body');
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
    renderPlaceholderRef();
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
      badge.textContent = l.isDefault ? 'built-in (read-only)' : l.id;
      row.append(name, badge);

      if (!l.isDefault) {
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'btn btn-primary btn-icon-sm';
        editBtn.textContent = 'edit';
        editBtn.onclick = () => editExistingLadder(l.id);
        row.appendChild(editBtn);
      }

      const view = document.createElement('button');
      view.type = 'button';
      view.className = 'btn btn-ghost btn-icon-sm';
      view.textContent = 'view prompts';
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
            message: 'The ladder file will be removed. Anything already generated with it keeps its saved decisions and falls back to the default ladder if reopened.',
            confirmText: 'Delete', danger: true,
          });
          if (!ok || cancelled) return;
          try {
            await api.deleteLadder(l.id);
            await reload();
            if (!cancelled) renderList();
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

  function editExistingLadder(id) {
    const src = getLadder(kind, id).def;
    showEdit({
      id: src.id,
      kind,
      name: src.name || src.id,
      based_on: src.based_on,
      rungs: structuredClone(src.rungs),
      templates: structuredClone(src.templates || {}),
    });
  }

  function duplicateLadder(sourceId, sourceName) {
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

  // ---- placeholder & macro reference ----

  function renderPlaceholderRef() {
    if (!editing) return;
    const stepKeys = editing.rungs
      .filter((r) => r.kind !== 'assembly' && r.kind !== 'style_pass')
      .map((r) => ({ key: r.key || r.id, label: r.label || r.id }));
    const macros = Object.entries(editing.templates || {});

    refBodyEl.innerHTML = '';

    const basics = document.createElement('div');
    basics.className = 'le-ref-section';
    basics.innerHTML = `
      <div class="le-ref-heading">Built-in placeholders</div>
      <ul class="le-ref-list">
        <li><code>{{desire}}</code> — what the user typed as their starting request (blank if none)</li>
        <li><code>{{context}}</code> — parent setting/premise context (premise, adventure, and character ladders)</li>
        <li><code>{{sel.&lt;key&gt;}}</code> — the choice picked by an earlier step (e.g. <code>{{sel.genre}}</code>)</li>
        <li><code>{{sel.&lt;key&gt; | bullets}}</code> — format a multi-pick step as a bulleted list (also <code>| trim</code>, <code>| lower</code>)</li>
        <li><code>{{#if sel.&lt;key&gt;}}...{{else}}...{{/if}}</code> — include text only when a value is set</li>
      </ul>
    `;
    refBodyEl.appendChild(basics);

    if (macros.length) {
      const mSec = document.createElement('div');
      mSec.className = 'le-ref-section';
      const h = document.createElement('div');
      h.className = 'le-ref-heading';
      h.textContent = 'Macros defined on this ladder';
      const ul = document.createElement('ul');
      ul.className = 'le-ref-list';
      for (const [mKey, mVal] of macros) {
        const li = document.createElement('li');
        const code = document.createElement('code');
        code.textContent = `{{${mKey}}}`;
        const desc = document.createElement('span');
        const preview = String(mVal).replace(/\s+/g, ' ').trim();
        desc.textContent = ` — ${preview.length > 110 ? preview.slice(0, 110) + '…' : preview}`;
        li.append(code, desc);
        ul.appendChild(li);
      }
      mSec.append(h, ul);
      refBodyEl.appendChild(mSec);
    }

    if (stepKeys.length) {
      const sSec = document.createElement('div');
      sSec.className = 'le-ref-section';
      const h = document.createElement('div');
      h.className = 'le-ref-heading';
      h.textContent = 'Step outputs in this ladder';
      const chips = document.createElement('div');
      chips.className = 'le-ref-chips';
      for (const s of stepKeys) {
        const code = document.createElement('code');
        code.textContent = `{{sel.${s.key}}}`;
        code.title = s.label;
        chips.appendChild(code);
      }
      sSec.append(h, chips);
      refBodyEl.appendChild(sSec);
    }
  }

  // ---- read-only prompt viewer for any ladder (defaults included) ----

  function openRungViewer(def, ladderName) {
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <h3 class="gm-title"></h3>
      <p class="hint">What each step sends to the model, in order. Placeholders like <code>{{sel.genre}}</code> and <code>{{desire}}</code> are filled in automatically when the ladder runs.</p>
      <div class="le-view-rungs"></div>
      <div class="gm-actions">
        <button class="btn btn-primary le-view-close">Close</button>
      </div>
    `;
    wrap.querySelector('.gm-title').textContent = `${ladderName} — prompts`;
    const holder = wrap.querySelector('.le-view-rungs');
    for (const block of def.rungs) {
      const card = document.createElement('details');
      card.className = 'ld-rung le-view-rung';
      const sum = document.createElement('summary');
      sum.className = 'ld-rung-label';
      sum.textContent = `${block.label} (${kindLabel(block.kind)})`;
      const pre = document.createElement('pre');
      pre.className = 'le-prompt-pre';
      try {
        pre.textContent = renderPromptPreview(def, block, '', {}, { materialStyle: 'prose', showPlaceholders: true })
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
    if (block.kind === 'chance') return `No AI call — random ${Math.round((block.chance ?? 0.5) * 100)}% yes / no roll.`;
    if (block.kind === 'presence') return 'No AI call — rolls scene-presence outcome using the toggle weights.';
    return 'No AI call.';
  }

  // ---- edit view ----

  function renderRungs() {
    rungsEl.innerHTML = '';
    editing.rungs.forEach((rung, i) => {
      rungsEl.appendChild(renderRungRow(rung, i));
    });
    renderPlaceholderRef();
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
    kindEl.textContent = kindLabel(rung.kind);
    head.append(label, kindEl);
    card.appendChild(head);

    const actions = document.createElement('div');
    actions.className = 'ld-rung-actions';
    actions.append(
      smallBtn('move up', () => moveRung(i, -1)),
      smallBtn('move down', () => moveRung(i, 1)),
      smallBtn('remove', () => {
        if (rung.kind === 'assembly') { toast('The final assembly step cannot be removed.'); return; }
        editing.rungs.splice(i, 1);
        renderRungs();
      }),
    );
    card.appendChild(actions);

    const det = document.createElement('details');
    det.className = 'le-rung-fields';
    const sum = document.createElement('summary');
    sum.textContent = 'Edit step';
    det.appendChild(sum);
    const body = document.createElement('div');
    body.className = 'le-fields';
    det.appendChild(body);

    addField(body, ['label', 'Step title', 'text'], rung, () => {
      label.textContent = `${i + 1}. ${rung.label || rung.id}`;
      renderPlaceholderRef();
    });
    for (const f of BASIC_FIELDS[rung.kind] || []) addField(body, f, rung);
    if (rung.kind === 'presence') addTogglesEditor(body, rung);

    // Advanced options: less-common per-kind settings + internal wiring
    const adv = document.createElement('details');
    adv.className = 'le-adv';
    const advSum = document.createElement('summary');
    advSum.textContent = 'Advanced options';
    adv.appendChild(advSum);
    const advBody = document.createElement('div');
    advBody.className = 'le-fields';
    adv.appendChild(advBody);

    for (const f of ADVANCED_FIELDS[rung.kind] || []) addField(advBody, f, rung);
    addField(advBody, ['id', 'Step key (unique ID, referenced as {{sel.<key>}})', 'text'], rung, renderPlaceholderRef);
    addField(advBody, ['key', 'Output key override (blank = use step key)', 'text'], rung, renderPlaceholderRef);
    addField(advBody, ['decisionsKey', 'Saved-decision key override (blank = use output key)', 'text'], rung);
    addJson(advBody, 'when', 'Only run when (JSON condition, e.g. {"field": "genre", "equals": "sci-fi"})', rung);
    addJson(advBody, 'strip', 'Strip prefix or suffix from chosen text (JSON: {"prefix": "..."} or {"suffix": "..."})', rung);
    addJson(advBody, 'lock', 'Lock to pre-made character field (JSON)', rung);
    addJson(advBody, 'pin', 'Pin to pre-made character field (JSON string)', rung);
    body.appendChild(adv);

    // Prompt preview with placeholders preserved
    const pv = document.createElement('details');
    pv.className = 'le-adv';
    const pvSum = document.createElement('summary');
    pvSum.textContent = 'Preview prompt';
    const pvPre = document.createElement('pre');
    pvPre.className = 'le-prompt-pre';
    pv.ontoggle = () => {
      if (!pv.open) return;
      try {
        pvPre.textContent = renderPromptPreview(editing, rung, '', {}, { materialStyle: 'prose', showPlaceholders: true })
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

  function addField(container, [key, labelText, type, extra], rung, onChange) {
    if (type === 'check') {
      const row = document.createElement('label');
      row.className = 'le-field le-field-check';
      const el = document.createElement('input');
      el.type = 'checkbox';
      el.checked = !!rung[key];
      el.onchange = () => {
        if (!el.checked) delete rung[key];
        else rung[key] = true;
        onChange?.();
      };
      const lab = document.createElement('span');
      lab.className = 'le-field-label';
      lab.textContent = labelText;
      row.append(el, lab);
      container.appendChild(row);
      return;
    }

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
      el.onchange = () => { rung[key] = el.value; onChange?.(); };
    } else if (type === 'lines') {
      el = document.createElement('textarea');
      el.className = 'le-area';
      el.rows = 3;
      el.value = (rung[key] || []).join('\n');
      el.onchange = () => {
        const vals = el.value.split('\n').map((s) => s.trim()).filter(Boolean);
        if (vals.length) rung[key] = vals;
        else delete rung[key];
        onChange?.();
      };
    } else if (type === 'bounds') {
      const wrap = document.createElement('div');
      wrap.className = 'le-bounds';
      const lo = document.createElement('input');
      lo.type = 'number'; lo.min = 0; lo.value = rung[key]?.[0] ?? 1; lo.title = 'Minimum picks';
      const hi = document.createElement('input');
      hi.type = 'number'; hi.min = 0; hi.value = rung[key]?.[1] ?? 1; hi.title = 'Maximum picks';
      const apply = () => {
        const l = Math.max(0, parseInt(lo.value, 10) || 0);
        const h = Math.max(l, parseInt(hi.value, 10) || l);
        rung[key] = [l, h];
        onChange?.();
      };
      lo.onchange = apply;
      hi.onchange = apply;
      wrap.append(lo, hi);
      row.appendChild(wrap);
      container.appendChild(row);
      return;
    } else if (type === 'select') {
      el = document.createElement('select');
      el.className = 'ld-material-select';
      el.innerHTML = extra.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
      el.value = rung[key] ?? extra[0][0];
      el.onchange = () => { rung[key] = el.value; onChange?.(); };
    } else if (type === 'number') {
      el = document.createElement('input');
      el.type = 'number';
      el.step = 'any';
      el.value = rung[key] ?? '';
      el.onchange = () => {
        const v = parseFloat(el.value);
        if (isNaN(v)) delete rung[key];
        else rung[key] = v;
        onChange?.();
      };
    } else {
      el = document.createElement('input');
      el.type = 'text';
      el.className = 'ld-material-select';
      el.value = rung[key] ?? '';
      el.onchange = () => {
        const v = el.value.trim();
        if (v) rung[key] = v;
        else delete rung[key];
        onChange?.();
      };
    }
    el.className += el.className ? ' le-input' : 'le-input';
    row.appendChild(el);
    if (typeof extra === 'string' && extra) {
      const hint = document.createElement('span');
      hint.className = 'hint';
      hint.textContent = extra;
      row.appendChild(hint);
    }
    container.appendChild(row);
  }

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
      if (!v) { delete rung[key]; el.classList.remove('is-bad'); return; }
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

  function addTogglesEditor(container, rung) {
    const wrap = document.createElement('div');
    wrap.className = 'le-field';
    const lab = document.createElement('span');
    lab.className = 'le-field-label';
    lab.textContent = 'Scene presence toggles';
    wrap.appendChild(lab);
    rung.toggles = rung.toggles || [];
    rung.toggles.forEach((t) => {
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

  // ---- add step (palette) ----

  addRungBtn.onclick = () => {
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <h3 class="gm-title"></h3>
      <p class="hint">Copy a step from any ladder of this kind, or start with a blank step.</p>
      <div class="le-palette"></div>
      <div class="gm-actions"><button class="btn btn-primary le-palette-close">Cancel</button></div>
    `;
    wrap.querySelector('.gm-title').textContent = `Add step to "${editing.name}"`;
    const holder = wrap.querySelector('.le-palette');

    const where = document.createElement('div');
    where.className = 'gm-row';
    const wlab = document.createElement('span');
    wlab.className = 'le-field-label';
    wlab.textContent = 'Insert:';
    const wsel = document.createElement('select');
    wsel.className = 'ld-material-select';
    wsel.innerHTML = '<option value="-1">at the top (before step 1)</option>' +
      editing.rungs.map((r, i) => `<option value="${i}">after step ${i + 1} (${r.label || r.id})</option>`).join('');
    where.append(wlab, wsel);
    wrap.insertBefore(where, holder);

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
        kindSpan.textContent = kindLabel(block.kind);
        row.append(strong, ' ', kindSpan);
        row.onclick = () => {
          const copy = structuredClone(block);
          if (editing.rungs.some((r) => r.id === copy.id)) copy.id = uniqueId(copy.id);
          insertRung(copy);
          hideModal();
        };
        holder.appendChild(row);
      }
    }

    const groupLabel = document.createElement('div');
    groupLabel.className = 'le-palette-group';
    groupLabel.textContent = 'Blank steps';
    holder.appendChild(groupLabel);
    for (const [name, tmpl] of Object.entries(BLANK_RUNGS)) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'btn btn-ghost btn-icon-sm le-palette-row';
      const strong = document.createElement('strong');
      strong.textContent = `New ${kindLabel(tmpl.kind).toLowerCase()}`;
      const kindSpan = document.createElement('span');
      kindSpan.className = 'ld-rung-state';
      kindSpan.textContent = kindLabel(tmpl.kind);
      row.append(strong, ' ', kindSpan);
      row.onclick = () => {
        const rung = { ...structuredClone(tmpl), id: uniqueId(name), label: `New ${kindLabel(tmpl.kind).toLowerCase()}` };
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
      toast(`Cannot save — ${errors.length} problem(s):\n${errors.join('\n')}`, 'error');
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
      title: 'Leave without saving?',
      message: 'Any unsaved changes to this ladder will be discarded.',
      confirmText: 'Leave',
    }).then((ok) => { if (ok && !cancelled) showList(); });
  };
  nameEl.onchange = () => { if (editing) editing.name = nameEl.value.trim(); };

  showModal(content, () => { cancelled = true; });
  showList();
}
