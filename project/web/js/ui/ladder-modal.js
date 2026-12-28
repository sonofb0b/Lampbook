// The decision-ladder wizard - generic over the ladder registry
// (ladder.js LADDERS): each rung of the active ladder is rendered as a
// card; the model's list arrives streamed, an RNG pick is made
// client-side the moment the list lands, and the chain continues
// automatically. Nothing pauses: RNG by default, intervention on demand -
// once the chain finishes, EVERY rung shows its full list as chips and
// its controls, so the user can:
//   - click a chip        -> change that pick (multi-pick rungs toggle,
//                            clamped to the rung's bounds)
//   - "reroll"            -> re-pick from the cached list (free, no call)
//   - "new list"          -> re-ask the rung (new API call), then re-pick
// Any change invalidates every downstream rung and re-rolls the chain
// from there - context flows downward, so a changed genre with a stale
// subgenre would be incoherent. That invalidation rule is the same one
// the onboarding review phase uses for rerolling levels.
//
// Two special rung types:
//   chance rungs - no model call at all: a client-side weighted coin
//                  flip, with a probability selector on the card (25/50/75)
//                  so users can bias it. Rerolling re-flips.
//   when(sel)    - a rung whose condition is false is skipped without a
//                  call (its state resets, so a later change that makes
//                  the condition true will run it) - the companion block
//                  of the premise ladder hangs off its chance rung this
//                  way.
//
// The assembly rung's output is shown as the final draft; Accept hands
// { name, description, decisions, variables: [] } to the caller. The
// decisions record is what makes later re-stitching possible without
// re-deciding (persisted via the entity's Decisions field in main.go).
//
// Premise ladders add a cast picker above the rungs: characters from
// the library, each with a role (player / companion / other). Player and
// companion roles pre-decide the matching identity rungs - locked where
// the character carries the fact, pinned (menu still rolls, pick fixed)
// for the two pool rungs, untouched where it lacks the fact. "Other"
// characters ride into the assembly as cast material. The record keeps
// the ids and roles (preset_characters), so edit mode restores the cast
// and accept can attach the characters to the premise. See ladder.js
// applyPremisePresets / premisePresetLocks for the sel-side rules.

import { getLadder, listLaddersFor, defaultLadderIdFor, pickRandom, applyCharacterDepth, applyPremisePresets } from '../ladder.js';
import { renderPromptPreview } from '../ladder-engine.js';
import { getGenderOptions, addCustomGender, getPrefs, savePrefs } from '../prefs.js';
import { promptDialog } from './dialog.js';
import { on as onStore } from '../store.js';
import { openLadderEditor } from './ladder-editor.js';
import { showModal, hideModal } from './modal.js';
import { store, getRecentNames, recordRecentName } from '../store.js';
import {
  getVoices, setVoices, getDirectives, setDirectives,
  getSeedGroups, setSeedGroups, sampleSeedPhrase, recordSeedPhrase,
  getRefinementSteps, setRefinementSteps, getEnabledRefinementSteps,
} from '../creative-library.js';
import { runRefinementPipeline } from '../generate.js';
import { getProfiles, setActiveProfile } from '../slop-profiles.js';
import { abortGeneration } from '../api.js';
import { createLivePreview } from './preview.js';
import { icon } from './icons.js';
import { toast } from './toast.js';

// options:
//   ladder   - which KIND of ladder ('setting' | 'premise' | 'adventure' |
//              'character'); which ladder FILE is decided by the picker
//              (the record's own ladder in edit mode, else the persisted
//              per-kind pick, else the immutable default)
//   seed     - optional ancestor decisions record handed to L.seedSel (the
//              adventure ladder reads the parent premise's decisions so
//              its rungs prompt against facts already decided; the
//              character ladder reads { target, premise })
//   desire   - initial text for the desire input (usually empty)
//   getContextText - optional () -> ancestor context fed to the rungs
//                    (e.g. the setting's description + decisions digest)
//   onAccept - called with the generated entity; never called on cancel
//
// Character ladder extras (see ladder.js for the ladder itself):
//   lockedIdentity     - { rungId: pick } identity facts auto-filled from a
//                        premise's decisions; those rungs render as decided
//                        WITHOUT a change button (the premise is the source
//                        of truth) and are never executed
//   personalityToggle  - show the opt-in "also roll a personality" checkbox
//                        (player target only - the player's personality
//                        belongs to the user by default)
//   noReset            - hide "edit desire" (premise path: resetting would
//                        wipe the locked identity)
//   banner             - one-line explanation of the entry path, shown at top
//   oldDescription     - the text the assembly will REPLACE (A/B preview on
//                        the assembly card; accept swaps, discard keeps)
//   premiseDecisions  - the premise's decisions record (premise path), so
//                        accept can hand back the depth-folded record
//   seedState          - OPTIONAL shared { enabled, phrase } for the
//                        Modifications section's seed interface. When given,
//                        the toggle and phrase initialize from it, and
//                        changes made here are written BACK into the object
//                        - the Conjure walk passes one shared object down
//                        the chain, so a toggle or redraw made on one level
//                        carries to the next. Absent (standalone use): the
//                        toggle starts off and nothing is synced.
export function openLadderModal(options) {
  const kind = options.ladder;
  // Which ladder file this run uses: the record's own ladder in edit mode
  // (so a ladder-made entity reopens with the rungs that made it), the
  // caller's explicit pick, the persisted per-kind pick, else the default.
  const fallbackId = defaultLadderIdFor(kind);
  let ladderId = options.decisions?.ladder
    || options.ladderId
    || getPrefs().ladders?.[kind]
    || fallbackId;
  if (!listLaddersFor(kind).some((l) => l.id === ladderId)) ladderId = fallbackId;
  let L = getLadder(kind, ladderId);
  let editMode = false;

  const content = document.createElement('div');
  content.innerHTML = `
    <h3 class="gm-title">Generate a ${L.label} with AI</h3>
    <p class="hint">The ladder decides one thing at a time. Each rung auto-picks randomly:
    reroll it, pick from its list, or draw a new list. Changing anything re-rolls everything
    downstream. The final text is assembled from those decisions only.</p>
    <p class="hint ld-banner" style="display:none"></p>
    <div class="gm-row ld-ladder-row">
      <span class="ld-ladder-label">Ladder:</span>
      <select class="ld-ladder-picker" title="Which ladder to roll with - the immutable default, or one of your saved ladders"></select>
      <button type="button" class="btn ld-ladder-edit">${icon('pencil')}<span>Edit ladders</span></button>
    </div>
    <div class="gm-row ld-setup">
      <input class="gm-prompt" placeholder="Describe what kind of ${L.label} you want (optional)">
      <button class="btn btn-primary ld-start">${icon('sparkle')}<span>Start rolling</span></button>
      <label class="ld-toggle ld-pers-opt" style="display:none" title="The player's personality belongs to you by default. Check this to let the ladder roll one.">
        <input type="checkbox" class="ld-pers-check"><span>also roll a personality</span>
      </label>
      <button class="btn ld-reset" style="display:none" title="Change the desire - clears every decision">Edit desire</button>
    </div>
    <div class="ld-player" style="display:none">
      <div class="ld-cast-title">Player</div>
      <div class="gm-row ld-cast-addrow">
        <select class="ld-player-gender ld-material-select" aria-label="Player gender" title="The player's gender - leave on random to roll one in the ladder"></select>
        <input class="ld-player-name gm-prompt" aria-label="Player name" placeholder="Player name - leave blank to roll one">
      </div>
      <p class="hint">Pick a gender or type a name to use your own: the matching rungs are skipped and the rest of the ladder rolls around them.</p>
    </div>
    <div class="ld-cast" style="display:none">
      <div class="ld-cast-title">Cast from the library</div>
      <div class="ld-cast-rows"></div>
      <div class="gm-row ld-cast-addrow">
        <select class="ld-cast-add"></select>
        <button type="button" class="btn ld-cast-add-btn">${icon('plus')}<span>Add</span></button>
        <button type="button" class="btn ld-cast-reroll" style="display:none" title="Apply the new cast - resets every rung and re-rolls the chain from the top">${icon('regen')}<span>Re-roll the chain</span></button>
      </div>
      <p class="hint">A character set as the player or the companion pre-decides the matching rungs:
      their name, people, profession, and look come from the library entry, and anything it lacks
      still rolls. An "other" character joins the premise's cast as written. The cast can be
      changed until you start rolling.</p>
    </div>
    <details class="ld-style">
      <summary>Prose style (used by the assembly rung)</summary>
      <p class="hint">Writing style adjustment for the final assembly (choice persists to library settings).</p>
      <div class="ld-style-voices"></div>
      <div class="ld-style-directives"></div>
    </details>
    <details class="ld-mods">
      <summary>Modifications</summary>
      <p class="hint">Optional extras that steer the rolls. With seeds on, a seed line is added to every roll's
      prompt (the prose rungs are written from the decided facts only, so they stay unseeded) - each rung's
      "view prompt" shows the result.</p>
      <label class="ld-toggle ld-seed-toggle"><input type="checkbox" class="ld-seed-check"><span>use seeds to influence generation</span></label>
      <div class="ld-mods-seeds" style="display:none">
        <div class="ld-seedgroups"></div>
        <div class="seed-preview"></div>
      </div>
    </details>
    <details class="ld-fixes">
      <summary>Fixes</summary>
      <p class="hint">Post-processing for the assembled prose. The enabled refinement steps run over the final text
      after the chain (and can be re-run from the assembly card); the slop profile guides and scans the assembly rolls.
      Choices persist to library settings.</p>
      <div class="ld-fixes-steps"></div>
      <label class="field ld-fixes-profile-field"><span class="field-label">Slop profile</span>
        <select class="ld-fixes-profile"></select>
      </label>
    </details>
    <div class="ld-rungs"></div>
    <div class="gm-status"></div>
    <div class="gm-actions">
      <button class="btn gm-stop" style="display:none">${icon('stop')}<span>Stop</span></button>
      <button class="btn gm-cancel">Cancel</button>
      <button class="btn btn-primary gm-accept" disabled>Accept</button>
      <button class="btn gm-copy" style="display:none" title="Fill the editor with this draft as a NEW entity - the original stays untouched on disk">Save as copy</button>
    </div>
  `;

  const bannerEl = content.querySelector('.ld-banner');
  const persRow = content.querySelector('.ld-pers-opt');
  const persCheck = content.querySelector('.ld-pers-check');
  if (options.banner) { bannerEl.textContent = options.banner; bannerEl.style.display = ''; }
  if (options.personalityToggle) persRow.style.display = '';
  const noReset = options.ladder === 'character' && !!options.noReset;

  const desireEl = content.querySelector('.gm-prompt');
  const startBtn = content.querySelector('.ld-start');
  const resetBtn = content.querySelector('.ld-reset');
  const rungsEl = content.querySelector('.ld-rungs');
  const statusEl = content.querySelector('.gm-status');
  const acceptBtn = content.querySelector('.gm-accept');
  const copyBtn = content.querySelector('.gm-copy');
  const cancelBtn = content.querySelector('.gm-cancel');
  const stopBtn = content.querySelector('.gm-stop');
  const live = createLivePreview(); // docks itself beside the modal on first stream

  // Top setup fields: the premise ladder uses Player (player_gender /
  // player_name); the standalone character ladder uses Character (gender /
  // name). The premise-path character extension hides them - identity
  // comes from the premise's decisions.
  const playerSection = content.querySelector('.ld-player');
  const playerTitleEl = playerSection.querySelector('.ld-cast-title');
  const playerGenderEl = content.querySelector('.ld-player-gender');
  const playerNameEl = content.querySelector('.ld-player-name');
  const playerSetup = kind === 'premise'
    ? { genderId: 'player_gender', nameId: 'player_name', title: 'Player', noun: 'player' }
    : (kind === 'character' && !options.lockedIdentity)
      ? { genderId: 'gender', nameId: 'name', title: 'Character', noun: 'character' }
      : null;
  const PLAYER_RUNG_IDS = playerSetup ? [playerSetup.genderId, playerSetup.nameId] : [];
  if (playerSetup) {
    playerTitleEl.textContent = playerSetup.title;
    playerGenderEl.setAttribute('aria-label', `${playerSetup.title} gender`);
    playerGenderEl.title = `The ${playerSetup.noun}'s gender - leave on random to roll one in the ladder`;
    playerNameEl.setAttribute('aria-label', `${playerSetup.title} name`);
    playerNameEl.placeholder = `${playerSetup.title} name - leave blank to roll one`;
  }
  const ADD_CUSTOM_GENDER = '__add_custom__';
  let lastPlayerGender = '';
  function populatePlayerGenderSelect(selected = '') {
    playerGenderEl.innerHTML = '';
    const randOpt = document.createElement('option');
    randOpt.value = '';
    randOpt.textContent = 'Roll randomly';
    playerGenderEl.appendChild(randOpt);
    const opts = getGenderOptions();
    for (const g of opts) {
      const opt = document.createElement('option');
      opt.value = g.id;
      opt.textContent = g.label;
      playerGenderEl.appendChild(opt);
    }
    if (selected && selected !== ADD_CUSTOM_GENDER && !opts.some((g) => g.id === selected)) {
      const opt = document.createElement('option');
      opt.value = selected;
      opt.textContent = selected;
      playerGenderEl.appendChild(opt);
    }
    const addOpt = document.createElement('option');
    addOpt.value = ADD_CUSTOM_GENDER;
    addOpt.textContent = '+ Add custom gender…';
    playerGenderEl.appendChild(addOpt);
    playerGenderEl.value = selected || '';
    lastPlayerGender = playerGenderEl.value;
  }
  populatePlayerGenderSelect('');

  // Pre-made cast (premise ladder): [{ role, character }]. Edit mode
  // re-resolves the record's ids against the current library entries.
  const castSection = content.querySelector('.ld-cast');
  const castRowsEl = content.querySelector('.ld-cast-rows');
  const castAddEl = content.querySelector('.ld-cast-add');
  const castAddBtn = content.querySelector('.ld-cast-add-btn');
  const castRerollBtn = content.querySelector('.ld-cast-reroll');
  let cast = [];
  // Edit mode: a cast change marks the chain STALE instead of re-rolling
  // immediately - the user may want several cast changes before paying
  // for a full re-roll. While stale, guard() blocks rung interaction.
  let castStale = false;
  const CAST_STALE_MSG = 'cast changed - re-roll the chain to apply it';
  if (options.ladder === 'premise') castSection.style.display = '';

  desireEl.value = options.desire || '';

  let cancelled = false;
  let stopRequested = false; // stop button: halt the chain, keep the modal and every decision
  let running = false;
  let started = false;
  let desire = '';
  let materialStyle = 'prose'; // assembly material shape ('prose' | 'list') - see ladder.js
  // Ancestor context (descriptions + decisions digests) is captured
  // once at open - the ancestors under the drawer don't change mid-roll.
  const contextText = options.getContextText ? options.getContextText() : '';
  // decisions-in-progress: what rung prompts read. A ladder may seed it
  // from an ancestor's decisions record via L.seedSel (the adventure
  // ladder reads the parent premise's record).
  const freshSel = () => {
    const s = {};
    // Call seedSel unconditionally: the engine decides whether a ladder's
    // seeder needs an ancestor record (the premise seeder also seeds the
    // gender pools / reads partner prefs when there is none).
    if (L.seedSel) L.seedSel(s, options.seed);
    return s;
  };
  let sel = freshSel();
  let rungState = {};  // id -> { state, items, picks, extra, text, error, prob, toggles, outcomes }

  // (Re)build every ladder-dependent piece of state under the CURRENT L:
  // called once at open and again when the ladder picker changes ladders.
  // Edit mode (decision-based regen): every decided rung is marked done
  // with its recorded pick and `sel` is rebuilt from the record - so
  // "regenerate" is re-rolling the assembly on identical decisions, and
  // "change my mind" is re-running one rung (fresh options, since list
  // items were never persisted) and letting the chain re-stitch
  // downstream from there.
  function initState() {
    sel = freshSel();
    rungState = {};
    castStale = false;
    editMode = !!(options.decisions && L.selFromDecisions);
    if (editMode) {
      const restored = L.restoreFromDecisions(options.decisions, options.seed);
      sel = restored.sel;
      for (const rung of L.rungs) {
        if (rung.id === 'assembly') {
          rungState[rung.id] = { state: 'done', text: options.initialDescription || '', picks: [] };
          // Character ladder edit mode also gets the A/B preview: the old
          // text is what accept replaces.
          if (kind === 'character' && options.initialDescription) {
            rungState[rung.id].oldText = options.initialDescription;
          }
          continue;
        }
        // Rungs absent from the record belong to a newer ladder version
        // (the ladder gained rungs since this record was made): show them
        // skipped, with a roll action, rather than waiting on a chain that
        // never runs in edit mode.
        const picks = restored.picks[rung.id];
        if (picks) rungState[rung.id] = { state: 'done', picks, decidedOnly: true };
        // The style pass is never recorded as a pick; it stays skipped
        // until something upstream (or reroll assembly) runs it.
        else if (rung.kind === 'style_pass') rungState[rung.id] = { state: 'skipped' };
        else rungState[rung.id] = { state: 'skipped', unrecorded: true };
      }
      // When-gated rungs whose condition is unmet render as skipped, not
      // as decided (e.g. the companion block of a companion-less premise).
      for (const rung of L.rungs) {
        if (rung.when && !rung.when(sel)) rungState[rung.id] = { state: 'skipped' };
      }
    }

    // Premise-path extension (no decisions record of its own): identity
    // rungs arrive pre-decided and locked; the assembly knows what it
    // will replace, for the A/B preview.
    if (kind === 'character' && options.lockedIdentity) {
      for (const rung of L.rungs) {
        const pick = options.lockedIdentity[rung.id];
        if (pick !== undefined && pick !== null && pick !== '') {
          rungState[rung.id] = { state: 'done', picks: [pick], decidedOnly: true, locked: true };
        }
      }
      if (options.oldDescription) rungState.assembly = { state: 'pending', oldText: options.oldDescription };
      // Locked picks must land in sel BEFORE the first executed rung.
      // syncSel normally runs only after a rung completes, so with every
      // identity rung locked the first executed rung (history - or
      // personality with the opt-in) would otherwise prompt against an sel
      // with no char_* facts ("The character: undefined, a undefined
      // undefined").
      syncSel();
    }

    // Pre-made cast, edit mode: restore from the record, re-resolve the
    // library entries, re-lock the rungs the characters still decide.
    if (editMode && kind === 'premise') {
      cast = (options.decisions?.preset_characters || [])
        .map((p) => ({ role: p.role, character: store.characters.find((c) => c.id === p.id) }))
        .filter((e) => e.character);
      if (cast.length) {
        applyPremisePresets(sel, cast);
        lockPresetRungs();
        // Pinned pool rungs restore as decidedOnly from the record - align
        // their displayed picks with the CURRENT library entry, in case the
        // character was edited since the premise was made.
        for (const [rungId, key] of [['profession', 'profession'], ['peoples', 'people']]) {
          const v = sel.presets?.player?.fields?.[key];
          if (v && rungState[rungId]?.picks) rungState[rungId].picks = [v];
        }
        syncSel();
      }
    } else if (kind !== 'premise') {
      cast = [];
    }
    if (playerSetup) {
      updatePlayerSection();
      if (editMode) syncPlayerControlsFromState();
      syncPlayerControlsToCast();
    }
  }
  initState();

  const rs = (id) => rungState[id] || (rungState[id] = { state: 'pending' });

  function setStatus(text) { statusEl.textContent = text; }

  function streamOpts() {
    return {
      onDelta: live.onDelta,
      onReasoning: live.onReasoning,
      onCallStart: () => live.start(),
      excludeNames: getRecentNames(L.recentKind),
      materialStyle,
      // Modifications: seeds - the engine appends the seed line to every
      // prompt-producing rung while this is set (see seedLine in
      // ladder-engine.js); the prose rungs are never seeded.
      seedPhrase: (seedCheck.checked && seedPhrase) ? seedPhrase : null,
      contextText,
      // Lets a rung read a sibling rung's prose output (the style pass
      // rewrites the assembly's text).
      chainText: (id) => {
        const st = rungState[id];
        return st && typeof st.text === 'string' ? st.text : '';
      },
    };
  }

  // RNG pick honoring a rung's bounds; single-pick rungs avoid repeating
  // the previous pick so a reroll visibly changes something.
  function rngPick(rung, items, previous) {
    const [lo, hi] = rung.bounds;
    if (!items.length) return [];
    let count = lo === hi ? lo : lo + Math.floor(Math.random() * (hi - lo + 1));
    count = Math.max(1, Math.min(count, items.length));
    if (lo === 1 && hi === 1 && previous && items.length > 1) {
      const pool = items.filter((x) => x !== previous);
      return [pool[Math.floor(Math.random() * pool.length)]];
    }
    return pickRandom(items, count);
  }

  // Weighted client roll over a rung's named outcomes (no model call).
  // Toggle state lives on the card state and feeds the outcome weights;
  // zero-weight outcomes stay visible (as disabled-by-weight) but can
  // never be rolled.
  function rollWeighted(rung, st, currentSel) {
    if (!st.toggles) {
      st.toggles = {};
      (rung.toggles || []).forEach((t) => { if (t.default) st.toggles[t.id] = true; });
    }
    const outcomes = rung.weightedOutcomes(currentSel, st.toggles);
    const rollable = outcomes.filter((o) => o.weight > 0);
    if (!rollable.length) throw new Error('no possible outcomes');
    const total = rollable.reduce((s, o) => s + o.weight, 0);
    let r = Math.random() * total;
    let pick = rollable[rollable.length - 1];
    for (const o of rollable) { r -= o.weight; if (r < 0) { pick = o; break; } }
    st.outcomes = outcomes;
    st.items = outcomes.map((o) => o.label);
    st.picks = [pick.id];
  }

  // Mirror rung picks into `sel` - the shape rung prompts actually read.
  // The ladder owns the mapping (each ladder's fields differ); called
  // after every state change so prompts always see coherent data.
  function syncSel() {
    L.syncSel(rungState, sel);
  }

  // ---- pre-made cast (premise ladder) ----

  // Lock the rungs the cast characters decide (ladder.js owns which and
  // to what). Locked rungs render "from the library" and never execute;
  // the pool rungs are pinned instead - they still roll their menus.
  function lockPresetRungs() {
    const locks = L.presetLocks(sel);
    for (const [rungId, value] of Object.entries(locks)) {
      rungState[rungId] = { state: 'done', picks: [value], decidedOnly: true, locked: true, lockedLabel: 'from the library' };
    }
  }

  // ---- top setup fields (premise Player / character Character) ----

  // The gender selector and name field at the top of the wizard write
  // straight into the matching rungs: a filled value locks that rung (no
  // roll, and no model call for the name); leaving it blank/random lets
  // the rung roll normally.

  function playerOverrideValue(rungId) {
    if (!playerSetup) return '';
    if (rungId === playerSetup.genderId) return playerGenderEl.value;
    if (rungId === playerSetup.nameId) return playerNameEl.value.trim();
    return '';
  }

  function updatePlayerSection() {
    if (!playerSetup) { playerSection.style.display = 'none'; return; }
    const hasGender = L.rungs.some((r) => r.id === playerSetup.genderId);
    const hasName = L.rungs.some((r) => r.id === playerSetup.nameId);
    playerSection.style.display = (hasGender || hasName) ? '' : 'none';
    playerGenderEl.hidden = !hasGender;
    playerNameEl.hidden = !hasName;
  }

  function lockPlayerRung(rungId, value) {
    const prev = rungState[rungId];
    const next = { state: 'done', picks: [value], decidedOnly: true, locked: true, lockedLabel: 'set at the top' };
    // Keep the enumerated pool/snapshot from an earlier roll so the saved
    // decisions record doesn't lose it when the pick is pinned from the top.
    if (prev?.extra) next.extra = prev.extra;
    if (prev?.items) next.items = prev.items;
    rungState[rungId] = next;
  }

  // A library player cast owns the player name/gender rungs (the premise
  // presets lock them "from the library"). The top fields are cleared and
  // disabled while that is true so they never override the cast.
  function playerFieldOwnedByCast(field) {
    if (!playerSetup || kind !== 'premise') return false;
    const pl = cast.find((e) => e.role === 'player' && e.character);
    if (!pl) return false;
    if (field === 'name') return true;
    if (field === 'gender') return !!pl.character.fields?.gender;
    return false;
  }

  function syncPlayerControlsToCast() {
    if (!playerSetup) return;
    if (playerFieldOwnedByCast('gender')) playerGenderEl.value = '';
    if (playerFieldOwnedByCast('name')) playerNameEl.value = '';
  }

  function playerFieldForRung(rungId) {
    if (!playerSetup) return '';
    return rungId === playerSetup.genderId ? 'gender' : 'name';
  }

  // Apply the current control values to rung state without running the
  // chain (used at Start and before a cast reroll).
  function applyPlayerControlsToState() {
    if (!playerSetup) return;
    for (const rungId of PLAYER_RUNG_IDS) {
      if (!L.rungs.some((r) => r.id === rungId)) continue;
      const cur = rungState[rungId];
      if (cur?.locked && cur.lockedLabel === 'from the library') continue;
      if (playerFieldOwnedByCast(playerFieldForRung(rungId))) continue;
      const value = playerOverrideValue(rungId);
      if (value) lockPlayerRung(rungId, value);
    }
  }

  // Mirror decided rung picks back into the controls (edit mode init).
  function syncPlayerControlsFromState() {
    if (!playerSetup) return;
    for (const rungId of PLAYER_RUNG_IDS) {
      const cur = rungState[rungId];
      const v = cur?.state === 'done' ? (cur.picks?.[0] || '') : '';
      if (rungId === playerSetup.genderId) populatePlayerGenderSelect(v);
      else playerNameEl.value = v;
    }
  }

  function resetPlayerControl(rungId) {
    if (!playerSetup) return;
    const cur = rungState[rungId];
    const v = cur?.state === 'done' ? (cur.picks?.[0] || '') : '';
    if (rungId === playerSetup.genderId) populatePlayerGenderSelect(v);
    else playerNameEl.value = v;
  }

  // A control changed: update the matching rung and, once the chain has
  // run or an edit is in progress, re-stitch everything below it.
  function applyPlayerControlChange(rungId) {
    if (!playerSetup) return;
    if (guard()) { resetPlayerControl(rungId); return; }
    const idx = L.rungs.findIndex((r) => r.id === rungId);
    if (idx < 0) return;
    const value = playerOverrideValue(rungId);
    const cur = rungState[rungId];
    // A library cast owns this rung - never override it from the top field.
    if (cur?.locked && cur.lockedLabel === 'from the library') {
      resetPlayerControl(rungId);
      return;
    }
    if (value) {
      if (cur?.state === 'done' && cur.picks?.[0] === value) return;
      lockPlayerRung(rungId, value);
    } else {
      // Back to "roll": drop an override (or a restored edit pick) and
      // let the rung roll again.
      const canClear = (cur?.locked && cur.lockedLabel === 'set at the top') ||
        (editMode && cur?.state === 'done' && !cur?.locked);
      if (!canClear) { resetPlayerControl(rungId); return; }
      rungState[rungId] = pendingState(rungId);
    }
    // The other top field stays pinned while it holds a value (e.g. an
    // edit-mode record's name while the gender changes).
    for (const otherId of PLAYER_RUNG_IDS) {
      if (otherId === rungId) continue;
      if (!L.rungs.some((r) => r.id === otherId)) continue;
      if (rungState[otherId]?.locked && rungState[otherId].lockedLabel === 'from the library') continue;
      if (playerFieldOwnedByCast(playerFieldForRung(otherId))) continue;
      const ov = playerOverrideValue(otherId);
      if (ov) lockPlayerRung(otherId, ov);
    }
    syncSel();
    renderRungs();
    acceptBtn.disabled = true;
    if (!started && !editMode) { refresh(); return; }
    const from = value ? idx + 1 : idx;
    for (let k = from; k < L.rungs.length; k++) {
      const id = L.rungs[k].id;
      if (rungState[id]?.locked) continue;
      rungState[id] = pendingState(id);
    }
    syncSel();
    renderRungs();
    runFrom(from);
  }

  if (playerSetup) {
    playerGenderEl.onchange = async () => {
      if (playerGenderEl.value === ADD_CUSTOM_GENDER) {
        const entered = await promptDialog({
          title: 'Add custom gender',
          message: 'Saved to your gender list for dropdowns and ladder rolls.',
          placeholder: 'e.g. non-binary',
          confirmText: 'Add',
        });
        if (entered) {
          const id = addCustomGender(entered);
          populatePlayerGenderSelect(id || lastPlayerGender);
          applyPlayerControlChange(playerSetup.genderId);
        } else {
          playerGenderEl.value = lastPlayerGender;
        }
        return;
      }
      lastPlayerGender = playerGenderEl.value;
      applyPlayerControlChange(playerSetup.genderId);
    };
    playerNameEl.onchange = () => applyPlayerControlChange(playerSetup.nameId);
    playerNameEl.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); playerNameEl.blur(); }
    };
  }

  function renderCast() {
    castRowsEl.innerHTML = '';
    cast.forEach((entry, idx) => {
      const row = document.createElement('div');
      row.className = 'ld-cast-row';
      const name = document.createElement('span');
      name.className = 'ld-cast-name';
      name.textContent = entry.character.name;
      const roleSel = document.createElement('select');
      roleSel.className = 'ld-material-select';
      roleSel.title = 'Role in this premise';
      ['player', 'companion', 'other'].forEach((r) => {
        const opt = document.createElement('option');
        opt.value = r;
        opt.textContent = r;
        roleSel.appendChild(opt);
      });
      roleSel.value = entry.role;
      roleSel.onchange = () => {
        if (roleSel.value !== 'other' && cast.some((e, i) => i !== idx && e.role === roleSel.value)) {
          toast(roleSel.value === 'player'
            ? 'Only one player - a premise has a single player character'
            : 'Only one companion - the ladder rolls at most one');
          roleSel.value = entry.role;
          return;
        }
        entry.role = roleSel.value;
        castChanged();
      };
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'btn btn-icon btn-icon-sm';
      rm.title = 'Remove from the cast';
      rm.innerHTML = icon('close');
      rm.onclick = () => { cast.splice(idx, 1); castChanged(); };
      row.append(name, roleSel, rm);
      castRowsEl.appendChild(row);
    });
    castAddEl.innerHTML = '<option value="">add character...</option>' +
      store.characters
        .filter((c) => !cast.some((e) => e.character.id === c.id))
        .map((c) => `<option value="${c.id}">${c.name}</option>`)
        .join('');
  }

  // Stale detection: the current cast (id:role pairs, order-insensitive)
  // against the record the edit-mode session was opened with.
  const castKey = () => cast.map((e) => `${e.character.id}:${e.role}`).sort().join('|');
  const recordCastKey = () =>
    (options.decisions?.preset_characters || []).map((p) => `${p.id}:${p.role}`).sort().join('|');

  function updateCastStaleUI() {
    castRerollBtn.style.display = castStale ? '' : 'none';
    if (castStale) {
      if (!running) setStatus(CAST_STALE_MSG);
    } else if (statusEl.textContent === CAST_STALE_MSG) {
      setStatus(editMode ? 'decisions loaded - change a rung or reroll the assembly' : '');
    }
  }

  function castChanged() {
    syncPlayerControlsToCast();
    renderCast();
    // Edit mode: the cast is upstream of every rung, but changing it
    // does NOT re-roll on its own - batch the changes, then re-roll.
    // Reverting to exactly the recorded cast clears the stale flag.
    if (editMode && !running) {
      castStale = castKey() !== recordCastKey();
      updateCastStaleUI();
    }
    refresh();
  }

  function recastReroll() {
    castStale = false;
    updateCastStaleUI();
    syncPlayerControlsToCast();
    rungState = {};
    sel = L.selFromDecisions(options.decisions, options.seed);
    applyPremisePresets(sel, cast);
    lockPresetRungs();
    applyPlayerControlsToState();
    syncSel();
    refresh();
    runFrom(0);
  }

  castRerollBtn.onclick = () => {
    if (running) { toast('The ladder is rolling - wait for it to finish'); return; }
    recastReroll();
  };

  castAddBtn.onclick = () => {
    const c = store.characters.find((x) => x.id === castAddEl.value);
    if (!c) return;
    cast.push({ role: 'other', character: c });
    castChanged();
  };

  // ---- ladder picker (which ladder file this run uses) ----

  const ladderPickerEl = content.querySelector('.ld-ladder-picker');
  const ladderEditBtn = content.querySelector('.ld-ladder-edit');

  function renderLadderPicker() {
    ladderPickerEl.innerHTML = listLaddersFor(kind)
      .map((l) => `<option value="${l.id}"${l.id === ladderId ? ' selected' : ''}>${l.name}</option>`)
      .join('');
  }

  // Start/reset visibility per entry path: edit mode has no start (it
  // begins decided) and no reset (wiping decisions would defeat the
  // point); the character premise-path extension has no reset either.
  function applyModeUI() {
    if (editMode) {
      startBtn.style.display = 'none';
      resetBtn.style.display = 'none';
      desireEl.disabled = true;
      acceptBtn.disabled = false;
      copyBtn.style.display = '';
      setStatus('decisions loaded - change a rung or reroll the assembly');
    } else if (kind === 'character' && options.lockedIdentity) {
      resetBtn.style.display = 'none';
    }
    if (!editMode) copyBtn.style.display = 'none';
  }

  ladderPickerEl.onchange = () => {
    if (running) { ladderPickerEl.value = ladderId; toast('The ladder is rolling - wait for it to finish'); return; }
    if (started) { ladderPickerEl.value = ladderId; toast('Reset the chain before switching ladders'); return; }
    ladderId = ladderPickerEl.value;
    L = getLadder(kind, ladderId);
    // The chain resets under the new rungs. The desire INPUT is kept -
    // desire is only read when the chain starts.
    started = false;
    desire = '';
    startBtn.style.display = '';
    resetBtn.style.display = 'none';
    desireEl.disabled = false;
    acceptBtn.disabled = true;
    if (options.personalityToggle) persRow.style.display = '';
    setStatus('');
    initState();
    applyModeUI();
    renderCast();
    renderRungs();
    refresh();
    // Persist the per-kind pick (savePrefs merges into the whole record).
    savePrefs({ ladders: { ...(getPrefs().ladders || {}), [kind]: ladderId } });
  };

  ladderEditBtn.onclick = () => {
    if (running) { toast('The ladder is rolling - wait for it to finish'); return; }
    if (started) { toast('Reset the chain before editing ladders'); return; }
    openLadderEditor({ kind });
  };

  // Ladder files changed while this wizard was open (saved or deleted
  // from the editor). Only safe to apply when nothing is in progress; a
  // mid-roll rebind would swap rungs under the running chain. Rebuilding
  // the state is needed only when the CURRENT ladder's data changed -
  // otherwise an edit-mode user's in-progress rerolls are kept.
  const unsubLadders = onStore('ladders:changed', () => {
    if (cancelled || running || started) return;
    const before = JSON.stringify({ r: L.def.rungs, t: L.def.templates });
    if (!listLaddersFor(kind).some((l) => l.id === ladderId)) ladderId = defaultLadderIdFor(kind);
    const next = getLadder(kind, ladderId);
    const changed = JSON.stringify({ r: next.def.rungs, t: next.def.templates }) !== before;
    L = next;
    renderLadderPicker();
    if (changed) {
      initState();
      applyModeUI();
      renderCast();
    }
    renderRungs();
    refresh();
  });

  // ---- chain driver ----

  async function runFrom(i) {
    if (running || cancelled) return;
    stopRequested = false;
    running = true;
    refresh();
    try {
      for (let k = i; k < L.rungs.length; k++) {
        if (cancelled) break;
        const rung = L.rungs[k];
        // Locked rungs (character premise-path identity): already
        // decided from the premise's decisions, never re-executed.
        if (rungState[rung.id]?.locked) continue;
        if (rung.when && !rung.when(sel)) {
          // Condition not met: skip WITHOUT a call, and reset any stale
          // state so the rung can run later if the condition becomes true.
          rungState[rung.id] = { state: 'skipped' };
          continue;
        }
        if (stopRequested) { markStopped(k); break; }
        await runRung(k);
        if (cancelled) break; // check AFTER each rung too: an aborted rung returns
                              // without throwing, and continuing the loop would fire a
                              // fresh (unaborted) fetch for the next rung - the exact
                              // trap the api.abortGeneration docs warn about
        if (stopRequested) {
          // The aborted call either left THIS rung marked "stopped" (the
          // catch below did it) or completed before the abort landed - in
          // which case the result is kept and the next rung becomes the
          // halt point.
          if (rs(rung.id).state !== 'error') markStopped(k + 1);
          break;
        }
      }
      // The chain ran to the end - the fixes pass (enabled refinement
      // steps over the final prose) runs before the status clears, so a
      // finished modal doesn't look stuck mid-fixes. The error path skips
      // this: runRung's failure message is the status the user should
      // see. A stopped chain skips it too: the stop message is what the
      // user should see.
      if (!stopRequested) {
        const fixed = await runFixes();
        // A failed fixes pass leaves its failure message as the status.
        if (!cancelled && !stopRequested && fixed !== false) setStatus('');
      }
    } catch (e) {
      // runRung already reported the error on its card and in the status
      // line; the chain simply halts there, with a Retry button on the
      // failed rung. Everything above it is kept.
    } finally {
      running = false;
      refresh();
    }
  }

  async function runRung(i) {
    const rung = L.rungs[i];
    const st = rs(rung.id);
    st.state = 'running';
    st.error = undefined;
    renderRungs();
    setStatus(`rolling ${rung.label.toLowerCase()}...`);
    try {
      if (rung.chance !== undefined) {
        // Chance rung: no call - a weighted client coin flip. The
        // probability lives on the rung's card state so the selector can
        // bias it for the session.
        const prob = st.prob ?? rung.chance;
        st.items = ['yes', 'no'];
        st.picks = [Math.random() < prob ? 'yes' : 'no'];
      } else if (rung.weightedOutcomes) {
        // Weighted-outcome rung: no call - a client roll whose weights
        // come from the rung (given sel and the card's session toggles).
        rollWeighted(rung, st, sel);
      } else {
        const out = await rung.execute(desire, sel, streamOpts());
        if (cancelled) return;
        if (rung.kind === 'assembly' || rung.kind === 'style_pass') {
          // A style pass with no draft to rewrite completes empty - accept
          // falls back to the assembly text. An assembly with no text is
          // a rung error, same as before.
          if (!out.text) {
            if (rung.kind === 'style_pass') {
              st.text = '';
              st.profile = out.profileHits || { active: false, hits: [], repaired: 0, remaining: [] };
              st.state = 'done';
              renderRungs();
              return;
            }
            throw new Error('the model returned no text');
          }
          st.text = out.text;
          st.profile = out.profileHits || { active: false, hits: [], repaired: 0, remaining: [] };
        } else {
          if (!out.items.length) throw new Error('the model returned an empty list');
          st.items = out.items;
          st.extra = out.extra || {};
          // A pre-made cast member can pin this rung's pick (rung.pin in
          // ladder.js): the menu still rolled - and the rung's execute
          // already guaranteed the pinned value into it - but the pick is
          // the character's, not the RNG's.
          const pv = rung.pin ? (rung.pin(sel) || '') : '';
          if (pv) {
            st.picks = [pv];
            st.pinned = true;
          } else {
            st.picks = rngPick(rung, st.items, st.picks?.[0]);
          }
        }
      }
      st.state = 'done';
      syncSel();
      renderRungs();
    } catch (e) {
      if (cancelled) return; // closing - close() owns the UI
      if (stopRequested || e.name === 'AbortError') {
        // Stop pressed mid-rung: the card flips to "stopped" with a Retry
        // button - retry continues the chain from here, keeping everything
        // already decided. (An AbortError without stopRequested means some
        // other surface aborted generation; treating it the same keeps the
        // card resumable instead of stuck on "rolling...".)
        st.state = 'error';
        st.error = 'stopped';
        renderRungs();
        setStatus('stopped - retry the stopped rung to continue from there');
        return;
      }
      st.state = 'error';
      st.error = e.message;
      renderRungs();
      setStatus(`the ${rung.label.toLowerCase()} rung failed: ${e.message}`);
      throw e; // halts the chain at this rung
    }
  }

  // Fresh pending state for a rung, PRESERVING the A/B preview's oldText
  // (the text the assembly will replace): invalidating a rung above the
  // assembly, or retrying a failed assembly, must not lose the preview.
  function pendingState(id) {
    const oldText = rungState[id]?.oldText;
    return oldText ? { state: 'pending', oldText } : { state: 'pending' };
  }

  // The rung the chain halted on (Stop pressed mid-roll) shows "stopped"
  // plus its Retry button; retry resumes the chain from that rung with all
  // upstream decisions intact. The first not-yet-run rung from i onward is
  // marked - locked rungs never execute, so they are passed over. If there
  // is nothing left to run, the chain finished before the stop landed and
  // the "stopping..." status is cleared instead.
  function markStopped(i) {
    for (let k = i; k < L.rungs.length; k++) {
      const st = rs(L.rungs[k].id);
      if (st.locked) continue;
      if (st.state === 'pending' || st.state === 'running') {
        st.state = 'error';
        st.error = 'stopped';
        renderRungs();
        setStatus('stopped - retry the stopped rung to continue from there');
        return;
      }
      if (st.state === 'done' || st.state === 'skipped') continue;
      return; // error (just marked or failed) - already resumable
    }
    setStatus(''); // ran off the end: the chain completed
  }

  // Reset rungs from index i onward and re-roll the chain from there.
  // Locked rungs (library cast, player setup overrides) keep their pick
  // and stay skipped by the chain.
  function invalidateFrom(i) {
    for (let k = i; k < L.rungs.length; k++) {
      const id = L.rungs[k].id;
      if (rungState[id]?.locked) continue;
      rungState[id] = pendingState(id);
    }
    syncSel();
    renderRungs();
    acceptBtn.disabled = true;
    runFrom(i);
  }

  // ---- user adjustments (only while the chain is idle) ----

  function guard() {
    if (running) { toast('The ladder is rolling - wait for it to finish'); return true; }
    if (castStale) { toast('The cast changed - re-roll the chain first'); return true; }
    return false;
  }

  function togglePick(i, item) {
    const rung = L.rungs[i];
    const st = rs(rung.id);
    const [lo, hi] = rung.bounds;
    const idx = st.picks.indexOf(item);
    if (idx >= 0) {
      if (st.picks.length <= lo) { toast(`Keep at least ${lo} pick${lo === 1 ? '' : 's'}`); return; }
      st.picks.splice(idx, 1);
    } else {
      if (st.picks.length >= hi) { toast(`Pick at most ${hi}`); return; }
      st.picks.push(item);
    }
    syncSel();
    invalidateFrom(i + 1);
  }

  function singlePick(i, item) {
    const st = rs(L.rungs[i].id);
    if (st.picks?.[0] === item) return;
    st.picks = [item];
    syncSel();
    invalidateFrom(i + 1);
  }

  // ---- rendering ----

  function refresh() {
    renderRungs();
    const assemblyDone = rs('assembly').state === 'done' && rs('assembly').text;
    // Edit mode has no start step (everything is decided on open), so it
    // counts as started - without this, the first refresh after any
    // edit-mode re-roll disabled Accept permanently.
    acceptBtn.disabled = castStale || !((started || editMode) && !running && assemblyDone);
    copyBtn.disabled = acceptBtn.disabled;
    startBtn.disabled = running;
    stopBtn.style.display = running ? '' : 'none';
    resetBtn.style.display = started && !running && !noReset ? '' : 'none';
    // The cast belongs to setup: frozen once the chain rolls (edit mode
    // has no setup phase, so it stays editable there while idle).
    const castLocked = running || (started && !editMode);
    castSection.querySelectorAll('select, button').forEach((el) => { el.disabled = castLocked; });
    playerGenderEl.disabled = running || castStale || playerFieldOwnedByCast('gender');
    playerNameEl.disabled = running || castStale || playerFieldOwnedByCast('name');
  }

  function renderRungs() {
    rungsEl.innerHTML = '';
    L.rungs.forEach((rung, i) => rungsEl.appendChild(renderRung(rung, i)));
  }

  const STATE_TEXT = {
    pending: 'waiting',
    running: 'rolling...',
    error: 'failed',
    done: 'done',
    skipped: 'skipped',
  };

  function renderRung(rung, i) {
    const st = rs(rung.id);
    const card = document.createElement('div');
    card.className = `ld-rung is-${st.state}`;
    if (st.state === 'running') card.classList.add('is-current');

    const head = document.createElement('div');
    head.className = 'ld-rung-head';
    const label = document.createElement('span');
    label.className = 'ld-rung-label';
    label.textContent = rung.label;
    const stateEl = document.createElement('span');
    stateEl.className = 'ld-rung-state';
    stateEl.textContent = st.error || STATE_TEXT[st.state] || '';

    // Transparency: the exact prompt this rung sends, rendered against the
    // current sel and ancestor context - what is being asked of the model
    // at this stage, so every rung is inspectable before it runs. No-call
    // kinds (chance, presence) show their mechanics on the card instead.
    // The toggle lives in the head, next to the title; the box it opens
    // still appears below the head row (CSS: display:contents lifts the
    // summary + pre into the head's flex flow, and an order bump pushes
    // the pre onto a full-width second line under the title).
    let pv = null;
    if (rung.kind !== 'chance' && rung.kind !== 'presence') {
      pv = document.createElement('details');
      pv.className = 'ld-prompt-view';
      const sum = document.createElement('summary');
      sum.textContent = 'view prompt';
      const pre = document.createElement('pre');
      pv.append(sum, pre);
      pv.ontoggle = () => {
        if (!pv.open) return;
        try {
          pre.textContent = renderPromptPreview(L.def, rung, desire, sel, {
            ...streamOpts(),
            showPlaceholders: st.state !== 'done',
          });
        } catch (e) {
          pre.textContent = `(prompt failed to render: ${e.message})`;
        }
      };
    }
    if (pv) head.append(label, pv, stateEl);
    else head.append(label, stateEl);
    card.appendChild(head);

    if (st.state === 'error') {
      const retry = document.createElement('button');
      retry.className = 'btn btn-ghost btn-icon-sm';
      retry.textContent = 'retry';
      retry.onclick = () => { if (!guard()) { rungState[rung.id] = pendingState(rung.id); runFrom(i); } };
      card.appendChild(retry);
    }

    if (st.state === 'skipped') {
      if (st.unrecorded) {
        const body = document.createElement('div');
        body.className = 'ld-chance';
        const strong = document.createElement('strong');
        strong.textContent = 'not in this record';
        body.append('newer ladder rung: ', strong);
        card.appendChild(body);
        const actions = document.createElement('div');
        actions.className = 'ld-rung-actions';
        const roll = smallBtn('roll', () => { if (!guard()) invalidateFrom(i); });
        roll.title = 'Roll this rung and re-roll everything below it';
        actions.appendChild(roll);
        card.appendChild(actions);
      }
      return card;
    }

    // Decided-only rungs (edit mode): the pick is restored but the list
    // items were never persisted, so there are no chips - show what was
    // decided and offer to re-run the rung (fresh options, downstream
    // re-stitches). LOCKED decided-only rungs (character premise-path
    // identity): the premise is the source of truth - show the pick,
    // no change button.
    if (st.state === 'done' && st.decidedOnly && !st.items) {
      const body = document.createElement('div');
      body.className = 'ld-chance';
      const strong = document.createElement('strong');
      strong.textContent = (st.picks || []).join(', ') || '(none)';
      body.append(`${st.lockedLabel || (st.locked ? 'from the premise' : 'decided')}: `, strong);
      card.appendChild(body);
      if (!st.locked) {
        const actions = document.createElement('div');
        actions.className = 'ld-rung-actions';
        actions.appendChild(smallBtn('change', () => { if (!guard()) invalidateFrom(i); }));
        card.appendChild(actions);
      }
      return card;
    }

    if (st.state === 'done' && (rung.id === 'assembly' || rung.id === 'style_pass')) {
      // A/B preview (character ladder): the text this assembly replaces.
      if (rung.id === 'assembly' && st.oldText) {
        const oldWrap = document.createElement('div');
        oldWrap.className = 'gm-draft-card ld-old-draft';
        const oldLabel = document.createElement('div');
        oldLabel.className = 'ld-old-label';
        // Edit mode has the Save-as-copy button, so the label can point at
        // it. The premise-extension path does not (a re-run's copy of the
        // previous generation is decided earlier, in the overwrite
        // dialog), so the label must not promise a button that is hidden.
        oldLabel.textContent = editMode
          ? 'current description - Accept replaces it, Save as copy keeps it'
          : 'current description - Accept replaces it';
        const oldP = document.createElement('p');
        oldP.textContent = st.oldText;
        oldWrap.append(oldLabel, oldP);
        card.appendChild(oldWrap);
      }
      const draft = document.createElement('div');
      draft.className = 'gm-draft-card';
      const name = document.createElement('strong');
      // Character ladder: the standalone draft is titled by the character;
      // the integrated draft re-assembles the premise, so it keeps the
      // premise's title.
      name.textContent = (options.ladder === 'character' && sel.target === 'standalone'
        ? sel.char_name
        : sel.name) || '(no name)';
      const desc = document.createElement('p');
      desc.textContent = st.text;
      draft.append(name, desc);
      card.appendChild(draft);
      // Slop-profile scan report (see slop-profiles.js enforceProfile).
      // Clean means either no active profile or no hits - both fine.
      if (st.profile?.active) {
        const scan = document.createElement('p');
        scan.className = 'hint ld-profile-scan';
        const { hits, repaired, remaining } = st.profile;
        scan.textContent = !hits.length
          ? 'slop profile scan: clean'
          : `slop profile scan: ${hits.length} habit phrase(s) - ${repaired} repaired` +
            (remaining.length ? `, ${remaining.length} remain: ${remaining.join('; ')}` : ' (all replaced)');
        card.appendChild(scan);
      }
      const actions = document.createElement('div');
      actions.className = 'ld-rung-actions';
      // Material-shape toggle lives HERE (not in setup) on purpose: it
      // only affects assembly, so switching it re-rolls assembly alone -
      // an A/B of material shape on identical decisions.
      if (rung.id === 'assembly') {
        const styleSel = document.createElement('select');
        styleSel.className = 'ld-material-select';
        styleSel.title = 'Shape of the material handed to assembly - switching re-rolls assembly only';
        styleSel.innerHTML = '<option value="prose">material as prose</option><option value="list">material as list</option>';
        styleSel.value = materialStyle;
        styleSel.onchange = () => {
          if (guard()) { styleSel.value = materialStyle; return; }
          materialStyle = styleSel.value;
          invalidateFrom(i); // assembly only - decisions above are untouched
        };
        actions.appendChild(styleSel);
      }
      if (rung.id === 'assembly' && getEnabledRefinementSteps().length) {
        actions.appendChild(smallBtn('run fixes', () => { if (!guard()) runFixes(true); }));
      }
      actions.appendChild(smallBtn(rung.id === 'assembly' ? 'reroll assembly' : 'reroll style pass', () => { if (!guard()) invalidateFrom(i); }));
      card.appendChild(actions);
      return card;
    }

    if (st.state !== 'done') return card;

    // Chance rungs: outcome + probability selector + reroll. No list, no
    // model call - changing the probability re-flips and re-rolls
    // everything downstream (the companion block may appear or vanish).
    if (rung.chance !== undefined) {
      const body = document.createElement('div');
      body.className = 'ld-chance';
      const strong = document.createElement('strong');
      strong.textContent = st.picks[0] || '';
      body.append('outcome: ', strong);
      card.appendChild(body);
      const actions = document.createElement('div');
      actions.className = 'ld-rung-actions';
      const probSel = document.createElement('select');
      probSel.className = 'ld-material-select';
      probSel.title = 'Chance of "yes" - changing it re-flips and re-rolls downstream';
      probSel.innerHTML = '<option value="0.25">25% chance</option><option value="0.5">50% chance</option><option value="0.75">75% chance</option>';
      probSel.value = String(st.prob ?? rung.chance);
      probSel.onchange = () => {
        if (guard()) { probSel.value = String(st.prob ?? rung.chance); return; }
        st.prob = parseFloat(probSel.value);
        st.picks = [Math.random() < st.prob ? 'yes' : 'no'];
        syncSel();
        invalidateFrom(i + 1);
      };
      actions.appendChild(probSel);
      actions.appendChild(smallBtn('reroll', () => {
        if (guard()) return;
        st.picks = [Math.random() < (st.prob ?? rung.chance) ? 'yes' : 'no'];
        syncSel();
        invalidateFrom(i + 1);
      }));
      card.appendChild(actions);
      return card;
    }

    // Weighted-outcome rungs, done: picked outcome + session toggles +
    // reroll, like the chance card. Toggling re-rolls (weights changed).
    if (rung.weightedOutcomes) {
      const body = document.createElement('div');
      body.className = 'ld-chance';
      const picked = (st.outcomes || []).find((o) => o.id === st.picks?.[0]);
      const strong = document.createElement('strong');
      strong.textContent = picked ? picked.label : (st.picks?.[0] || '');
      body.append('outcome: ', strong);
      card.appendChild(body);
      const actions = document.createElement('div');
      actions.className = 'ld-rung-actions';
      (rung.toggles || []).forEach((t) => {
        if (t.when && !t.when(sel)) return;
        const tgl = document.createElement('label');
        tgl.className = 'ld-toggle';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = !!st.toggles?.[t.id];
        cb.title = t.label;
        const span = document.createElement('span');
        span.textContent = t.label;
        cb.onchange = () => {
          if (guard()) { cb.checked = !cb.checked; return; }
          st.toggles[t.id] = cb.checked;
          rollWeighted(rung, st, sel);
          syncSel();
          invalidateFrom(i + 1);
        };
        tgl.append(cb, span);
        actions.appendChild(tgl);
      });
      actions.appendChild(smallBtn('reroll', () => {
        if (guard()) return;
        rollWeighted(rung, st, sel);
        syncSel();
        invalidateFrom(i + 1);
      }));
      card.appendChild(actions);
      return card;
    }

    // Pick rungs, done: every list item as a chip, picked ones lit.
    // Single-pick rungs select on click; multi-pick rungs toggle within
    // bounds. THIS is the affordance filter - the user's judgment at
    // pick time, never the model's self-evaluation.
    const chips = document.createElement('div');
    chips.className = 'ld-chips';
    st.items.forEach((item) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'var-chip ld-chip' + (st.picks.includes(item) ? '' : ' is-off');
      chip.textContent = item;
      if (st.pinned) {
        // Pinned by a pre-made cast member: the menu is live, the pick
        // is not - re-rolling the pick would decouple the premise from
        // the character it was built around. "New list" re-rolls the
        // menu and re-applies the same pick.
        chip.title = 'decided by a character from the library';
      } else {
        chip.onclick = () => {
          if (guard()) return;
          const [lo, hi] = rung.bounds;
          if (lo === 1 && hi === 1) singlePick(i, item);
          else togglePick(i, item);
        };
      }
      chips.appendChild(chip);
    });
    card.appendChild(chips);

    const actions = document.createElement('div');
    actions.className = 'ld-rung-actions';
    if (!st.pinned) {
      actions.appendChild(smallBtn('reroll', () => {
        if (guard()) return;
        st.picks = rngPick(rung, st.items, st.picks?.[0]);
        syncSel();
        invalidateFrom(i + 1);
      }));
    }
    actions.appendChild(smallBtn('new list', () => { if (!guard()) invalidateFrom(i); }));
    card.appendChild(actions);
    return card;
  }

  function smallBtn(text, onclick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn btn-ghost btn-icon-sm';
    b.textContent = text;
    b.onclick = onclick;
    return b;
  }

  // ---- prose style picker (assembly only) ----

  // Same behavior as the Conjure flow's voice picker: the choice is
  // persisted to the Library (setVoices/setDirectives), so it shapes the
  // play-stage transcript too. The exemplar line is the point - models
  // imitate example prose far more reliably than they follow style
  // adjectives, which makes it the strongest anti-telegraphic lever we
  // have for the assembly register.
  function renderStylePicker() {
    const voices = getVoices();
    const directives = getDirectives();
    const radioName = 'ld-voice-' + Date.now();

    const voicesEl = content.querySelector('.ld-style-voices');
    const rows = [{ id: null, label: 'None', text: 'The model\u2019s plain default.', example: '', enabled: voices.every((v) => !v.enabled) }, ...voices];
    rows.forEach((v) => {
      const row = document.createElement('label');
      row.className = 'ld-style-row';
      const cb = document.createElement('input');
      cb.type = 'radio';
      cb.name = radioName;
      cb.checked = !!v.enabled;
      const main = document.createElement('div');
      main.className = 'ld-style-main';
      const label = document.createElement('div');
      label.className = 'ld-style-label';
      label.textContent = v.label;
      main.appendChild(label);
      if (v.text) {
        const text = document.createElement('div');
        text.className = 'ld-style-text';
        text.textContent = v.text;
        main.appendChild(text);
      }
      if (v.example) {
        const ex = document.createElement('div');
        ex.className = 'ld-style-ex';
        ex.textContent = v.example;
        main.appendChild(ex);
      }
      row.append(cb, main);
      cb.onchange = () => {
        voices.forEach((x) => { x.enabled = v.id !== null && x.id === v.id; });
        setVoices(voices);
      };
      voicesEl.appendChild(row);
    });

    const dirsEl = content.querySelector('.ld-style-directives');
    directives.forEach((d) => {
      const row = document.createElement('label');
      row.className = 'ld-style-row';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!d.enabled;
      const main = document.createElement('div');
      main.className = 'ld-style-main';
      main.textContent = d.label + (d.text ? ` - ${d.text}` : '');
      row.append(cb, main);
      cb.onchange = () => { d.enabled = cb.checked; setDirectives(directives); };
      dirsEl.appendChild(row);
    });
  }

  // ---- modifications (seeds) ----

  // Mirrors the Conjure setup's seed interface. Toggling a group does NOT
  // redraw the phrase - only "draw another" does - so the pool can be
  // curated without losing the phrase that was already shown. A phrase
  // forwarded via seedState is used as-is; drawing replaces it (and
  // syncs back into the shared object, so the Conjure chain follows).
  // The instruction itself is composed at start (startBtn.onclick) - the
  // phrase shown here is exactly what gets added to the desire.
  const seedCheck = content.querySelector('.ld-seed-check');
  const seedSection = content.querySelector('.ld-mods-seeds');
  const seedGroupsEl = content.querySelector('.ld-seedgroups');
  const seedPreviewEl = content.querySelector('.seed-preview');
  let seedPhrase = options.seedState?.phrase || null;

  function syncSeedState() {
    if (!options.seedState) return;
    options.seedState.enabled = seedCheck.checked;
    options.seedState.phrase = seedPhrase;
  }

  function drawSeedPreview(fresh) {
    if (fresh || !seedPhrase) seedPhrase = sampleSeedPhrase();
    syncSeedState();
    seedPreviewEl.innerHTML = '';
    if (!getSeedGroups().some((g) => g.enabled) || !seedPhrase) {
      const hint = document.createElement('span');
      hint.className = 'hint';
      hint.textContent = 'No seed phrase - enable a seed group below (or in the Library) and draw one.';
      seedPreviewEl.appendChild(hint);
      return;
    }
    const phraseEl = document.createElement('span');
    phraseEl.textContent = `"${seedPhrase}"`;
    const redraw = document.createElement('button');
    redraw.type = 'button';
    redraw.className = 'btn btn-icon btn-icon-sm';
    redraw.title = 'Draw another seed phrase';
    redraw.innerHTML = icon('regen');
    redraw.onclick = () => drawSeedPreview(true);
    seedPreviewEl.append(phraseEl, redraw);
  }

  function renderModifications() {
    if (options.seedState?.enabled) seedCheck.checked = true;
    seedSection.style.display = seedCheck.checked ? '' : 'none';
    if (seedCheck.checked) drawSeedPreview(false);
    seedCheck.onchange = () => {
      seedSection.style.display = seedCheck.checked ? '' : 'none';
      if (seedCheck.checked) drawSeedPreview(false); // first draw on enable
      syncSeedState();
    };
    const groups = getSeedGroups();
    groups.forEach((g) => {
      const label = document.createElement('label');
      label.className = 'check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = g.enabled;
      label.append(cb, g.name || 'unnamed group');
      cb.onchange = () => {
        // Persists the pool change; deliberately does NOT redraw the
        // phrase - the shown phrase is only replaced by "draw another".
        g.enabled = cb.checked;
        setSeedGroups(groups);
      };
      seedGroupsEl.appendChild(label);
    });
  }

  // ---- fixes (refinement steps + slop profile) ----

  // Both controls write through to their global stores (the Library's
  // step flags, the active profile id) - same pattern as the Prose style
  // picker, which is why the Conjure setup needs no forwarding plumbing.
  function renderFixes() {
    const stepsEl = content.querySelector('.ld-fixes-steps');
    stepsEl.innerHTML = '';
    const steps = getRefinementSteps();
    steps.forEach((s) => {
      const label = document.createElement('label');
      label.className = 'check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!s.enabled;
      label.append(cb, s.label || 'unnamed step');
      cb.onchange = () => {
        s.enabled = cb.checked;
        setRefinementSteps(steps);
        refresh(); // the assembly card's "run fixes" button follows the step list
      };
      stepsEl.appendChild(label);
    });
    const profSel = content.querySelector('.ld-fixes-profile');
    profSel.innerHTML = '<option value="">no profile - scan disabled</option>' +
      getProfiles().map((p) => `<option value="${p.id}">${p.label || p.id}</option>`).join('');
    profSel.value = store.slopProfiles.active_id || '';
    profSel.onchange = () => setActiveProfile(profSel.value || null);
  }

  const FIXES_PHASE_TEXT = {
    start: 'starting',
    scan: 'scanning',
    apply: 'applying',
    skipped: 'already clean - skipping',
    stopped: 'stopped',
  };

  let fixing = false;

  // Run the enabled refinement steps over the FINAL prose (the style
  // pass's text when it ran, else the assembly's). Called automatically
  // when the chain completes (running is still true there), or manually
  // from the assembly card's "run fixes" button (manual=true takes the
  // running lock, so guard/refresh/Stop behave like a chain roll).
  // Only the description is taken back: the ladder's name is a decided
  // rung, and a renamed draft would diverge from the decisions record.
  async function runFixes(manual = false) {
    if (fixing || cancelled || stopRequested) return;
    const steps = getEnabledRefinementSteps();
    if (!steps.length) return;
    const sp = rungState.style_pass;
    const asm = rungState.assembly;
    const holder = (sp?.state === 'done' && sp.text) ? sp : (asm?.state === 'done' && asm.text ? asm : null);
    if (!holder) return;
    fixing = true;
    if (manual) { running = true; refresh(); }
    setStatus('running fixes...');
    try {
      const result = await runRefinementPipeline(
        { name: sel.name || '', description: holder.text },
        contextText,
        (info) => {
          const phase = FIXES_PHASE_TEXT[info.phase] || info.phase;
          setStatus(`fixes · ${info.label} (${info.index}/${info.total}) - ${phase}...`);
        },
        { ...streamOpts(), shouldStop: () => cancelled || stopRequested });
      if (cancelled) return false;
      holder.text = result.draft.description;
      if (result.stopped && !stopRequested) setStatus('fixes stopped - the draft keeps its last fixed version');
      renderRungs();
      return true;
    } catch (e) {
      if (cancelled) return false;
      // Keep the failure message as the status the user should see.
      setStatus(`the fixes pass failed: ${e.message} - the draft keeps its pre-fix text`);
      return false;
    } finally {
      fixing = false;
      if (manual) { running = false; refresh(); }
    }
  }

  // ---- lifecycle ----

  function close() {
    // Cancel also stops any in-flight rung call: a cancel button that
    // leaves the model burning would be a lie.
    cancelled = true;
    stopRequested = true;
    unsubLadders();
    abortGeneration();
    hideModal();
  }

  startBtn.onclick = () => {
    desire = desireEl.value.trim();
    // Seeds on: the shown phrase joins the recent-words rotation (it was
    // drawn without recording - see recordSeedPhrase in
    // creative-library.js). The prompt injection itself is engine-side,
    // via streamOpts().seedPhrase.
    if (seedCheck.checked && seedPhrase) recordSeedPhrase(seedPhrase);
    if (options.personalityToggle && persCheck.checked) sel.player_personality = true;
    // Pre-made cast and the top setup fields seed sel and lock rungs
    // BEFORE the chain starts. syncSel runs here because locked rungs are
    // skipped by runFrom - without it the first executed rung would prompt
    // against an sel with no preset facts (the character-path lesson).
    if (options.ladder === 'premise' && cast.length) {
      applyPremisePresets(sel, cast);
      lockPresetRungs();
    }
    if (playerSetup) {
      applyPlayerControlsToState();
      syncSel();
    }
    started = true;
    startBtn.style.display = 'none';
    resetBtn.style.display = 'none';
    desireEl.disabled = true;
    persRow.style.display = 'none';
    runFrom(0);
  };

  resetBtn.onclick = () => {
    if (guard()) return;
    started = false;
    desire = '';
    sel = freshSel();
    rungState = {};
    desireEl.disabled = false;
    startBtn.style.display = '';
    resetBtn.style.display = 'none';
    setStatus('');
    acceptBtn.disabled = true;
    renderRungs();
  };

  // Distinct from Cancel: keep the modal and everything decided so far,
  // but cut the in-flight rung call and halt the chain. The halted rung's
  // card shows "stopped" with Retry, which continues the chain from there.
  stopBtn.onclick = () => {
    if (!running) return;
    stopRequested = true;
    setStatus('stopping...');
    abortGeneration();
  };

  cancelBtn.onclick = close;

  // Accept and Save-as-copy hand the same draft back; the copy flag tells
  // the caller to file it as a NEW entity instead of replacing the one
  // being edited (only offered in edit mode, where there is an original
  // to protect).
  const finishAccept = (asCopy) => {
    if (running || rs('assembly').state !== 'done') return;
    // The style pass, when it ran, has the last word on the description.
    const sp = rs('style_pass');
    const description = (sp.state === 'done' && sp.text) ? sp.text : rs('assembly').text;
    const decisions = L.buildDecisions(rungState, sel);
    let generated;
    if (options.ladder === 'character') {
      // Structured fields for the character library entry; the premise
      // path also hands back the premise's decisions record with the
      // depth folded in (applyCharacterDepth) - the caller writes the
      // premise description from the SAME draft shown in the A/B.
      const fields = {};
      for (const [key, selKey] of [
        ['gender', 'char_gender'], ['people', 'char_people'], ['profession', 'char_profession'],
        ['appearance', 'char_appearance'], ['personality', 'char_personality'],
        ['history', 'char_history'], ['want', 'char_want'],
        ['limit', 'char_limit'], ['standing', 'char_standing'],
      ]) {
        if (sel[selKey]) fields[key] = sel[selKey];
      }
      generated = {
        name: sel.char_name || '',
        description,
        variables: [],
        decisions,
        fields,
        target: sel.target || 'standalone',
      };
      if (sel.target !== 'standalone' && options.premiseDecisions) {
        generated.premiseDecisions = applyCharacterDepth(options.premiseDecisions, sel.target, fields);
      }
    } else {
      generated = {
        name: sel.name || '',
        description,
        variables: [],
        decisions,
      };
    }
    recordRecentName(L.recentKind, generated.name);
    close();
    options.onAccept(generated, { asCopy });
  };
  acceptBtn.onclick = () => finishAccept(false);
  copyBtn.onclick = () => finishAccept(true);
  // Everything is already decided in edit mode: no start (nothing to
  // run from the top), no reset (wiping decisions would defeat the
  // point). The premise-path character extension starts the depth half
  // only. See applyModeUI above - shared with the ladder picker.
  applyModeUI();

  showModal(content, close);
  renderStylePicker();
  renderModifications();
  renderFixes();
  renderLadderPicker();
  renderCast();
  renderRungs();
}