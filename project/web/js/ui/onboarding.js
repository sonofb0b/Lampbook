// The "Conjure a story" onboarding flow - a guided walk through the
// decision ladders (see ladder.js for the facade, ui/ladder-modal.js for
// the wizard). Replaces the old one-prompt generation chain that was
// removed with the generate modal: conjure now teaches what the ladders
// are by USING them, one wizard per level, strung together.
//
// Two phases:
//   1. Setup    - one modal: the desire, the voice picker, the
//                 directives picker (both persisted straight to the
//                 Library, which is how they reach the ladders' Prose
//                 style), and the seed interface behind a "use seeds"
//                 toggle (default off).
//   2. The walk - one ladder wizard per level: setting -> premise ->
//                 adventure. Each wizard's Accept stores the entity in
//                 memory and opens the next wizard; Cancel at any point
//                 discards the whole conjure. Nothing touches disk until
//                 the very end. Characters come from the premise
//                 ladder's cast picker (library presets) and from the
//                 companion the ladder itself may roll - there is no
//                 separate cast stage and no new character files.
//
//   3. Variables + save - after the adventure's Accept, variables are
//                 generated against the full story context (watchable in
//                 the docked live pane), then the hierarchy is saved and
//                 play begins. Failure here keeps everything: retry the
//                 variables, or save the story without them.
//
// Seeds and the desire are forwarded into every wizard (the wizard's
// Modifications section carries the seed toggle/phrase via the shared
// seedState object, so a change made on one level follows the rest).

import { showModal, hideModal } from './modal.js';
import { icon } from './icons.js';
import { toast } from './toast.js';
import { slug } from '../id.js';
import { api, abortGeneration } from '../api.js';
import {
  store, setSettings, setPremises, setAdventures,
  setCurrentSetting, setCurrentPremise, setCurrentAdventure, setCurrentSurface,
} from '../store.js';
import {
  getVoices, setVoices, getDirectives, setDirectives,
  getSeedGroups, setSeedGroups, sampleSeedPhrase,
  getRefinementSteps, setRefinementSteps,
} from '../creative-library.js';
import { getProfiles, setActiveProfile } from '../slop-profiles.js';
import { generateVariables } from '../generate.js';
import { detectOpeningWeather } from '../image-gen.js';
import { settingDigest, premiseDigest } from '../ladder.js';
import { openLadderModal } from './ladder-modal.js';
import { createLivePreview } from './preview.js';
import { askToGenerateOpeningArt } from './stage-art.js';

// The walk, in order. Each step's Accept opens the next; the last one's
// Accept starts the variables + save phase.
const LADDER_STEPS = ['setting', 'premise', 'adventure'];

const STEP_BANNERS = {
  setting: 'Conjure a story - step 1 of 3: the setting. Every rung rolls one decision; reroll, pick from the list, or draw a new list, then Accept to move on to the premise.',
  premise: 'Conjure a story - step 2 of 3: the premise, rolled against your setting. The cast picker below decides who joins from your library; a rolled companion happens inside the ladder either way.',
  adventure: 'Conjure a story - step 3 of 3: the opening adventure, rolled against your premise. Accepting it derives the play variables and saves the story.',
};

export function openOnboarding() {
  // The whole conjure's in-memory state. Nothing is saved until
  // saveAll() at the end - Cancel at any point just throws it away.
  const state = { setting: null, premise: null, adventure: null };
  let desireText = '';
  // Shared seed state: forwarded into every wizard's Modifications
  // section (and written back by them, so a toggle or redraw made mid-walk
  // carries to the later levels). { enabled, phrase }.
  const seedState = { enabled: false, phrase: null };

  // ---- phase 1: setup ----

  const wrap = document.createElement('div');
  wrap.className = 'onboarding';

  function renderSetup() {
    const voices = getVoices();
    const directives = getDirectives();
    const groups = getSeedGroups();
    const radioName = 'onb-voice-' + Date.now();

    wrap.innerHTML = `
      <h3 class="gm-title">Conjure a story</h3>
      <p class="hint">You will roll the story level by level through the decision ladders - setting, premise,
      opening adventure - adjusting any roll you dislike along the way. Nothing is saved until the end.
      The desire, voice, directives, and seeds below are handed to every level.</p>
      <label class="field"><span class="field-label">Desire</span>
        <textarea class="onb-desire" rows="3" placeholder="A genre, a mood, a hook - or leave blank and let the rolls decide"></textarea>
      </label>
      <div class="field">
        <span class="field-label">Voice</span>
        <p class="hint">How the prose will read - in play and in the ladders' assembly rung. Your choice is saved to the Library.</p>
        <div class="onb-voices"></div>
      </div>
      <div class="field">
        <span class="field-label">Directives</span>
        <p class="hint">Concrete style rules alongside the voice. Saved to the Library like the voice.</p>
        <div class="onb-directives"></div>
      </div>
      <div class="field">
        <span class="field-label">Seeds</span>
        <label class="ld-toggle"><input type="checkbox" class="onb-seed-check"><span>use seeds to influence generation</span></label>
        <div class="onb-seed-section" style="display:none">
          <p class="hint">Two words from the enabled groups fuse into a seed phrase that colors the rolls of every level. Toggling a group never redraws the phrase - only "draw another" does.</p>
          <div class="onb-seedgroups"></div>
          <div class="seed-preview"></div>
        </div>
      </div>
      <div class="field">
        <span class="field-label">Fixes</span>
        <p class="hint">Post-processing for every level's assembled prose: the enabled refinement steps run after each
        level's chain, and the slop profile guides and scans the assembly rolls. Both are saved (Library / profiles) and
        shared with the ladders everywhere.</p>
        <div class="onb-fixes-steps"></div>
        <label class="field onb-fixes-profile-field"><span class="field-label">Slop profile</span>
          <select class="onb-fixes-profile"></select>
        </label>
      </div>
      <div class="gm-actions">
        <button class="btn onb-cancel">Cancel</button>
        <button class="btn btn-primary onb-begin">${icon('sparkle')}<span>Begin conjuring</span></button>
      </div>
    `;

    const desireEl = wrap.querySelector('.onb-desire');
    desireEl.value = desireText;
    desireEl.oninput = () => { desireText = desireEl.value.trim(); };

    // Voice list: None + every library voice. Picking one persists it
    // straight to the library - onboarding doubles as the voice picker,
    // which is also how the choice reaches the ladders (their Prose style
    // section reads the same Library entries).
    const voicesEl = wrap.querySelector('.onb-voices');
    const voiceRows = [{ id: null, label: 'None', text: 'The model\u2019s plain default.', example: '', enabled: voices.every((v) => !v.enabled) }, ...voices];
    voiceRows.forEach((v) => {
      const row = document.createElement('label');
      row.className = 'onb-voice';
      const cb = document.createElement('input');
      cb.type = 'radio';
      cb.name = radioName;
      cb.checked = !!v.enabled;
      const main = document.createElement('div');
      main.className = 'onb-voice-main';
      const label = document.createElement('div');
      label.className = 'onb-voice-label';
      label.textContent = v.label;
      main.appendChild(label);
      if (v.text) {
        const text = document.createElement('div');
        text.className = 'onb-voice-text';
        text.textContent = v.text;
        main.appendChild(text);
      }
      if (v.example) {
        const ex = document.createElement('div');
        ex.className = 'onb-voice-ex';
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

    // Directives: checkboxes, persisted like the voice.
    const dirsEl = wrap.querySelector('.onb-directives');
    directives.forEach((d) => {
      const label = document.createElement('label');
      label.className = 'check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!d.enabled;
      label.append(cb, d.label + (d.text ? ` - ${d.text}` : ''));
      cb.onchange = () => { d.enabled = cb.checked; setDirectives(directives); };
      dirsEl.appendChild(label);
    });

    // Fixes: refinement steps (checkboxes) + slop profile (selector).
    // Both write through to their global stores (the Library and the
    // active profile), so no forwarding is needed - the ladder wizards
    // read the same state, and the assembly's profile scan + the fixes
    // pass pick them up automatically.
    const fixesStepsEl = wrap.querySelector('.onb-fixes-steps');
    const refinementSteps = getRefinementSteps();
    refinementSteps.forEach((s) => {
      const label = document.createElement('label');
      label.className = 'check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!s.enabled;
      label.append(cb, s.label || 'unnamed step');
      cb.onchange = () => { s.enabled = cb.checked; setRefinementSteps(refinementSteps); };
      fixesStepsEl.appendChild(label);
    });
    const fixesProfileEl = wrap.querySelector('.onb-fixes-profile');
    fixesProfileEl.innerHTML = '<option value="">no profile - scan disabled</option>' +
      getProfiles().map((p) => `<option value="${p.id}">${escapeHtml(p.label || p.id)}</option>`).join('');
    fixesProfileEl.value = store.slopProfiles.active_id || '';
    fixesProfileEl.onchange = () => setActiveProfile(fixesProfileEl.value || null);

    // Seeds: toggle (default off) + groups + phrase preview. Group
    // checkboxes only persist - the phrase is redrawn exclusively by the
    // draw button, so curating the pool never silently swaps the shown
    // phrase.
    const seedCheck = wrap.querySelector('.onb-seed-check');
    const seedSection = wrap.querySelector('.onb-seed-section');
    const seedGroupsEl = wrap.querySelector('.onb-seedgroups');
    const seedPreviewEl = wrap.querySelector('.seed-preview');

    function drawSeedPreview() {
      seedPreviewEl.innerHTML = '';
      if (!getSeedGroups().some((g) => g.enabled)) {
        const hint = document.createElement('span');
        hint.className = 'hint';
        hint.textContent = 'No seed phrase - enable a seed group below (or in the Library) and draw one.';
        seedPreviewEl.appendChild(hint);
        return;
      }
      if (!seedState.phrase) seedState.phrase = sampleSeedPhrase();
      const phraseEl = document.createElement('span');
      phraseEl.textContent = `"${seedState.phrase}"`;
      const redraw = document.createElement('button');
      redraw.type = 'button';
      redraw.className = 'btn btn-icon btn-icon-sm';
      redraw.title = 'Draw another seed phrase';
      redraw.innerHTML = icon('regen');
      redraw.onclick = () => { seedState.phrase = null; drawSeedPreview(); };
      seedPreviewEl.append(phraseEl, redraw);
    }

    seedCheck.onchange = () => {
      seedSection.style.display = seedCheck.checked ? '' : 'none';
      seedState.enabled = seedCheck.checked;
      if (seedCheck.checked) drawSeedPreview(); // first draw on enable
    };
    groups.forEach((g) => {
      const label = document.createElement('label');
      label.className = 'check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = g.enabled;
      label.append(cb, g.name || 'unnamed group');
      cb.onchange = () => { g.enabled = cb.checked; setSeedGroups(groups); };
      seedGroupsEl.appendChild(label);
    });

    wrap.querySelector('.onb-cancel').onclick = () => hideModal();
    wrap.querySelector('.onb-begin').onclick = () => {
      desireText = desireEl.value.trim();
      hideModal();
      ladderWalk('setting');
    };
  }

  // ---- phase 2: the ladder walk ----

  // Ancestor context per level, mirroring what the world surfaces hand
  // their own ladder wizards: descriptions plus the decisions digests
  // (what the ancestors actually decided, not just their prose).
  function contextFor(kind) {
    if (kind === 'setting') return '';
    if (kind === 'premise') {
      return [state.setting?.description, settingDigest(state.setting)]
        .filter(Boolean).join('\n\n');
    }
    // adventure: the premise's own decisions record carries the most
    // (duty, stage, companion...); the setting's for grounding.
    return [state.premise?.description, premiseDigest(state.premise), settingDigest(state.setting)]
      .filter(Boolean).join('\n\n');
  }

  function ladderWalk(kind) {
    const step = LADDER_STEPS.indexOf(kind);
    openLadderModal({
      ladder: kind,
      banner: STEP_BANNERS[kind],
      desire: desireText,
      seedState,
      getContextText: () => contextFor(kind),
      // The adventure ladder seeds its sel from the parent premise's
      // decisions record - its rungs prompt against facts already decided
      // (duty, stage, companion) rather than re-deciding them.
      seed: kind === 'adventure'
        ? state.premise?.decisions
        : kind === 'premise'
          ? state.setting?.decisions
          : undefined,
      onAccept: (generated) => {
        state[kind] = generated;
        const next = LADDER_STEPS[step + 1];
        if (next) ladderWalk(next);
        else finishConjure();
      },
    });
  }

  // ---- phase 3: variables + save ----

  function varsContext() {
    return [state.setting?.description, state.premise?.description, state.adventure?.description]
      .filter(Boolean).join('\n\n');
  }

  function finishConjure() {
    const wrap = document.createElement('div');
    wrap.className = 'onboarding';
    const live = createLivePreview(); // docks beside this modal on first stream
    let cancelled = false;

    showModal(wrap, () => {
      // Backdrop/ESC: abort the variables call, discard everything.
      cancelled = true;
      abortGeneration();
      hideModal();
    });

    async function run() {
      wrap.innerHTML = `
        <h3 class="gm-title">Deriving the variables</h3>
        <p class="hint">Reading the finished story and generating the live state variables for play.</p>
        <div class="onb-status">reading the full story...</div>
        <div class="gm-actions">
          <button class="btn onb-vars-cancel">Cancel</button>
        </div>
      `;
      wrap.querySelector('.onb-vars-cancel').onclick = () => {
        cancelled = true;
        abortGeneration();
        hideModal();
      };
      try {
        const variables = await generateVariables(varsContext(), {
          onDelta: live.onDelta,
          onReasoning: live.onReasoning,
          onCallStart: () => live.start(),
        });
        live.unmount();
        if (cancelled) return;
        // Saves (including the opening-weather detection) take a beat -
        // keep the status line honest instead of frozen on the old text.
        const statusEl = wrap.querySelector('.onb-status');
        if (statusEl) statusEl.textContent = 'saving your story...';
        await saveAll(variables);
        hideModal();
        setCurrentSurface('play'); // the session checkpoint saves itself via adventure:selected
        toast('Your story awaits');
        askOpeningArt();
      } catch (e) {
        if (cancelled) return; // deliberate cancellation - the modal is already closed
        live.unmount();
        renderVarsError(e);
      }
    }

    function renderVarsError(e) {
      wrap.innerHTML = `
        <h3 class="gm-title">The variables faltered</h3>
        <p class="confirm-message">${escapeHtml(e.message)}</p>
        <p class="hint">The story itself is complete and untouched. The model may be unreachable (is the
        llama.cpp server running?), or the reply could not be used. You can also keep the story without
        variables - they can be generated later from the adventure editor.</p>
        <div class="gm-actions">
          <button class="btn onb-vars-close">Close</button>
          <button class="btn onb-vars-bare">Save without variables</button>
          <button class="btn btn-primary onb-vars-retry">Try again</button>
        </div>
      `;
      wrap.querySelector('.onb-vars-close').onclick = () => hideModal();
      wrap.querySelector('.onb-vars-bare').onclick = async () => {
        const bareBtn = wrap.querySelector('.onb-vars-bare');
        const bareLabel = bareBtn.textContent;
        bareBtn.textContent = 'Saving…';
        wrap.querySelectorAll('.gm-actions .btn').forEach((b) => { b.disabled = true; });
        try {
          await saveAll([]);
          hideModal();
          setCurrentSurface('play');
          toast('Story saved without variables');
          askOpeningArt();
        } catch (err) {
          toast(`Failed to save: ${err.message}`, 'error');
          wrap.querySelectorAll('.gm-actions .btn').forEach((b) => { b.disabled = false; });
          bareBtn.textContent = bareLabel;
        }
      };
      wrap.querySelector('.onb-vars-retry').onclick = () => run();
    }

    run();
  }

  // Offer opening image generation once the story is saved and play opens.
  // The helper itself skips the ask when image generation is disabled.
  function askOpeningArt() {
    const adventure = store.currentAdventure;
    const setting = store.currentSetting;
    const premise = store.currentPremise;
    if (!adventure || !setting || !premise) return;
    askToGenerateOpeningArt({
      adventure,
      settingId: setting.id,
      premiseId: premise.id,
      ctx: {
        settingDesc: state.setting?.description,
        premiseDesc: state.premise?.description,
        premiseDecisions: state.premise?.decisions,
      },
    }).catch((e) => console.error('opening image ask failed:', e));
  }

  async function saveAll(variables) {
    const setting = { ...state.setting, id: slug(state.setting.name), variables: [] };

    // Opening-weather detection starts here so it runs alongside the
    // ancestor saves instead of adding its own wait to the Conjure flow.
    // Descriptions come straight from the conjure state - the store isn't
    // pointing at this story yet.
    const weatherPromise = detectOpeningWeather(state.adventure, {
      settingDesc: state.setting.description,
      premiseDesc: state.premise.description,
    }).catch((e) => {
      console.error('opening weather detection failed:', e);
      return null;
    });

    await api.saveSetting(setting);

    // The premise ladder's pre-made cast (library characters given
    // roles in the cast picker) are the premise's default cast and the
    // adventure's attached characters. A rolled companion stays virtual:
    // it lives in the decisions record and the descriptions.
    const castIds = (state.premise.decisions?.preset_characters || []).map((p) => p.id).filter(Boolean);

    const premise = {
      ...state.premise, id: slug(state.premise.name), setting_id: setting.id,
      default_characters: castIds, variables: [],
    };
    await api.savePremise(premise);

    const adventure = {
      ...state.adventure, id: slug(state.adventure.name), premise_id: premise.id,
      characters: castIds, variables,
      messages: [], next_msg_id: 0, is_branch: false,
    };

    // Bind whatever the detection came back with before the adventure
    // lands on disk. null (failed check) or 'none' means no binding.
    const weather = await weatherPromise;
    if (weather && weather !== 'none') adventure.visuals = { weather };

    const saved = await api.saveAdventure(setting.id, premise.id, adventure);

    // Selection order matters: setCurrentSetting/setCurrentPremise WIPE
    // their descendant lists (the manual selection flow re-fetches AFTER
    // selecting - see selectSetting/selectPremise in world-items.js),
    // so ancestor selection comes first and each list is fetched under
    // its freshly selected ancestor. The old conjure's accept() set the
    // lists first and wiped them with the selection that followed - the
    // surfaces then showed empty lists over a populated crumb trail.
    setSettings(await api.listSettings());
    setCurrentSetting(setting);
    setPremises(await api.listPremises(setting.id));
    setCurrentPremise(premise);
    setAdventures(await api.listAdventures(setting.id, premise.id));
    setCurrentAdventure(saved);
  }

  function escapeHtml(s) {
    return String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
  }

  showModal(wrap, () => hideModal());
  renderSetup();
}
