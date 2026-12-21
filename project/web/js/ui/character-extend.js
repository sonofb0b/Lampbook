// Character extension orchestration - the glue between a premise's
// decisions record and the character ladder.
//
// Three paths in, differing only in where the identity facts come from
// (see ladder.js "character ladder"):
//   - extendPremiseCharacter: extend the player or the companion of a
//     premise. Identity is auto-filled from the premise's decisions
//     and LOCKED (the premise is the source of truth); only the depth
//     half runs, and its picks integrate by RE-ASSEMBLING the premise
//     description (decisions-based integration - no splicing). Re-running
//     an extension overwrites the previous one; the user is warned and
//     may keep the previous generation as a library copy.
//   - rollCharacterStandalone: a standalone character for the library,
//     with optional grounding (a setting, or a setting+premise). No
//     context = a character from anywhere; a premise context adds its
//     closed pools and the "where they stand" rung.
//
// Every generated character lands in the character library. Premise-
// path entries carry the structured fields but no bio (the extended
// characterization lives in the premise description and in the fields);
// the premise's decisions record carries a reference id so a re-run
// UPDATES the same entry instead of spawning duplicates.

import { openLadderModal } from './ladder-modal.js';
import { api } from '../api.js';
import { store, setCharacters } from '../store.js';
import { premiseDigest, settingDigest } from '../ladder.js';
import { showModal, hideModal } from './modal.js';
import { toast } from './toast.js';
import { slug } from '../id.js';

// Where each target's library-entry reference lives in the premise's
// decisions record.
const CHAR_REF_KEY = { player: 'player_character_id', companion: 'companion_character_id' };

// Ancestor context for the rungs, identical in shape to the adventure
// ladder's (description + decisions digests of every ancestor present).
export function characterContextText(setting, premise) {
  if (premise) {
    return [premise.description, premiseDigest(premise), settingDigest(setting)]
      .filter(Boolean).join('\n\n');
  }
  if (setting) return [setting.description, settingDigest(setting)].filter(Boolean).join('\n\n');
  return '';
}

// Identity facts for a target, from the premise's decisions. Only
// truthy fields become locked rungs - a hand-made premise with no
// player name leaves the name rung free to roll.
function identityFromPremise(premise, target) {
  const d = premise?.decisions;
  if (!d) return null;
  if (target === 'companion') {
    if (!d.companion) return null;
    return {
      gender: d.companion.gender,
      people: d.companion.people,
      profession: d.companion.profession,
      name: d.companion.name,
      appearance: d.companion.appearance,
      personality: d.companion.personality,
    };
  }
  return {
    gender: d.player_gender,
    people: d.people,
    profession: d.profession,
    name: d.player_name,
    appearance: d.player_appearance,
  };
}

function buildLockedIdentity(target, identity) {
  const locked = {};
  for (const [rungId, value] of [
    ['gender', identity.gender], ['people', identity.people], ['profession', identity.profession],
    ['name', identity.name], ['appearance', identity.appearance],
    ['personality', identity.personality],
  ]) {
    if (value) locked[rungId] = value;
  }
  return locked;
}

// The library entry this extension belongs to: the stored reference id
// first, then a name match (covers extensions made before the reference
// existed).
function findCharacterEntry(premise, target, identity) {
  const refId = premise.decisions?.[CHAR_REF_KEY[target]];
  if (refId) {
    const found = store.characters.find((c) => c.id === refId);
    if (found) return found;
  }
  const nm = identity.name || '';
  return store.characters.find((c) => c.name === nm) || null;
}

// Overwrite warning for re-running an extension. Three outcomes:
// 'overwrite' | 'copy' (overwrite, keeping the previous generation as a
// library copy) | null (cancel).
function overwriteDialog(name, target) {
  return new Promise((resolve) => {
    const who = target === 'player' ? 'the player' : 'the companion';
    const wrap = document.createElement('div');
    wrap.className = 'confirm';
    wrap.innerHTML = `
      <h3 class="confirm-title"></h3>
      <p class="confirm-message"></p>
      <div class="confirm-actions">
        <button class="btn confirm-cancel">Cancel</button>
        <button class="btn ov-copy">Overwrite, keep previous as a copy</button>
        <button class="btn btn-primary ov-overwrite">Overwrite</button>
      </div>
    `;
    wrap.querySelector('.confirm-title').textContent = `Extend ${who} again?`;
    wrap.querySelector('.confirm-message').textContent =
      `"${name}" already has extended details. Re-rolling replaces them and re-assembles the ` +
      `premise description from the same decisions.`;
    function done(result) {
      hideModal();
      resolve(result);
    }
    wrap.querySelector('.confirm-cancel').onclick = () => done(null);
    wrap.querySelector('.ov-copy').onclick = () => done('copy');
    wrap.querySelector('.ov-overwrite').onclick = () => done('overwrite');
    showModal(wrap, () => done(null));
  });
}

async function applyExtension({ premise, target, generated, existingEntry, keepCopy, oldDescription, savePremise, onUpdated }) {
  // 1. Optionally preserve the previous generation as a library copy.
  //    The copy keeps the old structured fields; its description field
  //    carries the previous premise description - that prose is the
  //    previous generation's text, and it is otherwise lost when the
  //    premise is re-assembled.
  if (keepCopy && existingEntry) {
    const copy = {
      ...existingEntry,
      id: `${existingEntry.id}-prev-${Date.now()}`,
      name: `${existingEntry.name} (previous)`,
      description: oldDescription,
    };
    await api.saveCharacter(copy);
  }
  // 2. Upsert the library entry: premise-path entries carry the
  //    structured fields but no bio. The role is recorded as a FIELD
  //    (origin_role) - never appended to the name, which would leak a
  //    role into prompts when the entry is picked for a different role
  //    in a later premise ("Corin (player)", read as a companion).
  const entry = existingEntry
    ? { ...existingEntry }
    : { id: slug(generated.name), variables: [], description: '' };
  entry.name = generated.name;
  entry.origin_role = target;
  entry.fields = generated.fields;
  await api.saveCharacter(entry);
  // Library refreshed BEFORE the premise write: if the premise save
  // fails (e.g. a stale form), the character is still in the library.
  setCharacters(await api.listCharacters());
  // 3. Fold the depth into the premise's decisions record and write the
  //    re-assembled description. The reference id makes the NEXT
  //    extension update this same entry.
  const sd = { ...generated.premiseDecisions };
  sd[CHAR_REF_KEY[target]] = entry.id;
  const updated = { ...premise, description: generated.description, decisions: sd };
  try {
    await savePremise(updated);
  } catch (e) {
    // The character entry is saved and named; the name-match fallback in
    // findCharacterEntry still finds it on a re-run.
    toast(`Character saved to the library, but the premise failed to save: ${e.message}`, 'error');
    throw e;
  }
  onUpdated?.(updated);
  toast(target === 'player' ? 'Player extended' : 'Companion extended');
}

// Extend the player or the companion of a premise via the character
// ladder. Saves the premise (description + decisions) and the library
// entry when the user accepts.
export function extendPremiseCharacter({ premise, target, savePremise, onUpdated }) {
  if (!premise?.decisions) { toast('This premise has no decisions record - generate it with the ladder first', 'error'); return; }
  const identity = identityFromPremise(premise, target);
  if (!identity) { toast('This premise has no companion to extend', 'error'); return; }

  const existingEntry = findCharacterEntry(premise, target, identity);
  const alreadyExtended = target === 'player'
    ? !!premise.decisions.player_depth
    : !!premise.decisions.companion_depth;

  const open = (keepCopy) => {
    const oldDescription = premise.description || '';
    openLadderModal({
      ladder: 'character',
      banner: target === 'player'
        ? `Extending the player (${identity.name}) - identity comes from the premise's decisions; the new rungs add depth, and the premise description is re-assembled.`
        : `Extending the companion (${identity.name}) - identity comes from the premise's decisions; the new rungs add depth, and the premise description is re-assembled.`,
      personalityToggle: target === 'player',
      noReset: true,
      lockedIdentity: buildLockedIdentity(target, identity),
      seed: { target, premise: premise.decisions, setting: store.currentSetting?.decisions || null },
      getContextText: () => characterContextText(store.currentSetting, premise),
      premiseDecisions: premise.decisions,
      oldDescription,
      onAccept: (generated) => {
        applyExtension({
          premise, target, generated, existingEntry, keepCopy, oldDescription,
          savePremise, onUpdated,
        }).catch((e) => toast(`Failed to save: ${e.message}`, 'error'));
      },
    });
  };

  if (alreadyExtended) {
    overwriteDialog(identity.name, target).then((choice) => {
      if (!choice) return;
      open(choice === 'copy');
    });
    return;
  }
  open(false);
}

// ---- standalone entry ----

// Context picker: no grounding at all, a setting, or a setting plus one
// of its premises. "None" is a first-class choice - a user who opens
// the program wanting characters first hits no barrier.
function chooseContext() {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'confirm';
    wrap.innerHTML = `
      <h3 class="confirm-title">Roll a character</h3>
      <p class="hint">Optional grounding. A setting anchors the identity rungs in a world. A premise
      also lets them roll from its information and adds the "relationship with you" rung.</p>
      <label class="field"><span class="field-label">Setting (optional)</span><select class="ctx-setting">
        <option value="">none</option></select></label>
      <label class="field"><span class="field-label">Premise (optional - needs a setting)</span><select class="ctx-premise" disabled>
        <option value="">none</option></select></label>
      <div class="confirm-actions">
        <button class="btn confirm-cancel">Cancel</button>
        <button class="btn btn-primary ctx-ok">Roll</button>
      </div>
    `;
    const settingSel = wrap.querySelector('.ctx-setting');
    const premiseSel = wrap.querySelector('.ctx-premise');
    store.settings.forEach((s) => {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = s.name;
      settingSel.appendChild(opt);
    });
    settingSel.onchange = async () => {
      premiseSel.innerHTML = '<option value="">none</option>';
      premiseSel.disabled = !settingSel.value;
      if (!settingSel.value) return;
      try {
        const premises = await api.listPremises(settingSel.value);
        premises.forEach((pr) => {
          const opt = document.createElement('option');
          opt.value = pr.id;
          opt.textContent = pr.name;
          premiseSel.appendChild(opt);
        });
        premiseSel._options = premises;
      } catch (e) {
        toast(`Failed to load premises: ${e.message}`, 'error');
      }
    };
    function done(result) {
      hideModal();
      resolve(result);
    }
    wrap.querySelector('.confirm-cancel').onclick = () => done(null);
    wrap.querySelector('.ctx-ok').onclick = () => {
      const setting = store.settings.find((s) => s.id === settingSel.value) || null;
      const premise = settingSel.value && premiseSel.value
        ? (premiseSel._options || []).find((pr) => pr.id === premiseSel.value) || null
        : null;
      done({ setting, premise });
    };
    showModal(wrap, () => done(null));
  });
}

// Roll a standalone character for the library, with optional grounding.
export async function rollCharacterStandalone() {
  const ctx = await chooseContext();
  if (!ctx) return;
  openLadderModal({
    ladder: 'character',
    banner: ctx.premise
      ? `Rolled against the premise "${ctx.premise.name}" - its pools feed the identity rungs.`
      : ctx.setting
        ? `Rolled against the setting "${ctx.setting.name}".`
        : 'No grounding selected - the identity rungs roll unanchored.',
    seed: {
      target: 'standalone',
      premise: ctx.premise?.decisions || null,
      setting: ctx.setting?.decisions || null,
    },
    getContextText: () => characterContextText(ctx.setting, ctx.premise),
    onAccept: async (generated) => {
      const entry = {
        id: slug(generated.name),
        name: generated.name,
        description: generated.description,
        variables: [],
        fields: generated.fields,
        decisions: generated.decisions,
      };
      await api.saveCharacter(entry);
      setCharacters(await api.listCharacters());
      toast('Character rolled');
    },
  });
}
