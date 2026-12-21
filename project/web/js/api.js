// Thin wrapper around every backend endpoint. Pure functions: no state, no DOM.
// Anything that talks to the network lives here, and only here.

const JSON_HEADERS = { 'Content-Type': 'application/json' };

// ---- generation abort ----

// Every completion/streamChat call registers an AbortController here.
// abortGeneration() aborts them all - the frontend's "stop/cancel"
// affordances call it. Aborting the fetch closes the connection to the
// Go proxy, whose outgoing request runs under the client's context
// (main.go), so the disconnect propagates to llama.cpp, which cancels
// the generating slot.
const activeControllers = new Set();

export function abortGeneration() {
  for (const c of [...activeControllers]) c.abort();
}

function makeTrackedController(externalSignal) {
  const c = new AbortController();
  activeControllers.add(c);
  c.signal.addEventListener('abort', () => activeControllers.delete(c));
  // externalSignal lets a caller abort THIS call without touching the
  // others (e.g. skip-refinement must cut in-flight refinement calls but
  // leave concurrently running draft generations alone - the global
  // abortGeneration() is for full cancels). Aborting the external signal
  // aborts the tracked controller, so a later abortGeneration() still
  // reaches this call through the set.
  if (externalSignal) {
    if (externalSignal.aborted) c.abort();
    else externalSignal.addEventListener('abort', () => c.abort(), { once: true });
  }
  return c;
}

// ---- ----

async function getJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> ${res.status}: ${await res.text()}`);
  return res.json();
}

async function postJSON(url, body, signal) {
  const res = await fetch(url, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body), signal });
  if (!res.ok) throw new Error(`${url} -> ${res.status}: ${await res.text()}`);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

export const api = {
  listCharacters: () => getJSON('/api/characters'),
  saveCharacter: (char) => postJSON('/api/characters/save', char),
  deleteCharacter: (id) => postJSON('/api/characters/delete', { id }),

  listSettings: () => getJSON('/api/settings'),
  saveSetting: (setting) => postJSON('/api/settings/save', setting),
  deleteSetting: (id) => postJSON('/api/settings/delete', { id }),

  listPremises: (settingId) =>
    getJSON(`/api/premises?setting=${encodeURIComponent(settingId)}`),
  savePremise: (premise) => postJSON('/api/premises/save', premise),
  deletePremise: (settingId, id) => postJSON('/api/premises/delete', { setting_id: settingId, id }),

  listAdventures: (settingId, premiseId) =>
    getJSON(`/api/adventures?setting=${encodeURIComponent(settingId)}&premise=${encodeURIComponent(premiseId)}`),
  saveAdventure: (settingId, premiseId, adventure, createNewBranch = false) =>
    postJSON('/api/adventures/save', {
      setting_id: settingId, premise_id: premiseId, adventure,
      create_new_branch: createNewBranch, // only true on the first save of a brand-new branch - see backend for why
    }),
  loadAdventure: (settingId, premiseId, id) =>
    getJSON(`/api/adventures/load?setting=${encodeURIComponent(settingId)}&premise=${encodeURIComponent(premiseId)}&id=${encodeURIComponent(id)}`),
  deleteAdventure: (settingId, premiseId, id, cascade) =>
    postJSON('/api/adventures/delete', { setting_id: settingId, premise_id: premiseId, id, cascade }),

  listPresets: () => getJSON('/api/presets'),
  savePreset: (preset) => postJSON('/api/presets/save', preset),

  // Custom decision-ladder definitions (data/ladders/).
  listLadders: () => getJSON('/api/ladders'),
  saveLadder: (ladder) => postJSON('/api/ladders/save', ladder),
  deleteLadder: (id) => postJSON('/api/ladders/delete', { id }),

  getCreativeLibrary: () => getJSON('/api/creative-library'),
  saveCreativeLibrary: (lib) => postJSON('/api/creative-library/save', lib),

  getSlopProfiles: () => getJSON('/api/slop-profiles'),
  saveSlopProfiles: (data) => postJSON('/api/slop-profiles/save', data),

  // Which model llama.cpp currently has loaded (fallback attribution when
  // a streamed reply carried no model id).
  getModelInfo: () => getJSON('/api/model-info'),

  // Play-transcript profiling: distinct assistant-model names across all
  // stored adventures, and the assistant messages for chosen models
  // grouped by adventure (branch files excluded server-side - they
  // duplicate their parent's history).
  getPlayModels: () => getJSON('/api/play-models'),
  getPlayTranscripts: (models) =>
    getJSON('/api/play-transcripts?models=' + encodeURIComponent(models.join(','))),

  getUiPrefs: () => getJSON('/api/ui-prefs'),
  saveUiPrefs: (prefs) => postJSON('/api/ui-prefs/save', prefs),

  // Backend server config: llama.cpp host/port (applied immediately) and
  // Lampbook's own bind port (read at startup).
  getConfig: () => getJSON('/api/config'),
  saveConfig: (cfg) => postJSON('/api/config/save', cfg),
  testLlamaServer: (cfg) => postJSON('/api/config/test', cfg),

  // Upload an image file; resolves to { url } served from /api/uploads/.
  async uploadImage(file) {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch('/api/upload-image', { method: 'POST', body: fd });
    if (!res.ok) throw new Error(`upload-image -> ${res.status}: ${await res.text()}`);
    return res.json();
  },

  // Parse a SillyTavern character card (.json, .png/.apng, .charx).
  async importCard(file) {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch('/api/import-card', { method: 'POST', body: fd });
    if (!res.ok) throw new Error((await res.text()).trim() || `import-card -> ${res.status}`);
    return res.json();
  },

  // Uploaded-image gallery: names (not URLs) so clients compose
  // /api/uploads/<name> themselves.
  listUploads: () => getJSON('/api/uploads'),
  deleteUpload: (name) => postJSON('/api/uploads/delete', { name }),

  // Image generation (OpenAI-compatible / A1111 / ComfyUI) + generated
  // image cleanup. Tracked by activeControllers so stop/cancel aborts it.
  async generateImage(req, externalSignal) {
    const c = makeTrackedController(externalSignal);
    try {
      return await postJSON('/api/image/generate', req, c.signal);
    } finally {
      activeControllers.delete(c);
    }
  },
  testImageBackend: (req) => postJSON('/api/image/test', req),
  deleteGeneratedImage: (name) => postJSON('/api/generated/delete', { name }),
  async callToolHTTP(req, externalSignal) {
    const c = makeTrackedController(externalSignal);
    try {
      return await postJSON('/api/tools/http', req, c.signal);
    } finally {
      activeControllers.delete(c);
    }
  },

  // Non-streaming completion. Used for variable checks and AI generation,
  // where we want the full response at once, not token-by-token.
  async completion(body, externalSignal) {
    const c = makeTrackedController(externalSignal);
    try {
      const data = await postJSON('/api/chat', body, c.signal);
      return data?.choices?.[0]?.message?.content ?? '';
    } finally {
      activeControllers.delete(c);
    }
  },

  // Streaming completion. onDelta(piece, fullTextSoFar, stats) fires per
  // content chunk; onReasoning(piece, reasoningSoFar, stats) fires per
  // thinking chunk. Reasoning matters because llama-server (default
  // --reasoning-format auto) routes a thinking model's thoughts to
  // delta.reasoning_content, leaving delta.content empty until thinking
  // ends - without the second callback, minutes of token generation are
  // invisible to the caller. Either callback may be omitted. onMeta(model),
  // also optional, fires once when a chunk carries the model id (llama.cpp's
  // OpenAI-format chunks do) - this is how assistant messages get their
  // per-message model attribution for play profiling. Returns the full
  // assembled content text.
  //
  // stats = { tokens, contentTokens, reasoningTokens }. tokens is the real
  // generated-token count reported by llama-server (timings.predicted_n,
  // requested with timings_per_token below) - it already includes thinking
  // tokens and any formatting tokens the server did not stream as text.
  // Servers too old to send per-token timings fall back to counting one
  // token per streamed content/reasoning chunk, which is what llama.cpp's
  // streaming format documents: each chunk carries the next token.
  async streamChat(body, onDelta, onReasoning, onMeta, externalSignal, shouldStop) {
    const c = makeTrackedController(externalSignal);
    try {
      const res = await fetch('/api/chat/stream', {
        method: 'POST', headers: JSON_HEADERS,
        // stream: true belongs HERE, not with each caller: this function is
        // the streaming transport. A caller that forgets the flag gets a
        // single non-SSE JSON response back, the SSE parser below finds no
        // "data:" lines, and the call silently resolves to '' - which is
        // exactly what happened when the generation calls moved onto this
        // path without it.
        // timings_per_token makes llama-server attach cumulative
        // timings.predicted_n to every streamed chunk. That number is the
        // exact token count so far (thinking + content), unlike counting
        // chunks, which misses tokens the server suppresses from the text.
        body: JSON.stringify({ ...body, stream: true, timings_per_token: true }), signal: c.signal,
      });
      if (!res.ok || !res.body) throw new Error(`chat/stream -> ${res.status}: ${await res.text()}`);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let full = '';
      let reasoning = '';
      let modelSeen = false;
      let tokens = 0;
      let contentTokens = 0;
      let reasoningTokens = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (payload === '[DONE]') continue;
          try {
            const obj = JSON.parse(payload);
            const delta = obj.choices?.[0]?.delta;
            const piece = delta?.content;
            const thought = delta?.reasoning_content;
            const predicted = obj.timings?.predicted_n;
            if (Number.isFinite(predicted)) {
              tokens = predicted;
            } else if (typeof piece === 'string' || typeof thought === 'string') {
              tokens += 1;
            }
            if (typeof piece === 'string' && piece) contentTokens += 1;
            if (typeof thought === 'string' && thought) reasoningTokens += 1;
            const stats = { tokens, contentTokens, reasoningTokens };
            if (piece) { full += piece; onDelta?.(piece, full, stats); }
            if (thought) { reasoning += thought; onReasoning?.(thought, reasoning, stats); }
            if (!modelSeen && obj.model) { modelSeen = true; onMeta?.(obj.model); }
            if (shouldStop && piece && shouldStop(full)) {
              await reader.cancel().catch(() => {});
              return full;
            }
          } catch (e) { /* ignore partial/malformed SSE lines */ }
        }
      }
      return full;
    } finally {
      activeControllers.delete(c);
    }
  },

  // Streaming completion that also accumulates OpenAI-format delta.tool_calls.
  // Returns { content, toolCalls, finishReason, model }. Used when opt-in
  // native LLM tool calling is enabled during play.
  async streamChatWithTools(body, onDelta, onMeta, externalSignal) {
    const c = makeTrackedController(externalSignal);
    try {
      const res = await fetch('/api/chat/stream', {
        method: 'POST', headers: JSON_HEADERS,
        body: JSON.stringify({ ...body, stream: true, timings_per_token: true }),
        signal: c.signal,
      });
      if (!res.ok || !res.body) throw new Error(`chat/stream -> ${res.status}: ${await res.text()}`);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let full = '';
      let modelSeen = '';
      let finishReason = '';
      const toolMap = new Map(); // index -> { id, type, function: { name, arguments } }

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (payload === '[DONE]') continue;
          try {
            const obj = JSON.parse(payload);
            const choice = obj.choices?.[0];
            const delta = choice?.delta;
            if (choice?.finish_reason) finishReason = choice.finish_reason;
            if (!modelSeen && obj.model) { modelSeen = obj.model; onMeta?.(obj.model); }
            if (delta?.content) {
              full += delta.content;
              onDelta?.(delta.content, full);
            }
            if (Array.isArray(delta?.tool_calls)) {
              for (const tc of delta.tool_calls) {
                const idx = tc.index ?? 0;
                let entry = toolMap.get(idx);
                if (!entry) {
                  entry = { id: '', type: 'function', function: { name: '', arguments: '' } };
                  toolMap.set(idx, entry);
                }
                if (tc.id) entry.id = tc.id;
                if (tc.type) entry.type = tc.type;
                if (tc.function?.name) entry.function.name += tc.function.name;
                if (tc.function?.arguments) entry.function.arguments += tc.function.arguments;
              }
            }
          } catch (e) { /* ignore partial/malformed SSE lines */ }
        }
      }
      const toolCalls = [...toolMap.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, v]) => v)
        .filter((v) => v.function.name);
      return { content: full, toolCalls, finishReason, model: modelSeen };
    } finally {
      activeControllers.delete(c);
    }
  },
};
