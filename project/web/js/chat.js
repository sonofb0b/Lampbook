// Orchestrates chat turns and branch operations. No DOM here - callers
// pass an onDelta callback if they want live updates. This is the module
// a different frontend would call to run a turn, regenerate a reply,
// delete or edit a message, or fork at a message.
//
// Every branch operation creates a NEW adventure file rather than
// mutating the current one, per the storage design - nothing here is
// destructive to what's already on disk. regenerateLastMessage and
// deleteMessage/branchAtMessage are all just different ways of building
// the branch's message array before saving it.

import { api } from './api.js';
import { store, emit, setCurrentAdventure, setAdventures, touchCurrentAdventure, pushBusy, popBusy } from './store.js';
import { buildSystemPrompt, getCurrentVariables, getAttachedCharacters } from './context.js';
import { buildVariableCheckSchema, applyVariableUpdates } from './variables.js';
import { STRUCTURED_XTC } from './samplers.js';
import { getCurrentParams } from './ui/params-panel.js';
import { slug } from './id.js';
import { hasActiveEnforcement, streamWithRepair } from './slop-profiles.js';
import { varyBeatsEnabled, keepBeatEnabled, pickNextBeat, beatSystemMessage } from './beat-ladder.js';
import { runPostTurnVisuals } from './image-gen.js';
import { toolsEnabled, getToolsConfig, getActiveToolDefinitions, executeToolCall } from './tools.js';

// Thinking level is chosen in the Parameters modal (see generate.js for the
// full rationale) - applied to the variable check too so the knob holds
// across every completion the app makes, per the llama.cpp contract:
// "none" disables thinking, other values go to the model's jinja template,
// unset = field omitted = server default.
function reasoningEffort() {
  const effort = getCurrentParams().reasoning_effort;
  return effort === undefined ? {} : { reasoning_effort: effort };
}

export async function sendMessage(userText, params, onDelta) {
  pushBusy();
  try {
    const adventure = store.currentAdventure;
    if (!adventure) throw new Error('no adventure selected');

    const userMsg = { id: adventure.next_msg_id++, role: 'user', content: userText };
    adventure.messages.push(userMsg);
    touchCurrentAdventure();

    await streamAssistantReply(params, onDelta);

    await api.saveAdventure(store.currentSetting.id, store.currentPremise.id, store.currentAdventure);
  } finally {
    popBusy();
  }
}

// Regenerates ("swipes") the most recent assistant reply. Only valid if
// the last message in the adventure IS that assistant reply - i.e. the
// user hasn't sent anything since. Creates a new branch containing
// everything up to (not including) that reply, then generates fresh into
// it, switching the active adventure to the new branch.
export async function regenerateLastMessage(params, onDelta) {
  pushBusy();
  const prevAdventure = store.currentAdventure;
  try {
    const adventure = prevAdventure;
    if (!adventure) throw new Error('no adventure selected');
    const last = adventure.messages[adventure.messages.length - 1];
    if (!last || last.role !== 'assistant') {
      throw new Error('nothing to regenerate - the last message must be an assistant reply with nothing sent after it');
    }

    const kept = adventure.messages.slice(0, -1).map((m) => ({ ...m }));
    const branchFromId = kept.length ? kept[kept.length - 1].id : -1;
    const reuseBeat = (keepBeatEnabled() && last.beat) ? { ...last.beat } : null;

    const draft = branchDraft(adventure, kept, branchFromId, 'swipe', 'swipe');
    // If regenerating an existing swipe at the same branch point, sibling off
    // its real parent file instead of chaining swipe~swipe~swipe (and never
    // point parent_file at an unsaved ghost draft).
    if (
      adventure.is_branch &&
      adventure.branch_kind === 'swipe' &&
      adventure.branch_from_message_id === branchFromId &&
      adventure.parent_file
    ) {
      draft.parent_file = adventure.parent_file;
    }

    setCurrentAdventure(draft); // unsaved - generate into it first
    await streamAssistantReply(params, onDelta, { reuseBeat });
    const saved = await api.saveAdventure(store.currentSetting.id, store.currentPremise.id, store.currentAdventure, true);
    setCurrentAdventure(saved); // adopt the server-confirmed id/filename
  } catch (e) {
    const cur = store.currentAdventure;
    const lastMsg = cur?.messages?.[cur.messages.length - 1];
    const hasPartialContent = e.name === 'AbortError' && lastMsg?.role === 'assistant' && !!lastMsg.content;
    // If the user stopped mid-stream after partial content arrived, persist
    // the new branch so the UI isn't stranded on an unsaved draft id.
    // Otherwise restore the previous saved adventure.
    if (hasPartialContent) {
      try {
        const saved = await api.saveAdventure(store.currentSetting.id, store.currentPremise.id, cur, true);
        setCurrentAdventure(saved);
      } catch (saveErr) {
        console.error('failed to save partial regenerated branch:', saveErr);
        if (prevAdventure) setCurrentAdventure(prevAdventure);
        // Keep the AbortError flowing so the caller still reports a stop,
        // but carry the save failure so the UI can show it.
        const abortErr = new Error(e.message || 'generation stopped');
        abortErr.name = 'AbortError';
        abortErr.partialSaveError = saveErr;
        throw abortErr;
      }
    } else if (prevAdventure) {
      setCurrentAdventure(prevAdventure);
    }
    throw e;
  } finally {
    popBusy();
  }
}

// Removes one message. Creates a branch with that message gone and
// everything after it re-appended, switches to it. Nothing is actually
// deleted - the original branch is untouched on disk.
export async function deleteMessage(messageId) {
  pushBusy();
  try {
    const adventure = store.currentAdventure;
    if (!adventure) throw new Error('no adventure selected');
    const idx = adventure.messages.findIndex((m) => m.id === messageId);
    if (idx === -1) throw new Error('message not found');

    const before = adventure.messages.slice(0, idx).map((m) => ({ ...m }));
    const after = adventure.messages.slice(idx + 1).map((m) => ({ ...m }));
    const branchFromId = before.length ? before[before.length - 1].id : -1;

    const saved = await createBranch(adventure, [...before, ...after], branchFromId, 'edit', 'delete');
    setCurrentAdventure(saved);
    return saved;
  } finally {
    popBusy();
  }
}

// Rewrites one message's text. Creates a branch that mirrors its parent's
// full history with just this message replaced - everything after it stays,
// nothing is dropped. The original branch is untouched on disk.
export async function editMessage(messageId, newContent) {
  pushBusy();
  try {
    const adventure = store.currentAdventure;
    if (!adventure) throw new Error('no adventure selected');
    const idx = adventure.messages.findIndex((m) => m.id === messageId);
    if (idx === -1) throw new Error('message not found');

    const messages = adventure.messages.map((m, i) => {
      const copy = { ...m };
      if (i === idx) copy.content = newContent;
      return copy;
    });
    // The rewrite diverges from the parent at the message BEFORE the
    // edited one (the fork point of the content change) - or at the root
    // when editing the very first message.
    const branchFromId = idx > 0 ? messages[idx - 1].id : -1;

    const saved = await createBranch(adventure, messages, branchFromId, 'msg-edit', 'edit');
    setCurrentAdventure(saved);
    return saved;
  } finally {
    popBusy();
  }
}

// Forks a new branch at a message: keeps everything up to and including
// it, drops everything after. Lets the user continue the story
// differently from that point on without touching the current branch.
export async function branchAtMessage(messageId) {
  pushBusy();
  try {
    const adventure = store.currentAdventure;
    if (!adventure) throw new Error('no adventure selected');
    const idx = adventure.messages.findIndex((m) => m.id === messageId);
    if (idx === -1) throw new Error('message not found');

    const kept = adventure.messages.slice(0, idx + 1).map((m) => ({ ...m }));
    const branchFromId = kept[kept.length - 1].id;

    const saved = await createBranch(adventure, kept, branchFromId, 'branch', 'fork');
    setCurrentAdventure(saved);
    return saved;
  } finally {
    popBusy();
  }
}

// Removes an adventure/branch. cascade=false (default) reparents its direct
// children to ITS OWN parent and removes just this file - nothing is lost,
// since every branch already stores its full history rather than a delta.
// cascade=true removes this node and everything descended from it. Deleting
// a root that has branch children with cascade=false has nowhere to
// reparent to and is rejected by the backend with a clear error.
export async function deleteAdventure(id, cascade) {
  pushBusy();
  try {
    await api.deleteAdventure(store.currentSetting.id, store.currentPremise.id, id, cascade);
    const list = await api.listAdventures(store.currentSetting.id, store.currentPremise.id);
    setAdventures(list);
    if (store.currentAdventure?.id === id) {
      setCurrentAdventure(null); // what we were looking at is gone - fall back to nothing selected
    }
  } finally {
    popBusy();
  }
}

function branchDraft(adventure, messages, branchFromId, idPrefix, branchKind) {
  return {
    id: slug(idPrefix),
    premise_id: adventure.premise_id,
    name: adventure.name,
    description: adventure.description,
    variables: adventure.variables,
    // Opening-weather baseline bound at creation travels with every branch.
    visuals: adventure.visuals ? { ...adventure.visuals } : undefined,
    characters: adventure.characters,
    messages,
    next_msg_id: adventure.next_msg_id,
    is_branch: true,
    parent_file: adventure.id,
    branch_from_message_id: branchFromId,
    // What kind of divergence this is ("swipe", "fork", "edit",
    // "delete") - parent_file alone can't say, and the adventures surface
    // folds regenerations together while leaving real forks visible.
    branch_kind: branchKind,
  };
}

async function createBranch(adventure, messages, branchFromId, idPrefix, branchKind) {
  return api.saveAdventure(
    store.currentSetting.id, store.currentPremise.id,
    branchDraft(adventure, messages, branchFromId, idPrefix, branchKind),
    true, // this IS the first save of a new branch - composes the chained filename
  );
}

// Shared core: builds the prompt from the CURRENT store.currentAdventure,
// streams a reply, appends it, and runs the variable check. Used by both
// sendMessage (after appending a user message) and regenerateLastMessage
// (after switching store.currentAdventure to a fresh branch draft).
async function streamAssistantReply(params, onDelta, opts = {}) {
  const adventure = store.currentAdventure;

  const apiMessages = [{ role: 'system', content: buildSystemPrompt() }];
  adventure.messages.forEach((m) => apiMessages.push({ role: m.role, content: m.content }));

  const assistantMsg = { id: adventure.next_msg_id++, role: 'assistant', content: '' };
  adventure.messages.push(assistantMsg);
  touchCurrentAdventure();

  // Micro-ladder ("Vary beats"): enumerate 8 distinct continuations and pick
  // one outside the model (cached per turn prefix so swipes pop unused beats
  // with zero extra call), plus a client-side opening roll. When Keep beat is
  // enabled on a swipe, reuse the previous reply's beat verbatim.
  let replyMessages = apiMessages;
  if (varyBeatsEnabled()) {
    let beat = opts.reuseBeat || null;
    if (!beat) {
      const hasOtherCharacter =
        getAttachedCharacters().length > 0 ||
        apiMessages.some((m) => m.role !== 'system' && /["“”]/.test(m.content || ''));
      emit('beat:rolling', true);
      try {
        beat = await pickNextBeat(apiMessages, {
          settingId: store.currentSetting?.id,
          premiseId: store.currentPremise?.id,
          hasOtherCharacter,
        });
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        console.error('beat enumeration failed, continuing without beat:', e);
      } finally {
        emit('beat:rolling', false);
      }
    }
    if (beat) {
      assistantMsg.beat = {
        opening: beat.opening,
        move: beat.move,
        index: beat.index,
        total: beat.total,
      };
      const sysMsg = beatSystemMessage(beat);
      if (sysMsg) replyMessages = [...apiMessages, sysMsg];
    }
  }

  let modelSeen = '';
  let full = '';
  const activeToolDefs = toolsEnabled() ? getActiveToolDefinitions() : [];
  if (activeToolDefs.length > 0) {
    const toolDefs = activeToolDefs;
    const maxRounds = Math.min(8, Math.max(1, Number(getToolsConfig().max_rounds) || 3));
    const loopMessages = [...replyMessages];
    const recordedTools = [];

    for (let round = 0; round <= maxRounds; round++) {
      const allowTools = round < maxRounds;
      const body = Object.assign({}, params, {
        messages: loopMessages,
        ...(allowTools ? { tools: toolDefs, tool_choice: 'auto' } : {}),
      });
      const res = await api.streamChatWithTools(
        body,
        (piece, soFar) => {
          assistantMsg.content = soFar;
          touchCurrentAdventure();
          if (onDelta) onDelta(piece, soFar);
        },
        (model) => { if (!modelSeen) modelSeen = model; },
      );
      if (res.model && !modelSeen) modelSeen = res.model;

      if (!res.toolCalls.length || !allowTools) {
        full = res.content;
        assistantMsg.content = full;
        break;
      }

      loopMessages.push({
        role: 'assistant',
        content: res.content || null,
        tool_calls: res.toolCalls,
      });

      for (const tc of res.toolCalls) {
        emit('turn:status', `Running tool: ${tc.function.name}...`);
        const exec = await executeToolCall(tc, { adventure, assistantMsg });
        recordedTools.push({
          name: exec.name,
          arguments: exec.arguments,
          ok: exec.ok,
          result: exec.result,
        });
        loopMessages.push({
          role: 'tool',
          tool_call_id: tc.id || `call_${recordedTools.length}`,
          name: tc.function.name,
          content: JSON.stringify(exec.result),
        });
        assistantMsg.tool_calls = [...recordedTools];
        touchCurrentAdventure();
      }
      emit('turn:status', '');
      assistantMsg.content = '';
    }
    if (recordedTools.length) assistantMsg.tool_calls = recordedTools;
  } else if (hasActiveEnforcement()) {
    const res = await streamWithRepair(replyMessages, { ...params, stream: true }, {
      onMeta: (model) => { modelSeen = model; },
      onUpdate: (whole, highlights, pendingHit) => {
        assistantMsg.content = whole;
        assistantMsg.slop = (highlights.length || pendingHit)
          ? { repaired: highlights.length, highlights: [...highlights], _pendingHit: pendingHit || null }
          : undefined;
        touchCurrentAdventure();
        if (onDelta) onDelta('', whole);
      },
    });
    full = res.text;
    assistantMsg.content = full;
    assistantMsg.slop = res.repaired > 0
      ? { repaired: res.repaired, highlights: res.highlights }
      : undefined;
  } else {
    const body = Object.assign({}, params, { messages: replyMessages, stream: true });
    full = await api.streamChat(body, (piece, soFar) => {
      assistantMsg.content = soFar;
      touchCurrentAdventure();
      if (onDelta) onDelta(piece, soFar);
    }, null, (model) => { modelSeen = model; });
    assistantMsg.content = full;
  }
  if (!modelSeen) {
    try { modelSeen = (await api.getModelInfo()).model || ''; } catch (e) { /* attribution is best-effort */ }
  }
  if (modelSeen) assistantMsg.model = modelSeen;

  const variables = getCurrentVariables().filter((v) => v.enabled);
  if (variables.length > 0) {
    const lastUser = [...adventure.messages].reverse().find((m) => m.role === 'user');
    try {
      const updates = await runVariableCheck(variables, lastUser?.content || '', full);
      assistantMsg.variables = applyVariableUpdates(variables, updates);
    } catch (e) {
      console.error('variable check failed, keeping previous values:', e);
      assistantMsg.variables = variables;
    }
  }
  touchCurrentAdventure();

  // Split post-turn visual checks (background / weather / action / character).
  // Runs after the reply and variable check so image gen never contends with
  // llama.cpp for VRAM on single-GPU setups. Errors/aborts here must not
  // prevent the already-completed assistant turn from saving.
  try {
    const updatedVisuals = await runPostTurnVisuals(adventure, assistantMsg, (s) => emit('turn:status', s));
    if (updatedVisuals) touchCurrentAdventure();
  } catch (e) {
    if (e.name !== 'AbortError') console.error('post-turn visuals failed:', e);
  } finally {
    emit('turn:status', '');
  }
}

// The variable check is a second, smaller request fired after every reply
// (see streamAssistantReply). The prompt/context viewer in the play stage
// shows it too, so the message assembly lives here as an exported pure
// function rather than inline in the caller.
export function buildVariableCheckPrompt(variables, userText, assistantText) {
  const list = variables.map((v) => `- ${v.name} (current: ${JSON.stringify(v.value)})`).join('\n');
  return [{
    role: 'user',
    content:
      `Based on this exchange, update the variables below.\n` +
      `For NUMBER variables, respond with the amount to ADD (can be negative, 0 if unchanged).\n` +
      `For TEXT and BOOLEAN variables, respond with the full new value (repeat current if unchanged).\n\n` +
      `Variables:\n${list}\n\nUser: ${userText}\nAssistant: ${assistantText}`,
  }];
}

async function runVariableCheck(variables, userText, assistantText) {
  const schema = buildVariableCheckSchema(variables);
  const messages = buildVariableCheckPrompt(variables, userText, assistantText);
  const body = {
    messages,
    response_format: { type: 'json_schema', json_schema: { name: 'variable_update', schema, strict: true } },
    ...STRUCTURED_XTC,
    ...reasoningEffort(),
  };
  const text = await api.completion(body);
  return JSON.parse(text); // caller's try/catch handles malformed output
}
