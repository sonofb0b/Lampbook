// AI-assisted generation of settings/premises/adventures/characters.
//
// Entity generation happens through the decision ladder (ladder.js +
// ladder-engine.js); what remains here is the post-generation and
// side-channel work:
//
// refineDraft()/runRefinementPipeline() are the post-generation pass:
// each enabled refinement step (from creative-library.js) rewrites the
// draft in sequence, run BEFORE the result is shown to the user.
//
// generateVariables() is deliberately separate from entity generation -
// variables generated alongside a setting/premise's name+description
// produced generic, obligatory content ("historical epoch") regardless of
// whether it'd ever matter in play. refineVariables() is the shared
// second pass deciding descriptor buckets and default enabled state.
//
// Every call is schema-constrained via response_format, with a plain
// JSON.parse fallback + console logging if the model doesn't cooperate -
// callers get null/unchanged/empty data back rather than a thrown
// exception, so the UI can fall back to manual entry.

import { api } from './api.js';
import { coerceValue } from './variables.js';
import { getEnabledRefinementSteps } from './creative-library.js';
import { NARRATIVE_XTC, REWRITE_XTC, STRUCTURED_XTC } from './samplers.js';
import { getCurrentParams } from './ui/params-panel.js';
import { pushBusy, popBusy } from './store.js';

// Thinking level is chosen in the Parameters modal; getCurrentParams() reads
// that panel's module state (works whether or not the modal is open - see
// params-panel.js). Spreads to {} when unset so the field is omitted and
// llama.cpp uses its own default. Applied to every completion this module
// makes so creation/refinement/onboarding generation all honor the knob.
function reasoningEffort() {
  const effort = getCurrentParams().reasoning_effort;
  return effort === undefined ? {} : { reasoning_effort: effort };
}

// Each level of the hierarchy is prone to bleeding into the others if not
// told otherwise - e.g. a "setting" generation including a starting
// location and goal, which actually belongs to a premise. Keep these
// explicit rather than relying on prompt phrasing alone. Exported: the
// slop-profile detector profiles drafts under the SAME shaping conditions
// as real generations (see slop-profiles.js).
export const KIND_SPECS = {
  setting: {
    focus: 'the overarching world only: its lore, tone, ground rules, geography, history, and atmosphere',
    exclude: 'Do NOT include a specific starting location, player goal, plot, or named protagonist - those belong to a premise, not a setting.',
  },
  premise: {
    focus: "a specific story arc within the setting: the player's starting situation and their goal or hook",
    exclude: 'Do NOT write out actual dialogue or describe the first scene in detail - that belongs to an adventure.',
  },
  adventure: {
    focus: 'the immediate scene only: where things are right now, who is present, and what is happening at this exact moment',
    exclude: 'Do NOT restate the full backstory or overall goal - assume the setting and premise are already known and in context.',
  },
  character: {
    focus: 'a single character: their identity, personality, appearance, and relevant background',
    exclude: 'Do NOT describe the setting or plot - focus only on the character themselves.',
  },
};

function responseFormat(schema, name) {
  return { type: 'json_schema', json_schema: { name, schema, strict: true } };
}

function safeParse(text, fallback) {
  try {
    return JSON.parse(text);
  } catch (e) {
    console.error('generation output failed to parse, raw text:', text);
    return fallback;
  }
}

// value is deliberately typed as a plain string, not an open `{}` schema.
// An untyped/empty schema property is ambiguous under strict JSON-schema
// decoding, and models (or the grammar layer) tend to resolve that
// ambiguity by emitting an object rather than a scalar - hence the
// "[object Object]" values. Always asking for a string and coercing
// client-side (same coerceValue used for manual entry) sidesteps that.
const ENTITY_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    description: { type: 'string' },
  },
  required: ['name', 'description'],
};

// Two-phase refinement.
//
// A step may have a `find` pass and an `apply` pass (or just `apply`).
// The find pass is analysis, not rewriting: it returns a list of quoted
// findings, schema-constrained, run with the deterministic sampler.
// The apply pass receives those findings verbatim and is ordered to fix
// ONLY them, word for word everywhere else. Two consequences:
//   1. Empty findings skip the apply call entirely - a clean draft is
//      never churned by a blind rewrite (each rewrite pass risks drift,
//      like a telephone game across the pipeline).
//   2. A failed find parse (model ignored the schema) also skips rather
//      than risk an unrestricted rewrite with unknown targets.

const FINDINGS_SCHEMA = {
  type: 'object',
  properties: {
    findings: { type: 'array', items: { type: 'string' } },
  },
  required: ['findings'],
};

async function runFindPass(step, draft, contextText, opts = {}) {
  const body = {
    messages: [{
      role: 'user',
      content:
        `${step.find}\n\n` +
        (contextText ? `Context:\n${contextText}\n\n` : '') +
        `Text to analyze:\n${draft.description}`,
    }],
    response_format: responseFormat(FINDINGS_SCHEMA, 'findings'),
    ...STRUCTURED_XTC, // analysis pass - determinism over variety
    ...reasoningEffort(),
  };
  // opts.signal - optional AbortSignal that aborts ONLY this refinement
  // call, leaving other in-flight calls untouched (the global
  // abortGeneration() is reserved for full cancels).
  let text;
  try {
    opts.onCallStart?.();
    text = (opts.onDelta || opts.onReasoning)
      ? await api.streamChat(body, opts.onDelta, opts.onReasoning, undefined, opts.signal)
      : await api.completion(body, opts.signal);
  } catch (e) {
    if (e.name === 'AbortError') return null; // aborted mid-scan - caller decides what "no findings" means
    throw e;
  }
  const parsed = safeParse(text, null);
  if (!parsed || !Array.isArray(parsed.findings)) return null;
  return parsed.findings.filter((f) => typeof f === 'string' && f.trim());
}

// One refinement pass (or two, for steps with a find instruction): rewrites
// a draft's name+description per a single step. Falls back to the unchanged
// draft if the model's output doesn't parse, rather than losing the draft.
// onProgress(phase) is optional and reports sub-phase transitions within the
// step: 'scan' (find pass), 'apply' (rewrite pass), 'skipped' (no findings
// found / find pass unanalyzable, so the rewrite is not run at all),
// 'stopped' (the call was aborted mid-flight - draft kept as-is).
// opts.onDelta / opts.onCallStart enable live streaming preview. An
// aborted call resolves instead of throwing: a
// "skip refinement" control can cut in mid-rewrite without losing the
// draft - it just keeps the version from the last completed pass. A full
// cancel uses the same path; callers stop their loops via shouldStop.
export async function refineDraft(draft, step, contextText, onProgress, opts = {}) {
  let findings = null;
  if (step.find) {
    onProgress?.('scan');
    findings = await runFindPass(step, draft, contextText, opts);
    if (findings === null || findings.length === 0) {
      onProgress?.('skipped'); // unanalyzable, aborted, or already clean
      return draft;
    }
  }

  onProgress?.('apply');
  const quoted = findings
    ? `\n\nFindings, quoted exactly from the text:\n${findings.map((f) => `- ${f}`).join('\n')}`
    : '';
  const body = {
    messages: [{
      role: 'user',
      content:
        `${step.apply}${quoted}\n\n` +
        (contextText ? `Context:\n${contextText}\n\n` : '') +
        `Current name: ${draft.name}\nCurrent description:\n${draft.description}\n\n` +
        `Keep the name unchanged unless the instruction explicitly targets it. Respond with JSON: name and description.`,
    }],
    response_format: responseFormat(ENTITY_SCHEMA, 'refine_draft'),
    ...REWRITE_XTC, // rewrite pass - mild variety only; NARRATIVE_XTC's heavy sampling produced drift/gibberish here
    ...reasoningEffort(),
    temperature: 0.7,
  };
  let text;
  try {
    opts.onCallStart?.();
    text = (opts.onDelta || opts.onReasoning)
      ? await api.streamChat(body, opts.onDelta, opts.onReasoning, undefined, opts.signal)
      : await api.completion(body, opts.signal);
  } catch (e) {
    if (e.name === 'AbortError') { onProgress?.('stopped'); return draft; }
    throw e;
  }
  const parsed = safeParse(text, null);
  if (!parsed) return draft;
  return { name: parsed.name || draft.name, description: parsed.description || draft.description, variables: draft.variables };
}

// Runs every currently-enabled refinement step (creative-library.js) on a
// draft in sequence, each step's output feeding the next. Locked as one
// batch rather than per-step, so the UI doesn't flicker enabled/disabled
// between steps.
// onProgress(info) is optional and fires at each step boundary and sub-phase
// transition, with { label, index, total, phase } where phase is 'start',
// 'scan', 'apply', 'skipped', or 'stopped' (see refineDraft).
// opts (all optional):
//   onDelta / onCallStart - live streaming preview
//   shouldStop()          - polled before each step; true stops the pipeline
//                           after the in-flight call ("skip refinement")
// Returns { draft, versions, stopped } where versions is the full history
// [{ label, name, description, skipped }] - versions[0] is the original,
// each further entry the state after that step (skipped ones duplicate the
// previous version). In-memory only; nothing here is persisted. Callers
// that don't need history can ignore it.
export async function runRefinementPipeline(draft, contextText, onProgress, opts = {}) {
  const steps = getEnabledRefinementSteps();
  const versions = [{ label: 'original draft', name: draft.name, description: draft.description, skipped: false }];
  if (!steps.length) return { draft, versions, stopped: false };
  pushBusy();
  try {
    let current = draft;
    let stopped = false;
    for (let i = 0; i < steps.length; i++) {
      if (opts.shouldStop?.()) { stopped = true; break; }
      const step = steps[i];
      const base = { label: step.label || `step ${i + 1}`, index: i + 1, total: steps.length };
      let skipped = false;
      onProgress?.({ ...base, phase: 'start' });
      current = await refineDraft(current, step, contextText, (phase) => {
        if (phase === 'skipped') skipped = true;
        onProgress?.({ ...base, phase });
      }, opts);
      versions.push({ label: base.label, name: current.name, description: current.description, skipped });
    }
    return { draft: current, versions, stopped };
  } finally {
    popBusy();
  }
}

const REFINE_SCHEMA = {
  type: 'object',
  properties: {
    variables: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          enabled: { type: 'boolean' },
          has_descriptor: { type: 'boolean' },
          descriptors: {
            type: 'array',
            items: {
              type: 'object',
              properties: { label: { type: 'string' }, min: { type: 'number' }, max: { type: 'number' } },
              required: ['label'],
            },
          },
        },
        required: ['name', 'enabled', 'has_descriptor'],
      },
    },
  },
  required: ['variables'],
};

export async function refineVariables(variables, contextText) {
  if (!variables.length) return variables;
  const list = variables.map((v) => `- ${v.name}: ${JSON.stringify(v.value)}`).join('\n');
  const messages = [{
    role: 'user',
    content:
      `Given this context:\n${contextText}\n\nAnd these variables:\n${list}\n\n` +
      `For each variable, decide: should it be enabled right now (disable ones unlikely to matter yet), ` +
      `and should numeric ones use text descriptors instead of raw numbers (e.g. a 0-100 "trust" variable ` +
      `might use buckets like hostile/wary/friendly/devoted). Do NOT add descriptors to variables like ` +
      `money or exact counts where the raw number matters.`,
  }];
  const text = await api.completion({
    messages,
    response_format: responseFormat(REFINE_SCHEMA, 'refine'),
    ...STRUCTURED_XTC, // classification task - determinism over variety
    ...reasoningEffort(),
  });
  const parsed = safeParse(text, null);
  if (!parsed) return variables; // fallback: leave as generated, user adjusts manually

  const byName = new Map(parsed.variables.map((v) => [v.name, v]));
  return variables.map((v) => {
    const r = byName.get(v.name);
    return r ? { ...v, enabled: r.enabled, has_descriptor: r.has_descriptor, descriptors: r.descriptors || [] } : v;
  });
}

const VARIABLES_SCHEMA = {
  type: 'object',
  properties: {
    variables: {
      type: 'array',
      items: {
        type: 'object',
        properties: { name: { type: 'string' }, value: { type: 'string' } },
        required: ['name', 'value'],
      },
    },
  },
  required: ['variables'],
};

// opts.onDelta / opts.onCallStart - live streaming preview. Only the
// generation call streams; the follow-up classification pass
// (refineVariables) stays buffered.
export async function generateVariables(contextText, opts = {}) {
  pushBusy();
  try {
    const messages = [{
      role: 'user',
      content:
        `Given this context, generate a list of variables likely to actually come up and matter during ` +
        `play - not exhaustive world-building trivia, only things that could plausibly change or be tracked ` +
        `as the story unfolds (e.g. relationships, resources, location, reputation, health - only where ` +
        `relevant to THIS context specifically).\n\nContext:\n${contextText}` +
        `\n\nRespond with JSON: a list of variables, each with a name and a starting value written as a ` +
        `string even if it's a number or boolean (e.g. "42" or "true"). A starting value must be a ` +
        `concrete number, true/false, or a short factual state - never a scale position or range label. ` +
        `If a variable is naturally a scale, its starting value is a number on that scale.`,
    }];
    const body = { messages, response_format: responseFormat(VARIABLES_SCHEMA, 'variables'), ...NARRATIVE_XTC, ...reasoningEffort() };
    opts.onCallStart?.();
    const text = (opts.onDelta || opts.onReasoning)
      ? await api.streamChat(body, opts.onDelta, opts.onReasoning)
      : await api.completion(body);
    const parsed = safeParse(text, null);
    if (!parsed) return [];
    const raw = (parsed.variables || []).map((v) => ({
      name: v.name, value: coerceValue(String(v.value ?? '')), enabled: true, has_descriptor: false, descriptors: [],
    }));
    return refineVariables(raw, contextText);
  } finally {
    popBusy();
  }
}
