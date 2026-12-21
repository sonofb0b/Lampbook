// The shared editor form for settings / premises / adventures, mounted
// in the world browser's editor drawer. Owns the form DOM and the
// AI-assist affordances (generate draft, generate variables); the
// browser supplies persistence via options.saveFn, so this module never
// talks to the API for saves and stays purely a form + store reader.
//
// Replaces the old createEntityPanel / setting-panel / premise-panel /
// adventure-panel stack - same capabilities (name, description,
// variables, cast, generate-with-AI, generate-variables) with a form
// that has real labels and room to breathe instead of placeholder-only
// inputs crammed into a modal column.

import { renderVariableEditor } from './variable-editor.js';
import { openLadderModal } from './ladder-modal.js';
import { extendPremiseCharacter } from './character-extend.js';
import { generateVariables } from '../generate.js';
import { store } from '../store.js';
import { slug } from '../id.js';
import { icon } from './icons.js';
import { toast } from './toast.js';
import { setControlsDisabled } from './dom-lock.js';

export function renderEntityEditor(container, options) {
  const isAdventure = options.kind === 'adventure';
  let editing = options.initial || null;
  let characters = isAdventure
    ? [...(options.initial?.characters || store.currentPremise?.default_characters || [])]
    : null;

  container.innerHTML = `
    <div class="dirty-banner" hidden>${icon('warn')}<div class="dirty-banner-text"><strong>Unsaved changes</strong><span>Closing the editor or opening something else throws these away - save to keep them.</span></div></div>
    <label class="field"><span class="field-label">Name</span><input class="f-name" placeholder="${isAdventure ? `The scene's name` : `The ${options.kind}'s name`}"></label>
    <label class="field"><span class="field-label">Description</span><textarea class="f-desc" rows="8" placeholder="${isAdventure ? 'Where things are right now, who is present, what is happening' : 'What the model should know about this'}"></textarea></label>
    ${isAdventure ? `
    <div class="field">
      <span class="field-label">Cast</span>
      <div class="cast"></div>
      <div class="cast-row">
        <select class="cast-add"></select>
        <button type="button" class="btn cast-add-btn">${icon('plus')}<span>Add</span></button>
      </div>
    </div>` : ''}
    <fieldset>
      <legend>Variables</legend>
      <div class="f-vars"></div>
    </fieldset>
    ${isAdventure ? `
    <button type="button" class="btn f-genvars" title="Generate variables from the full setting + premise + adventure context">
      ${icon('regen')}<span>Generate variables</span>
    </button>` : ''}
    ${options.kind === 'premise' ? `
    <div class="form-actions f-extend-row" style="display:none" title="Create more detail about a character and save them to the character library">
      <button type="button" class="btn f-ext-player">${icon('sparkle')}<span>Extend the player</span></button>
      <button type="button" class="btn f-ext-companion">${icon('sparkle')}<span>Extend the companion</span></button>
      <span class="hint f-ext-hint" style="display:none"></span>
    </div>` : ''}
    <div class="form-actions">
      <button type="button" class="btn btn-primary f-save">${isAdventure ? 'Save adventure' : `Save ${options.kind}`}</button>
      <button type="button" class="btn f-generate">${icon('regen')}<span>Generate with AI</span></button>
    </div>
  `;

  const nameEl = container.querySelector('.f-name');
  const descEl = container.querySelector('.f-desc');
  const varsEl = container.querySelector('.f-vars');
  const castEl = container.querySelector('.cast');
  const castAddEl = container.querySelector('.cast-add');
  const extendRow = container.querySelector('.f-extend-row');
  const extPlayerBtn = container.querySelector('.f-ext-player');
  const extCompanionBtn = container.querySelector('.f-ext-companion');
  const extHint = container.querySelector('.f-ext-hint');
  const dirtyBanner = container.querySelector('.dirty-banner');

  // ---- unsaved-changes indicator ----
  // The form does not auto-save. This compares the live form state against
  // what it looked like when the drawer opened (or was last saved) and
  // flags the difference, so edits made on the assumption of auto-save
  // are not silently lost when the drawer is closed. Anything that can
  // change the form calls updateDirty(); markSaved() re-baselines after a
  // successful save. The flag shows up three ways: the sticky banner at
  // the top of the form, a marker in the drawer header (via onDirty), and
  // a discard confirmation when the drawer is closed or refilled - see
  // createDrawer, which reads isDirty() from the handle returned here.
  let isDirty = false;
  let currentVars = editing?.variables || [];
  let savedState = null;
  function formState() {
    return JSON.stringify({
      name: nameEl.value,
      desc: descEl.value,
      vars: currentVars,
      cast: isAdventure ? characters : null,
    });
  }
  function updateDirty() {
    isDirty = savedState !== null && formState() !== savedState;
    dirtyBanner.hidden = !isDirty;
    options.onDirty?.(isDirty);
  }
  function markSaved() {
    savedState = formState();
    updateDirty();
  }
  nameEl.addEventListener('input', updateDirty);
  descEl.addEventListener('input', updateDirty);

  // Extend buttons (premise only): visible when a ladder-made decisions
  // record exists; the companion button only when the premise rolled a
  // companion. Extension saves immediately, then feeds the result back
  // into the form.
  function updateExtendButtons() {
    if (!extendRow) return;
    const d = editing?.decisions;
    extendRow.style.display = d ? '' : 'none';
    extCompanionBtn.style.display = d?.companion ? '' : 'none';
    // A role filled by a pre-made library character cannot be extended:
    // the character already exists, and the extension flow would spawn a
    // second entry for the same person.
    const presets = d?.preset_characters || [];
    const presetPlayer = presets.some((p) => p.role === 'player');
    const presetCompanion = presets.some((p) => p.role === 'companion');
    extPlayerBtn.disabled = presetPlayer;
    extCompanionBtn.disabled = presetCompanion;
    const presetRoles = [presetPlayer && 'the player', presetCompanion && 'the companion'].filter(Boolean);
    if (presetRoles.length) {
      extHint.style.display = '';
      extHint.textContent =
        `${presetRoles.join(' and ')} ${presetRoles.length > 1 ? 'come' : 'comes'} from the character ` +
        `library - pre-made characters cannot be extended here.`;
    } else {
      extHint.style.display = 'none';
    }
  }
  function runExtend(target) {
    extendPremiseCharacter({
      premise: editing,
      target,
      savePremise: (entity) => options.saveFn(entity),
      onUpdated: (entity) => {
        editing = entity;
        nameEl.value = entity.name || '';
        descEl.value = entity.description || '';
        updateExtendButtons();
        updateDirty();
      },
    });
  }
  if (extendRow) {
    extPlayerBtn.onclick = () => runExtend('player');
    extCompanionBtn.onclick = () => runExtend('companion');
  }

  if (editing) {
    nameEl.value = editing.name || '';
    descEl.value = editing.description || '';
  }
  updateExtendButtons();
  renderVariableEditor(varsEl, currentVars, updateDirty);
  if (isAdventure) renderCast();
  savedState = formState(); // baseline: pristine at open

  function renderCast() {
    castEl.innerHTML = '';
    characters.forEach((id) => {
      const c = store.characters.find((ch) => ch.id === id);
      const chip = document.createElement('span');
      chip.className = 'cast-chip';
      chip.textContent = c ? c.name : id;
      const rm = document.createElement('button');
      rm.className = 'btn btn-icon btn-icon-sm';
      rm.title = 'Remove from cast';
      rm.innerHTML = icon('close');
      rm.onclick = () => { characters = characters.filter((x) => x !== id); renderCast(); };
      chip.appendChild(rm);
      castEl.appendChild(chip);
    });
    castAddEl.innerHTML = '<option value="">add character...</option>' +
      store.characters
        .filter((c) => !characters.includes(c.id))
        .map((c) => `<option value="${c.id}">${c.name}</option>`)
        .join('');
    updateDirty();
  }

  if (isAdventure) {
    container.querySelector('.cast-add-btn').onclick = () => {
      if (castAddEl.value) { characters.push(castAddEl.value); renderCast(); }
    };
  }

  // ---- save ----

  container.querySelector('.f-save').onclick = async () => {
    let entity;
    if (isAdventure) {
      entity = editing || {
        id: slug(nameEl.value.trim()),
        premise_id: store.currentPremise.id,
        is_branch: false,
        messages: [],
        next_msg_id: 0,
      };
      entity.characters = characters;
    } else if (options.kind === 'premise') {
      entity = editing || { id: slug(nameEl.value.trim()), setting_id: store.currentSetting.id, default_characters: [] };
      if (entity.default_characters === undefined) entity.default_characters = [];
    } else {
      entity = editing || { id: slug(nameEl.value.trim()) };
    }
    entity.name = nameEl.value.trim();
    entity.description = descEl.value;
    entity.variables = currentVars; // the live list - covers variables added before the first save
    if (isAdventure) {
      // Normalize scaffold fields - the AI-generate path can produce an
      // adventure without them, and missing next_msg_id would turn message
      // ids into NaN downstream (chat.js increments it per message).
      entity.premise_id = store.currentPremise.id;
      entity.is_branch = entity.is_branch ?? false;
      entity.messages = entity.messages ?? [];
      entity.next_msg_id = entity.next_msg_id ?? 0;
    }
    // Saving can take a few seconds (the opening-weather detection runs
    // inside the adventure save) - lock the form and label the button so
    // the drawer doesn't just look unresponsive.
    const saveBtn = container.querySelector('.f-save');
    const saveLabel = saveBtn.textContent;
    saveBtn.textContent = 'Saving…';
    setControlsDisabled(container, true);
    try {
      await options.saveFn(entity);
      markSaved();
    } catch (e) {
      toast(`Failed to save: ${e.message}`, 'error');
    } finally {
      setControlsDisabled(container, false);
      saveBtn.textContent = saveLabel;
    }
  };

  // ---- generate with AI ----

  container.querySelector('.f-generate').onclick = () => {
    // Settings, premises, and adventures all generate through the
    // decision ladder (ladder.js): rung by rung, RNG picks, assembly
    // from the selections only.
    if (options.kind === 'setting' || options.kind === 'premise' || options.kind === 'adventure') {
      openLadderModal({
        ladder: options.kind,
        // Rungs condition on ancestors (description + decisions digests,
        // see the world surfaces' getContextText) - without this the model is
        // never shown the setting and asks for it instead.
        getContextText: options.getContextText,
        // The adventure ladder seeds its sel from the parent premise's
        // decisions record - its rungs prompt against facts already
        // decided (duty, stage, companion) rather than re-deciding them.
        seed: options.getSeed?.(),
        // Decision-based regen: an entity that was ladder-made reopens
        // with its decisions loaded - re-roll the assembly on identical
        // decisions, or re-run any rung and let the chain re-stitch.
        decisions: editing?.decisions,
        initialDescription: editing?.description,
        onAccept: (generated, acceptOpts = {}) => {
          // Same scaffold the manual save path builds (setting_id,
          // default_characters, adventure fields) - without it a fresh
          // ladder-made premise saves without setting_id and the
          // backend rejects it ("Invalid setting or premise ID").
          // "Save as copy" always takes the scaffold: a fresh id makes
          // Save file a new record, leaving the original untouched.
          let entity = editing;
          if (!entity || acceptOpts.asCopy) {
            entity = isAdventure
              ? { id: slug(generated.name), premise_id: store.currentPremise.id, is_branch: false, messages: [], next_msg_id: 0 }
              : options.kind === 'premise'
                ? { id: slug(generated.name), setting_id: store.currentSetting.id, default_characters: [] }
                : { id: slug(generated.name) };
            if (acceptOpts.asCopy) toast(`Copy staged - Save writes it as a new ${options.kind}`);
          }
          Object.assign(entity, generated); // includes the decisions record
          if (isAdventure) entity.characters = characters;
          if (options.kind === 'premise') {
            // Pre-made cast joins the premise's default cast (the ids the
            // ladder recorded); anything already attached is kept.
            const presetIds = (generated.decisions?.preset_characters || []).map((p) => p.id).filter(Boolean);
            if (presetIds.length) {
              entity.default_characters = [...new Set([...(entity.default_characters || []), ...presetIds])];
            }
          }
          editing = entity;
          nameEl.value = entity.name;
          descEl.value = entity.description;
          currentVars = entity.variables || [];
          renderVariableEditor(varsEl, currentVars, updateDirty);
          updateDirty();
          updateExtendButtons(); // a freshly generated premise can be extended right away
        },
      });
      return;
    }
  };

  // ---- generate variables (adventures only) ----

  const genVarsBtn = container.querySelector('.f-genvars');
  if (genVarsBtn) {
    genVarsBtn.onclick = async () => {
      if (!editing && !nameEl.value.trim()) {
        toast('Name the adventure first (or generate/save one)', 'error');
        return;
      }
      // Full SSS context - setting + premise + this adventure's own
      // description, generated once against the concrete whole rather
      // than per-level in isolation.
      const contextText = [
        store.currentSetting?.description,
        store.currentPremise?.description,
        descEl.value,
      ].filter(Boolean).join('\n\n');

      const generated = await generateVariables(contextText);
      if (!generated.length) { toast('No variables came back - see console for the raw output', 'error'); return; }

      const current = (editing ? editing.variables : []) || [];
      const byName = new Map(current.map((v) => [v.name, v]));
      generated.forEach((v) => byName.set(v.name, v)); // new/regenerated variables win on name collision
      const merged = Array.from(byName.values());

      if (editing) {
        editing.variables = merged;
      } else {
        editing = {
          id: slug(nameEl.value.trim()), premise_id: store.currentPremise.id,
          is_branch: false, messages: [], next_msg_id: 0, characters, variables: merged,
        };
      }
      currentVars = merged;
      renderVariableEditor(varsEl, merged, updateDirty);
      updateDirty();
    };
  }

  return { isDirty: () => isDirty };
}
