// Ladder ENGINE: the machinery that executes ladder DEFINITIONS (plain
// data - see ladder-defaults.js for the four immutable defaults and
// data/ladders/*.json for user-made presets). Nothing in here knows a
// specific rung; everything is driven by the block declarations:
//
//   prompt templates - the editable text of every rung, rendered by the
//     little template language below ({{path}}, {{a || b}} fallbacks,
//     {{path | filter}} formatters, {{#if path == "lit"}} branches -
//     nestable, with {{else}}).
//   rung kinds - one executor per SHAPE of rung (enumerate, two-part
//     naming, rank-a-closed-pool, narrow-a-pool, client rolls, prose
//     assembly, style pass). The old bespoke `execute` closures are all
//     instances of these kinds.
//   sel/decisions mapping - syncSel/buildDecisions/selFromDecisions/
//     restorePicks, generated from each block's key/decisionsKey/group
//     declarations instead of hand-written per ladder.
//
// The RNG stays client-side (pickRandom), the choice architecture stays
// (lists in, picks out, assembly contained) - this file is the rework of
// ladder.js's mechanics, not a redesign of the approach.

import { api } from './api.js';
import { pushBusy, popBusy } from './store.js';
import { voicePromptText, directivesPromptText, pickOpeningSamples } from './creative-library.js';
import { enforceProfile, profilePromptText } from './slop-profiles.js';
import { getCurrentParams } from './ui/params-panel.js';
import { getGenderOptions, getPartnerGenderPool } from './prefs.js';
import { DEFAULT_LADDERS } from './ladder-defaults.js';

// ---- template language ----
//
// {{sel.genre}}                 - value at path (missing -> '')
// {{sel.matters_text || sel.matters_level || sel.matters}}
//                               - fallback chain, first truthy wins
// {{sel.aspects | bullets}}     - formatter (bullets, commas, trim)
// {{#if desire}}...{{else}}...{{/if}}
// {{#if sel.presence == "both"}}...{{/if}}
//                               - branches nest; comparisons quote their
//                                 literal ("x" or 'x'); bare paths test
//                                 truthiness (helpers count too)
// {{ctx}} {{sub}} {{whoLine}}   - ladder-level macros (def.templates),
//                                 rendered with the same context
// {{style}} {{castBlocks}} ...  - engine helpers below

// Record values arrive with their own sentence punctuation. When a template
// embeds one before punctuation of its own ("{{sel.living}}.") or joins a
// list ("items., next"), the punctuation doubles - so values lose their
// trailing period at the join, never in the stored record.
function stripTrailingPunct(v) {
  return String(v ?? '').replace(/[\s.,;:!?]+$/, '');
}

// List items are joined inline, so they also lose surrounding whitespace.
function cleanItem(v) {
  return String(v ?? '').trim().replace(/[.,;:!?]+$/, '');
}

const FILTERS = {
  bullets: (v) => (Array.isArray(v) ? v.map((x) => `- ${x}`).join('\n') : String(v ?? '')),
  commas: (v) => (Array.isArray(v) ? v.map(cleanItem).join(', ') : String(v ?? '')),
  lines: (v) => (Array.isArray(v) ? v.join('\n') : String(v ?? '')),
  // Trailing-period trim (the old trimFact): material rows add their own.
  trim: (v) => String(v ?? '').trim().replace(/\.+$/, ''),
};

function applyFilter(value, name) {
  const f = FILTERS[name] || FILTERS.commas;
  return f(value);
}

// Split a template into text and {{...}} tokens.
function tokenize(tpl) {
  const tokens = [];
  let i = 0;
  while (i < tpl.length) {
    const j = tpl.indexOf('{{', i);
    if (j < 0) { tokens.push({ text: tpl.slice(i) }); break; }
    if (j > i) tokens.push({ text: tpl.slice(i, j) });
    const k = tpl.indexOf('}}', j + 2);
    if (k < 0) throw new Error(`unclosed {{ in template: "${tpl.slice(j, j + 40)}..."`);
    tokens.push({ tag: tpl.slice(j + 2, k).trim() });
    i = k + 2;
  }
  return tokens;
}

// Build a node tree: {text}, {value: {expr, filter}}, {if: expr, then, else}.
function parseNodes(tokens, start, stopTags) {
  const nodes = [];
  let idx = start;
  while (idx < tokens.length) {
    const t = tokens[idx];
    if (t.text !== undefined) { nodes.push(t); idx++; continue; }
    if (stopTags && stopTags.includes(t.tag)) return { nodes, stop: t, next: idx + 1 };
    if (t.tag.startsWith('#if ')) {
      const expr = t.tag.slice(4).trim();
      const inner = parseNodes(tokens, idx + 1, ['else', '/if']);
      if (!inner.stop) throw new Error(`{{#if ${expr}}} without {{/if}}`);
      let elseNodes = [];
      let next = inner.next;
      if (inner.stop.tag === 'else') {
        const tail = parseNodes(tokens, next, ['/if']);
        if (!tail.stop) throw new Error(`{{#if ${expr}}} without {{/if}} after {{else}}`);
        elseNodes = tail.nodes;
        next = tail.next;
      }
      nodes.push({ if: expr, then: inner.nodes, else: elseNodes });
      idx = next;
      continue;
    }
    if (t.tag === '/if' || t.tag === 'else') throw new Error(`stray {{${t.tag}}} in template`);
    nodes.push({ value: t.tag });
    idx++;
  }
  if (stopTags) return { nodes, stop: null, next: idx };
  return nodes;
}

// Resolve one {{...}} inner expression to a value.
function resolveExpr(inner, ctx, def) {
  // Split fallback chain on || (sentinel-protected so | filters survive).
  const s = inner.replace(/\|\|/g, '\x00');
  const parts = s.split('|');
  const filter = parts.length > 1 ? parts.pop().trim() : null;
  const chain = parts.join('|').split('\x00').map((x) => x.trim()).filter(Boolean);
  let value;
  for (const path of chain) {
    const lit = path.match(/^(['"])(.*)\1$/); // a quoted literal, not a path
    value = lit ? lit[2] : resolvePath(ctx, path, def);
    if (value) break; // first truthy wins (JS || semantics: '' and null skip)
  }
  if (filter) value = applyFilter(value, filter);
  else if (Array.isArray(value)) value = value.map(cleanItem).join(', ');
  if (value === undefined || value === null) return '';
  if (typeof value === 'boolean') return '';
  return typeof value === 'string' ? value : String(value);
}

function evalIfExpr(expr, ctx, def) {
  const m = expr.match(/^(.+?)\s*(==|!=)\s*(["'])(.*?)\3\s*$/);
  if (m) {
    const v = String(resolvePath(ctx, m[1].trim(), def) ?? '');
    return m[2] === '==' ? v === m[4] : v !== m[4];
  }
  return !!resolvePath(ctx, expr.trim(), def);
}

// The first literal character the template will actually produce after
// position idx (evaluating conditions and nested values). If that character
// is punctuation, the template supplies it and the value's own trailing
// punctuation has to go ("atmosphere" + ".", not "atmosphere..").
const JOIN_PUNCT = new Set(['.', ',', ';', ':', '!', '?', '-', '\u2013', '\u2014']);

function nextRenderedChar(nodes, idx, ctx, def) {
  for (let j = idx + 1; j < nodes.length; j++) {
    const n = nodes[j];
    if (n.text !== undefined) {
      const m = n.text.match(/\S/);
      if (m) return n.text[m.index];
      continue;
    }
    if (n.if !== undefined) {
      const branch = evalIfExpr(n.if, ctx, def) ? n.then : n.else;
      const c = nextRenderedChar(branch, -1, ctx, def);
      if (c) return c;
      continue;
    }
    const v = resolveExpr(n.value, ctx, def);
    const m = String(v).match(/\S/);
    if (m) return m[0];
  }
  return '';
}

// `tail` is the first literal character after the enclosing {{#if}} branch,
// so a value that ENDS a branch still knows the punctuation that follows it.
function renderNodes(nodes, ctx, def, tail = '') {
  let out = '';
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.text !== undefined) {
      out += n.text;
    } else if (n.if !== undefined) {
      const after = nextRenderedChar(nodes, i, ctx, def) || tail;
      out += evalIfExpr(n.if, ctx, def) ? renderNodes(n.then, ctx, def, after) : renderNodes(n.else, ctx, def, after);
    } else {
      const v = resolveExpr(n.value, ctx, def);
      const next = nextRenderedChar(nodes, i, ctx, def) || tail;
      out += JOIN_PUNCT.has(next) ? stripTrailingPunct(v) : v;
    }
  }
  return out;
}

export function renderTemplate(tpl, ctx, def) {
  if (typeof tpl !== 'string' || !tpl) return '';
  return renderNodes(parseNodes(tokenize(tpl), 0, null), ctx, def);
}

// Preview renderer for "View prompts" / editor syntax checks: expands
// ladder macros and fills in any already-decided values, while keeping
// undecided placeholders ({{sel.genre}}, {{desire}}, {{#if ...}}) visible
// instead of collapsing them into empty holes like "We are designing a  setting: .".
function renderPreviewNodes(nodes, ctx, def) {
  let out = '';
  for (const n of nodes) {
    if (n.text !== undefined) {
      out += n.text;
    } else if (n.if !== undefined) {
      const m = n.if.match(/^(.+?)\s*(==|!=)\s*(["'])(.*?)\3\s*$/);
      const condPath = (m ? m[1] : n.if).trim();
      const resolved = resolvePath(ctx, condPath, def);
      const hasVal = resolved !== undefined && resolved !== null && resolved !== '';
      if (hasVal) {
        out += renderPreviewNodes(evalIfExpr(n.if, ctx, def) ? n.then : n.else, ctx, def);
      } else {
        const thenStr = renderPreviewNodes(n.then, ctx, def);
        const elseStr = n.else.length ? `{{else}}${renderPreviewNodes(n.else, ctx, def)}` : '';
        out += `{{#if ${n.if}}}${thenStr}${elseStr}{{/if}}`;
      }
    } else {
      const macro = def?.templates?.[n.value];
      if (typeof macro === 'string') {
        out += renderTemplatePreview(macro, ctx, def);
      } else {
        const v = resolveExpr(n.value, ctx, def);
        out += v !== '' ? v : `{{${n.value}}}`;
      }
    }
  }
  return out;
}

export function renderTemplatePreview(tpl, ctx, def) {
  if (typeof tpl !== 'string' || !tpl) return '';
  return renderPreviewNodes(parseNodes(tokenize(tpl), 0, null), ctx, def);
}

// Walk a dot path into ctx (sel.*, context, desire, ...). Falls through
// to engine helpers (called with ctx), then to ladder macros.
function resolvePath(ctx, path, def) {
  if (!path) return undefined;
  if (path.includes('\x00')) return undefined;
  let obj = ctx;
  for (const part of path.split('.')) {
    if (obj === undefined || obj === null || !(part in Object(obj))) { obj = undefined; break; }
    obj = obj[part];
  }
  if (obj !== undefined) return obj;
  if (HELPERS[path]) return HELPERS[path](ctx);
  const macro = def?.templates?.[path];
  if (typeof macro === 'string') return renderTemplate(macro, ctx, def);
  return undefined;
}

// Walk a dot path into a sel object - NO helper/macro fallback: these
// are data paths (pools, preset facts), never template names.
export function selPath(sel, path) {
  if (!path) return undefined;
  let v = sel;
  for (const part of path.split('.')) {
    if (v === undefined || v === null) return undefined;
    v = v[part];
  }
  return v;
}

// ---- network primitives ----

function reasoningEffort() {
  const effort = getCurrentParams().reasoning_effort;
  return effort === undefined ? {} : { reasoning_effort: effort };
}

function responseFormat(schema, name) {
  return { type: 'json_schema', json_schema: { name, schema, strict: true } };
}

function safeParse(text, fallback) {
  try {
    return JSON.parse(text);
  } catch (e) {
    console.error('ladder output failed to parse, raw text:', text);
    return fallback;
  }
}

// The RNG lives here (client-side), NOT in the model: models asked to
// "pick randomly" pick the mode or a token lottery. Deterministic,
// auditable, and the UI can reroll for free.
export function pickRandom(items, count) {
  const remaining = [...items];
  const picks = [];
  for (let i = 0; i < count && remaining.length; i++) {
    picks.push(remaining.splice(Math.floor(Math.random() * remaining.length), 1)[0]);
  }
  return picks;
}

// ---- schemas ----

const LIST_SCHEMA = {
  type: 'object',
  properties: {
    items: { type: 'array', items: { type: 'string' } },
  },
  required: ['items'],
};

const NAMES_SCHEMA = {
  type: 'object',
  properties: {
    corpus: { type: 'array', items: { type: 'string' } },
    candidates: { type: 'array', items: { type: 'string' } },
  },
  required: ['corpus', 'candidates'],
};

// Two-call name rungs (blocks with a corpusPrompt). The first call names
// the real-world naming tradition and returns two plain lists: ordinary
// names to model the invention on, and the names that are overused in
// stories of this kind (the filter). The second call sees only those
// lists and invents from them.
const NAME_LISTS_SCHEMA = {
  type: 'object',
  properties: {
    tradition: { type: 'string' },
    ordinary: { type: 'array', items: { type: 'string' } },
    overused: { type: 'array', items: { type: 'string' } },
  },
  required: ['tradition', 'ordinary', 'overused'],
};

const CANDIDATES_SCHEMA = {
  type: 'object',
  properties: {
    candidates: { type: 'array', items: { type: 'string' } },
  },
  required: ['candidates'],
};

const DESCRIPTION_SCHEMA = {
  type: 'object',
  properties: {
    description: { type: 'string' },
  },
  required: ['description'],
};

const REWRITE_SCHEMA = {
  type: 'object',
  properties: {
    text: { type: 'string' },
  },
  required: ['text'],
};

// Fixed pair output (the premise title rung): the count and the grouping
// live in the schema, not in the prose - a model that ignores "four pairs
// of two" in the prompt still cannot return twelve loose titles.
function pairsSchema(groups, perGroup) {
  return {
    type: 'object',
    properties: {
      pairs: {
        type: 'array',
        minItems: groups,
        maxItems: groups,
        items: {
          type: 'array',
          minItems: perGroup,
          maxItems: perGroup,
          items: { type: 'string' },
        },
      },
    },
    required: ['pairs'],
  };
}

function rankSchema(names) {
  return {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', enum: names },
            why: { type: 'string' },
          },
          required: ['name'],
        },
      },
    },
    required: ['items'],
  };
}

async function listCall(prompt, opts = {}) {
  pushBusy();
  try {
    const body = {
      messages: [{ role: 'user', content: prompt }],
      response_format: responseFormat(LIST_SCHEMA, 'ladder_list'),
      temperature: 1,
      ...reasoningEffort(),
    };
    opts.onCallStart?.();
    const text = (opts.onDelta || opts.onReasoning)
      ? await api.streamChat(body, opts.onDelta, opts.onReasoning)
      : await api.completion(body);
    const parsed = safeParse(text, null);
    const items = parsed?.items;
    return Array.isArray(items) ? items.filter((x) => typeof x === 'string' && x.trim()) : [];
  } finally {
    popBusy();
  }
}

// One JSON-schema call, shared by the two-call name path.
async function jsonCall(prompt, opts, schema, schemaName) {
  pushBusy();
  try {
    const body = {
      messages: [{ role: 'user', content: prompt }],
      response_format: responseFormat(schema, schemaName),
      temperature: 1,
      ...reasoningEffort(),
    };
    opts.onCallStart?.();
    const text = (opts.onDelta || opts.onReasoning)
      ? await api.streamChat(body, opts.onDelta, opts.onReasoning)
      : await api.completion(body);
    return safeParse(text, null);
  } finally {
    popBusy();
  }
}

async function listsCall(prompt, opts = {}) {
  const parsed = await jsonCall(prompt, opts, NAME_LISTS_SCHEMA, 'ladder_name_lists');
  const arr = (v) => (Array.isArray(v)
    ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())
    : []);
  return {
    tradition: String(parsed?.tradition ?? '').trim(),
    ordinary: arr(parsed?.ordinary),
    overused: arr(parsed?.overused),
  };
}

async function candidateCall(prompt, opts = {}) {
  const parsed = await jsonCall(prompt, opts, CANDIDATES_SCHEMA, 'ladder_name_candidates');
  const arr = Array.isArray(parsed?.candidates) ? parsed.candidates : [];
  return arr.filter((x) => typeof x === 'string' && x.trim());
}

async function pairsCall(prompt, opts = {}, groups = 4, perGroup = 2) {
  const parsed = await jsonCall(prompt, opts, pairsSchema(groups, perGroup), 'ladder_pairs');
  const pairs = Array.isArray(parsed?.pairs) ? parsed.pairs : [];
  const out = [];
  for (const p of pairs) {
    if (!Array.isArray(p)) continue;
    for (const t of p) if (typeof t === 'string' && t.trim()) out.push(t);
  }
  return out;
}

async function nameCall(prompt, opts = {}) {
  pushBusy();
  try {
    const body = {
      messages: [{ role: 'user', content: prompt }],
      response_format: responseFormat(NAMES_SCHEMA, 'ladder_names'),
      temperature: 1,
      ...reasoningEffort(),
    };
    opts.onCallStart?.();
    const text = (opts.onDelta || opts.onReasoning)
      ? await api.streamChat(body, opts.onDelta, opts.onReasoning)
      : await api.completion(body);
    const parsed = safeParse(text, null);
    const arr = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()) : []);
    return parsed ? { corpus: arr(parsed.corpus), candidates: arr(parsed.candidates) } : { corpus: [], candidates: [] };
  } finally {
    popBusy();
  }
}

async function descriptionCall(prompt, opts = {}) {
  pushBusy();
  try {
    const body = {
      messages: [{ role: 'user', content: prompt }],
      response_format: responseFormat(DESCRIPTION_SCHEMA, 'ladder_assembly'),
      temperature: 1,
      ...reasoningEffort(),
    };
    opts.onCallStart?.();
    const text = (opts.onDelta || opts.onReasoning)
      ? await api.streamChat(body, opts.onDelta, opts.onReasoning)
      : await api.completion(body);
    const parsed = safeParse(text, null);
    return parsed?.description || '';
  } finally {
    popBusy();
  }
}

async function rewriteCall(prompt, opts = {}) {
  pushBusy();
  try {
    const body = {
      messages: [{ role: 'user', content: prompt }],
      response_format: responseFormat(REWRITE_SCHEMA, 'ladder_rewrite'),
      temperature: 1,
      ...reasoningEffort(),
    };
    opts.onCallStart?.();
    const text = (opts.onDelta || opts.onReasoning)
      ? await api.streamChat(body, opts.onDelta, opts.onReasoning)
      : await api.completion(body);
    const parsed = safeParse(text, null);
    return parsed?.text || '';
  } finally {
    popBusy();
  }
}

async function rankCall(prompt, names, opts = {}) {
  pushBusy();
  try {
    const body = {
      messages: [{ role: 'user', content: prompt }],
      response_format: responseFormat(rankSchema(names), 'ladder_rank'),
      temperature: 1,
      ...reasoningEffort(),
    };
    opts.onCallStart?.();
    const text = (opts.onDelta || opts.onReasoning)
      ? await api.streamChat(body, opts.onDelta, opts.onReasoning)
      : await api.completion(body);
    const parsed = safeParse(text, null);
    const items = parsed?.items;
    if (!Array.isArray(items)) return [];
    const pool = new Set(names);
    const seen = new Set();
    const out = [];
    for (const it of items) {
      const name = typeof it === 'string' ? it : it?.name;
      if (typeof name === 'string' && pool.has(name) && !seen.has(name)) {
        seen.add(name);
        out.push(name);
      }
    }
    return out;
  } finally {
    popBusy();
  }
}

// ---- engine helpers (usable in any template) ----

const HELPERS = {
  // How to write, never what: voice + directives (see creative-library).
  style: () => [voicePromptText(), directivesPromptText()].filter(Boolean).join('\n'),
  // Active slop profile prompt text (see slop-profiles).
  profileText: () => profilePromptText(),
  // Curated opening samples, picked fresh per render (see pickOpeningSamples).
  openings: () => pickOpeningSamples(3),
  // Pre-made cast rows for the premise assembly material.
  castBlocks: (ctx) => presetCastBlocks(ctx.sel).join('\n'),
  depthBlocks: (ctx) => premiseDepthBlocks(ctx.sel),
  extensionDepthBlock: (ctx) => {
    const isPlayer = ctx.sel.target === 'player';
    return premiseDepthBlockFor(
      {
        history: ctx.sel.char_history, want: ctx.sel.char_want,
        limit: ctx.sel.char_limit, standing: ctx.sel.char_standing,
        personality: isPlayer ? ctx.sel.char_personality : '',
      },
      isPlayer ? (ctx.sel.player_name || ctx.sel.char_name) : ctx.sel.char_name,
      isPlayer);
  },
  hasCastOthers: (ctx) => !!(ctx.sel.presets && (ctx.sel.presets.companion || ctx.sel.presets.others.length)),
  companionPresent: (ctx) => {
    const c = ctx.sel.companion;
    return !!(c?.name && (ctx.sel.presence === 'companion' || ctx.sel.presence === 'both'));
  },
  hasStandingEnvironment: (ctx) => {
    const e = ctx.sel.environment;
    return !!(e && !/^ordinary/i.test(e));
  },
};

// ---- scales (client-authored level scales; the texture gate's pools) ----

export const DIMENSION_SCALES = {
  money: ['destitute', 'struggling', 'getting by', 'comfortable', 'wealthy'],
  standing: ['a nobody', 'known in passing', 'respected', 'owed favors', 'prominent'],
  safety: ['safe enough', 'uneasy most days', 'dangerous work', 'openly perilous'],
  obligations: ['free agent', 'a few strings attached', 'under contract', 'bound by debt'],
  equipment: ['makes do with what is at hand', 'a basic kit', 'well-tooled', 'indebted to the tools'],
  information: ['knows the rumors', 'knows the streets', 'knows the people', 'knows where everything is'],
  health: ['worn down', 'holding up', 'tough as rope'],
  time: ['days drift', 'days are full', 'every hour is owed'],
};

// ---- mechanics ----

// Guarantee decided values (pre-made cast facts) into an enumerated menu.
// Case-insensitive: a case-variant is REPLACED so the pinned pick and the
// list entry are the same string. Missing values are prepended.
function ensureInList(items, values) {
  const norm = (s) => String(s).trim().toLowerCase();
  const out = [...items];
  const missing = [];
  for (const v of values) {
    if (!v) continue;
    const i = out.findIndex((x) => norm(x) === norm(v));
    if (i >= 0) out[i] = v;
    else missing.push(v);
  }
  return [...missing, ...out];
}

// Proper nouns dropped MECHANICALLY: a capitalized mid-item word the
// context itself uses passes (a real, grounded name); anything else is an
// invention and dies. Token-level allowlist (see ladder.js history rung).
function contextNameAllowlist(contextText) {
  const allow = new Set();
  const text = String(contextText || '');
  for (const m of text.matchAll(/\b[A-Z][a-zA-Z'\u2019-]+/g)) {
    const before = m.index > 0 ? text[m.index - 1] : '\n';
    if (before === '.' || before === '!' || before === '?' || before === ':' || before === '\n') continue;
    const w = m[0].toLowerCase();
    if (w.length >= 3) allow.add(w);
  }
  return allow;
}

function properNounFilter(items, contextText) {
  const allow = contextNameAllowlist(contextText);
  const clean = items.filter((it) => {
    const words = String(it).trim().split(/\s+/);
    return words.slice(1).every((w) => {
      if (!/^[A-Z]/.test(w)) return true;
      return allow.has(w.toLowerCase().replace(/[^a-z\u2019'-]/g, ''));
    });
  });
  return clean.length ? clean : items; // a kept name beats an empty list
}

// Role words from the counterpart's role text - candidates that contain
// one come back as "Inspector Kellam" and are dropped mechanically.
const ROLE_STOPWORDS = new Set(['the', 'a', 'an', 'of', 'at', 'on', 'in', 'their', 'his', 'her', 'your', 'our', 'who', 'that', 'this', 'with', 'for', 'and', 'player', 'companion', 'person', 'other', 'someone', 'anyone', 'they', 'them', 'there', 'here', 'from', 'one', 'two', 'its', 'it']);

function roleWords(roleText) {
  return String(roleText || '')
    .toLowerCase()
    .replace(/[^a-z0-9']+/g, ' ')
    .split(' ')
    .filter((w) => w.length >= 4 && !ROLE_STOPWORDS.has(w));
}

function nameBearsRole(name, roleText) {
  const n = ` ${String(name).toLowerCase().replace(/[^a-z0-9']+/g, ' ')} `;
  return roleWords(roleText).some((w) => n.includes(` ${w} `));
}

// Escape-option stripping (client-prepended "(standard)", "Nothing worth
// noting", ...): a pick that IS the escape becomes '' in sel and records.
function stripPick(block, pick) {
  const s = block.strip;
  if (!s) return pick;
  const v = String(pick);
  if (s.prefix && v.startsWith(s.prefix)) return '';
  if (s.suffix && v.endsWith(s.suffix)) return '';
  return pick;
}

// ---- seed line (the Modifications: seeds toggle) ----
//
// When opts.seedPhrase is set, every PROMPT-producing rung ends with a
// seed line. Lists are the point: the model must return 8-12 distinct
// options, so the seed biases the POOL while the client RNG still picks
// among it - the list length forces variety around the seed instead of
// the seed dictating one outcome. The prose rungs (assembly, style pass)
// are deliberately NOT seeded: their prompts write from the decided
// facts only ("invent nothing beyond what is written above"), so the
// seed reaches the prose through the decisions, not as an extra
// instruction. Engine-level, so custom ladders get it too.
function seedLine(opts, plural = true) {
  const phrase = String(opts?.seedPhrase || '').trim();
  if (!phrase) return '';
  return plural
    ? `\n\nSeed phrase: "${phrase}". Let it color the options as atmosphere - the options must still vary; not all of them should riff on the seed.`
    : `\n\nSeed phrase: "${phrase}". Let it color the line as atmosphere, not as something to mention.`;
}

// The exclusion list a block works with: opts.excludeNames (recent names)
// when excludeRecent, plus the sel values named by excludeSel paths (the
// player/companion names a name rung must not hand back).
function buildExcludeList(block, opts, sel) {
  const out = [];
  if (block.excludeRecent) out.push(...(opts.excludeNames || []));
  for (const p of block.excludeSel || []) {
    const v = selPath(sel, p);
    if (v) out.push(v);
  }
  // Whole pools (e.g. the player's name corpus, so the companion rung does
  // not draw from the same works).
  for (const p of block.excludePools || []) {
    out.push(...(selPath(sel, p) || []));
  }
  return out.filter(Boolean);
}

// ---- depth blocks (character extension integration) ----

function trimFact(s) { return String(s).trim().replace(/\.+$/, ''); }

function characterDepthFactsFromRecord(depth, isPlayer) {
  const facts = [];
  if (isPlayer && depth.personality) facts.push(`Personality: ${trimFact(depth.personality)}.`);
  if (depth.history) facts.push(`Before now: ${trimFact(depth.history)}.`);
  if (depth.want) facts.push(`They want ${trimFact(depth.want)}.`);
  if (depth.limit) facts.push(`They will not, or cannot, ${trimFact(depth.limit)}.`);
  // Standing is a relationship between two people - never for the player.
  if (depth.standing && !isPlayer) facts.push(`Where they stand with the player: ${trimFact(depth.standing)}.`);
  return facts;
}

export function premiseDepthBlockFor(depth, who, isPlayer) {
  if (!depth) return '';
  const facts = characterDepthFactsFromRecord(depth, isPlayer);
  if (!facts.length) return '';
  return `More about ${who}: ${facts.join(' ')}`;
}

export function premiseDepthBlocks(sel) {
  const blocks = [];
  if (sel.player_depth) blocks.push(premiseDepthBlockFor(sel.player_depth, sel.player_name, true));
  if (sel.companion_depth) blocks.push(premiseDepthBlockFor(sel.companion_depth, sel.companion_name, false));
  return blocks.join('\n'); // one row per block
}

// Pre-made cast rows (see ladder.js applyPremisePresets).
function presetCastBlocks(sel) {
  const presets = sel.presets;
  if (!presets) return [];
  const rows = [];
  const fieldLine = (f) => {
    const bits = [];
    if (f.people && f.profession) bits.push(`a ${f.people} ${f.profession}`);
    else if (f.profession) bits.push(`a ${f.profession}`);
    else if (f.people) bits.push(f.people);
    if (f.personality) bits.push(f.personality);
    if (f.appearance) bits.push(f.appearance);
    return bits.join(', ');
  };
  for (const c of [presets.player, presets.companion]) {
    if (c?.description) rows.push(`About ${c.name}, from the library: ${c.description}`);
  }
  for (const c of presets.others) {
    if (c.description) rows.push(`Also in the cast: ${c.name} - ${c.description}`);
    else {
      const line = fieldLine(c.fields || {});
      rows.push(`Also in the cast: ${c.name}${line ? ` - ${line}` : ''}`);
    }
  }
  for (const [c, isPlayer] of [[presets.player, true], [presets.companion, false]]) {
    if (c) rows.push(premiseDepthBlockFor(c.fields || {}, c.name, isPlayer));
  }
  return rows.filter(Boolean);
}

// ---- seeders (cross-ladder plumbing, by name) ----
//
// Seeders read an ANCESTOR's decisions record into a fresh sel - the
// contracts between ladders (canonical record keys), which is why they
// live in the engine rather than in user-editable ladder data.

function adventureSeedSel(sel, d) {
  if (!d) return;
  if (d.player_name) sel.player_name = d.player_name;
  if (d.player_name_corpus) sel.player_name_corpus = d.player_name_corpus;
  if (d.people) sel.people = d.people;
  if (d.profession) sel.profession = d.profession;
  if (d.player_appearance) sel.player_appearance = d.player_appearance;
  if (d.duty) sel.duty = d.duty;
  if (d.stage) sel.stage = d.stage;
  if (d.matters?.dimension) sel.matters = d.matters.dimension;
  if (d.matters?.level) sel.matters_level = d.matters.level;
  if (d.matters?.description) sel.matters_text = d.matters.description;
  if (d.environment) sel.environment = d.environment;
  if (d.companion) sel.companion = d.companion; // object or null
}

// Prefer the setting's actually-chosen peoples (the ones described in
// people_appearance) so character rolls don't pick unpicked candidates.
function applyPeoplePoolFromRecord(sel, d) {
  if (!d) return;
  if (Array.isArray(d.peoples) && d.peoples.length) {
    sel.people_pool = [...d.peoples];
  } else if (typeof d.peoples === 'string' && d.peoples.trim()) {
    sel.people_pool = [d.peoples.trim()];
  } else if (Array.isArray(d.people_pool) && d.people_pool.length) {
    sel.people_pool = [...d.people_pool];
  }
}

function premiseSeedSel(sel, d) {
  // Client rolls over the fixed gender list (player) and the partner-
  // preference pool (companion); neither needs a model call.
  sel.player_gender_pool = getGenderOptions().map((g) => g.id);
  sel.partner_gender_pool = getPartnerGenderPool();
  applyPeoplePoolFromRecord(sel, d);
}

const SEEDERS = {
  premise: premiseSeedSel,
  adventure: adventureSeedSel,
  character: (sel, seed) => {
    sel.target = seed?.target ?? 'standalone';
    sel.char_gender_pool = getGenderOptions().map((g) => g.id);
    if (seed?.premise) {
      Object.assign(sel, selFromDecisions(DEFAULT_LADDERS.premise, seed.premise, null));
      // Older premise records may predate people_pool: fall back to the
      // setting's chosen peoples when the context carries them.
      if (!sel.people_pool) applyPeoplePoolFromRecord(sel, seed.setting);
    } else if (seed?.setting) {
      applyPeoplePoolFromRecord(sel, seed.setting);
    }
  },
};

// ---- declarative run conditions ----
//
//   { field: 'companion', equals: 'yes' }        - string compare
//   { field: 'player_name' }                      - truthy test
//   { any: [c1, c2] } / { all: [...] } / { not: c }

export function evalWhen(cond, sel) {
  if (!cond) return true;
  if ('any' in cond) return cond.any.some((c) => evalWhen(c, sel));
  if ('all' in cond) return cond.all.every((c) => evalWhen(c, sel));
  if ('not' in cond) return !evalWhen(cond.not, sel);
  let v = sel;
  for (const part of cond.field.split('.')) {
    if (v === undefined || v === null) { v = undefined; break; }
    v = v[part];
  }
  if ('equals' in cond) return String(v ?? '') === String(cond.equals);
  if ('notEquals' in cond) return String(v ?? '') !== String(cond.notEquals);
  return !!v;
}

// ---- presence roll (who is in the scene) ----
//
// Weights computed from sel + the card's session toggles (labels are
// engine-computed because they read the companion object). The weight
// FORMULA is deliberate design (see ladder.js) and stays here; players
// bias it per-session through the toggles, which ARE ladder data.

export function presenceOutcomes(sel, tg) {
  const soloW = tg.higherSolo ? (sel.companion ? 0.30 : 0.45) : (sel.companion ? 0.15 : 0.20);
  if (!sel.companion) {
    return [
      { id: 'solo', label: 'Nobody - you are alone here', weight: soloW },
      { id: 'other', label: 'One other person', weight: 1 - soloW },
    ];
  }
  const bothW = tg.allowBoth ? 0.15 : 0;
  const compW = tg.companionBias ? 0.40 : 0.25;
  const otherW = Math.max(0.05, 1 - soloW - bothW - compW);
  return [
    { id: 'solo', label: 'Nobody - you are alone here', weight: soloW },
    { id: 'companion', label: `${sel.companion.name} (${sel.companion.profession})`, weight: compW },
    { id: 'both', label: `${sel.companion.name} and one other`, weight: bothW },
    { id: 'other', label: 'One other person', weight: otherW },
  ];
}

// ---- rung kinds ----

function styleSourceFor(block) {
  if (block.styleSource === 'voice+openings') {
    return [voicePromptText(), pickOpeningSamples(2)].filter(Boolean).join('\n');
  }
  return [voicePromptText(), directivesPromptText()].filter(Boolean).join('\n');
}

export { styleSourceFor };

function assemblyPromptOf(block, opts) {
  return opts.materialStyle === 'list' && block.promptList ? block.promptList : block.prompt;
}

// Build the render context for one block. sel/context/desire always;
// excludeNames per the block's exclusion flags; kind-specific values
// (candidates, dimensions, assemblyText, styleMaterial) are layered on
// by the executor that knows them.
function buildCtx(def, block, desire, sel, opts) {
  return {
    sel,
    context: opts.contextText || '',
    desire: desire || '',
    excludeNames: buildExcludeList(block, opts, sel).join(', '),
  };
}

// Seed a fresh sel from an ancestor record (the seeder owns the
// cross-ladder contracts; see SEEDERS).
export function seedSel(def, sel, seed) {
  if (!def.seeder) return;
  if (def.seeder === 'premise' || def.seeder === 'character' || (seed !== undefined && seed !== null)) {
    SEEDERS[def.seeder](sel, seed);
  }
}

const NO_PROFILE = { active: false, hits: [], repaired: 0, remaining: [] };

async function enforceOrThrow(text, context, opts) {
  let profile = NO_PROFILE;
  try {
    profile = await enforceProfile(text, context, opts);
  } catch (e) {
    if (e.name === 'AbortError') throw e; // cancel flows through as cancel
    console.error('slop-profile enforcement failed', e);
  }
  return profile;
}

// Execute one block against the current sel. Returns the same shapes the
// old bespoke execute closures returned, plus `prompt` (the rendered text
// actually sent) for the wizard's transparency view.
export async function executeBlock(def, block, desire, sel, opts) {
  const ctx = buildCtx(def, block, desire, sel, opts);

  switch (block.kind) {
    case 'list': {
      let items;
      const pool = block.preferPool ? selPath(sel, block.preferPool) : null;
      if (pool && pool.length) {
        items = [...pool]; // closed pool (e.g. the selected premise's)
      } else {
        const prompt = renderTemplate(block.prompt, ctx, def) + seedLine(opts);
        if (block.pairOutput) {
          const { groups, perGroup } = block.pairOutput;
          items = await pairsCall(prompt, opts, groups, perGroup);
        } else {
          items = await listCall(prompt, opts);
        }
      }
      if (block.ensureFrom) {
        const decided = [];
        for (const p of block.ensureFrom) {
          const v = selPath(sel, p);
          if (v) decided.push(v);
        }
        items = ensureInList(items, decided);
      }
      if (block.properNounFilter) items = properNounFilter(items, opts.contextText);
      if (block.excludeNames) {
        // Title-style rungs: drop already-taken labels, fall back to the
        // raw list if everything collided, dedupe.
        const ex = new Set((opts.excludeNames || []).map((s) => String(s).trim().toLowerCase()));
        const filtered = items.filter((n) => !ex.has(String(n).trim().toLowerCase()));
        items = (filtered.length ? filtered : items).filter((n, i, a) => a.indexOf(n) === i);
      }
      if (block.prepend) {
        items = [...block.prepend.map((p) => renderTemplate(p, ctx, def)), ...items];
      }
      const out = { items };
      if (block.poolFor) out.extra = { [block.poolFor]: items };
      return out;
    }

    case 'names': {
      const exclude = buildExcludeList(block, opts, sel);
      let corpus;
      let candidates;
      let slop = ''; // the overused names, as a display string
      let slopList = []; // the same names, as the ban list
      if (block.corpusPrompt) {
        // Two calls, on purpose: name the tradition and gather both lists
        // in one, then invent from those lists alone.
        const lists = await listsCall(renderTemplate(block.corpusPrompt, ctx, def), opts);
        corpus = lists.ordinary;
        if (!corpus.length) throw new Error('the model returned no ordinary names');
        const ordinarySet = new Set(corpus.map((n) => n.toLowerCase()));
        slopList = lists.overused.filter((n) => !ordinarySet.has(n.toLowerCase()));
        slop = slopList.join(', ');
        const prompt = renderTemplate(block.prompt, {
          ...ctx, corpus, slop, tradition: lists.tradition,
        }, def) + seedLine(opts);
        candidates = await candidateCall(prompt, opts);
      } else {
        const prompt = renderTemplate(block.prompt, ctx, def) + seedLine(opts);
        ({ corpus, candidates } = await nameCall(prompt, opts));
      }
      const banned = new Set([...exclude, ...corpus, ...slopList].map((n) => String(n).trim().toLowerCase()));
      let kept = candidates.filter((n) => !banned.has(String(n).trim().toLowerCase()));
      kept = (kept.length ? kept : candidates).filter((n, i, a) => a.indexOf(n) === i);
      if (block.roleFilter) {
        const roleFiltered = kept.filter((n) => !nameBearsRole(n, selPath(sel, block.roleFilter)));
        if (roleFiltered.length) kept = roleFiltered;
      }
      const out = { items: kept };
      if (block.poolFor) out.extra = { [block.poolFor]: corpus };
      return out;
    }

    case 'text': {
      const prompt = renderTemplate(block.prompt, ctx, def) + seedLine(opts, false);
      const text = await descriptionCall(prompt, opts);
      return { items: text ? [text] : [] };
    }

    case 'rank': {
      const pool = Object.keys(DIMENSION_SCALES);
      const prompt = renderTemplate(block.prompt, { ...ctx, dimensions: pool.join(', ') }, def) + seedLine(opts);
      return { items: await rankCall(prompt, pool, opts) };
    }

    case 'pool': {
      // No call: a client roll over a named pool (an upstream rung's, or a
      // scale's levels).
      let items = [];
      if (block.fromPool) items = [...(selPath(sel, block.fromPool) || [])];
      else if (block.fromScale) items = [...(DIMENSION_SCALES[selPath(sel, block.fromScale)] || [])];
      return { items };
    }

    case 'narrow': {
      // Enumerate (or take a pool), then have the model NARROW it against
      // a closed list, then the client rolls among the narrowed set.
      if (block.samePick) {
        const same = selPath(sel, block.samePick);
        if (same && Math.random() < (block.sameChance ?? 0.5)) return { items: [same] };
      }
      let pool;
      if (block.fromPool) {
        pool = [...(selPath(sel, block.fromPool) || [])];
      } else {
        pool = await listCall(renderTemplate(block.enumerate, ctx, def) + seedLine(opts), opts);
      }
      if (!pool.length) return { items: [] };
      let candidates = pool;
      if (block.excludePick) {
        const v = String(selPath(sel, block.excludePick) ?? '');
        const usable = pool.filter((p) => String(p).trim().toLowerCase() !== v.trim().toLowerCase());
        if (usable.length) candidates = usable;
      }
      if (!candidates.length) return { items: [] };
      // A short enumerated pool is already the shortlist - no narrow call.
      if (!block.fromPool && pool.length <= (block.max ?? 3)) return { items: pool };
      const nctx = { ...ctx, candidates };
      const filtered = await listCall(renderTemplate(block.narrow, nctx, def) + seedLine(opts), opts);
      const matched = candidates.filter((c) =>
        filtered.some((f) => String(f).trim().toLowerCase() === String(c).trim().toLowerCase()));
      // matchWithin: trust the narrowing only if it stayed within bounds
      // (the duty rule); otherwise (companion rule) any match wins.
      const max = block.max ?? 3;
      const useMatched = block.matchWithin
        ? !!(matched.length && matched.length <= max)
        : !!matched.length;
      return { items: (useMatched ? matched : candidates).slice(0, block.max ?? 8) };
    }

    case 'assembly': {
      const prompt = renderTemplate(assemblyPromptOf(block, opts), ctx, def);
      let text = await descriptionCall(prompt, opts);
      const profile = await enforceOrThrow(text, renderTemplate(block.profileContext, ctx, def), opts);
      text = profile.text;
      return { text, profileHits: profile };
    }

    case 'style_pass': {
      // The rung before this one (assembly) holds the draft to rewrite;
      // the wizard passes a chainText accessor for exactly this.
      const base = opts.chainText ? opts.chainText('assembly') : '';
      if (!base) return { text: '' };
      const sctx = { ...ctx, assemblyText: base, styleMaterial: styleSourceFor(block) };
      let text = await rewriteCall(renderTemplate(block.prompt, sctx, def), opts);
      const profile = await enforceOrThrow(text, renderTemplate(block.profileContext, ctx, def), opts);
      text = profile.text;
      return { text, profileHits: profile };
    }

    case 'chance':
    case 'presence':
      // No model call: the wizard rolls these client-side.
      return { items: [] };

    default:
      throw new Error(`unknown rung kind "${block.kind}"`);
  }
}

// The rendered prompt a block WOULD send right now - for the wizard's
// per-rung transparency view. Non-text kinds get a short description of
// their client-side mechanics instead.
export function renderPromptPreview(def, block, desire, sel, opts) {
  const ctx = buildCtx(def, block, desire, sel, opts);
  const render = opts?.showPlaceholders ? renderTemplatePreview : renderTemplate;
  if (block.kind === 'chance') {
    return null; // the card shows the probability selector itself
  }
  if (block.kind === 'presence') {
    return null; // the card shows the outcomes and weights
  }
  if (block.kind === 'pool') {
    return block.fromPool
      ? `No model call - rolls over the "${block.fromPool}" pool.`
      : `No model call - rolls over the levels of the "${block.fromScale}" scale.`;
  }
  if (block.kind === 'assembly') {
    return render(assemblyPromptOf(block, opts), ctx, def);
  }
  if (block.kind === 'style_pass') {
    const sctx = { ...ctx, assemblyText: '(the assembled draft)', styleMaterial: styleSourceFor(block) };
    return render(block.prompt, sctx, def);
  }
  if (block.kind === 'names' && block.corpusPrompt) {
    return `First names the real-world tradition and gathers two lists:\n\n` +
      render(block.corpusPrompt, ctx, def) +
      `\n\nThen invents from those lists alone:\n\n` +
      render(block.prompt, {
        ...ctx,
        corpus: '(the ordinary names this rung just gathered)',
        slop: '(the overused names it just gathered)',
        tradition: '(the tradition it just named)',
      }, def) + seedLine(opts);
  }
  if (block.kind === 'narrow') {
    const head = block.fromPool
      ? `Narrows the "${block.fromPool}" pool already decided upstream:\n\n`
      : `First enumerates:\n\n${render(block.enumerate, ctx, def) + seedLine(opts)}\n\n`;
    return head +
      `Then narrows (the model picks labels, the client rolls among them):\n\n` +
      render(block.narrow, { ...ctx, candidates: '(the enumerated pool)' }, def) + seedLine(opts);
  }
  return render(block.prompt, ctx, def) + seedLine(opts, block.kind !== 'text');
}

// ---- generic sel / decisions mapping ----

function blockKey(block) { return block.key ?? block.id; }
function blockDecisionKey(block) { return block.decisionsKey ?? blockKey(block); }
function isMulti(block) { return !!(block.bounds && block.bounds[1] > 1); }
function isTextKind(block) { return block.kind === 'assembly' || block.kind === 'style_pass'; }

// Mirror rung picks into sel (the shape rung prompts read). Picks of
// skipped/pending rungs are cleared so downstream prompts never see
// stale decisions - context flows downward only. Pool rungs ALSO mirror
// their enumerated pools (poolFor) into sel: downstream pool/narrow
// rungs read them from sel mid-chain (the companion blocks, the
// character identity rungs' preferPool).
export function syncSel(def, rungState, sel) {
  for (const block of def.rungs) {
    if (isTextKind(block)) continue;
    const key = blockKey(block);
    const st = rungState[block.id];
    if (st?.state === 'done' && st.picks?.length && evalWhen(block.when, sel)) {
      const vals = st.picks.map((p) => stripPick(block, p));
      sel[key] = isMulti(block) ? vals : vals[0];
      if (block.poolFor && st.extra?.[block.poolFor]) {
        sel[block.poolFor] = st.extra[block.poolFor];
      }
    } else if (key in sel) {
      delete sel[key];
    }
  }
}

// Build the decisions record from rung state - the persisted form every
// later re-stitch (edit mode, digests, extensions) reads. Block order is
// record order; groups land at their first member's position.
export function buildDecisions(def, rungState, sel) {
  const d = { version: def.version ?? 1, ladder: def.id };
  // sel values recorded verbatim (the character ladder's target).
  for (const k of def.recordSel || []) d[k] = sel?.[k] ?? '';
  const groupDefs = def.groups || {};
  const groupSeen = new Set();
  for (const block of def.rungs) {
    if (isTextKind(block)) continue;
    // Chance blocks record nothing unless they carry their own decision
    // key; a deriveFromGroup chance is fully derived from its group.
    if (block.kind === 'chance' && !block.recordKey && block.deriveFromGroup) continue;
    const st = rungState[block.id];
    const picks = st?.state === 'done' ? (st.picks || []) : [];
    const vals = picks.map((p) => stripPick(block, p));
    const value = isMulti(block) ? vals : (vals[0] ?? '');
    if (block.group) {
      if (!groupSeen.has(block.group)) {
        groupSeen.add(block.group);
        d[block.group] = {};
      }
      d[block.group][blockDecisionKey(block)] = value;
    } else if (block.recordKey) {
      d[block.recordKey] = value;
    } else {
      d[blockDecisionKey(block)] = value;
    }
  }
  // Group null-out: a group whose gate is unmet records as null (the
  // companion block of a companion-less premise).
  for (const [gname, g] of Object.entries(groupDefs)) {
    if (groupSeen.has(gname) && g.nullWhen && evalWhen(g.nullWhen, sel)) {
      d[gname] = g.nullValue ?? null;
    }
  }
  // Pools (upstream menus) and item snapshots, after the picks.
  for (const block of def.rungs) {
    if (block.poolFor) d[block.poolFor] = rungState[block.id]?.extra?.[block.poolFor] || [];
    if (block.recordItemsAs) d[block.recordItemsAs] = rungState[block.id]?.items || [];
  }
  // Pre-made cast travels with the record: ids and roles only, so a
  // reopen re-resolves against the CURRENT library entries.
  if (def.recordPresets && sel.presets) {
    const p = sel.presets;
    const pcs = [
      ...(p.player ? [{ id: p.player.id, role: 'player', name: p.player.name }] : []),
      ...(p.companion ? [{ id: p.companion.id, role: 'companion', name: p.companion.name }] : []),
      ...p.others.map((c) => ({ id: c.id, role: 'other', name: c.name })),
    ];
    if (pcs.length) d.preset_characters = pcs;
  }
  return d;
}

// Rebuild sel from a decisions record (edit mode), optionally seeded from
// an ancestor record first (the seeder owns the cross-ladder contracts).
export function selFromDecisions(def, d, seed) {
  const sel = {};
  // The premise and character seeders run even without an ancestor record
  // (they seed the fixed pools / target); the others need one.
  if (def.seeder && (def.seeder === 'premise' || def.seeder === 'character' || seed !== undefined)) SEEDERS[def.seeder](sel, seed);
  for (const k of def.selExtras || []) {
    if (d?.[k] !== undefined) sel[k] = d[k];
  }
  if (!d) return sel;
  for (const block of def.rungs) {
    if (isTextKind(block)) continue;
    const key = blockKey(block);
    if (block.kind === 'chance') {
      // Derive the coin from the recorded group (old records carry no
      // chance field; the group's presence tells the story).
      if (block.deriveFromGroup) sel[key] = d[block.deriveFromGroup] ? 'yes' : 'no';
      else if (d[block.recordKey ?? blockDecisionKey(block)] !== undefined) {
        sel[key] = d[block.recordKey ?? blockDecisionKey(block)];
      }
      continue;
    }
    const value = block.group ? d[block.group]?.[blockDecisionKey(block)] : d[blockDecisionKey(block)];
    if (value === undefined || value === null || value === '') continue;
    sel[key] = Array.isArray(value) ? [...value] : value;
  }
  return sel;
}

// Rebuild per-rung picks (for edit mode's decided cards) from a record.
// sel is rebuilt alongside so fallbackPick templates can read the picks
// decided upstream of them (the subgenre "(standard)" fallback).
export function restoreFromDecisions(def, d, seed) {
  const sel = selFromDecisions(def, d, seed);
  const picks = {};
  if (!d) return { sel, picks };
  const ctxBase = { sel };
  for (const block of def.rungs) {
    if (isTextKind(block)) continue;
    const value = block.group ? d[block.group]?.[blockDecisionKey(block)] : d[blockDecisionKey(block)];
    if (block.kind === 'chance') {
      if (block.deriveFromGroup) picks[block.id] = [d[block.deriveFromGroup] ? 'yes' : 'no'];
      else if (d[block.recordKey ?? blockDecisionKey(block)] !== undefined) {
        picks[block.id] = [d[block.recordKey ?? blockDecisionKey(block)]];
      }
      continue;
    }
    if (block.defaultPick !== undefined && (value === undefined || value === null || value === '')) {
      picks[block.id] = [block.defaultPick];
      continue;
    }
    let v = value;
    if (block.fallbackPick && (v === undefined || v === null || v === '')) {
      v = renderTemplate(block.fallbackPick, ctxBase, def);
    }
    if (v === undefined || v === null) continue;
    picks[block.id] = Array.isArray(v) ? [...v] : [String(v)];
  }
  return { sel, picks };
}

// The rungs a pre-made cast LOCKS (rendered decided, never executed).
// Lock declarations are part of the ladder data; the modal applies them.
export function presetLocks(def, sel) {
  const locks = {};
  for (const block of def.rungs) {
    const lock = block.lock;
    if (!lock || !evalWhen(lock.when, sel)) continue;
    locks[block.id] = lock.value !== undefined ? lock.value : selPath(sel, lock.valueFrom);
  }
  return locks;
}

// ---- def validation (the editor calls this before saving) ----

export function validateLadderDef(def) {
  const errors = [];
  if (!def || typeof def !== 'object') return ['ladder is not an object'];
  if (!['setting', 'premise', 'adventure', 'character'].includes(def.kind)) {
    errors.push(`unknown ladder kind "${def.kind}"`);
  }
  const ids = new Set();
  let assemblies = 0;
  for (const block of def.rungs || []) {
    const where = block.id ? `rung "${block.id}"` : 'a rung without an id';
    if (!block.id) { errors.push('a rung has no id'); continue; }
    if (ids.has(block.id)) errors.push(`duplicate rung id "${block.id}"`);
    ids.add(block.id);
    if (!block.label) errors.push(`rung "${block.id}" has no label`);
    if (block.kind === 'assembly') {
      assemblies++;
      if (block.id !== 'assembly') errors.push(`the assembly rung must have id "assembly" (found "${block.id}")`);
      if (!block.prompt) errors.push('the assembly rung has no prompt');
    } else if (['list', 'names', 'text'].includes(block.kind)) {
      if (!block.prompt) errors.push(`rung "${block.id}" (${block.kind}) has no prompt`);
    } else if (block.kind === 'narrow') {
      if (!block.narrow) errors.push(`rung "${block.id}" (narrow) has no narrow prompt`);
      if (!block.fromPool && !block.enumerate) errors.push(`rung "${block.id}" (narrow) has neither a pool nor an enumerate prompt`);
    } else if (!['chance', 'presence', 'pool', 'style_pass', 'rank'].includes(block.kind)) {
      errors.push(`rung "${block.id}" has unknown kind "${block.kind}"`);
    }
    // Template syntax check: a parse failure here means broken prompts.
    for (const [what, tpl] of Object.entries({
      prompt: block.prompt, promptList: block.promptList, enumerate: block.enumerate,
      corpusPrompt: block.corpusPrompt,
      narrow: block.narrow, profileContext: block.profileContext,
      ...(block.prepend ? Object.fromEntries(block.prepend.map((p, i) => [`prepend[${i}]`, p])) : {}),
      ...(block.fallbackPick ? { fallbackPick: block.fallbackPick } : {}),
    })) {
      if (typeof tpl !== 'string') continue;
      try {
        renderNodes(parseNodes(tokenize(tpl), 0, null), { sel: {} }, def);
      } catch (e) {
        errors.push(`${where}: bad ${what} template - ${e.message}`);
      }
    }
  }
  if (assemblies !== 1) errors.push(`a ladder needs exactly one assembly rung (found ${assemblies})`);
  return errors;
}