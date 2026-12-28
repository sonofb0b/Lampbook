// Characters modal: list-left / editor-right split. Characters are
// global (shared across settings), so they stay a modal opened from the
// toolbar rather than a column in the world browser. The editor keeps
// every capability of the old panel: manual save, the decision ladder
// (fresh rolls and re-opening a ladder-made character from its recorded
// decisions, with save-as-copy), opt-in variable generation, and the
// "overwrite variable values with play values" button for pulling live
// values into a character's saved variable set.

import { api } from '../api.js';
import { store, setCharacters, on, pushBusy, popBusy } from '../store.js';
import { renderVariableEditor } from './variable-editor.js';
import { syncCharacterFromLive } from '../context.js';
import { generateVariables } from '../generate.js';
import { openLadderModal } from './ladder-modal.js';
import { rollCharacterStandalone } from './character-extend.js';
import { CHARACTER_FIELDS } from '../ladder.js';
import { getGenderOptions, addCustomGender } from '../prefs.js';
import { generateCharacterPortrait, getImageGenConfig, characterVisualSummary } from '../image-gen.js';
import { setControlsDisabled } from './dom-lock.js';
import { slug } from '../id.js';
import { icon } from './icons.js';
import { toast } from './toast.js';
import { confirmDialog, promptDialog } from './dialog.js';

export function initCharacterPanel(container) {
  let editingChar = null;
  let editingImages = [];

  container.innerHTML = `
    <div class="split">
      <div class="split-list">
        <ul class="blist charList"></ul>
      </div>
      <div class="split-editor">
        <label class="field"><span class="field-label">Name</span><input class="charName" placeholder="Name"></label>
        <div class="charFields" style="display:none"></div>
        <label class="field"><span class="field-label">Description</span><textarea class="charDesc" rows="8" placeholder="Identity, personality, appearance, background"></textarea></label>
        <fieldset class="charImgFieldset">
          <legend>Reference Images</legend>
          <div class="charImgGrid"></div>
          <input type="file" class="charImgFile" accept="image/png,image/jpeg,image/gif,image/webp" hidden>
          <div class="charImgPromptRow" hidden>
            <input type="text" class="charImgPrompt" placeholder="Optional portrait prompt (leave blank to use character appearance)">
            <button type="button" class="btn btn-primary charImgGenGo">Go</button>
          </div>
          <div class="form-actions charImgActions">
            <button type="button" class="btn charImgUpload">${icon('upload')}<span>Upload image&hellip;</span></button>
            <button type="button" class="btn charImgGen">${icon('image')}<span>Generate portrait</span></button>
          </div>
        </fieldset>
        <fieldset>
          <legend>Variables</legend>
          <div class="charVars"></div>
        </fieldset>
        <div class="form-actions">
          <button class="btn btn-primary charSave">Save</button>
          <button class="btn charRoll" title="Roll a character with the decision ladder - one small decision at a time, optional setting/premise grounding">${icon('sparkle')}<span>Roll a character</span></button>
          <button class="btn charGenVars" title="Generate variables for this character (off by default - use only if you want them)">${icon('regen')}<span>Generate variables</span></button>
          <button class="btn charSync" title="Replace the values of this character's existing variables with the values currently in play. Variables are not written to disk until you press Save.">${icon('sliders')}<span>Overwrite variable values with play values</span></button>
        </div>
      </div>
    </div>
  `;

  const listEl = container.querySelector('.charList');
  const nameEl = container.querySelector('.charName');
  const descEl = container.querySelector('.charDesc');
  const varsEl = container.querySelector('.charVars');
  const fieldsEl = container.querySelector('.charFields');
  const imgGridEl = container.querySelector('.charImgGrid');
  const imgFileEl = container.querySelector('.charImgFile');
  const imgPromptRow = container.querySelector('.charImgPromptRow');
  const imgPromptEl = container.querySelector('.charImgPrompt');

  function renderImages() {
    imgGridEl.innerHTML = '';
    if (!editingImages.length) {
      imgGridEl.innerHTML = '<div class="char-img-empty">No reference images yet. Upload one or generate a portrait to keep this character\'s look consistent during play.</div>';
      return;
    }
    editingImages.forEach((img, idx) => {
      const card = document.createElement('div');
      card.className = 'char-img-card' + (img.primary ? ' primary' : '');
      const thumb = document.createElement('img');
      thumb.src = img.url;
      thumb.alt = img.label || 'Character reference';
      thumb.title = img.primary ? 'Primary reference image' : 'Click to set as primary reference';
      thumb.onclick = () => {
        editingImages = editingImages.map((item, i) => ({ ...item, primary: i === idx }));
        renderImages();
      };
      const bar = document.createElement('div');
      bar.className = 'char-img-bar';
      const badge = document.createElement('span');
      badge.className = 'char-img-badge';
      badge.textContent = img.primary ? 'Primary' : 'Ref';
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn btn-icon btn-icon-sm';
      del.title = 'Remove reference image';
      del.innerHTML = icon('close');
      del.onclick = () => {
        const wasPrimary = img.primary;
        editingImages.splice(idx, 1);
        if (wasPrimary && editingImages.length) editingImages[0].primary = true;
        renderImages();
      };
      bar.append(badge, del);
      card.append(thumb, bar);
      imgGridEl.appendChild(card);
    });
  }

  container.querySelector('.charImgUpload').onclick = () => imgFileEl.click();
  imgFileEl.onchange = async () => {
    const file = imgFileEl.files?.[0];
    imgFileEl.value = '';
    if (!file) return;
    pushBusy();
    try {
      const res = await api.uploadImage(file);
      editingImages.push({ url: res.url, primary: editingImages.length === 0 });
      renderImages();
      toast('Reference image uploaded — press Save to keep it on this character');
    } catch (e) {
      toast('Upload failed: ' + e.message, 'error');
    } finally {
      popBusy();
    }
  };

  container.querySelector('.charImgGen').onclick = () => {
    const cfg = getImageGenConfig();
    if (!cfg.server_url) {
      toast('Configure an image server in Images first', 'error');
      return;
    }
    imgPromptRow.hidden = !imgPromptRow.hidden;
    if (!imgPromptRow.hidden && !imgPromptEl.value.trim()) {
      const draftChar = {
        name: nameEl.value.trim(),
        description: descEl.value,
        fields: collectFields(),
      };
      const summary = characterVisualSummary(draftChar);
      imgPromptEl.value = summary
        ? `character portrait of ${draftChar.name || 'character'}, ${summary}`
        : `character portrait of ${draftChar.name || 'character'}`;
      imgPromptEl.focus();
    }
  };

  container.querySelector('.charImgGenGo').onclick = async () => {
    pushBusy();
    try {
      const draftChar = {
        name: nameEl.value.trim() || 'character',
        description: descEl.value,
        fields: collectFields(),
      };
      const art = await generateCharacterPortrait(draftChar, imgPromptEl.value.trim());
      editingImages.push({
        url: art.url,
        prompt: art.prompt,
        primary: editingImages.length === 0,
      });
      imgPromptRow.hidden = true;
      renderImages();
      toast('Portrait generated — press Save to attach it to this character');
    } catch (e) {
      if (e.name !== 'AbortError') toast('Portrait generation failed: ' + e.message, 'error');
    } finally {
      popBusy();
    }
  };

  // Structured fields from the character ladder (ladder.js owns the
  // names). Inputs appear only for fields the character actually has;
  // freeform characters keep editing through the description alone.
  function renderFields(fields) {
    fieldsEl.innerHTML = '';
    const present = CHARACTER_FIELDS.filter(([key]) => fields?.[key]);
    if (!present.length) {
      fieldsEl.style.display = 'none';
      return;
    }
    fieldsEl.style.display = '';
    present.forEach(([key, label]) => {
      const el = document.createElement('label');
      el.className = 'field';
      const span = document.createElement('span');
      span.className = 'field-label';
      span.textContent = label;
      if (key === 'gender') {
        const select = document.createElement('select');
        select.className = 'charField';
        select.dataset.field = key;
        const ADD_CUSTOM = '__add_custom__';
        let prevValue = fields[key] || '';
        const populate = (selected) => {
          select.innerHTML = '';
          const options = getGenderOptions().map((g) => ({ id: g.id, label: g.label }));
          // Keep an unrecognized stored value selectable instead of losing it.
          if (selected && selected !== ADD_CUSTOM && !options.some((o) => o.id === selected)) {
            options.push({ id: selected, label: selected });
          }
          for (const o of options) {
            const opt = document.createElement('option');
            opt.value = o.id;
            opt.textContent = o.label;
            select.appendChild(opt);
          }
          const addOpt = document.createElement('option');
          addOpt.value = ADD_CUSTOM;
          addOpt.textContent = '+ Add custom gender…';
          select.appendChild(addOpt);
          select.value = selected;
          prevValue = select.value;
        };
        populate(prevValue);
        select.addEventListener('change', async () => {
          if (select.value !== ADD_CUSTOM) { prevValue = select.value; return; }
          const entered = await promptDialog({
            title: 'Add custom gender',
            message: 'Saved to your gender list for dropdowns and ladder rolls.',
            placeholder: 'e.g. non-binary',
            confirmText: 'Add',
          });
          if (entered) {
            const id = addCustomGender(entered);
            populate(id || prevValue);
          } else {
            select.value = prevValue;
          }
        });
        el.append(span, select);
      } else {
        const input = document.createElement('input');
        input.className = 'charField';
        input.dataset.field = key;
        input.value = fields[key] || '';
        el.append(span, input);
      }
      fieldsEl.appendChild(el);
    });
  }

  function collectFields() {
    const fields = {};
    fieldsEl.querySelectorAll('.charField').forEach((input) => {
      if (input.value.trim()) fields[input.dataset.field] = input.value.trim();
    });
    return fields;
  }

  function renderList() {
    listEl.innerHTML = '';
    store.characters.forEach((c) => {
      const li = document.createElement('li');
      li.className = 'bitem' + (editingChar?.id === c.id ? ' selected' : '');
      li.tabIndex = 0;
      li.onclick = () => select(c);
      li.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); select(c); } };

      const main = document.createElement('div');
      main.className = 'bitem-main';
      const nameEl2 = document.createElement('div');
      nameEl2.className = 'bitem-name';
      nameEl2.textContent = c.name;
      main.appendChild(nameEl2);
      // The role the entry was originally rolled as (premise extension
      // path). Display only - the name itself stays clean for prompts.
      if (c.origin_role) {
        const tag = document.createElement('span');
        tag.className = 'bitem-meta';
        tag.textContent = `premise ${c.origin_role}`;
        main.appendChild(tag);
      }
      li.appendChild(main);

      const actions = document.createElement('div');
      actions.className = 'bitem-actions';
      const delBtn = document.createElement('button');
      delBtn.className = 'btn btn-icon btn-icon-sm';
      delBtn.title = 'Delete character';
      delBtn.innerHTML = icon('trash');
      delBtn.onclick = async (e) => {
        e.stopPropagation();
        const ok = await confirmDialog({
          title: `Delete "${c.name}"?`,
          message: 'Any premises or adventures referencing them will just show them as missing.',
          confirmText: 'Delete',
          danger: true,
        });
        if (!ok) return;
        await api.deleteCharacter(c.id);
        if (editingChar?.id === c.id) {
          editingChar = null;
          editingImages = [];
          nameEl.value = '';
          descEl.value = '';
          renderFields(null);
          renderImages();
          renderVariableEditor(varsEl, [], () => {});
          updateRollButton();
        }
        setCharacters(await api.listCharacters());
      };
      actions.appendChild(delBtn);
      li.appendChild(actions);
      listEl.appendChild(li);
    });
    if (!store.characters.length) {
      listEl.innerHTML = '<div class="b-empty">No characters yet. Create one, or let the AI draft one.</div>';
    }
  }

  // The roll button does double duty: a fresh roll with nothing selected
  // (or a non-ladder character selected), and a re-open of the ladder in
  // edit mode when a ladder-made standalone character is selected. The
  // label follows so the user can tell which one they are about to get.
  function updateRollButton() {
    const rollBtn = container.querySelector('.charRoll');
    const label = rollBtn.querySelector('span');
    if (editingChar?.decisions?.target === 'standalone') {
      label.textContent = 'Re-roll from decisions';
      rollBtn.title = "Re-open this character's ladder with its recorded decisions - reroll the assembly on identical decisions, change a rung and let the chain re-stitch, or save the result as a copy.";
    } else {
      label.textContent = 'Roll a character';
      rollBtn.title = 'Roll a character with the decision ladder - one small decision at a time, optional setting/premise grounding';
    }
  }

  function select(c) {
    editingChar = c;
    editingImages = (c.images || []).map((img) => ({ ...img }));
    nameEl.value = c.name;
    descEl.value = c.description;
    renderFields(c.fields);
    renderImages();
    renderVariableEditor(varsEl, c.variables || [], () => {});
    updateRollButton();
    renderList();
  }

  container.querySelector('.charSave').onclick = async () => {
    const char = editingChar || { id: slug(nameEl.value.trim()), variables: [] };
    char.name = nameEl.value.trim();
    char.description = descEl.value;
    char.images = editingImages.map((img) => ({ ...img }));
    if (editingChar?.fields || fieldsEl.querySelector('.charField')) char.fields = collectFields();
    await api.saveCharacter(char);
    editingChar = char;
    setCharacters(await api.listCharacters());
    toast('Character saved');
  };

  container.querySelector('.charSync').onclick = () => {
    if (!editingChar) { toast('Select a character first', 'error'); return; }
    if (!store.currentAdventure) { toast('No adventure is currently active', 'error'); return; }
    editingChar = syncCharacterFromLive(editingChar);
    renderVariableEditor(varsEl, editingChar.variables, () => {});
    toast('Variable values replaced with the current in-play values - not saved until you press Save');
  };

  // The character ladder: fresh rolls take the standalone entry (optional
  // grounding - none / setting / premise - identity + depth rungs, bio
  // assembled for the library). A ladder-made STANDALONE character
  // reopens in edit mode instead: decisions loaded, re-roll the assembly
  // on identical decisions or change a rung and let the chain
  // re-stitch - the same re-open + save-as-copy treatment the world
  // editors give settings, premises, and adventures. Premise-extended
  // characters belong to the premise's flow (extend from the premise
  // editor). Variables stay a separate, manual affair (unchanged policy).
  container.querySelector('.charRoll').onclick = () => {
    if (editingChar?.decisions?.target === 'standalone') {
      openLadderModal({
        ladder: 'character',
        banner: `Editing "${editingChar.name}" from its recorded decisions - reroll the assembly on identical decisions, or change a rung and let the chain re-stitch.`,
        decisions: editingChar.decisions,
        initialDescription: editingChar.description,
        onAccept: (generated, acceptOpts = {}) => {
          if (acceptOpts.asCopy) {
            // A copy is a NEW library entry: fresh id, fresh variable
            // set, the original record untouched on disk. Not saved
            // until the user presses Save.
            editingChar = {
              id: slug(generated.name),
              name: generated.name,
              description: generated.description,
              variables: [],
              fields: generated.fields,
              decisions: generated.decisions,
            };
            toast('Copy staged - Save writes it as a new character');
          } else {
            editingChar = {
              ...editingChar,
              name: generated.name,
              description: generated.description,
              fields: generated.fields,
              decisions: generated.decisions,
            };
          }
          nameEl.value = editingChar.name;
          descEl.value = editingChar.description;
          renderFields(editingChar.fields);
          renderVariableEditor(varsEl, editingChar.variables || [], () => {});
          updateRollButton();
          renderList();
        },
      });
      return;
    }
    rollCharacterStandalone();
  };

  container.querySelector('.charGenVars').onclick = async () => {
    if (!editingChar && !nameEl.value.trim()) { toast('Name the character first (or select one)', 'error'); return; }
    const generated = await generateVariables(descEl.value || nameEl.value);
    if (!generated.length) { toast('No variables came back - see console for the raw output', 'error'); return; }

    const current = (editingChar ? editingChar.variables : []) || [];
    const byName = new Map(current.map((v) => [v.name, v]));
    generated.forEach((v) => byName.set(v.name, v));
    const merged = Array.from(byName.values());

    if (editingChar) {
      editingChar.variables = merged;
    } else {
      editingChar = { id: slug(nameEl.value.trim()), name: nameEl.value.trim(), description: descEl.value, variables: merged };
    }
    renderVariableEditor(varsEl, merged, () => {});
  };

  renderImages();
  renderList();
  const unsubList = on('characters:changed', renderList);
  // busy alone, not isLocked() - see entity-panel era comments: this
  // panel lives inside a modal, and modalOpen becomes true the moment its
  // own modal opens.
  setControlsDisabled(container, store.busy);
  const unsubBusy = on('busy:changed', (busy) => setControlsDisabled(container, busy));
  return () => { unsubList(); unsubBusy(); };
}