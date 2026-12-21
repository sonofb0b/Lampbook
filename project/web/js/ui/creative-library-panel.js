// The Creative Library sections, one init function per library surface
// (mounted by js/ui/library-surface.js).
//
//   Voice           - radio-select (one active voice, or plain default),
//                     arranged as a responsive card grid with technique
//                     text and an exemplar line.
//   Directives      - compact two-column table of short style rules.
//   Seed groups     - responsive grid of word-pool cards, each showing
//                     its words in a dense mini-grid with inline add.
//   Openings        - responsive card grid of curated sample openings.
//   Refinement      - ordered vertical sequence of two-phase cards with
//     steps          Identify and Apply side by side.
//   Reference prose - responsive card grid of human-written baseline
//                     passages with live word counts.
//   Slop profiles   - per-model measured habit records (slop-panel.js).
//
// All edits persist immediately through the creative-library setters
// (background save per keystroke).

import {
  getVoices, setVoices,
  getDirectives, setDirectives,
  getSeedGroups, setSeedGroups,
  getRefinementSteps, setRefinementSteps,
  getOpenings, setOpenings,
  getReferenceProse, setReferenceProse,
  sectionDefaults, missingDefaultCount, restoreSectionDefaults,
} from '../creative-library.js';
import { on } from '../store.js';
import { icon } from './icons.js';
import { confirmDialog } from './dialog.js';
import { toast } from './toast.js';
import { renderSlopProfiles } from './slop-panel.js';

// One init function per library surface. Each mounts its intro copy and
// content host in container, wires its summary + Add button into the
// surface header (headActions), and re-renders on boot-time library load.
// Locking is owned by the surrounding surface (library-surface.js).

export function initLibraryVoices(container, headActions) {
  container.innerHTML = `
    <p class="lib-intro">The prose voice for the whole app, both AI generation and in-play narration. This defines the style of writing. You can only pick one voice at a time. Plain default leaves the model outputs unstyled. The exemplar line matters as much as the technique text because models tend to imitate example prose.</p>
    <div class="clVoices"></div>
  `;
  const host = container.querySelector('.clVoices');
  renderVoices(host, headActions);
  return on('creative-library:changed', () => renderVoices(host, headActions));
}

export function initLibraryDirectives(container, headActions) {
  container.innerHTML = `
    <p class="lib-intro">Short rules or instructions, joined into every prompt when enabled.</p>
    <div class="clDirectives"></div>
  `;
  const host = container.querySelector('.clDirectives');
  renderDirectives(host, headActions);
  return on('creative-library:changed', () => renderDirectives(host, headActions));
}

export function initLibrarySeedGroups(container, headActions) {
  container.innerHTML = `
    <p class="lib-intro">Two words are drawn per generation and fused into one seed phrase ("aqua hills", "velvet revolts") that flavors the result without dictating it. Single evocative words work best; recently drawn words are avoided.</p>
    <div class="clSeeds"></div>
  `;
  const host = container.querySelector('.clSeeds');
  renderSeedGroups(host, headActions);
  return on('creative-library:changed', () => renderSeedGroups(host, headActions));
}

export function initLibraryOpenings(container, headActions) {
  container.innerHTML = `
    <p class="lib-intro">Curated sample openings - the adventure ladder writes its opening narration in the manner of a few randomly chosen enabled samples. It utilizes the perspective, tense, rhythm, and tone of the samples, but not their content.</p>
    <div class="clOpenings"></div>
  `;
  const host = container.querySelector('.clOpenings');
  renderOpenings(host, headActions);
  return on('creative-library:changed', () => renderOpenings(host, headActions));
}

export function initLibraryRefinement(container, headActions) {
  container.innerHTML = `
    <p class="lib-intro">These steps run in order on every draft. The optional Identify pass can find problems and send those findings to the Apply pass. Empty findings skip the step entirely, so make sure to specify what an empty result means.</p>
    <div class="clRefine"></div>
  `;
  const host = container.querySelector('.clRefine');
  renderRefinementSteps(host, headActions);
  return on('creative-library:changed', () => renderRefinementSteps(host, headActions));
}

export function initLibraryReference(container, headActions) {
  container.innerHTML = `
    <p class="lib-intro">Human-written prose passages used as a baseline when measuring what a model overuses. Paste excerpts from writers or stories whose prose you actually like. Nothing here is sent to the model as a prompt, it's compared during slop profile analysis.</p>
    <div class="clReference"></div>
  `;
  const host = container.querySelector('.clReference');
  renderReferenceProse(host, headActions);
  return on('creative-library:changed', () => renderReferenceProse(host, headActions));
}

export function initLibrarySlop(container, headActions) {
  container.innerHTML = `
    <p class="lib-intro">A measured record of habits the current model falls into during play. Detected from unrelated play-register probe scenes or your saved play transcripts, and optionally compared against your Reference Prose. Everything listed here is mechanically scanned and repaired; toggle off or delete anything that isn't actually a bad habit.</p>
    <div class="clSlop"></div>
  `;
  return renderSlopProfiles(container.querySelector('.clSlop'), headActions);
}

// ---- shared helpers ----

function iconBtn(name, title) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn btn-ghost btn-icon btn-icon-sm';
  btn.title = title;
  btn.setAttribute('aria-label', title);
  btn.innerHTML = icon(name);
  return btn;
}

function labeledField(labelText, el) {
  const label = document.createElement('label');
  label.className = 'field';
  const span = document.createElement('span');
  span.className = 'field-label';
  span.textContent = labelText;
  label.append(span, el);
  return label;
}

function countWords(text) {
  const m = String(text || '').trim().match(/\S+/g);
  return m ? m.length : 0;
}

// Confirmation for removing a library entry. Shipped defaults can be
// recovered later with Restore defaults, so the message says so.
async function confirmRemoveEntry(section, kind, item) {
  const label = String(item.label || item.name || '').trim() || 'Untitled';
  const isDefault = sectionDefaults(section).some((d) => d.id === item.id);
  return confirmDialog({
    title: `Delete ${kind} "${label}"?`,
    message: isDefault
      ? 'This is a built-in default. You can get it back later with Restore defaults.'
      : 'This cannot be undone.',
    confirmText: 'Delete',
    danger: true,
  });
}

// Mounts a live status readout + primary "+ Add ..." button in the
// surface's .bcol-head action slot. Returns a setter to update the status
// text without rebuilding the header button. When `restore` is given
// ({ section, redraw }), a "Restore defaults" button appears beside Add
// whenever a shipped default is missing from that section.
function mountHeadActions(headActions, addLabel, onAdd, restore = null) {
  if (!headActions) return () => {};
  headActions.innerHTML = '';
  const stat = document.createElement('span');
  stat.className = 'lib-head-stat';

  let restoreBtn = null;
  if (restore) {
    restoreBtn = document.createElement('button');
    restoreBtn.type = 'button';
    restoreBtn.className = 'btn btn-ghost';
    restoreBtn.title = 'Bring back built-in entries you deleted';
    restoreBtn.onclick = async () => {
      const missing = missingDefaultCount(restore.section);
      if (!missing) return;
      const ok = await confirmDialog({
        title: 'Restore defaults?',
        message: `Adds back ${missing} built-in ${missing === 1 ? 'entry' : 'entries'} you deleted. Your own entries and edits are left alone.`,
        confirmText: 'Restore',
      });
      if (!ok) return;
      const n = restoreSectionDefaults(restore.section);
      if (n) {
        toast(`Restored ${n} default${n === 1 ? '' : 's'}`);
        restore.redraw();
      }
    };
  }

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn';
  btn.innerHTML = `${icon('plus')}<span>${addLabel}</span>`;
  btn.onclick = onAdd;
  if (restoreBtn) headActions.append(stat, restoreBtn, btn);
  else headActions.append(stat, btn);
  return (text) => {
    stat.textContent = text;
    if (restoreBtn) {
      const missing = missingDefaultCount(restore.section);
      restoreBtn.hidden = missing === 0;
      restoreBtn.textContent = `Restore defaults (${missing})`;
    }
  };
}

function focusLastInput(container, selector) {
  const all = container.querySelectorAll(selector);
  const last = all[all.length - 1];
  if (!last) return;
  last.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  last.focus();
}

// ---- voices ----

function renderVoices(el, headActions) {
  const voices = getVoices();

  const updateStat = mountHeadActions(headActions, 'Add voice', () => {
    voices.push({ id: 'voice-' + Date.now(), label: '', text: '', example: '', enabled: false });
    setVoices(voices);
    draw();
    focusLastInput(el, '.lib-card-head input[type="text"]');
  }, { section: 'voices', redraw: draw });

  function refreshStat() {
    const active = voices.find((v) => v.enabled);
    updateStat(active ? `Active: ${active.label || 'Untitled'}` : 'Active: Plain default');
  }

  function draw() {
    el.innerHTML = '';
    const isNone = !voices.some((v) => v.enabled);
    refreshStat();

    const noneBar = document.createElement('label');
    noneBar.className = 'lib-none-bar' + (isNone ? ' is-active' : '');
    const noneCb = document.createElement('input');
    noneCb.type = 'radio';
    noneCb.name = 'cl-voice';
    noneCb.checked = isNone;
    noneCb.onchange = () => {
      voices.forEach((v) => { v.enabled = false; });
      setVoices(voices);
      draw();
    };
    const noneTitle = document.createElement('span');
    noneTitle.className = 'lib-none-title';
    noneTitle.textContent = 'Plain default';
    const noneDesc = document.createElement('span');
    noneDesc.className = 'lib-none-desc';
    noneDesc.textContent = 'No active voice — use the model\u2019s unstyled default.';
    noneBar.append(noneCb, noneTitle, noneDesc);
    el.appendChild(noneBar);

    const grid = document.createElement('div');
    grid.className = 'lib-grid';

    voices.forEach((v) => {
      const card = document.createElement('div');
      card.className = 'lib-card' + (v.enabled ? ' is-active' : '');

      const head = document.createElement('div');
      head.className = 'lib-card-head';
      const cb = document.createElement('input');
      cb.type = 'radio';
      cb.name = 'cl-voice';
      cb.checked = !!v.enabled;
      cb.title = 'Make this the active voice';
      cb.onchange = () => {
        voices.forEach((x) => { x.enabled = x.id === v.id; });
        setVoices(voices);
        draw();
      };
      const label = document.createElement('input');
      label.type = 'text';
      label.className = 'lib-card-title';
      label.value = v.label;
      label.placeholder = 'Voice name';
      label.oninput = () => {
        v.label = label.value;
        setVoices(voices);
        if (v.enabled) refreshStat();
      };
      const rm = iconBtn('close', 'Remove voice');
      rm.onclick = async () => {
        if (!(await confirmRemoveEntry('voices', 'voice', v))) return;
        voices.splice(voices.indexOf(v), 1);
        setVoices(voices);
        draw();
      };
      head.append(cb, label, rm);
      card.appendChild(head);

      const text = document.createElement('textarea');
      text.rows = 4;
      text.value = v.text;
      text.placeholder = 'Briefly give instructions for how the prose should be written';
      text.oninput = () => { v.text = text.value; setVoices(voices); };
      card.appendChild(labeledField('Technique', text));

      const ex = document.createElement('textarea');
      ex.rows = 3;
      ex.className = 'lib-prose';
      ex.value = v.example;
      ex.placeholder = 'One or two lines of prose written in this voice';
      ex.oninput = () => { v.example = ex.value; setVoices(voices); };
      card.appendChild(labeledField('Exemplar line', ex));

      grid.appendChild(card);
    });

    el.appendChild(grid);
  }
  draw();
}

// ---- openings ----

function renderOpenings(el, headActions) {
  const openings = getOpenings();

  const updateStat = mountHeadActions(headActions, 'Add sample', () => {
    openings.push({ id: 'opening-' + Date.now(), label: '', text: '', enabled: true });
    setOpenings(openings);
    draw();
    focusLastInput(el, '.lib-card-head input[type="text"]');
  }, { section: 'openings', redraw: draw });

  function refreshStat() {
    const enabled = openings.filter((o) => o.enabled).length;
    updateStat(`${enabled} / ${openings.length} enabled`);
  }

  function draw() {
    el.innerHTML = '';
    refreshStat();

    const grid = document.createElement('div');
    grid.className = 'lib-grid lib-grid-wide';

    openings.forEach((o) => {
      const card = document.createElement('div');
      card.className = 'lib-card' + (o.enabled ? '' : ' is-off');

      const head = document.createElement('div');
      head.className = 'lib-card-head';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!o.enabled;
      cb.title = 'Include this sample in the assembly exemplars';
      cb.onchange = () => {
        o.enabled = cb.checked;
        card.classList.toggle('is-off', !o.enabled);
        setOpenings(openings);
        refreshStat();
      };
      const label = document.createElement('input');
      label.type = 'text';
      label.className = 'lib-card-title';
      label.value = o.label;
      label.placeholder = 'Sample name';
      label.oninput = () => { o.label = label.value; setOpenings(openings); };
      const wc = document.createElement('span');
      wc.className = 'lib-meta';
      wc.textContent = `${countWords(o.text)}w`;
      const rm = iconBtn('close', 'Remove sample');
      rm.onclick = async () => {
        if (!(await confirmRemoveEntry('openings', 'sample', o))) return;
        openings.splice(openings.indexOf(o), 1);
        setOpenings(openings);
        draw();
      };
      head.append(cb, label, wc, rm);
      card.appendChild(head);

      const text = document.createElement('textarea');
      text.rows = 5;
      text.className = 'lib-prose';
      text.value = o.text;
      text.placeholder = 'Sample opening that the ladder/assembly will copy the manner of';
      text.oninput = () => {
        o.text = text.value;
        wc.textContent = `${countWords(o.text)}w`;
        setOpenings(openings);
      };
      card.appendChild(text);

      grid.appendChild(card);
    });

    el.appendChild(grid);
  }
  draw();
}

// ---- reference prose ----

function renderReferenceProse(el, headActions) {
  const list = getReferenceProse();

  const addPassage = () => {
    list.push({ id: 'ref-' + Date.now(), label: '', text: '', enabled: true });
    setReferenceProse(list);
    draw();
    focusLastInput(el, '.lib-card-head input[type="text"]');
  };

  const updateStat = mountHeadActions(headActions, 'Add passage', addPassage);

  function refreshStat() {
    const enabled = list.filter((r) => r.enabled && String(r.text || '').trim());
    const words = enabled.reduce((n, r) => n + countWords(r.text), 0);
    updateStat(enabled.length
      ? `${enabled.length} enabled \u00b7 ${words.toLocaleString()} words`
      : 'No enabled passages');
  }

  function draw() {
    el.innerHTML = '';
    refreshStat();

    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'b-empty';
      empty.innerHTML = `
        <strong class="b-empty-title">No reference passages yet</strong>
        Paste excerpts of human-written prose you like so slop detection can compare model habits against a real baseline.
        <div class="b-empty-actions"></div>
      `;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-primary';
      btn.innerHTML = `${icon('plus')}<span>Add passage</span>`;
      btn.onclick = addPassage;
      empty.querySelector('.b-empty-actions').appendChild(btn);
      el.appendChild(empty);
      return;
    }

    const stack = document.createElement('div');
    stack.className = 'lib-ref-list';

    list.forEach((r) => {
      const card = document.createElement('div');
      card.className = 'lib-card lib-ref-card' + (r.enabled ? '' : ' is-off');

      const head = document.createElement('div');
      head.className = 'lib-card-head';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!r.enabled;
      cb.title = 'Include this passage in the reference baseline';
      cb.onchange = () => {
        r.enabled = cb.checked;
        card.classList.toggle('is-off', !r.enabled);
        setReferenceProse(list);
        refreshStat();
      };
      const label = document.createElement('input');
      label.type = 'text';
      label.className = 'lib-card-title';
      label.value = r.label || '';
      label.placeholder = 'Source or label (e.g. author / book)';
      label.oninput = () => { r.label = label.value; setReferenceProse(list); };
      const wc = document.createElement('span');
      wc.className = 'lib-meta';
      wc.textContent = `${countWords(r.text)}w`;
      const rm = iconBtn('close', 'Remove passage');
      rm.onclick = async () => {
        if (!(await confirmRemoveEntry('reference', 'passage', r))) return;
        list.splice(list.indexOf(r), 1);
        setReferenceProse(list);
        draw();
      };
      head.append(cb, label, wc, rm);
      card.appendChild(head);

      const text = document.createElement('textarea');
      text.rows = 14;
      text.className = 'lib-prose lib-ref-text';
      text.value = r.text || '';
      text.placeholder = 'Paste human-written prose here';
      text.oninput = () => {
        r.text = text.value;
        wc.textContent = `${countWords(r.text)}w`;
        setReferenceProse(list);
        refreshStat();
      };
      card.appendChild(text);

      stack.appendChild(card);
    });

    el.appendChild(stack);
  }
  draw();
}

// ---- directives ----

function renderDirectives(el, headActions) {
  const directives = getDirectives();

  const updateStat = mountHeadActions(headActions, 'Add rule', () => {
    directives.push({ id: 'dir-' + Date.now(), label: '', text: '', enabled: true });
    setDirectives(directives);
    draw();
    focusLastInput(el, '.lib-dir-label');
  }, { section: 'directives', redraw: draw });

  function refreshStat() {
    const enabled = directives.filter((d) => d.enabled).length;
    updateStat(`${enabled} / ${directives.length} enabled`);
  }

  function draw() {
    el.innerHTML = '';
    refreshStat();

    const list = document.createElement('div');
    list.className = 'lib-dir-list';

    if (directives.length) {
      const colHead = document.createElement('div');
      colHead.className = 'lib-dir-head';
      colHead.innerHTML = '<span></span><span>Label</span><span>Style rule sent to the model</span><span></span>';
      list.appendChild(colHead);
    }

    directives.forEach((d) => {
      const row = document.createElement('div');
      row.className = 'lib-dir-row' + (d.enabled ? '' : ' is-off');

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = d.enabled;
      cb.title = 'Enable this rule';
      cb.onchange = () => {
        d.enabled = cb.checked;
        row.classList.toggle('is-off', !d.enabled);
        setDirectives(directives);
        refreshStat();
      };

      const label = document.createElement('input');
      label.type = 'text';
      label.className = 'lib-dir-label';
      label.value = d.label;
      label.placeholder = 'Label';
      label.oninput = () => { d.label = label.value; setDirectives(directives); };

      const text = document.createElement('input');
      text.type = 'text';
      text.value = d.text;
      text.placeholder = 'Style rule sent to the model';
      text.oninput = () => { d.text = text.value; setDirectives(directives); };

      const rm = iconBtn('close', 'Remove rule');
      rm.onclick = async () => {
        if (!(await confirmRemoveEntry('directives', 'rule', d))) return;
        directives.splice(directives.indexOf(d), 1);
        setDirectives(directives);
        draw();
      };

      row.append(cb, label, text, rm);
      list.appendChild(row);
    });

    el.appendChild(list);
  }
  draw();
}

// ---- seed groups ----

function renderSeedGroups(el, headActions) {
  const groups = getSeedGroups();

  const updateStat = mountHeadActions(headActions, 'Add group', () => {
    groups.push({ id: 'grp-' + Date.now(), name: '', enabled: true, elements: [] });
    setSeedGroups(groups);
    draw();
    focusLastInput(el, '.lib-card-head input[type="text"]');
  }, { section: 'seeds', redraw: draw });

  function refreshStat() {
    const enabled = groups.filter((g) => g.enabled);
    const words = enabled.reduce((n, g) => n + g.elements.filter((w) => String(w || '').trim()).length, 0);
    updateStat(`${enabled.length} / ${groups.length} groups \u00b7 ${words} words`);
  }

  function draw(refocusGroupId = null) {
    el.innerHTML = '';
    refreshStat();

    const grid = document.createElement('div');
    grid.className = 'lib-grid lib-grid-seeds';

    groups.forEach((g) => {
      const card = document.createElement('div');
      card.className = 'lib-card lib-seed-card' + (g.enabled ? '' : ' is-off');

      const head = document.createElement('div');
      head.className = 'lib-card-head';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = g.enabled;
      cb.title = 'Draw seed words from this group';
      cb.onchange = () => {
        g.enabled = cb.checked;
        card.classList.toggle('is-off', !g.enabled);
        setSeedGroups(groups);
        refreshStat();
      };

      const name = document.createElement('input');
      name.type = 'text';
      name.className = 'lib-card-title';
      name.value = g.name;
      name.placeholder = 'group name';
      name.oninput = () => { g.name = name.value; setSeedGroups(groups); };

      const count = document.createElement('span');
      count.className = 'lib-meta';
      const updateCount = () => {
        const n = g.elements.filter((w) => String(w || '').trim()).length;
        count.textContent = `${n}`;
        count.title = `${n} word${n === 1 ? '' : 's'}`;
      };
      updateCount();

      const rmGroup = iconBtn('trash', 'Delete group');
      rmGroup.onclick = async () => {
        if (!(await confirmRemoveEntry('seeds', 'seed group', g))) return;
        groups.splice(groups.indexOf(g), 1);
        setSeedGroups(groups);
        draw();
      };

      head.append(cb, name, count, rmGroup);
      card.appendChild(head);

      const wordsGrid = document.createElement('div');
      wordsGrid.className = 'lib-seed-grid';
      g.elements.forEach((elem, idx) => {
        const cell = document.createElement('div');
        cell.className = 'lib-seed-cell';
        const input = document.createElement('input');
        input.type = 'text';
        input.value = elem;
        input.placeholder = 'word';
        input.oninput = () => {
          g.elements[idx] = input.value;
          setSeedGroups(groups);
          updateCount();
          refreshStat();
        };
        const rm = iconBtn('close', 'Remove word');
        rm.onclick = () => {
          g.elements.splice(idx, 1);
          setSeedGroups(groups);
          draw();
        };
        cell.append(input, rm);
        wordsGrid.appendChild(cell);
      });
      card.appendChild(wordsGrid);

      const addRow = document.createElement('div');
      addRow.className = 'lib-seed-add';
      const addInput = document.createElement('input');
      addInput.type = 'text';
      addInput.dataset.seedAdd = g.id;
      addInput.placeholder = 'add word (or comma-separated list)...';
      const addBtn = iconBtn('plus', 'Add word');
      const commitAdd = () => {
        const parts = addInput.value.split(',').map((s) => s.trim()).filter(Boolean);
        if (!parts.length) return;
        g.elements.push(...parts);
        setSeedGroups(groups);
        draw(g.id);
      };
      addBtn.onclick = commitAdd;
      addInput.onkeydown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commitAdd();
        }
      };
      addRow.append(addInput, addBtn);
      card.appendChild(addRow);

      grid.appendChild(card);
    });

    el.appendChild(grid);

    if (refocusGroupId) {
      const target = el.querySelector(`input[data-seed-add="${CSS.escape(refocusGroupId)}"]`);
      if (target) target.focus();
    }
  }
  draw();
}

// ---- refinement steps ----

function renderRefinementSteps(el, headActions) {
  const steps = getRefinementSteps();

  const updateStat = mountHeadActions(headActions, 'Add step', () => {
    steps.push({ id: 'step-' + Date.now(), label: '', enabled: true, find: '', apply: '' });
    setRefinementSteps(steps);
    draw();
    focusLastInput(el, '.lib-card-head input[type="text"]');
  }, { section: 'refine', redraw: draw });

  function refreshStat() {
    const enabled = steps.filter((s) => s.enabled).length;
    updateStat(`${enabled} / ${steps.length} enabled`);
  }

  function draw() {
    el.innerHTML = '';
    refreshStat();

    const stack = document.createElement('div');
    stack.className = 'lib-steps';

    steps.forEach((step, idx) => {
      const card = document.createElement('div');
      card.className = 'lib-card lib-step-card' + (step.enabled ? '' : ' is-off');

      const head = document.createElement('div');
      head.className = 'lib-card-head';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = step.enabled;
      cb.title = 'Run this step';
      cb.onchange = () => {
        step.enabled = cb.checked;
        card.classList.toggle('is-off', !step.enabled);
        setRefinementSteps(steps);
        refreshStat();
      };

      const num = document.createElement('span');
      num.className = 'lib-step-num';
      num.textContent = `#${idx + 1}`;

      const label = document.createElement('input');
      label.type = 'text';
      label.className = 'lib-card-title';
      label.value = step.label;
      label.placeholder = 'Step name';
      label.oninput = () => { step.label = label.value; setRefinementSteps(steps); };

      const rm = iconBtn('close', 'Remove step');
      rm.onclick = async () => {
        if (!(await confirmRemoveEntry('refine', 'step', step))) return;
        steps.splice(steps.indexOf(step), 1);
        setRefinementSteps(steps);
        draw();
      };

      head.append(cb, num, label, rm);
      card.appendChild(head);

      const cols = document.createElement('div');
      cols.className = 'lib-step-fields';

      const find = document.createElement('textarea');
      find.rows = 4;
      find.value = step.find || '';
      find.placeholder = 'Optional first pass: quote problems to fix. Specify what an empty result means.';
      find.oninput = () => { step.find = find.value; setRefinementSteps(steps); };
      cols.appendChild(labeledField('Identify (optional first pass)', find));

      const apply = document.createElement('textarea');
      apply.rows = 4;
      apply.value = step.apply;
      apply.placeholder = 'What to change, and what must stay word for word';
      apply.oninput = () => { step.apply = apply.value; setRefinementSteps(steps); };
      cols.appendChild(labeledField('Apply', apply));

      card.appendChild(cols);
      stack.appendChild(card);
    });

    el.appendChild(stack);
  }
  draw();
}
