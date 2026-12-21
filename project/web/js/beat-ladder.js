// Play-time micro-ladder ("Vary beats"): applies the app's ladder principle
// (model enumerates options -> client RNG picks outside the model -> model
// writes ONLY that option) to play turns and swipes.
//
// Two independent client-side rolls per turn:
//   1. Plot/reaction beat: enumerated as 8 plain sentences by a bare-bones
//      prompt, cached per turn prefix so swipes pop unused beats with zero
//      extra call until the list runs out.
//   2. Opening type: rolled strictly client-side from { dialogue, action,
//      detail } (dialogue included only when another character is present),
//      so the model never invents titles or headings that leak into prose.

import { api } from './api.js';
import { getPrefs, savePrefs, matureModeEnabled } from './prefs.js';
import { STRUCTURED_XTC } from './samplers.js';
import { getCurrentParams } from './ui/params-panel.js';

const BEAT_COUNT = 8;
const WEIGHTED_POOL_COUNT = 5;
const MAX_CACHE_ENTRIES = 24;

export const BEAT_MODES = ['standard', 'slow_burn', 'escalate'];
const NORMAL_WEIGHT_BY_MODE = {
  slow_burn: 0.7,
  escalate: 0.3,
};

// key -> { beats: string[], used: Set<number>, tried: string[], lastOpening: string }
const beatCache = new Map();

// Session toggle: when checked, Regenerate keeps the current reply's beat
// so the user can reroll prose without changing what happens.
let keepBeat = false;

function reasoningEffort() {
  const effort = getCurrentParams().reasoning_effort;
  return effort === undefined ? {} : { reasoning_effort: effort };
}

export function varyBeatsEnabled() {
  return getPrefs().vary_beats !== false;
}

export function setVaryBeatsEnabled(enabled) {
  return savePrefs({ vary_beats: !!enabled });
}

export function keepBeatEnabled() {
  return keepBeat;
}

export function setKeepBeatEnabled(enabled) {
  keepBeat = !!enabled;
}

export function getBeatMode() {
  if (!matureModeEnabled()) return 'standard';
  const m = getPrefs().beat_mode;
  return BEAT_MODES.includes(m) ? m : 'standard';
}

export function setBeatMode(mode) {
  const next = BEAT_MODES.includes(mode) ? mode : 'standard';
  return savePrefs({ beat_mode: next });
}

// Deterministic FNV-1a fingerprint of the scene + messages up to this turn.
export function turnCacheKey(settingId, premiseId, prefixMessages) {
  let h = 2166136261;
  const feed = (s) => {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
  };
  feed(String(settingId || ''));
  feed('|');
  feed(String(premiseId || ''));
  for (const m of prefixMessages || []) {
    if (m.role === 'system') continue;
    feed('|');
    feed(m.role || '');
    feed(':');
    feed(String(m.content || ''));
  }
  return (h >>> 0).toString(36);
}

// Client-side opening roll: never lets the model invent a title or header.
const OPENING_INSTRUCTIONS = {
  dialogue: 'Start the very first sentence directly with spoken dialogue from a character in the scene.',
  action: 'Start the very first sentence directly with a physical action.',
  detail: 'Start the very first sentence with a concrete detail in the immediate surroundings.',
};

export function rollOpening(hasOtherCharacter = true, lastOpening = '') {
  const choices = hasOtherCharacter ? ['dialogue', 'action', 'detail'] : ['action', 'detail'];
  const fresh = choices.filter((c) => c !== lastOpening);
  const pool = fresh.length ? fresh : choices;
  return pool[Math.floor(Math.random() * pool.length)];
}

const BEATS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    beats: {
      type: 'array',
      minItems: 4,
      maxItems: 10,
      items: { type: 'string' },
    },
  },
  required: ['beats'],
};

const WEIGHTED_BEATS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    normal: {
      type: 'array',
      minItems: 3,
      maxItems: 6,
      items: { type: 'string' },
    },
    escalate: {
      type: 'array',
      minItems: 3,
      maxItems: 6,
      items: { type: 'string' },
    },
  },
  required: ['normal', 'escalate'],
};

function safeParseWeightedBeats(raw) {
  if (!raw) return { normal: [], escalate: [] };
  let obj = null;
  try { obj = JSON.parse(raw); } catch {}
  if (!obj) {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try { obj = JSON.parse(raw.slice(start, end + 1)); } catch {}
    }
  }
  if (!obj) return { normal: [], escalate: [] };
  const clean = (arr) => (Array.isArray(arr) ? arr.map((b) => String(b || '').trim()).filter(Boolean) : []);
  return { normal: clean(obj.normal), escalate: clean(obj.escalate) };
}

function safeParseBeats(raw) {
  if (!raw) return [];
  let obj = null;
  try { obj = JSON.parse(raw); } catch {}
  if (!obj) {
    const m = raw.match(/\{[\s\S]*\}/);
    if (m) { try { obj = JSON.parse(m[0]); } catch {} }
  }
  if (!obj || !Array.isArray(obj.beats)) return [];
  return obj.beats.map((b) => String(b || '').trim()).filter(Boolean);
}

function trimForEnumeration(prefixMessages) {
  if (!prefixMessages || prefixMessages.length <= 11) return prefixMessages || [];
  const sys = prefixMessages[0]?.role === 'system' ? [prefixMessages[0]] : [];
  const tail = prefixMessages.slice(-10);
  return [...sys, ...tail];
}

// Bare-bones prompt: fewer restrictions give the model room to produce
// genuinely distinct directions instead of timid variations of one safe beat.
export function buildBeatEnumPrompt(previousBeats = []) {
  const avoid = previousBeats.length
    ? `\nAlready tried (list ${BEAT_COUNT} different ones):\n${previousBeats.map((s) => `- ${s}`).join('\n')}`
    : '';
  return `List ${BEAT_COUNT} distinct things that could happen in the next reply. One short sentence each.${avoid}`;
}

export function buildWeightedBeatEnumPrompt(previousBeats = []) {
  const avoid = previousBeats.length
    ? `\nAlready tried (list different ones):\n${previousBeats.map((s) => `- ${s}`).join('\n')}`
    : '';
  return `List ${WEIGHTED_POOL_COUNT} ordinary things that could happen next in the scene (conversation, movement, reaction, or something in the surroundings) under "normal", and ${WEIGHTED_POOL_COUNT} romantic or physically escalating things that could happen next under "escalate". One short sentence each, all distinct from one another.${avoid}`;
}

export async function enumerateBeats(prefixMessages, previousBeats = []) {
  const messages = [
    ...trimForEnumeration(prefixMessages),
    { role: 'user', content: buildBeatEnumPrompt(previousBeats) },
  ];
  const body = {
    messages,
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'turn_beats', strict: true, schema: BEATS_SCHEMA },
    },
    temperature: 1,
    ...STRUCTURED_XTC,
    ...reasoningEffort(),
  };
  const raw = await api.completion(body);
  return safeParseBeats(raw);
}

export async function enumerateWeightedBeats(prefixMessages, previousBeats = []) {
  const messages = [
    ...trimForEnumeration(prefixMessages),
    { role: 'user', content: buildWeightedBeatEnumPrompt(previousBeats) },
  ];
  const body = {
    messages,
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'turn_beats_weighted', strict: true, schema: WEIGHTED_BEATS_SCHEMA },
    },
    temperature: 1,
    ...STRUCTURED_XTC,
    ...reasoningEffort(),
  };
  const raw = await api.completion(body);
  return safeParseWeightedBeats(raw);
}

function pickFromPool(items, usedSet) {
  const unused = [];
  for (let i = 0; i < items.length; i++) {
    if (!usedSet.has(i)) unused.push(i);
  }
  if (!unused.length) return -1;
  // Skip index 0 on the first roll of a fresh list (usually the default cliché),
  // while keeping it available if the user cycles through later swipes.
  const pool = (usedSet.size === 0 && unused.length >= 3)
    ? unused.filter((i) => i !== 0)
    : unused;
  const pickIdx = pool[Math.floor(Math.random() * pool.length)];
  usedSet.add(pickIdx);
  return pickIdx;
}

function touchCacheLimit() {
  if (beatCache.size > MAX_CACHE_ENTRIES) {
    const oldest = beatCache.keys().next().value;
    beatCache.delete(oldest);
  }
}

async function pickNextWeightedBeat(prefixMessages, mode, opts = {}) {
  const key = turnCacheKey(opts.settingId, opts.premiseId, prefixMessages) + '|weighted';
  let entry = beatCache.get(key);

  const hasNormal = entry && entry.usedNormal.size < entry.normal.length;
  const hasEscalate = entry && entry.usedEscalate.size < entry.escalate.length;

  if (!entry || (!hasNormal && !hasEscalate)) {
    const tried = entry ? entry.tried : [];
    const { normal, escalate } = await enumerateWeightedBeats(prefixMessages, tried);
    if (!normal.length && !escalate.length) return null;
    entry = {
      normal,
      usedNormal: new Set(),
      escalate,
      usedEscalate: new Set(),
      tried: [...tried, ...normal, ...escalate].slice(-30),
      lastOpening: entry?.lastOpening || '',
      picks: 0,
    };
    beatCache.set(key, entry);
    touchCacheLimit();
  }

  const normalAvail = entry.usedNormal.size < entry.normal.length;
  const escalateAvail = entry.usedEscalate.size < entry.escalate.length;
  const normalWeight = NORMAL_WEIGHT_BY_MODE[mode] ?? 0.5;

  let chosenPool;
  if (normalAvail && escalateAvail) {
    chosenPool = Math.random() < normalWeight ? 'normal' : 'escalate';
  } else {
    chosenPool = normalAvail ? 'normal' : 'escalate';
  }

  const items = chosenPool === 'normal' ? entry.normal : entry.escalate;
  const usedSet = chosenPool === 'normal' ? entry.usedNormal : entry.usedEscalate;
  const pickIdx = pickFromPool(items, usedSet);
  if (pickIdx < 0) return null;

  entry.picks++;
  const opening = rollOpening(opts.hasOtherCharacter !== false, entry.lastOpening);
  entry.lastOpening = opening;

  const total = entry.normal.length + entry.escalate.length;
  const index = chosenPool === 'normal' ? pickIdx + 1 : entry.normal.length + pickIdx + 1;

  return {
    opening,
    move: items[pickIdx],
    index,
    total,
    mode,
    pool: chosenPool,
    fromCache: entry.picks > 1,
  };
}

// Pick the next unused beat for this turn prefix. Reuses the cached list on
// swipes so every regeneration gets a different beat with zero extra call
// until the pool runs out.
export async function pickNextBeat(prefixMessages, opts = {}) {
  const mode = opts.mode || getBeatMode();
  if (mode !== 'standard') {
    return pickNextWeightedBeat(prefixMessages, mode, opts);
  }

  const key = turnCacheKey(opts.settingId, opts.premiseId, prefixMessages);
  let entry = beatCache.get(key);

  if (!entry || entry.used.size >= entry.beats.length) {
    const tried = entry ? entry.tried : [];
    const beats = await enumerateBeats(prefixMessages, tried);
    if (!beats.length) return null;
    entry = {
      beats,
      used: new Set(),
      tried: [...tried, ...beats].slice(-24),
      lastOpening: entry?.lastOpening || '',
    };
    beatCache.set(key, entry);
    touchCacheLimit();
  }

  const pickIdx = pickFromPool(entry.beats, entry.used);
  if (pickIdx < 0) return null;

  const opening = rollOpening(opts.hasOtherCharacter !== false, entry.lastOpening);
  entry.lastOpening = opening;

  return {
    opening,
    move: entry.beats[pickIdx],
    index: pickIdx + 1,
    total: entry.beats.length,
    mode: 'standard',
    fromCache: entry.used.size > 1,
  };
}

// Trailing system message appended after the transcript so the shared
// system prompt + transcript stays byte-stable for llama.cpp's prefix cache.
export function beatSystemMessage(beat) {
  if (!beat || !beat.move) return null;
  const openingLine = OPENING_INSTRUCTIONS[beat.opening] || '';
  return {
    role: 'system',
    content:
      `${openingLine ? openingLine + ' ' : ''}` +
      `In this reply, have this happen: ${beat.move}\n` +
      `Write plain story prose only — no title, no heading, and do not mention this instruction.`,
  };
}

export function clearBeatCache() {
  beatCache.clear();
}
