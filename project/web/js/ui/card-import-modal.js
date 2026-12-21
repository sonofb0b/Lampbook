// SillyTavern character card import modal (V1 / V2 / V3; .png/.apng, .json, .charx).
// Three-step flow:
//   1. Pick / drop a card file -> backend parses it safely.
//   2. Inspect metadata (creator notes, dropped prompt overrides, extensions/unknown
//      fields), choose Full vs Character-only import, {{user}} name, example dialogue,
//      alternate greetings, and lorebook entries -> run AI verbatim classification +
//      natural-language check (or skip to manual split).
//   3. Review verbatim sections, optionally auto-reformat any non-natural-language
//      sections into plain prose (with per-section revert), and save.

import { api, abortGeneration } from '../api.js';
import {
  store, setCharacters, setSettings, setCurrentSetting, setPremises,
  setCurrentPremise, setAdventures, setCurrentAdventure, setCurrentSurface,
} from '../store.js';
import {
  resolveCardMacros, defaultManualSplit, analyzeCardWithModel,
  reformatSectionToProse, saveImportedCard,
} from '../card-import.js';
import { showModal, hideModal } from './modal.js';
import { askToGenerateOpeningArtBatch } from './stage-art.js';
import { icon } from './icons.js';
import { toast } from './toast.js';

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function openCardImportModal() {
  const root = document.createElement('div');
  root.className = 'card-import-modal';

  const state = {
    step: 'upload', // 'upload' | 'configure' | 'review'
    card: null,
    mode: 'full', // 'full' | 'character'
    userName: '',
    includeMesExample: false,
    includeAlternateGreetings: true,
    loreSelections: [], // [{ included: bool, target: 'setting'|'premise' }]
    draft: null, // result of analyzeCardWithModel / defaultManualSplit
    originals: {}, // verbatim backup per section key for revert
    reformatted: {}, // { setting: bool, ... }
    busyMsg: '',
  };

  function close() {
    if (store.busy) abortGeneration();
    hideModal();
  }

  function initLoreSelections(card) {
    const entries = card?.character_book?.entries || [];
    state.loreSelections = entries.map((e) => ({
      included: !!e.enabled,
      target: 'setting',
    }));
  }

  async function handleFile(file) {
    if (!file) return;
    state.busyMsg = `Reading ${file.name}...`;
    render();
    try {
      const card = await api.importCard(file);
      state.card = card;
      state.includeMesExample = false;
      state.includeAlternateGreetings = (card.alternate_greetings?.length || 0) > 0;
      initLoreSelections(card);
      state.step = 'configure';
    } catch (e) {
      toast(e.message || 'Failed to parse character card', 'error');
    } finally {
      state.busyMsg = '';
      render();
    }
  }

  function appendSelectedLore(sections) {
    const entries = state.card?.character_book?.entries || [];
    if (!entries.length || state.mode !== 'full') return sections;
    const charName = state.card.nickname || state.card.name || '';
    const macroOpts = { charName, userName: state.userName };

    const settingLore = [];
    const premiseLore = [];
    entries.forEach((entry, idx) => {
      const sel = state.loreSelections[idx];
      if (!sel?.included) return;
      const resolved = resolveCardMacros(entry.content, macroOpts);
      if (!resolved) return;
      const label = (entry.name || entry.comment || (entry.keys || []).slice(0, 2).join(', ') || '').trim();
      const block = label ? `${label}: ${resolved}` : resolved;
      if (sel.target === 'premise') premiseLore.push(block);
      else settingLore.push(block);
    });

    const out = { ...sections };
    if (settingLore.length) {
      out.setting = [out.setting, ...settingLore].filter(Boolean).join('\n\n');
    }
    if (premiseLore.length) {
      out.premise = [out.premise, ...premiseLore].filter(Boolean).join('\n\n');
    }
    return out;
  }

  async function runAnalysis(useAI) {
    const opts = {
      mode: state.mode,
      userName: state.userName,
      includeMesExample: state.includeMesExample,
    };
    let result;
    if (useAI) {
      state.busyMsg = state.mode === 'character'
        ? 'Checking character text formatting with AI...'
        : 'Analyzing card sections with AI...';
      render();
      try {
        result = await analyzeCardWithModel(state.card, opts);
      } catch (e) {
        if (e.name === 'AbortError') {
          state.busyMsg = '';
          render();
          return;
        }
        toast(`AI analysis failed (${e.message}); falling back to manual split.`, 'error');
        result = defaultManualSplit(state.card, opts);
      } finally {
        state.busyMsg = '';
      }
    } else {
      result = defaultManualSplit(state.card, opts);
    }

    result.sections = appendSelectedLore(result.sections);
    result.characterName = state.card.name || 'Imported Character';
    state.draft = result;
    state.originals = { ...result.sections };
    state.reformatted = {};
    state.step = 'review';
    render();
  }

  async function reformatSections(keys) {
    if (!keys.length || !state.draft) return;
    for (const key of keys) {
      const text = state.draft.sections[key];
      if (!text || !text.trim()) continue;
      state.busyMsg = `Reformatting ${key} into natural prose...`;
      render();
      try {
        const rewritten = await reformatSectionToProse(key, text);
        state.draft.sections[key] = rewritten;
        state.reformatted[key] = true;
        if (state.draft.reformatFlags?.[key]) {
          state.draft.reformatFlags[key].needed = false;
        }
      } catch (e) {
        if (e.name === 'AbortError') break;
        toast(`Failed to reformat ${key}: ${e.message}`, 'error');
      }
    }
    state.busyMsg = '';
    render();
  }

  async function doSave() {
    if (!state.card || !state.draft) return;
    state.busyMsg = 'Saving imported card...';
    render();
    try {
      const saved = await saveImportedCard({
        card: state.card,
        mode: state.mode,
        userName: state.userName,
        characterName: state.draft.characterName,
        characterDesc: state.draft.sections.character,
        settingName: state.draft.settingName,
        settingDesc: state.draft.sections.setting,
        premiseName: state.draft.premiseName,
        premiseDesc: state.draft.sections.premise,
        adventureName: state.draft.adventureName,
        adventureDesc: state.draft.sections.adventure,
        includeAlternateGreetings: state.includeAlternateGreetings,
      });

      setCharacters(await api.listCharacters());
      if (state.mode === 'full') {
        setSettings(await api.listSettings());
        setCurrentSetting(saved.setting);
        setPremises(await api.listPremises(saved.setting.id));
        setCurrentPremise(saved.premise);
        setAdventures(await api.listAdventures(saved.setting.id, saved.premise.id));
        setCurrentAdventure(saved.adventure);
        hideModal();
        const hasAlts = saved.branches && saved.branches.length > 0;
        if (hasAlts) {
          setCurrentSurface('adventures');
          toast(`Imported "${saved.character.name}" with ${saved.branches.length + 1} greetings`);
        } else {
          setCurrentSurface('play');
          toast(`Imported "${saved.character.name}"`);
        }
        // One ask covers the root adventure and every alternate-greeting
        // branch (skipped when image generation is disabled).
        askToGenerateOpeningArtBatch({
          adventures: [saved.adventure, ...(saved.branches || [])],
          settingId: saved.setting.id,
          premiseId: saved.premise.id,
          ctx: {
            settingDesc: saved.setting.description,
            premiseDesc: saved.premise.description,
            characters: [saved.character],
          },
        }).catch((e) => console.error('opening image ask failed:', e));
      } else {
        hideModal();
        toast(`Imported character "${saved.character.name}"`);
      }
    } catch (e) {
      state.busyMsg = '';
      render();
      toast(`Import failed: ${e.message}`, 'error');
    }
  }

  function renderHeader(subtitle) {
    return `
      <div class="panel-modal-header">
        <h3>Import Character Card${subtitle ? ` <span class="ci-step-sub">&middot; ${esc(subtitle)}</span>` : ''}</h3>
        <button type="button" class="btn btn-icon ci-close" title="Close">${icon('close')}</button>
      </div>
    `;
  }

  function renderBusyOverlay() {
    if (!state.busyMsg) return '';
    return `
      <div class="ci-busy">
        <span class="ci-busy-msg">${esc(state.busyMsg)}</span>
        <button type="button" class="btn ci-abort">${icon('stop')}<span>Stop</span></button>
      </div>
    `;
  }

  function renderUploadStep() {
    root.innerHTML = `
      ${renderHeader('Choose file')}
      <div class="ci-body">
        ${renderBusyOverlay()}
        <div class="ci-dropzone" tabindex="0" role="button">
          <div class="ci-drop-icon">${icon('download', 'icon-lg')}</div>
          <strong>Drop a SillyTavern character card here, or click to browse</strong>
          <span class="ci-drop-hint">Supports V1, V2, and V3 cards in .png, .apng, .json, or .charx format</span>
          <input type="file" class="ci-file-input" accept=".png,.apng,.json,.charx,image/png,application/json,application/zip" hidden>
        </div>
      </div>
      <div class="ci-foot">
        <button type="button" class="btn ci-cancel">Cancel</button>
      </div>
    `;

    root.querySelector('.ci-close').onclick = close;
    root.querySelector('.ci-cancel').onclick = close;
    const abortBtn = root.querySelector('.ci-abort');
    if (abortBtn) abortBtn.onclick = () => abortGeneration();

    const drop = root.querySelector('.ci-dropzone');
    const fileInput = root.querySelector('.ci-file-input');
    drop.onclick = () => fileInput.click();
    drop.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fileInput.click();
      }
    };
    fileInput.onchange = () => handleFile(fileInput.files?.[0]);
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('dragover'); };
    drop.ondragleave = () => drop.classList.remove('dragover');
    drop.ondrop = (e) => {
      e.preventDefault();
      drop.classList.remove('dragover');
      handleFile(e.dataTransfer?.files?.[0]);
    };
  }

  function renderConfigureStep() {
    const c = state.card;
    const badge = `${(c.spec_version || 'v1').toUpperCase()} &middot; ${(c.format || 'json').toUpperCase()}`;
    const loreEntries = c.character_book?.entries || [];
    const altCount = c.alternate_greetings?.length || 0;
    const hasPromptOverrides = !!(c.system_prompt || c.post_history_instructions);
    const hasExtensions = !!(
      (c.extensions && Object.keys(c.extensions).length) ||
      (c.unknown_fields && Object.keys(c.unknown_fields).length)
    );
    const hasMultilingualNotes = c.creator_notes_multilingual && Object.keys(c.creator_notes_multilingual).length > 0;
    const hasCreatorNotes = !!(c.creator_notes || hasMultilingualNotes);

    let extPreview = '';
    if (hasExtensions) {
      const combined = {};
      if (c.extensions && Object.keys(c.extensions).length) combined.extensions = c.extensions;
      if (c.unknown_fields && Object.keys(c.unknown_fields).length) combined.unknown_fields = c.unknown_fields;
      extPreview = JSON.stringify(combined, null, 2);
    }

    root.innerHTML = `
      ${renderHeader('Configure')}
      <div class="ci-body">
        ${renderBusyOverlay()}
        <div class="ci-card-summary">
          ${c.portrait_data_url ? `<img class="ci-portrait" src="${esc(c.portrait_data_url)}" alt="Card portrait">` : ''}
          <div class="ci-card-meta">
            <div class="ci-card-title-row">
              <strong>${esc(c.name || 'Unnamed Card')}</strong>
              <span class="ci-badge">${badge}</span>
            </div>
            ${c.nickname && c.nickname !== c.name ? `<div class="ci-meta-line">Nickname (for {{char}}): ${esc(c.nickname)}</div>` : ''}
            ${c.portrait_data_url ? `<div class="ci-meta-line">Portrait will be saved as the character's primary reference image.</div>` : ''}
            <button type="button" class="btn ci-pick-other">Choose a different file</button>
          </div>
        </div>

        ${(c.warnings || []).map((w) => `<div class="ci-warn">${esc(w)}</div>`).join('')}

        <fieldset class="ci-fieldset">
          <legend>Import mode</legend>
          <label class="ci-radio">
            <input type="radio" name="ciMode" value="full" ${state.mode === 'full' ? 'checked' : ''}>
            <span><strong>Full import</strong> &mdash; Create Setting, Premise, Adventure, and Character</span>
          </label>
          <label class="ci-radio">
            <input type="radio" name="ciMode" value="character" ${state.mode === 'character' ? 'checked' : ''}>
            <span><strong>Character only</strong> &mdash; Add to Characters library only</span>
          </label>
        </fieldset>

        <label class="field">
          <span class="field-label">Your name (replaces <code>{{user}}</code>)</span>
          <input type="text" class="ci-user-name" value="${esc(state.userName)}" placeholder="Leave blank to replace {{user}} with &quot;you&quot;">
        </label>

        ${c.mes_example ? `
          <label class="ci-check">
            <input type="checkbox" class="ci-mes-example" ${state.includeMesExample ? 'checked' : ''}>
            <span>Include example dialogue (<code>mes_example</code>)</span>
          </label>
        ` : ''}

        ${state.mode === 'full' && altCount > 0 ? `
          <label class="ci-check">
            <input type="checkbox" class="ci-alt-greetings" ${state.includeAlternateGreetings ? 'checked' : ''}>
            <span>Import ${altCount} alternate greeting${altCount === 1 ? '' : 's'} as sibling adventure branches</span>
          </label>
        ` : ''}

        ${state.mode === 'full' && loreEntries.length > 0 ? `
          <fieldset class="ci-fieldset">
            <legend>Lorebook entries (${loreEntries.length})${c.character_book?.name ? ` &mdash; ${esc(c.character_book.name)}` : ''}</legend>
            <div class="ci-lore-toolbar">
              <span class="ci-meta-line">Choose which entries to fold into the Setting or Premise:</span>
              <div class="ci-lore-btns">
                <button type="button" class="btn ci-lore-all">All</button>
                <button type="button" class="btn ci-lore-none">None</button>
              </div>
            </div>
            <div class="ci-lore-list">
              ${loreEntries.map((e, idx) => {
                const sel = state.loreSelections[idx] || { included: false, target: 'setting' };
                const title = e.name || e.comment || (e.keys || []).join(', ') || `Entry ${idx + 1}`;
                const snippet = e.content.length > 140 ? e.content.slice(0, 140) + '...' : e.content;
                return `
                  <div class="ci-lore-row">
                    <label class="ci-lore-check">
                      <input type="checkbox" data-lore-idx="${idx}" ${sel.included ? 'checked' : ''}>
                      <span class="ci-lore-info">
                        <strong>${esc(title)}</strong>${!e.enabled ? ' <span class="ci-badge">disabled in card</span>' : ''}${e.constant ? ' <span class="ci-badge">constant</span>' : ''}
                        <span class="ci-lore-snippet">${esc(snippet)}</span>
                      </span>
                    </label>
                    <select class="ci-lore-target" data-lore-target="${idx}">
                      <option value="setting" ${sel.target === 'setting' ? 'selected' : ''}>Setting</option>
                      <option value="premise" ${sel.target === 'premise' ? 'selected' : ''}>Premise</option>
                    </select>
                  </div>
                `;
              }).join('')}
            </div>
          </fieldset>
        ` : ''}

        ${hasCreatorNotes ? `
          <details class="ci-details">
            <summary>Creator notes (shown for reference, not saved to prompts)</summary>
            ${c.creator_notes ? `<pre class="ci-pre">${esc(c.creator_notes)}</pre>` : ''}
            ${hasMultilingualNotes ? Object.entries(c.creator_notes_multilingual)
              .filter(([lang, text]) => text && !(lang === 'en' && text === c.creator_notes))
              .map(([lang, text]) => `<div class="ci-lang-note"><strong>${esc(lang)}</strong><pre class="ci-pre">${esc(text)}</pre></div>`)
              .join('') : ''}
          </details>
        ` : ''}

        ${hasPromptOverrides ? `
          <details class="ci-details">
            <summary>Card system prompt / post-history instructions (will be dropped)</summary>
            <p class="ci-meta-line">Lampbook builds its own system prompt from your world and Creative Library, so these fields are not imported.</p>
            ${c.system_prompt ? `<div><strong>system_prompt</strong><pre class="ci-pre">${esc(c.system_prompt)}</pre></div>` : ''}
            ${c.post_history_instructions ? `<div><strong>post_history_instructions</strong><pre class="ci-pre">${esc(c.post_history_instructions)}</pre></div>` : ''}
          </details>
        ` : ''}

        ${hasExtensions ? `
          <details class="ci-details">
            <summary>Card extensions &amp; unknown fields (not sent to prompts)</summary>
            <p class="ci-meta-line">Shown here in case this card uses a custom setup. Preserved quietly on the saved character file.</p>
            <pre class="ci-pre">${esc(extPreview)}</pre>
          </details>
        ` : ''}
      </div>
      <div class="ci-foot">
        <button type="button" class="btn ci-cancel">Cancel</button>
        <div class="ci-foot-right">
          <button type="button" class="btn ci-manual">Skip AI (manual split)</button>
          <button type="button" class="btn btn-primary ci-analyze">${icon('sparkle')}<span>${state.mode === 'character' ? 'Check formatting with AI' : 'Analyze card with AI'}</span></button>
        </div>
      </div>
    `;

    root.querySelector('.ci-close').onclick = close;
    root.querySelector('.ci-cancel').onclick = close;
    const abortBtn = root.querySelector('.ci-abort');
    if (abortBtn) abortBtn.onclick = () => abortGeneration();

    root.querySelector('.ci-pick-other').onclick = () => {
      state.card = null;
      state.step = 'upload';
      render();
    };

    root.querySelectorAll('input[name="ciMode"]').forEach((el) => {
      el.onchange = () => {
        state.mode = el.value;
        render();
      };
    });

    const userNameEl = root.querySelector('.ci-user-name');
    userNameEl.oninput = () => { state.userName = userNameEl.value; };

    const mesEl = root.querySelector('.ci-mes-example');
    if (mesEl) mesEl.onchange = () => { state.includeMesExample = mesEl.checked; };

    const altEl = root.querySelector('.ci-alt-greetings');
    if (altEl) altEl.onchange = () => { state.includeAlternateGreetings = altEl.checked; };

    const loreAll = root.querySelector('.ci-lore-all');
    if (loreAll) loreAll.onclick = () => {
      state.loreSelections.forEach((s) => { s.included = true; });
      render();
    };
    const loreNone = root.querySelector('.ci-lore-none');
    if (loreNone) loreNone.onclick = () => {
      state.loreSelections.forEach((s) => { s.included = false; });
      render();
    };
    root.querySelectorAll('[data-lore-idx]').forEach((cb) => {
      cb.onchange = () => {
        const i = Number(cb.dataset.loreIdx);
        if (state.loreSelections[i]) state.loreSelections[i].included = cb.checked;
      };
    });
    root.querySelectorAll('[data-lore-target]').forEach((sel) => {
      sel.onchange = () => {
        const i = Number(sel.dataset.loreTarget);
        if (state.loreSelections[i]) state.loreSelections[i].target = sel.value;
      };
    });

    root.querySelector('.ci-manual').onclick = () => runAnalysis(false);
    root.querySelector('.ci-analyze').onclick = () => runAnalysis(true);
  }

  function renderReviewStep() {
    const d = state.draft;
    const c = state.card;
    const keys = state.mode === 'character'
      ? ['character']
      : ['setting', 'premise', 'adventure', 'character'];

    const flagged = keys.filter((k) => d.reformatFlags?.[k]?.needed && d.sections[k]?.trim());
    const labels = {
      setting: 'Setting',
      premise: 'Premise',
      adventure: 'Adventure (starting situation)',
      character: 'Character',
    };
    const nameFieldKey = {
      setting: 'settingName',
      premise: 'premiseName',
      adventure: 'adventureName',
      character: 'characterName',
    };

    const charName = c.nickname || d.characterName || c.name || '';
    const firstMesPreview = resolveCardMacros(c.first_mes, { charName, userName: state.userName });
    const altCount = state.includeAlternateGreetings ? (c.alternate_greetings?.length || 0) : 0;

    root.innerHTML = `
      ${renderHeader('Review & Save')}
      <div class="ci-body">
        ${renderBusyOverlay()}

        ${flagged.length ? `
          <div class="ci-reformat-banner">
            <strong>Non-natural-language formatting detected</strong>
            <p>The following sections look like structured notes, tag lists, or key-value sheets rather than natural prose. Would you like to automatically reformat them into plain prose?</p>
            <div class="ci-reformat-checks">
              ${flagged.map((k) => `
                <label class="ci-check">
                  <input type="checkbox" class="ci-rf-pick" value="${k}" checked>
                  <span><strong>${labels[k]}</strong>${d.reformatFlags[k].reason ? ` &mdash; ${esc(d.reformatFlags[k].reason)}` : ''}</span>
                </label>
              `).join('')}
            </div>
            <button type="button" class="btn btn-primary ci-rf-selected">${icon('sparkle')}<span>Reformat selected to prose</span></button>
          </div>
        ` : ''}

        ${keys.map((k) => {
          const flag = d.reformatFlags?.[k];
          const isReformatted = !!state.reformatted[k];
          return `
            <fieldset class="ci-fieldset ci-section-box">
              <legend>
                ${labels[k]}
                ${flag?.needed ? `<span class="ci-badge ci-badge-warn">non-prose</span>` : ''}
                ${isReformatted ? `<span class="ci-badge">reformatted</span>` : ''}
              </legend>
              <label class="field">
                <span class="field-label">Name</span>
                <input type="text" class="ci-sec-name" data-name-key="${nameFieldKey[k]}" value="${esc(d[nameFieldKey[k]] || '')}">
              </label>
              <label class="field">
                <span class="field-label">Description</span>
                <textarea class="ci-sec-desc" data-desc-key="${k}" rows="5">${esc(d.sections[k] || '')}</textarea>
              </label>
              <div class="ci-sec-actions">
                <button type="button" class="btn ci-rf-one" data-rf-one="${k}" ${!(d.sections[k] || '').trim() ? 'disabled' : ''}>${icon('sparkle')}<span>Reformat to prose</span></button>
                ${isReformatted ? `<button type="button" class="btn ci-revert-one" data-revert-one="${k}">Revert to verbatim</button>` : ''}
              </div>
            </fieldset>
          `;
        }).join('')}

        ${state.mode === 'full' && (firstMesPreview || altCount > 0) ? `
          <details class="ci-details">
            <summary>Opening message${altCount > 0 ? ` (+ ${altCount} alternate greeting branch${altCount === 1 ? '' : 'es'})` : ''}</summary>
            ${firstMesPreview ? `<pre class="ci-pre">${esc(firstMesPreview)}</pre>` : '<p class="ci-meta-line">No opening message in card.</p>'}
          </details>
        ` : ''}
      </div>
      <div class="ci-foot">
        <button type="button" class="btn ci-back">${icon('back')}<span>Back</span></button>
        <div class="ci-foot-right">
          <button type="button" class="btn ci-cancel">Cancel</button>
          <button type="button" class="btn btn-primary ci-save">${icon('check')}<span>Import &amp; Save</span></button>
        </div>
      </div>
    `;

    root.querySelector('.ci-close').onclick = close;
    root.querySelector('.ci-cancel').onclick = close;
    root.querySelector('.ci-back').onclick = () => {
      state.step = 'configure';
      render();
    };
    const abortBtn = root.querySelector('.ci-abort');
    if (abortBtn) abortBtn.onclick = () => abortGeneration();

    root.querySelectorAll('.ci-sec-name').forEach((inp) => {
      inp.oninput = () => { state.draft[inp.dataset.nameKey] = inp.value; };
    });
    root.querySelectorAll('.ci-sec-desc').forEach((ta) => {
      ta.oninput = () => { state.draft.sections[ta.dataset.descKey] = ta.value; };
    });

    const rfSelectedBtn = root.querySelector('.ci-rf-selected');
    if (rfSelectedBtn) {
      rfSelectedBtn.onclick = () => {
        const picked = [...root.querySelectorAll('.ci-rf-pick:checked')].map((el) => el.value);
        reformatSections(picked);
      };
    }

    root.querySelectorAll('.ci-rf-one').forEach((btn) => {
      btn.onclick = () => reformatSections([btn.dataset.rfOne]);
    });

    root.querySelectorAll('.ci-revert-one').forEach((btn) => {
      btn.onclick = () => {
        const k = btn.dataset.revertOne;
        state.draft.sections[k] = state.originals[k] || '';
        state.reformatted[k] = false;
        render();
      };
    });

    root.querySelector('.ci-save').onclick = doSave;
  }

  function render() {
    if (state.step === 'upload') renderUploadStep();
    else if (state.step === 'configure') renderConfigureStep();
    else renderReviewStep();

    // Disable form controls while busy (except Stop / Close).
    if (state.busyMsg) {
      root.querySelectorAll('button, input, textarea, select').forEach((el) => {
        if (el.classList.contains('ci-abort') || el.classList.contains('ci-close')) return;
        el.disabled = true;
      });
    }
  }

  render();
  showModal(root, close);
}
