// Slop profiles section of the Creative Library.
//
// Everything shown on a profile card is mechanically scannable and
// repairable — no "display only" readouts.

import {
  getProfiles, setActiveProfile,
  updateProfile, deleteProfile, createBlankProfile,
  detectSlopProfile, detectPlayProfile, BUILTIN_PATTERNS,
} from '../slop-profiles.js';
import { getEnabledReferenceProse } from '../creative-library.js';
import { matureModeEnabled } from '../prefs.js';
import { store, on, setCurrentSurface } from '../store.js';
import { api, abortGeneration } from '../api.js';
import { icon } from './icons.js';
import { confirmDialog } from './dialog.js';
import { openInteractiveProbeModal } from './slop-probe-modal.js';

function iconBtn(name, title) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn btn-ghost btn-icon btn-icon-sm';
  b.innerHTML = icon(name);
  b.title = title;
  b.setAttribute('aria-label', title);
  return b;
}

function labeledField(labelText, control) {
  const wrap = document.createElement('label');
  wrap.className = 'field';
  const span = document.createElement('span');
  span.className = 'field-label';
  span.textContent = labelText;
  wrap.append(span, control);
  return wrap;
}

export function renderSlopProfiles(el, headActions) {
  let statusText = '';
  let selectedPack = 'standard';

  function updateHead(profiles) {
    if (!headActions) return;
    headActions.innerHTML = '';
    const active = profiles.find((p) => p.id === store.slopProfiles.active_id);
    const stat = document.createElement('span');
    stat.className = 'lib-head-stat';
    stat.textContent = active
      ? `Active: ${active.label || active.id}`
      : 'Active: None';
    headActions.appendChild(stat);
  }

  function draw() {
    const profiles = getProfiles();
    const activeId = store.slopProfiles.active_id || '';
    updateHead(profiles);
    el.innerHTML = '';

    // ---- top control panel ----
    const toolbar = document.createElement('div');
    toolbar.className = 'sp-toolbar';

    // Row 1: active profile picker + reference prose baseline readout
    const topRow = document.createElement('div');
    topRow.className = 'sp-top-row';

    const pickerWrap = document.createElement('label');
    pickerWrap.className = 'sp-picker';
    const pickerLbl = document.createElement('span');
    pickerLbl.className = 'field-label';
    pickerLbl.textContent = 'Active profile';
    const sel = document.createElement('select');
    const noneOpt = document.createElement('option');
    noneOpt.value = '';
    noneOpt.textContent = 'None — no slop enforcement';
    sel.appendChild(noneOpt);
    profiles.forEach((p) => {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.label || p.id;
      sel.appendChild(opt);
    });
    sel.value = activeId;
    sel.onchange = () => setActiveProfile(sel.value || null);
    pickerWrap.append(pickerLbl, sel);
    topRow.appendChild(pickerWrap);

    const refTexts = getEnabledReferenceProse();
    const refWords = refTexts.reduce((n, t) => n + (t.match(/\S+/g)?.length || 0), 0);
    const refNote = document.createElement('div');
    refNote.className = 'sp-ref-note';
    if (refTexts.length) {
      refNote.textContent = `Reference baseline: ${refTexts.length} passage${refTexts.length === 1 ? '' : 's'} (${refWords.toLocaleString()} words)`;
    } else {
      const txt = document.createElement('span');
      txt.textContent = 'Reference baseline: none (cross-scene repetition only)';
      const refLink = document.createElement('button');
      refLink.type = 'button';
      refLink.className = 'btn btn-ghost';
      refLink.textContent = 'Add reference prose';
      refLink.onclick = () => setCurrentSurface('library:reference');
      refNote.append(txt, refLink);
    }
    topRow.appendChild(refNote);
    toolbar.appendChild(topRow);

    // Row 2: detection controls
    const detectRow = document.createElement('div');
    detectRow.className = 'sp-detect';
    const label = document.createElement('input');
    label.type = 'text';
    label.placeholder = 'new profile label (e.g. model name)';

    let packSelect = null;
    if (matureModeEnabled()) {
      packSelect = document.createElement('select');
      packSelect.className = 'sp-pack-select';
      packSelect.title = 'Choose which probe scenes to run';
      packSelect.innerHTML =
        '<option value="standard">Standard probes</option>' +
        '<option value="mature">Mature / romance probes</option>';
      packSelect.value = selectedPack;
      packSelect.onchange = () => { selectedPack = packSelect.value; };
    } else {
      selectedPack = 'standard';
    }

    const quickBtn = document.createElement('button');
    quickBtn.type = 'button';
    quickBtn.className = 'btn btn-primary';
    quickBtn.textContent = 'Quick detect';
    quickBtn.title = 'Run play-register probes automatically in parallel';

    const interactiveBtn = document.createElement('button');
    interactiveBtn.type = 'button';
    interactiveBtn.className = 'btn';
    interactiveBtn.textContent = 'Interactive detect';
    interactiveBtn.title = 'Step through probe scenes yourself while previous replies generate in the background';

    const blankBtn = document.createElement('button');
    blankBtn.type = 'button';
    blankBtn.className = 'btn btn-ghost';
    blankBtn.innerHTML = `${icon('plus')}<span>New blank</span>`;
    blankBtn.title = 'Create an empty profile to curate manually or populate from play transcripts';

    if (packSelect) detectRow.append(label, packSelect, quickBtn, interactiveBtn, blankBtn);
    else detectRow.append(label, quickBtn, interactiveBtn, blankBtn);
    toolbar.appendChild(detectRow);

    const status = document.createElement('div');
    status.className = 'hint sp-status';
    status.textContent = statusText;
    status.hidden = !statusText;
    toolbar.appendChild(status);

    let running = false;
    let cancelled = false;
    quickBtn.onclick = async () => {
      if (running) {
        cancelled = true;
        abortGeneration();
        return;
      }
      running = true;
      cancelled = false;
      quickBtn.textContent = 'Cancel';
      interactiveBtn.disabled = true;
      status.hidden = false;
      try {
        const profile = await detectSlopProfile({
          label: label.value.trim(),
          pack: selectedPack,
          onProgress: (done, total) => {
            statusText = `probed ${done} of ${total} scenes...`;
            status.textContent = statusText;
          },
        });
        statusText = `saved "${profile.label}" — ${profile.phrases.length} phrase(s), ${profile.patterns.length} pattern(s) — now active`;
      } catch (e) {
        if (cancelled || e.name === 'AbortError') statusText = 'detection cancelled';
        else { statusText = 'detection failed: ' + e.message; console.error('slop detection failed', e); }
      } finally {
        running = false;
        draw();
      }
    };

    interactiveBtn.onclick = () => {
      openInteractiveProbeModal({
        label: label.value.trim(),
        pack: selectedPack,
        onDone: (profile) => {
          statusText = `saved "${profile.label}" — ${profile.phrases.length} phrase(s), ${profile.patterns.length} pattern(s) — now active`;
          draw();
        },
        onCancel: () => {
          statusText = 'interactive detection cancelled';
          status.textContent = statusText;
          status.hidden = false;
        },
      });
    };

    blankBtn.onclick = () => {
      const p = createBlankProfile(label.value.trim());
      statusText = `created "${p.label}" — now active`;
      draw();
    };

    // Row 3: analyze saved play transcripts
    const playDetails = document.createElement('details');
    playDetails.className = 'sp-play';
    const playSummary = document.createElement('summary');
    playSummary.textContent = 'Analyze saved play transcripts';
    playDetails.append(playSummary);
    const playBody = document.createElement('div');
    playBody.className = 'sp-play-body';
    playDetails.appendChild(playBody);
    toolbar.appendChild(playDetails);

    let playModelsLoaded = false;
    playDetails.addEventListener('toggle', () => {
      if (!playDetails.open || playModelsLoaded) return;
      playModelsLoaded = true;
      playBody.textContent = 'loading model names...';
      api.getPlayModels()
        .then((models) => renderPlayBody(models))
        .catch((e) => { playBody.textContent = 'failed to load model names: ' + e.message; });
    });

    function renderPlayBody(models) {
      playBody.innerHTML = '';
      if (!models.length) {
        playBody.innerHTML = '<p class="hint">No attributed assistant replies found yet — play a few turns first.</p>';
        return;
      }
      if (!profiles.length) {
        playBody.innerHTML = '<p class="hint">Create or detect a profile first so play findings have somewhere to merge.</p>';
        return;
      }

      const targetSel = document.createElement('select');
      profiles.forEach((p) => {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.label || p.id;
        targetSel.appendChild(opt);
      });
      targetSel.value = activeId || profiles[profiles.length - 1].id;
      playBody.appendChild(labeledField('Merge into profile', targetSel));

      const list = document.createElement('div');
      list.className = 'sp-play-models';
      const boxes = models.map((m) => {
        const row = document.createElement('label');
        row.className = 'ld-style-row';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.value = m.model;
        cb.checked = models.length === 1;
        const main = document.createElement('span');
        main.textContent = `${m.model} — ${m.message_count} reply(s) in ${m.adventure_count} adventure(s)`;
        row.append(cb, main);
        list.appendChild(row);
        return cb;
      });
      playBody.appendChild(list);

      const analyzeBtn = document.createElement('button');
      analyzeBtn.type = 'button';
      analyzeBtn.className = 'btn';
      analyzeBtn.textContent = 'Analyze & merge';
      const playStatus = document.createElement('p');
      playStatus.className = 'hint sp-status';
      analyzeBtn.onclick = async () => {
        const selected = boxes.filter((b) => b.checked).map((b) => b.value);
        if (!selected.length) { playStatus.textContent = 'select at least one model name'; return; }
        analyzeBtn.disabled = true;
        try {
          const res = await detectPlayProfile({ profileId: targetSel.value, models: selected });
          statusText = `analyzed ${res.messageCount} replies across ${res.adventureCount} adventure(s): +${res.addedPhrases} phrase(s), +${res.addedPatterns} pattern(s)`;
          draw();
        } catch (e) {
          playStatus.textContent = 'play analysis failed: ' + e.message;
          analyzeBtn.disabled = false;
        }
      };
      playBody.append(analyzeBtn, playStatus);
    }

    el.appendChild(toolbar);

    // ---- profile cards ----
    if (!profiles.length) {
      const empty = document.createElement('div');
      empty.className = 'b-empty';
      empty.innerHTML = `
        <strong class="b-empty-title">No slop profiles yet</strong>
        Run Quick detect or Interactive detect above to measure the current model's habits, or create a blank profile to curate by hand.
      `;
      el.appendChild(empty);
      return;
    }

    const grid = document.createElement('div');
    grid.className = 'sp-grid';

    profiles.forEach((p) => {
      const isActive = p.id === activeId;
      const card = document.createElement('div');
      card.className = 'lib-card sp-card' + (isActive ? ' is-active' : '');

      const head = document.createElement('div');
      head.className = 'lib-card-head';
      const nameLabel = document.createElement('input');
      nameLabel.type = 'text';
      nameLabel.className = 'lib-card-title';
      nameLabel.value = p.label;
      nameLabel.placeholder = 'profile label';
      nameLabel.oninput = () => {
        updateProfile(p.id, { label: nameLabel.value });
        if (isActive) updateHead(getProfiles());
      };

      const meta = document.createElement('span');
      meta.className = 'lib-meta';
      meta.textContent = `${p.sample_count} replies`;

      if (isActive) {
        const badge = document.createElement('span');
        badge.className = 'sp-active-badge';
        badge.textContent = 'Active';
        head.append(nameLabel, meta, badge);
      } else {
        const useBtn = document.createElement('button');
        useBtn.type = 'button';
        useBtn.className = 'btn btn-ghost sp-use-btn';
        useBtn.textContent = 'Use';
        useBtn.title = 'Make this the active slop profile';
        useBtn.onclick = () => setActiveProfile(p.id);
        head.append(nameLabel, meta, useBtn);
      }

      const rm = iconBtn('trash', 'Delete profile');
      rm.onclick = async () => {
        const ok = await confirmDialog({
          title: `Delete profile "${p.label || p.id}"?`,
          message: 'Its measured phrases and patterns are removed for good.',
          confirmText: 'Delete',
          danger: true,
        });
        if (!ok) return;
        deleteProfile(p.id);
        draw();
      };
      head.appendChild(rm);
      card.appendChild(head);

      // ---- phrases & words (enforced) ----
      const phrases = p.phrases || [];
      const enabledPhrases = phrases.filter((x) => x.enabled).length;
      const phraseSection = document.createElement('div');
      phraseSection.className = 'sp-section';

      const phraseLabel = document.createElement('div');
      phraseLabel.className = 'field-label';
      phraseLabel.textContent = `Phrases & words (${enabledPhrases}/${phrases.length})`;
      phraseSection.appendChild(phraseLabel);

      const chips = document.createElement('div');
      chips.className = 'sp-phrases';
      if (!phrases.length) {
        const none = document.createElement('span');
        none.className = 'hint';
        none.textContent = 'none yet';
        chips.appendChild(none);
      }
      phrases.forEach((ph) => {
        const chip = document.createElement('span');
        chip.className = 'sp-chip' + (ph.enabled ? '' : ' is-off');
        if (ph.reason) chip.title = `${ph.source}: ${ph.reason}`;

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = !!ph.enabled;
        cb.title = ph.enabled ? 'Disable enforcement for this phrase' : 'Enable enforcement for this phrase';
        cb.onchange = () => {
          const next = phrases.map((x) => (x.text === ph.text ? { ...x, enabled: cb.checked } : x));
          updateProfile(p.id, { phrases: next });
          draw();
        };

        const txt = document.createElement('span');
        txt.className = 'sp-chip-text';
        txt.textContent = ph.text;

        const rmPhrase = iconBtn('close', 'Remove phrase');
        rmPhrase.onclick = () => {
          const next = phrases.filter((x) => x.text !== ph.text);
          const dismissed = [...new Set([...(p.dismissed || []), ph.text])];
          updateProfile(p.id, { phrases: next, dismissed });
          draw();
        };

        chip.append(cb, txt);
        if (ph.reason) {
          const rsn = document.createElement('span');
          rsn.className = 'sp-chip-reason';
          rsn.textContent = ph.reason;
          chip.appendChild(rsn);
        }
        chip.appendChild(rmPhrase);
        chips.appendChild(chip);
      });
      phraseSection.appendChild(chips);

      const addRow = document.createElement('div');
      addRow.className = 'sp-add';
      const addInput = document.createElement('input');
      addInput.type = 'text';
      addInput.placeholder = 'add a phrase or word...';
      const addBtn = iconBtn('plus', 'Add phrase');
      const addPhrase = () => {
        const v = addInput.value.trim().toLowerCase();
        if (v && !phrases.some((x) => x.text === v)) {
          const next = [...phrases, { text: v, enabled: true, source: 'manual', reason: '' }];
          const dismissed = (p.dismissed || []).filter((x) => x !== v);
          updateProfile(p.id, { phrases: next, dismissed });
        }
        draw();
      };
      addBtn.onclick = addPhrase;
      addInput.onkeydown = (e) => { if (e.key === 'Enter') addPhrase(); };
      addRow.append(addInput, addBtn);
      phraseSection.appendChild(addRow);
      card.appendChild(phraseSection);

      // ---- patterns & punctuation (enforced) ----
      const patterns = p.patterns || [];
      const enabledPatterns = patterns.filter((x) => x.enabled).length;
      const patSection = document.createElement('div');
      patSection.className = 'sp-section';

      const patLabel = document.createElement('div');
      patLabel.className = 'field-label';
      patLabel.textContent = `Patterns & punctuation (${enabledPatterns}/${patterns.length})`;
      patSection.appendChild(patLabel);

      const patList = document.createElement('div');
      patList.className = 'sp-shapes';
      if (!patterns.length) {
        const none = document.createElement('span');
        none.className = 'hint';
        none.textContent = 'none detected above threshold';
        patList.appendChild(none);
      }
      patterns.forEach((pat) => {
        const row = document.createElement('div');
        row.className = 'sp-shape-row' + (pat.enabled ? '' : ' is-off');

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = !!pat.enabled;
        cb.onchange = () => {
          const next = patterns.map((x) => (x.id === pat.id ? { ...x, enabled: cb.checked } : x));
          updateProfile(p.id, { patterns: next });
          draw();
        };

        const lbl = document.createElement(pat.kind === 'template' ? 'code' : 'span');
        lbl.className = 'sp-shape-label';
        lbl.textContent = pat.label;

        const reason = document.createElement('span');
        reason.className = 'sp-meta';
        reason.textContent = pat.reason || '';

        row.append(cb, lbl);

        if (pat.kind === 'punctuation') {
          const capWrap = document.createElement('label');
          capWrap.className = 'sp-cap';
          capWrap.textContent = 'max:';
          const cap = document.createElement('input');
          cap.type = 'number';
          cap.min = '0';
          cap.max = '10';
          cap.value = String(pat.maxPerReply ?? 1);
          cap.onchange = () => {
            const val = Math.max(0, parseInt(cap.value, 10) || 0);
            const next = patterns.map((x) => (x.id === pat.id ? { ...x, maxPerReply: val } : x));
            updateProfile(p.id, { patterns: next });
          };
          capWrap.appendChild(cap);
          row.appendChild(capWrap);
        }

        const rmPat = iconBtn('close', 'Remove pattern');
        rmPat.onclick = () => {
          const next = patterns.filter((x) => x.id !== pat.id);
          const dismissed = [...new Set([...(p.dismissed || []), 'pattern:' + pat.id])];
          updateProfile(p.id, { patterns: next, dismissed });
          draw();
        };
        row.append(reason, rmPat);
        patList.appendChild(row);
      });
      patSection.appendChild(patList);

      // Add custom * template and built-in pattern side by side
      const addWrap = document.createElement('div');
      addWrap.className = 'sp-pat-adds';

      const tplRow = document.createElement('div');
      tplRow.className = 'sp-add';
      const tplInput = document.createElement('input');
      tplInput.type = 'text';
      tplInput.placeholder = 'add * template (e.g. let out a *)...';
      const tplBtn = iconBtn('plus', 'Add template pattern');
      const addTpl = () => {
        const v = tplInput.value.trim().toLowerCase().replace(/\s+/g, ' ');
        if (v && v.includes('*') && !patterns.some((x) => x.id === 'tpl:' + v)) {
          const next = [...patterns, {
            id: 'tpl:' + v,
            kind: 'template',
            template: v,
            label: v,
            enabled: true,
            source: 'manual',
            reason: '',
          }];
          const dismissed = (p.dismissed || []).filter((x) => x !== 'pattern:tpl:' + v);
          updateProfile(p.id, { patterns: next, dismissed });
        }
        draw();
      };
      tplBtn.onclick = addTpl;
      tplInput.onkeydown = (e) => { if (e.key === 'Enter') addTpl(); };
      tplRow.append(tplInput, tplBtn);
      addWrap.appendChild(tplRow);

      const existingIds = new Set(patterns.map((x) => x.id));
      const available = Object.values(BUILTIN_PATTERNS).filter((d) => !existingIds.has(d.id));
      if (available.length) {
        const patSel = document.createElement('select');
        patSel.className = 'sp-builtin-sel';
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = 'add built-in pattern...';
        patSel.appendChild(placeholder);
        available.forEach((d) => {
          const opt = document.createElement('option');
          opt.value = d.id;
          opt.textContent = d.label;
          patSel.appendChild(opt);
        });
        patSel.onchange = () => {
          const def = BUILTIN_PATTERNS[patSel.value];
          if (!def) return;
          const next = [...patterns, {
            id: def.id,
            kind: def.kind,
            label: def.label,
            maxPerReply: def.kind === 'punctuation' ? def.defaultMaxPerReply : undefined,
            enabled: true,
            source: 'manual',
            reason: '',
          }];
          const dismissed = (p.dismissed || []).filter((x) => x !== 'pattern:' + def.id);
          updateProfile(p.id, { patterns: next, dismissed });
          draw();
        };
        addWrap.appendChild(patSel);
      }

      patSection.appendChild(addWrap);
      card.appendChild(patSection);
      grid.appendChild(card);
    });

    el.appendChild(grid);
  }

  draw();
  const offProfiles = on('slop-profiles:changed', draw);
  const offLib = on('creative-library:changed', draw);
  const offMature = on('prefs:mature-changed', draw);
  return () => { offProfiles(); offLib(); offMature(); };
}
