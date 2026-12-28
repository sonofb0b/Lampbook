// The play stage: scene header, prose transcript, variable HUD, composer.
// The transcript is the heart of the app - it renders like a manuscript,
// not a debug log: speaker eyebrows above each block instead of inline
// "user:" prefixes, a reading-oriented type treatment via --font-prose,
// and per-message operations (branch / delete / regenerate) hidden in a
// hover/focus action rail instead of three buttons jammed on every row.
//
// Streaming is append-only: chat.js touches the store per token (emitting
// 'adventure:changed'), and while a reply is in flight this panel answers
// those events with updateLive() - which patches ONLY the live message's
// text node and caret - instead of the full innerHTML rebuild the old
// version did on every token. This is what makes the stream feel
// continuous (and cheap), with a blinking caret at the growing edge and
// autoscroll that stops the moment the reader scrolls up.

import { api, abortGeneration } from '../api.js';
import { store, on, isLocked, setAdventures, setCurrentAdventure, setCurrentSurface, touchCurrentAdventure } from '../store.js';
import { sendMessage, regenerateLastMessage, deleteMessage, branchAtMessage, editMessage, buildVariableCheckPrompt } from '../chat.js';
import { getCurrentParams } from './params-panel.js';
import { getCurrentVariables, getAttachedCharacters, buildSystemPrompt } from '../context.js';
import { resolveDescriptor, coerceValue } from '../variables.js';
import { icon } from './icons.js';
import { toast } from './toast.js';
import { confirmDialog } from './dialog.js';
import { showModal, hideModal } from './modal.js';
import { editCurrentAdventure } from './adventures-surface.js';
import { selectAdventure } from './world-items.js';
import { versionsOf } from '../branch-graph.js';
import { renderProse } from '../prose-format.js';
import { varyBeatsEnabled, setVaryBeatsEnabled, keepBeatEnabled, setKeepBeatEnabled, getBeatMode, setBeatMode, beatSystemMessage } from '../beat-ladder.js';
import { matureModeEnabled } from '../prefs.js';
import { getImageGenConfig, saveImageGenConfig } from '../image-gen.js';
import { openManualImageDrawer } from './stage-art.js';

const SPEAKER = { user: 'You', assistant: 'Storyteller' };

function renderMessageText(textEl, m) {
  const highlights = [...(m.slop?.highlights || [])];
  if (m.slop?._pendingHit) {
    highlights.push({
      start: m.slop._pendingHit.start,
      end: m.slop._pendingHit.end,
      pending: true,
      label: m.slop._pendingHit.label,
    });
  }
  renderProse(textEl, m.content || '', highlights);
}

export function initChatPanel(container) {
  container.innerHTML = `
    <div class="stage">
      <div class="scene-head"></div>
      <div class="transcript-scroll">
        <div class="messages" role="log" aria-live="polite"></div>
        <button class="btn jump-latest" hidden>Latest</button>
      </div>
      <div class="hud"></div>
      <div class="composer">
        <textarea class="userInput" rows="3" placeholder="What do you do? (Enter to send, Shift+Enter for a new line)"></textarea>
        <div class="composer-foot">
          <button class="btn exportBtn" title="Export the transcript as Markdown">${icon('download')}<span>Export</span></button>
          <button class="btn promptBtn" title="Show the full prompt and context sent to the model">${icon('eye')}<span>View prompt</span></button>
          <label class="vary-beats-toggle" title="Micro-ladder for play: enumerates 8 distinct continuations and picks one outside the model (swipes remove beats instead of repeating the same reaction)">
            <input type="checkbox" class="varyBeatsCb">
            <span>Vary beats</span>
          </label>
          <select class="beatModeSelect" title="Pacing for Vary beats: Slow burn favors ordinary beats with occasional escalation; Escalate favors romantic/physical escalation mixed with ordinary beats" hidden>
            <option value="standard">Standard</option>
            <option value="slow_burn">Slow burn</option>
            <option value="escalate">Escalate</option>
          </select>
          <label class="vary-beats-toggle keepBeatWrap" title="When regenerating, reuse the current reply's beat and only rewrite the prose">
            <input type="checkbox" class="keepBeatCb">
            <span>Keep beat</span>
          </label>
          <div class="status"></div>
          <button class="btn btn-primary sendBtn">${icon('send')}<span>Send</span></button>
        </div>
      </div>
    </div>
  `;

  const sceneHeadEl = container.querySelector('.scene-head');
  const messagesEl = container.querySelector('.messages');
  const jumpBtn = container.querySelector('.jump-latest');
  const hudEl = container.querySelector('.hud');
  const inputEl = container.querySelector('.userInput');
  const statusEl = container.querySelector('.status');
  const exportBtnEl = container.querySelector('.exportBtn');
  const promptBtnEl = container.querySelector('.promptBtn');
  const varyBeatsCb = container.querySelector('.varyBeatsCb');
  const beatModeSelect = container.querySelector('.beatModeSelect');
  const keepBeatWrap = container.querySelector('.keepBeatWrap');
  const keepBeatCb = container.querySelector('.keepBeatCb');
  const sendBtnEl = container.querySelector('.sendBtn');

  function syncBeatControls(locked = false) {
    const onVary = varyBeatsEnabled();
    varyBeatsCb.checked = onVary;
    varyBeatsCb.disabled = locked;
    beatModeSelect.hidden = !onVary || !matureModeEnabled();
    beatModeSelect.value = getBeatMode();
    beatModeSelect.disabled = locked;
    keepBeatWrap.hidden = !onVary;
    keepBeatCb.checked = keepBeatEnabled();
    keepBeatCb.disabled = locked;
  }

  syncBeatControls(false);
  varyBeatsCb.onchange = () => {
    setVaryBeatsEnabled(varyBeatsCb.checked);
    syncBeatControls(isLocked());
  };
  beatModeSelect.onchange = () => setBeatMode(beatModeSelect.value);
  keepBeatCb.onchange = () => setKeepBeatEnabled(keepBeatCb.checked);

  let streaming = false; // true while a send/regenerate await is in flight
  let stick = true;      // follow the stream only until the reader scrolls up

  messagesEl.addEventListener('scroll', () => {
    const nearBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 48;
    stick = nearBottom;
    jumpBtn.hidden = nearBottom;
  });
  jumpBtn.onclick = () => { stick = true; scrollToBottom(); jumpBtn.hidden = true; };

  function scrollToBottom() {
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  // ---- full render (event-driven, not per token) ----

  function render() {
    const s = store.currentAdventure;
    const locked = isLocked();

    renderSceneHead(s);
    hudEl.innerHTML = '';
    inputEl.disabled = locked || !s;

    // While a reply is streaming, Send becomes Stop: aborting the fetch
    // drops the connection, which propagates through the proxy and makes
    // llama.cpp cancel the generating slot.
    if (store.busy) {
      sendBtnEl.classList.add('btn-danger');
      sendBtnEl.innerHTML = `${icon('stop')}<span>Stop</span>`;
      sendBtnEl.disabled = false;
      sendBtnEl.onclick = () => { statusEl.textContent = 'stopping...'; abortGeneration(); };
    } else {
      sendBtnEl.classList.remove('btn-danger');
      sendBtnEl.innerHTML = `${icon('send')}<span>Send</span>`;
      sendBtnEl.disabled = locked || !s;
      sendBtnEl.onclick = send;
    }

    // Transcript export and the prompt viewer live beside Send. The viewer
    // stays usable mid-stream (inspecting what is being sent right now is
    // exactly when it is most interesting); export waits for the stream.
    exportBtnEl.disabled = locked || !s;
    exportBtnEl.onclick = exportTranscript;
    promptBtnEl.disabled = !s;
    promptBtnEl.onclick = openContextViewer;
    syncBeatControls(locked);

    if (!s) {
      renderEmptyStage();
      return;
    }

    // Which messages already have branches forked from them (for the
    // fork badges) - one query per render, cheap even for long logs.
    const branchCounts = new Map();
    store.adventures.forEach((x) => {
      if (x.is_branch && x.parent_file === s.id) {
        const key = x.branch_from_message_id;
        branchCounts.set(key, (branchCounts.get(key) || 0) + 1);
      }
    });

    const isLiveLast = streaming
      && s.messages.length > 0
      && s.messages[s.messages.length - 1].role === 'assistant';

    messagesEl.innerHTML = '';

    // The adventure's own description, read as the opening of the story -
    // pure framing, never a chat message, never duplicated in the API
    // context (context.js pulls adventure.description into the system
    // prompt directly).
    if (s.description) {
      const intro = document.createElement('div');
      intro.className = 'adventure-intro';
      renderProse(intro, s.description);
      messagesEl.appendChild(intro);
    }

    // Swipe pager: when this scene's last reply has alternatives on disk
    // (earlier regenerations of the same beat), the last assistant message
    // gets the same pager the adventures surface shows. Data comes from
    // the summary list, which refreshAdventureList() keeps current after
    // regenerations and stopped streams from within the stage.
    const lastMsg = s.messages[s.messages.length - 1];
    const swipes = lastMsg && lastMsg.role === 'assistant' && !isLiveLast
      ? versionsOf(store.adventures, s.id)
      : null;

    s.messages.forEach((m, idx) => {
      messagesEl.appendChild(buildMsgBlock(m, {
        idx,
        total: s.messages.length,
        branchCount: branchCounts.get(m.id) || 0,
        locked,
        live: isLiveLast && idx === s.messages.length - 1,
        swipes: idx === s.messages.length - 1 ? swipes : null,
      }));
    });

    getCurrentVariables().filter((v) => v.enabled).forEach((v) => {
      const d = resolveDescriptor(v);
      const chip = document.createElement('span');
      chip.className = 'var-chip' + (locked ? '' : ' is-editable');
      chip.textContent = `${v.name}: ${d !== null ? d : JSON.stringify(v.value)}`;
      if (!locked) {
        chip.title = 'Click to set this value';
        chip.onclick = () => openVarEditor(v);
      }
      hudEl.appendChild(chip);
    });

    if (stick) scrollToBottom();
    else jumpBtn.hidden = false;
  }

  function renderSceneHead(s) {
    sceneHeadEl.innerHTML = '';
    if (!s) return;
    // Three-zone grid (see .scene-head in base.css): cast chips on the left
    // edge, the title dead-center, actions on the right.
    const leftEl = document.createElement('div');
    leftEl.className = 'scene-left';
    sceneHeadEl.appendChild(leftEl);

    const title = document.createElement('h2');
    title.className = 'scene-title';
    title.textContent = s.name;
    sceneHeadEl.appendChild(title);

    const cast = getAttachedCharacters();
    if (cast.length) {
      const castEl = document.createElement('div');
      castEl.className = 'scene-cast';
      cast.forEach((c) => {
        const chip = document.createElement('span');
        chip.className = 'scene-chip';
        chip.textContent = c.name;
        castEl.appendChild(chip);
      });
      leftEl.appendChild(castEl);
    }

    const actionsEl = document.createElement('div');
    actionsEl.className = 'scene-actions';

    const igCfg = getImageGenConfig();
    if (igCfg.enabled && igCfg.pane_collapsed) {
      const showArtBtn = document.createElement('button');
      showArtBtn.className = 'btn';
      showArtBtn.title = 'Show Stage Art Pane';
      showArtBtn.innerHTML = `${icon('image')}<span>Show art</span>`;
      showArtBtn.onclick = () => saveImageGenConfig({ pane_collapsed: false });
      actionsEl.appendChild(showArtBtn);
    }

    const editBtn = document.createElement('button');
    editBtn.className = 'btn';
    editBtn.title = 'Edit this adventure in the world browser';
    editBtn.innerHTML = `${icon('pencil')}<span>Edit</span>`;
    editBtn.disabled = isLocked();
    editBtn.onclick = () => editCurrentAdventure();
    actionsEl.appendChild(editBtn);

    sceneHeadEl.appendChild(actionsEl);
  }

  function renderEmptyStage() {
    messagesEl.innerHTML = '';
    const empty = document.createElement('div');
    empty.className = 'stage-empty';
    empty.innerHTML = `
      <h2 class="stage-empty-title">The stage is empty</h2>
      <p class="stage-empty-hint">Choose a setting, a premise, and an adventure in the world - or start creating your first story.</p>
    `;
    const cta = document.createElement('button');
    cta.className = 'btn btn-primary';
    cta.innerHTML = `${icon('world')}<span>Open the world</span>`;
    cta.onclick = () => setCurrentSurface('settings');
    empty.appendChild(cta);
    messagesEl.appendChild(empty);
  }

  function buildMsgBlock(m, { idx, total, branchCount, locked, live, swipes }) {
    const block = document.createElement('div');
    block.className = `msg msg-${m.role}` + (live ? ' is-live' : '');
    block.dataset.msgId = String(m.id);

    // Per-message operations live at the right end of the speaker line
    // (hover/focus reveals them), so the prose below runs full width.
    const actions = document.createElement('div');
    actions.className = 'msg-actions';

    const branchBtn = iconAction('fork', 'Fork a new branch here (keeps everything up to and including this message)');
    branchBtn.disabled = locked;
    branchBtn.onclick = () => doBranch(m.id);
    actions.appendChild(branchBtn);

    const editBtn = iconAction('pencil', 'Edit this message (creates a branch with the rewritten text)');
    editBtn.disabled = locked;
    editBtn.onclick = () => doEdit(m);
    actions.appendChild(editBtn);

    const deleteBtn = iconAction('trash', 'Remove this message (creates a branch without it - nothing is destroyed)');
    deleteBtn.disabled = locked;
    deleteBtn.onclick = () => doDelete(m.id);
    actions.appendChild(deleteBtn);

    if (getImageGenConfig().enabled && !live) {
      const imgBtn = iconAction('image', 'Generate image for this message (Background / Action / Character)');
      imgBtn.disabled = locked;
      imgBtn.onclick = () => openManualImageDrawer(store.currentAdventure, idx);
      actions.appendChild(imgBtn);
    }

    const isLastAssistant = idx === total - 1 && m.role === 'assistant';
    if (isLastAssistant && !live) {
      const regenBtn = iconAction('regen', 'Regenerate a different reply to the same last message');
      regenBtn.disabled = locked;
      regenBtn.onclick = doRegenerate;
      actions.appendChild(regenBtn);
    }

    const speakerRow = document.createElement('div');
    speakerRow.className = 'msg-speaker-row';
    const speaker = document.createElement('span');
    speaker.className = 'msg-speaker';
    speaker.textContent = SPEAKER[m.role] || m.role;
    speakerRow.appendChild(speaker);

    if (branchCount > 0) {
      const badge = document.createElement('span');
      badge.className = 'msg-branch-badge';
      badge.title = `${branchCount} branch${branchCount > 1 ? 'es' : ''} fork${branchCount > 1 ? '' : 's'} from this message`;
      badge.innerHTML = `${icon('fork')}<span>${branchCount}</span>`;
      speakerRow.appendChild(badge);
    }
    if (m.slop?.repaired > 0) {
      const sbadge = document.createElement('span');
      sbadge.className = 'msg-slop-badge';
      sbadge.textContent = `${m.slop.repaired} repaired`;
      const summary = (m.slop.highlights || [])
        .filter((h) => h.original)
        .map((h) => `"${h.original}" → "${h.replacement}"`)
        .join('\n');
      sbadge.title = summary || `${m.slop.repaired} slop repair(s) applied`;
      speakerRow.appendChild(sbadge);
    }
    speakerRow.appendChild(actions);
    block.appendChild(speakerRow);

    if (Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
      const tbar = document.createElement('div');
      tbar.className = 'msg-tools';
      for (const tc of m.tool_calls) {
        const pill = document.createElement('span');
        pill.className = 'msg-tool-pill' + (tc.ok === false ? ' is-err' : '');
        let detail = tc.name || 'tool';
        if (tc.name === 'roll_dice' && tc.result?.total !== undefined) {
          detail = `roll_dice(${tc.result.expression}) = ${tc.result.total}`;
        } else if (tc.name === 'set_weather' && tc.result?.weather) {
          detail = `set_weather(${tc.result.weather})`;
        } else if (tc.name === 'generate_image' && tc.arguments?.kind) {
          detail = `generate_image(${tc.arguments.kind})`;
        }
        pill.textContent = detail;
        pill.title = JSON.stringify({ arguments: tc.arguments, result: tc.result }, null, 2);
        tbar.appendChild(pill);
      }
      block.appendChild(tbar);
    }

    const body = document.createElement('div');
    body.className = 'msg-body';
    const text = document.createElement('span');
    text.className = 'msg-text';
    renderMessageText(text, m);
    body.appendChild(text);
    if (live) {
      const caret = document.createElement('span');
      caret.className = 'msg-caret';
      body.appendChild(caret);
    }
    block.appendChild(body);

    // Swipe row under the last reply - at the BOTTOM of the block, not the
    // top: the transcript is bottom-anchored while you follow the live
    // edge, so a row pinned down here holds the same viewport position no
    // matter how long the version's text is. A pager up in the speaker
    // line would jump vertically with every step (each version is a
    // different length), which makes paging through several swipes hard.
    if (swipes) block.appendChild(buildSwipeRow(swipes, locked));

    return block;
  }

  // Swipe row on the last reply: arrows at the bottom corners of the
  // message, counter centred between them - the shape roleplayers already
  // know from other frontends, and it never moves while you step through
  // versions. Each version is a real adventure on disk - stepping loads
  // it, and the transcript follows that version's own storyline.
  function buildSwipeRow(swipes, locked) {
    const { variants, index } = swipes;
    const count = variants.length;
    const row = document.createElement('div');
    row.className = 'msg-swipe-row';
    const step = (delta) => () => {
      const next = variants[(index + delta + count) % count];
      selectAdventure(next.adventure.id).catch((e) => toast(e.message, 'error'));
    };
    const prev = document.createElement('button');
    prev.className = 'btn btn-icon btn-icon-sm sitem-pager-btn';
    prev.title = 'Previous version of this reply';
    prev.innerHTML = icon('chevron', 'flip');
    prev.disabled = locked;
    prev.onclick = step(-1);
    const next = document.createElement('button');
    next.className = 'btn btn-icon btn-icon-sm sitem-pager-btn';
    next.title = 'Next version of this reply';
    next.innerHTML = icon('chevron');
    next.disabled = locked;
    next.onclick = step(1);

    const mid = document.createElement('span');
    mid.className = 'msg-swipe-mid';
    const readout = document.createElement('span');
    readout.className = 'sitem-pager-count';
    readout.textContent = `${index + 1}/${count}`;
    readout.title = `${count} versions of this reply`;

    const marks = document.createElement('span');
    marks.className = 'sitem-pager-marks';
    // A dot per version is only readable while there are few of them -
    // past that the readout carries it and the dots are just noise.
    if (count <= 8) {
      variants.forEach((v, i) => {
        const dot = document.createElement('span');
        dot.className = 'sitem-pager-mark'
          + (i === index ? ' is-on' : '')
          + (v.continues ? ' continues' : '');
        marks.appendChild(dot);
      });
    }

    mid.append(readout, marks);
    row.append(prev, mid, next);
    return row;
  }

  function iconAction(name, title) {
    const btn = document.createElement('button');
    btn.className = 'btn btn-icon btn-icon-sm';
    btn.title = title;
    btn.innerHTML = icon(name);
    return btn;
  }

  // ---- streaming: patch only the live block, never rebuild ----

  function updateLive() {
    const s = store.currentAdventure;
    const last = s?.messages[s.messages.length - 1];
    if (!last || last.role !== 'assistant') { render(); return; }

    let liveEl = messagesEl.querySelector('.msg.is-live');
    if (!liveEl || liveEl.dataset.msgId !== String(last.id)) {
      // First delta of a new reply (or a race with a full rebuild) - the
      // block doesn't exist yet, so build everything once, then patch.
      render();
      liveEl = messagesEl.querySelector('.msg.is-live');
      if (!liveEl) return;
    }
    renderMessageText(liveEl.querySelector('.msg-text'), last);
    const bodyEl = liveEl.querySelector('.msg-body');
    let statusEl = bodyEl.querySelector('.slop-status');
    const pending = last.slop?._pendingHit;
    if (pending) {
      if (!statusEl) {
        statusEl = document.createElement('span');
        statusEl.className = 'slop-status';
        bodyEl.appendChild(statusEl);
      }
      statusEl.textContent = `repairing "${pending.match}"...`;
    } else if (statusEl) {
      statusEl.remove();
    }
    if (!liveEl.querySelector('.msg-caret')) {
      const caret = document.createElement('span');
      caret.className = 'msg-caret';
      bodyEl.appendChild(caret);
    }
    if (stick) scrollToBottom();
    else jumpBtn.hidden = false;
  }

  // ---- actions ----

  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  });
  sendBtnEl.onclick = send;

  async function send() {
    const s = store.currentAdventure;
    if (!s) { toast('Select an adventure first - open the world browser', 'error'); return; }
    const text = inputEl.value.trim();
    if (!text || isLocked()) return;
    inputEl.value = '';
    stick = true;
    statusEl.textContent = 'generating...';
    streaming = true;
    try {
      // Live updates arrive via 'adventure:changed' -> updateLive (see
      // subscription below); no per-token callback needed here.
      await sendMessage(text, getCurrentParams());
      statusEl.textContent = 'done';
    } catch (e) {
      if (e.name === 'AbortError') {
        await handleStoppedStream();
        statusEl.textContent = 'stopped';
      } else {
        statusEl.textContent = '';
        toast(`error: ${e.message}`, 'error');
      }
    } finally {
      streaming = false;
      render();
    }
  }

  async function doRegenerate() {
    if (isLocked()) return;
    stick = true;
    statusEl.textContent = 'regenerating...';
    streaming = true;
    try {
      await regenerateLastMessage(getCurrentParams());
      // The swipe is a new adventure file - refresh the summary list so
      // the swipe pager (and fork badges) count it right away.
      await refreshAdventureList();
      statusEl.textContent = 'done';
    } catch (e) {
      if (e.name === 'AbortError') {
        // chat.js owns the stopped-regenerate outcome: a partial reply was
        // already saved as a new swipe branch and adopted, and a stop with
        // no content restored the previous saved adventure. Just keep the
        // summary list current so the swipe pager sees any new file.
        if (e.partialSaveError) {
          toast(`Could not save the stopped reply: ${e.partialSaveError.message}`, 'error');
        }
        await refreshAdventureList();
        touchCurrentAdventure();
        statusEl.textContent = 'stopped';
      } else {
        statusEl.textContent = '';
        toast(`error: ${e.message}`, 'error');
      }
    } finally {
      streaming = false;
      render();
    }
  }

  // A stopped send keeps whatever arrived: a partial reply is persisted in
  // place (so a reload keeps it), and an assistant block with no content at
  // all is popped rather than saved as an empty message.
  async function handleStoppedStream() {
    const s = store.currentAdventure;
    if (!s) return;
    const last = s.messages[s.messages.length - 1];
    if (last && last.role === 'assistant') {
      if (!last.content) {
        s.messages.pop();
      } else {
        try {
          const saved = await api.saveAdventure(store.currentSetting.id, store.currentPremise.id, s);
          if (saved) setCurrentAdventure(saved);
        } catch (err) {
          toast(`Could not save the stopped reply: ${err.message}`, 'error');
        }
      }
    }
    touchCurrentAdventure();
  }

  async function doBranch(messageId) {
    try {
      const saved = await branchAtMessage(messageId);
      toast(`Branched from "${saved.name}"`);
      await refreshAdventureList();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  // Edit opens a review modal rather than an inline editor: the change is
  // big (a whole new branch file), so it deserves a deliberate Save. Ctrl+
  // Enter saves, as with the composer. Unchanged text skips branch
  // creation entirely - there's no point forking a copy of the parent.
  function doEdit(m) {
    const wrap = document.createElement('div');
    wrap.className = 'confirm';
    wrap.innerHTML = `
      <h3 class="confirm-title">Edit message</h3>
      <textarea class="confirm-textarea" rows="10"></textarea>
      <p class="confirm-message">Saving creates a new branch with this message rewritten. Messages after it stay, and the current branch is untouched on disk.</p>
      <div class="confirm-actions">
        <button class="btn me-cancel">Cancel</button>
        <button class="btn btn-primary me-save">Save edit</button>
      </div>
    `;
    const textEl = wrap.querySelector('.confirm-textarea');
    const cancelBtn = wrap.querySelector('.me-cancel');
    const saveBtn = wrap.querySelector('.me-save');
    textEl.value = m.content;
    let saving = false;

    async function done(apply) {
      if (saving) return;
      if (!apply) { hideModal(); return; }
      const next = textEl.value.trim();
      if (!next) { toast('Nothing to save - the message is empty. Use delete instead.', 'error'); return; }
      if (next === m.content.trim()) { hideModal(); toast('No changes - nothing was saved'); return; }
      saving = true;
      cancelBtn.disabled = true;
      saveBtn.disabled = true;
      textEl.disabled = true;
      try {
        await editMessage(m.id, next);
        hideModal();
        toast('Edit saved to a new branch');
        await refreshAdventureList();
      } catch (e) {
        saving = false;
        cancelBtn.disabled = false;
        saveBtn.disabled = false;
        textEl.disabled = false;
        toast(`Could not save edit: ${e.message}`, 'error');
      }
    }
    cancelBtn.onclick = () => done(false);
    saveBtn.onclick = () => done(true);
    textEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); done(true); }
    });
    showModal(wrap, () => done(false));
    textEl.focus();
    textEl.setSelectionRange(textEl.value.length, textEl.value.length);
  }

  async function doDelete(messageId) {
    const ok = await confirmDialog({
      title: 'Remove this message?',
      message: 'This creates a new branch without it - the current branch stays untouched on disk.',
      confirmText: 'Remove',
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteMessage(messageId);
      await refreshAdventureList();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  // Branch badges count children of the CURRENT adventure, so the summary
  // list has to be refreshed after any fork/delete from within the stage.
  async function refreshAdventureList() {
    if (!store.currentSetting || !store.currentPremise) return;
    try {
      setAdventures(await api.listAdventures(store.currentSetting.id, store.currentPremise.id));
    } catch (e) { /* badges are best-effort */ }
  }

  // ---- live variable editing (HUD chips) ----

  // Writes the new value into the topmost variable layer that currently
  // holds it: the latest message snapshot if present (that's the layer
  // chat.js writes variable-check results to, and the one the merge
  // treats as most specific), otherwise the adventure's own variable set
  // (appending an override entry if the variable only exists in an
  // ancestor layer). Then persists the adventure immediately.
  function applyVariableEdit(name, raw) {
    const s = store.currentAdventure;
    if (!s) return;
    const value = coerceValue(raw);

    const last = s.messages[s.messages.length - 1];
    const inSnapshot = last?.variables?.find((x) => x.name === name);
    if (inSnapshot) {
      inSnapshot.value = value;
    } else {
      s.variables = s.variables || [];
      const own = s.variables.find((x) => x.name === name);
      if (own) own.value = value;
      else s.variables.push({ name, value, enabled: true, has_descriptor: false, descriptors: [] });
    }

    api.saveAdventure(store.currentSetting.id, store.currentPremise.id, s)
      .then(() => toast(`Set ${name} to ${JSON.stringify(value)}`))
      .catch((e) => toast(e.message, 'error'));
    touchCurrentAdventure(); // re-render the HUD from the merged chain
  }

  function openVarEditor(v) {
    // Bucket variables get extra UI: the bucket list (so the labels are
    // actually visible when setting a value by hand) and a slider that
    // spans the bucket range, with a live readout of what the value
    // resolves to. Only possible when at least one bucket has a finite
    // bound - fully open-ended buckets give the slider nothing to span.
    const buckets = v.has_descriptor ? (v.descriptors || []) : [];
    const finiteMins = buckets.map((d) => d.min).filter((n) => typeof n === 'number');
    const finiteMaxs = buckets.map((d) => d.max).filter((n) => typeof n === 'number');
    const lo = finiteMins.length ? Math.min(...finiteMins) : (finiteMaxs.length ? Math.min(0, ...finiteMaxs) : null);
    const hi = finiteMaxs.length ? Math.max(...finiteMaxs) : (finiteMins.length ? Math.max(100, ...finiteMins) : null);
    const hasSlider = lo !== null && hi !== null && hi > lo;
    const allInt = [...finiteMins, ...finiteMaxs].every((n) => Number.isInteger(n));

    const wrap = document.createElement('div');
    wrap.className = 'confirm';
    wrap.innerHTML = `
      <h3 class="confirm-title"></h3>
      <label class="field"><span class="field-label">New value</span><input class="ve-value"></label>
      ${buckets.length ? '<div class="ve-buckets"></div>' : ''}
      ${hasSlider ? `
      <div class="ve-slider">
        <input type="range" class="ve-range" min="${lo}" max="${hi}" step="${allInt ? 1 : (hi - lo) / 100}">
        <span class="ve-resolve hint"></span>
      </div>` : ''}
      <p class="hint">Saved immediately, into the live layer. Numbers stay numbers; "true"/"false" become booleans.</p>
      <div class="confirm-actions">
        <button class="btn ve-cancel">Cancel</button>
        <button class="btn btn-primary ve-set">Set</button>
      </div>
    `;
    wrap.querySelector('.confirm-title').textContent = `Set "${v.name}"`;
    const valueEl = wrap.querySelector('.ve-value');
    valueEl.value = String(v.value);

    if (buckets.length) {
      const bucketsEl = wrap.querySelector('.ve-buckets');
      const rangeEl = hasSlider ? wrap.querySelector('.ve-range') : null;
      const resolveEl = hasSlider ? wrap.querySelector('.ve-resolve') : null;

      // resolveDescriptor returns the raw label, which is '' for an
      // unlabeled bucket - normalize that to null so "no bucket" logic
      // and the active-row highlight behave the same everywhere.
      const resolved = (n) => resolveDescriptor({ has_descriptor: true, value: n, descriptors: v.descriptors }) || null;

      // One row per bucket: label + range, the active one highlighted.
      // Clicking a row jumps to the middle of that bucket (clamped to the
      // slider's span for open-ended ends).
      const rows = buckets.map((d) => {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 've-bucket';
        const min = d.min ?? '-∞';
        const max = d.max ?? '∞';
        row.innerHTML = `<span class="ve-bucket-label"></span><span class="ve-bucket-range hint">${min} – ${max}</span>`;
        row.querySelector('.ve-bucket-label').textContent = d.label || '(unlabeled)';
        row.onclick = () => {
          const a = typeof d.min === 'number' ? d.min : lo;
          const b = typeof d.max === 'number' ? d.max : hi;
          setValue(Number(((a + b) / 2).toFixed(4)));
        };
        bucketsEl.appendChild(row);
        return row;
      });

      // Pin the readout's width to the widest string it can ever show so
      // the slider beside it never resizes as the resolved label changes.
      // Measured with a throwaway span (the modal isn't in the DOM yet);
      // capped so a pathological label can't eat the whole row.
      if (resolveEl) {
        const measure = (str) => {
          const s = document.createElement('span');
          s.className = 'hint';
          s.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;';
          s.textContent = str;
          document.body.appendChild(s);
          const w = s.offsetWidth;
          s.remove();
          return w;
        };
        const widest = Math.max(
          ...buckets.map((d) => measure(`→ ${d.label || '(unlabeled)'}`)),
          measure('→ no bucket'),
        );
        resolveEl.style.width = `${Math.min(widest, 220)}px`;
      }

      function refresh(n) {
        const label = resolved(n);
        if (resolveEl) resolveEl.textContent = `→ ${label ?? 'no bucket'}`;
        buckets.forEach((d, i) => rows[i].classList.toggle('is-active', label !== null && label === d.label));
        if (rangeEl && typeof n === 'number' && isFinite(n)) rangeEl.value = String(Math.min(hi, Math.max(lo, n)));
      }
      function setValue(n) {
        valueEl.value = String(n);
        refresh(n);
      }

      rangeEl.addEventListener('input', () => setValue(Number(Number(rangeEl.value).toFixed(4))));
      valueEl.addEventListener('input', () => {
        const n = Number(valueEl.value);
        if (valueEl.value.trim() !== '' && !isNaN(n)) refresh(n);
      });

      const initial = Number(v.value);
      if (typeof v.value === 'number' && isFinite(initial)) {
        refresh(initial);
      } else if (rangeEl) {
        // Non-numeric starting value: just position the slider at its
        // neutral midpoint. No readout / highlight until the user actually
        // picks something, since the current value wouldn't resolve anyway.
        rangeEl.value = String(Math.min(hi, Math.max(lo, (lo + hi) / 2)));
      }
    }

    function done(apply) {
      hideModal();
      if (apply) applyVariableEdit(v.name, valueEl.value.trim());
    }
    wrap.querySelector('.ve-cancel').onclick = () => done(false);
    wrap.querySelector('.ve-set').onclick = () => done(true);
    valueEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); done(true); }
    });
    showModal(wrap, () => done(false));
    valueEl.focus();
  }

  // ---- prompt/context viewer ----

  // Shows what the model receives: sampler params, the assembled system
  // prompt, and the transcript - plus the smaller variable-check request
  // that fires after each reply. The system prompt is rebuilt live from
  // the current store, so this mirrors the most recent request only if
  // nothing in the world has changed since; the note in the modal says so.
  function openContextViewer() {
    const s = store.currentAdventure;
    if (!s) return;

    const apiMessages = [{ role: 'system', content: buildSystemPrompt() }];
    s.messages.forEach((m) => apiMessages.push({ role: m.role, content: m.content }));
    const transcript = apiMessages.map((m) => `[${m.role}]\n${m.content}`).join('\n\n');

    const wrap = document.createElement('div');
    wrap.className = 'confirm ctx-viewer';
    wrap.innerHTML = `
      <h3 class="confirm-title">Prompt &amp; context</h3>
      <p class="confirm-message">Exactly what the model receives. The system prompt is assembled live from the current world state, so this shows the next request - earlier requests may have differed if variables or descriptions changed since.</p>
      <span class="ctx-label">Sampler parameters</span>
      <pre class="ctx-block ctx-params"></pre>
      <span class="ctx-label">Messages (system prompt + transcript)</span>
      <textarea class="ctx-text" readonly rows="14"></textarea>
      <div class="ctx-extra"></div>
      <div class="confirm-actions">
        <button class="btn ctx-copy">Copy request JSON</button>
        <button class="btn btn-primary ctx-close">Close</button>
      </div>
    `;
    wrap.querySelector('.ctx-params').textContent = JSON.stringify(getCurrentParams(), null, 2);
    wrap.querySelector('.ctx-text').value = transcript;

    const extra = wrap.querySelector('.ctx-extra');
    const lastAssistant = s.messages[s.messages.length - 1];
    if (lastAssistant?.role === 'assistant' && lastAssistant.beat) {
      const b = lastAssistant.beat;
      const lbl = document.createElement('span');
      lbl.className = 'ctx-label';
      lbl.textContent = `Rolled beat for last reply (option ${b.index || '?'}/${b.total || '?'})`;
      const pre = document.createElement('pre');
      pre.className = 'ctx-block';
      pre.textContent = beatSystemMessage(b)?.content || `${b.opening} — ${b.move}`;
      extra.append(lbl, pre);
    }

    const variables = getCurrentVariables().filter((v) => v.enabled);
    const lastUser = [...s.messages].reverse().find((m) => m.role === 'user');
    if (variables.length && lastUser && lastAssistant?.role === 'assistant') {
      const lbl = document.createElement('span');
      lbl.className = 'ctx-label';
      lbl.textContent = 'Variable check (second request after each reply)';
      const pre = document.createElement('pre');
      pre.className = 'ctx-block ctx-varcheck';
      pre.textContent = buildVariableCheckPrompt(variables, lastUser.content, lastAssistant.content)[0].content;
      extra.append(lbl, pre);
    }

    wrap.querySelector('.ctx-copy').onclick = () => {
      const body = Object.assign({}, getCurrentParams(), { messages: apiMessages });
      navigator.clipboard.writeText(JSON.stringify(body, null, 2))
        .then(() => toast('Request JSON copied'))
        .catch((e) => toast(`Copy failed: ${e.message}`, 'error'));
    };
    wrap.querySelector('.ctx-close').onclick = () => hideModal();
    showModal(wrap);
  }

  // ---- transcript export ----

  function exportTranscript() {
    const s = store.currentAdventure;
    if (!s) return;
    const parts = [`# ${s.name}`, ''];
    const path = [store.currentSetting?.name, store.currentPremise?.name].filter(Boolean).join(' \u203a ');
    if (path) parts.push(`*${path}*`, '');
    if (s.description) parts.push(`*${s.description}*`, '');
    s.messages.forEach((m) => {
      parts.push(`**${SPEAKER[m.role] || m.role}:**`, '', m.content, '');
    });

    const blob = new Blob([parts.join('\n')], { type: 'text/markdown' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (s.name || 'adventure').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') + '.md';
    a.click();
    URL.revokeObjectURL(a.href);
    toast('Transcript exported');
  }

  // ---- subscriptions ----

  on('adventure:selected', () => { stick = true; render(); });
  on('adventure:changed', () => { if (streaming) updateLive(); else render(); });
  on('adventures:changed', () => { if (!streaming) render(); });
  on('lock:changed', render);
  on('prefs:mature-changed', () => syncBeatControls(isLocked()));
  on('imagegen:changed', () => { if (!streaming) render(); });
  on('beat:rolling', (active) => {
    if (active) statusEl.textContent = 'rolling beat...';
    else if (statusEl.textContent === 'rolling beat...') statusEl.textContent = '';
  });
  on('turn:status', (msg) => {
    statusEl.textContent = msg || '';
  });

  render();
}