// Surface 3 of the world: pick an Adventure within the chosen premise.
// Reached by selecting a premise on the premises surface or via the
// crumb trail. The giant BACK button returns to the premises surface;
// selecting an adventure (play button / double-click) enters the play stage.
//
// The list is a "spine": the story's real shape, one row per scene, in
// order, indented by how far into that storyline it sits. The shape comes
// from branch-graph.js, which compares message histories rather than
// parent pointers - see that module for why parent pointers can't be used.
// What that means here:
//   * regenerated replies fold into one row with arrows ("version 2 of 3")
//     instead of one row and one branch icon per regeneration;
//   * rows only fan out where the story genuinely splits;
//   * every row shows the last thing said in that scene, and rows are
//     drawn in the same card style as the settings and premises surfaces -
//     nothing appears or disappears on hover.
//
// This surface also owns editCurrentAdventure: the play stage's scene
// header Edit button jumps here with the current adventure already
// loaded into the drawer, no matter which surface the app is showing.

import { api } from '../api.js';
import {
  store, on, isLocked,
  setAdventures, setCurrentAdventure, setCurrentSurface,
} from '../store.js';
import { buildSpine, duplicatesOf } from '../branch-graph.js';
import { premiseDigest, settingDigest } from '../ladder.js';
import { detectOpeningWeather } from '../image-gen.js';
import { askToGenerateOpeningArt } from './stage-art.js';
import {
  selectAdventure, lockIfBusy, createDrawer, labeledBtn,
  doDeleteAdventure, createDoubleClickTracker,
} from './world-items.js';
import { setControlsDisabled } from './dom-lock.js';
import { icon } from './icons.js';
import { toast } from './toast.js';

const SPEAKER = { user: 'You', assistant: 'Storyteller' };
const PREVIEW_CHARS = 220;

// "Edit" from the play stage's scene header: jump here with the current
// adventure already loaded into the drawer. openDrawerFn is bound during
// initAdventuresSurface.
let openDrawerFn = null;

export function editCurrentAdventure() {
  if (!openDrawerFn) { setCurrentSurface('settings'); return; }
  if (!store.currentAdventure) { setCurrentSurface('adventures'); return; }
  setCurrentSurface('adventures');
  // Summaries lack messages/variables - always load the full record
  // before handing it to the editor, or a save would clobber the
  // adventure with a summary-shaped object.
  api.loadAdventure(store.currentSetting.id, store.currentPremise.id, store.currentAdventure.id)
    .then((full) => {
      if (store.currentAdventure?.id !== full.id) setCurrentAdventure(full);
      openDrawerFn(full);
    })
    .catch((e) => toast(e.message, 'error'));
}

// Coarse "when was this last played" label. Deliberately vague - the
// list only needs to answer "is this the run I was doing yesterday".
function whenLabel(ms) {
  if (!ms) return '';
  const mins = Math.floor((Date.now() - ms) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 14) return `${days}d ago`;
  return `${Math.floor(days / 7)}w ago`;
}

// The last thing said in a scene, as one flattened line. Falls back to the
// loaded adventure's own messages, which may be newer than the summary.
function previewOf(adventure, isCurrent) {
  const live = isCurrent ? store.currentAdventure : null;
  const messages = live?.messages;
  if (messages?.length) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const flat = messages[i].content.replace(/\s+/g, ' ').trim();
      if (flat) return { role: messages[i].role, text: clamp(flat) };
    }
    return { role: '', text: '' };
  }
  return { role: adventure.last_role || '', text: adventure.last_preview || '' };
}

function clamp(text) {
  return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS).trimEnd()}\u2026` : text;
}

// How a scene came to exist, in the player's terms. `divergeAt` is the
// number of messages the branch point sits after, i.e. the length of the
// history this scene shares with its parent, so message positions read as
// ordinary one-based numbers.
function originLabel(adventure, divergeAt) {
  if (!adventure.is_branch) return '';
  const kind = adventure.branch_kind || 'fork';
  const at = divergeAt != null && divergeAt >= 0 ? divergeAt : null;
  if (kind === 'swipe') return 'reply regenerated';
  if (kind === 'edit') return at == null ? 'message rewritten' : `message ${at + 1} rewritten`;
  if (kind === 'delete') return at == null ? 'message removed' : `message ${at + 1} removed`;
  return at == null ? 'branched off' : `forked after message ${at}`;
}

export function initAdventuresSurface(container) {
  container.innerHTML = `
    <div class="browser">
      <section class="bcol">
        <header class="bcol-head">
          <div class="wsurf-left">
            <button class="btn w-back" title="Back to premises">${icon('back')}<span>Back</span></button>
            <h2 class="bcol-title">Adventures<span class="bcol-info" tabindex="0" role="button" aria-label="What is an adventure?" data-tip="An adventure is where the first storyteller message is defined: where exactly you are, who is with you, what they might be saying, and what is in front of you. Attaching a character here adds their information to the adventure. If a character has already been defined in the premise you don't need to attach them.">${icon('help')}</span></h2>
          </div>
          <div class="bcol-actions">
            <button class="btn btn-icon b-new" title="New adventure">${icon('plus')}</button>
          </div>
        </header>
        <div class="bcol-body"></div>
      </section>
    </div>
  `;

  const body = container.querySelector('.bcol-body');
  const drawer = createDrawer(container.querySelector('.browser'));

  // Double-click detection is manual - see createDoubleClickTracker for
  // why native dblclick can never reach this list (and why adventures
  // only worked before: its re-render was deferred behind an await and
  // usually lost the race against the user's second click).
  const doubleClick = createDoubleClickTracker();
  function rowClick(id) {
    if (doubleClick(id)) {
      enterPlay(id);
      return;
    }
    selectAdventure(id).catch((e) => toast(e.message, 'error'));
  }

  container.querySelector('.w-back').onclick = () => setCurrentSurface('premises');
  container.querySelector('.b-new').onclick = () => openDrawer(null);
  openDrawerFn = openDrawer;

  function openDrawer(entity) {
    if (!store.currentPremise) { toast('Choose a premise first', 'error'); return; }
    drawer.open({
      title: entity ? 'Edit Adventure' : 'New Adventure',
      kind: 'adventure',
      entity,
      // Premise description plus the digests of both ancestors: the
      // premise's own decisions record (duty, stage, companion...) and
      // the setting's for grounding.
      getContextText: () => [
        store.currentPremise?.description,
        premiseDigest(store.currentPremise),
        settingDigest(store.currentSetting),
      ].filter(Boolean).join('\n\n'),
      getSeed: () => store.currentPremise?.decisions,
      saveFn: async (saved) => {
        const settingId = store.currentSetting.id;
        const premiseId = store.currentPremise.id;
        // On creation, detect the opening scene's weather and bind it so
        // the play stage starts with the right overlay. A failed or
        // unreachable check just means no binding - never blocks the save.
        if (!entity) {
          try {
            const weather = await detectOpeningWeather(saved);
            if (weather && weather !== 'none') saved.visuals = { weather };
          } catch (e) {
            console.error('opening weather detection failed:', e);
          }
        }
        const full = await api.saveAdventure(settingId, premiseId, saved);
        setAdventures(await api.listAdventures(settingId, premiseId));
        setCurrentAdventure(full);
        drawer.close();
        toast('Adventure saved');
        // Creation only: offer opening image generation (skipped when
        // image generation is disabled). Fired without awaiting so the
        // drawer closes right away and the ask sits on top of the list.
        if (!entity) {
          askToGenerateOpeningArt({
            adventure: full,
            settingId,
            premiseId,
            ctx: {
              settingDesc: store.currentSetting?.description,
              premiseDesc: store.currentPremise?.description,
              premiseDecisions: store.currentPremise?.decisions,
            },
          }).catch((e) => console.error('opening image ask failed:', e));
        }
      },
    });
  }

  async function enterPlay(id) {
    if (id && store.currentAdventure?.id !== id) await selectAdventure(id);
    if (!store.currentAdventure) { toast('Select an adventure first', 'error'); return; }
    setCurrentSurface('play');
  }

  // Summaries lack messages/variables - always load the full record before
  // handing it to the editor, or a save would clobber the adventure with a
  // summary-shaped object.
  function editAdventure(id) {
    api.loadAdventure(store.currentSetting.id, store.currentPremise.id, id)
      .then((full) => { if (store.currentAdventure?.id !== id) setCurrentAdventure(full); openDrawer(full); })
      .catch((e) => toast(e.message, 'error'));
  }

  // ---- rows ----

  // Same card as the settings and premises surfaces: title with a right
  // side for status, a line of context, the text itself, and an always
  // visible column of labelled buttons. Everything is on screen all the
  // time - nothing here reacts to the pointer except the row highlight.
  function spineRow({ adventure, depth, isCurrent, tag, pager, sub, preview }) {
    const li = document.createElement('li');
    li.className = 'bitem bitem-rich sitem'
      + (depth > 0 ? ' has-parent' : '')
      + (isCurrent ? ' is-current selected' : '');
    li.style.setProperty('--d', depth);
    li.tabIndex = 0;
    li.dataset.adventureId = adventure.id;
    li.onclick = () => rowClick(adventure.id);
    li.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); rowClick(adventure.id); }
    };

    const main = document.createElement('div');
    main.className = 'bitem-main';

    const head = document.createElement('div');
    head.className = 'bitem-head';
    const nameEl = document.createElement('span');
    nameEl.className = 'bitem-name';
    nameEl.textContent = adventure.name;
    head.appendChild(nameEl);
    if (tag) {
      const tagEl = document.createElement('span');
      tagEl.className = 'sitem-tag';
      tagEl.textContent = tag;
      head.appendChild(tagEl);
    }
    if (pager) head.appendChild(pager);
    main.appendChild(head);

    const subEl = document.createElement('div');
    subEl.className = 'sitem-sub';
    subEl.textContent = sub;
    main.appendChild(subEl);

    const previewEl = document.createElement('div');
    previewEl.className = 'sitem-preview';
    if (preview.text) {
      const who = document.createElement('span');
      who.className = 'sitem-preview-role';
      who.textContent = SPEAKER[preview.role] || preview.role || '';
      const say = document.createElement('p');
      say.className = 'bitem-desc sitem-preview-text';
      say.textContent = preview.text;
      previewEl.append(who, say);
    } else {
      const none = document.createElement('p');
      none.className = 'bitem-desc sitem-preview-empty';
      none.textContent = 'No messages yet.';
      previewEl.appendChild(none);
    }
    main.appendChild(previewEl);
    li.appendChild(main);

    const actions = document.createElement('div');
    actions.className = 'bitem-actions';
    [
      labeledBtn('play', 'Play', 'Open this adventure and start playing'),
      labeledBtn('pencil', 'Edit', `Edit ${adventure.name}`),
      labeledBtn('trash', 'Delete', 'Delete'),
    ].forEach((btn, i) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        if (i === 0) enterPlay(adventure.id);
        else if (i === 1) editAdventure(adventure.id);
        else {
          doDeleteAdventure({
            id: adventure.id,
            name: adventure.name,
            duplicates: duplicatesOf(store.adventures, adventure.id),
          });
        }
      };
      actions.appendChild(btn);
    });
    li.appendChild(actions);
    return li;
  }

  // One line of context under the name: which branch operation produced
  // this scene, how big it is, when it was last saved.
  function subline(adventure, divergeAt, duplicateCount) {
    const bits = [];
    const origin = originLabel(adventure, divergeAt);
    if (origin) bits.push(origin);
    bits.push(`${adventure.message_count} ${adventure.message_count === 1 ? 'message' : 'messages'}`);
    const when = whenLabel(adventure.updated_ms);
    if (when) bits.push(when);
    if (duplicateCount > 1) bits.push('identical to another saved file');
    return bits.join(' · ');
  }

  function adventureRow(entry) {
    const s = entry.adventure;
    const isCurrent = s.id === store.currentAdventure?.id;
    return spineRow({
      adventure: s,
      depth: entry.depth,
      isCurrent,
      tag: entry.version
        ? `version ${entry.version.index + 1} of ${entry.version.count}`
        : '',
      pager: null,
      sub: subline(s, entry.divergeAt, entry.duplicateCount),
      preview: previewOf(s, isCurrent),
    });
  }

  // Several versions of one beat, folded onto a single row. The arrows
  // step through them: each version is a real adventure on disk, so
  // stepping selects it and everything below follows that storyline.
  function versionsRow(entry) {
    const index = entry.index;
    const variant = entry.variants[index];
    const s = variant.adventure;
    const isCurrent = s.id === store.currentAdventure?.id;
    const count = entry.variants.length;

    const pager = document.createElement('div');
    pager.className = 'sitem-pager';
    const step = (delta) => (e) => {
      e.stopPropagation();
      const next = entry.variants[(index + delta + count) % count];
      selectAdventure(next.adventure.id).catch((err) => toast(err.message, 'error'));
    };
    const prev = document.createElement('button');
    prev.className = 'btn btn-icon btn-icon-sm sitem-pager-btn';
    prev.title = 'Previous version of this reply';
    prev.innerHTML = icon('chevron', 'flip');
    prev.onclick = step(-1);
    const next = document.createElement('button');
    next.className = 'btn btn-icon btn-icon-sm sitem-pager-btn';
    next.title = 'Next version of this reply';
    next.innerHTML = icon('chevron');
    next.onclick = step(1);
    const readout = document.createElement('span');
    readout.className = 'sitem-pager-count';
    readout.textContent = `${index + 1}/${count}`;
    readout.title = `${count} versions of this reply`;

    const marks = document.createElement('span');
    marks.className = 'sitem-pager-marks';
    // A dot per version is only readable while there are few of them -
    // past that the readout carries it and the dots are just noise.
    if (count <= 8) {
      entry.variants.forEach((v, i) => {
        const dot = document.createElement('span');
        dot.className = 'sitem-pager-mark'
          + (i === index ? ' is-on' : '')
          + (v.continues ? ' continues' : '');
        marks.appendChild(dot);
      });
    }

    pager.append(prev, readout, marks, next);

    return spineRow({
      adventure: s,
      depth: entry.depth,
      isCurrent,
      tag: `version ${index + 1} of ${count}`,
      pager,
      sub: subline(s, entry.divergeAt, variant.duplicateCount),
      preview: previewOf(s, isCurrent),
    });
  }

  function render() {
    container.querySelector('.bcol').classList.toggle('is-dim', !store.currentPremise);
    body.innerHTML = '';
    if (!store.currentPremise) {
      body.innerHTML = `
        <div class="b-empty">Choose a premise to see its adventures.
          <div class="b-empty-actions"><button class="btn" data-go>${icon('back')}<span>Go to premises</span></button></div>
        </div>`;
      body.querySelector('[data-go]').onclick = () => setCurrentSurface('premises');
      lockIfBusy(body);
      return;
    }
    const summaries = store.adventures;
    if (!summaries.length) {
      body.innerHTML = `
        <div class="b-empty">
          <strong class="b-empty-title">No adventures yet</strong>
          An adventure is where the first storyteller message is defined: where exactly you are, who is with you, what they might be saying, and what is in front of you. Attaching a character here adds their information to the adventure. If a character has already been defined in the premise you don't need to attach them.
          <div><button class="btn" data-open="adventure">${icon('plus')}<span>New adventure</span></button></div>
        </div>`;
      body.querySelector('[data-open]').onclick = () => openDrawer(null);
      lockIfBusy(body);
      return;
    }

    const ul = document.createElement('ul');
    ul.className = 'blist';
    let prevStory = null;
    buildSpine(summaries, { currentId: store.currentAdventure?.id }).forEach((entry) => {
      const row = entry.type === 'versions' ? versionsRow(entry) : adventureRow(entry);
      // Separate one storyline from the next, so a list of unrelated scenes
      // doesn't read as a single chain. Consecutive versions of one beat
      // share a story and stay tight together.
      if (prevStory && entry.story && entry.story !== prevStory) row.classList.add('new-story');
      prevStory = entry.story;
      ul.appendChild(row);
    });
    body.appendChild(ul);
    lockIfBusy(body);
  }

  render();
  setControlsDisabled(container, isLocked());

  on('adventures:changed', render);
  on('setting:selected', render);
  on('premise:selected', render);
  on('adventure:selected', render);
  on('lock:changed', (locked) => setControlsDisabled(container, locked));

  // Previews and message counts come from the summaries, which are a
  // snapshot from whenever the list was last fetched - and playing adds
  // messages without refetching. Re-fetch on arrival so the spine always
  // previews what is actually on disk.
  on('surface:changed', (surface) => {
    if (surface !== 'adventures' || !store.currentSetting || !store.currentPremise) return;
    api.listAdventures(store.currentSetting.id, store.currentPremise.id)
      .then((list) => setAdventures(list))
      .catch(() => { /* stale previews are not worth an error toast */ });
  });
}
