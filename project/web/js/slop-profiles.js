// Per-model slop profiles: a measured, actionable record of habits the
// current model falls into during play, built from play-register probes
// and/or real saved play transcripts, optionally compared against the
// user's Reference Prose in the Creative Library.
//
// Design rule: everything in a profile is mechanically scannable and
// repairable. No "display only" readouts and no negative rules injected
// into the chat system prompt.
//
// Profile shape (version 2):
//   {
//     id, label, created_at, sample_count,
//     phrases:  [{ text, enabled, source, reason }],
//     patterns: [{ id, kind, label, maxPerReply?, enabled, source, reason }],
//     dismissed: [normalizedKey, ...],
//   }

import { api } from './api.js';
import { store, emit, setSlopProfiles, pushBusy, popBusy } from './store.js';
import { getEnabledReferenceProse } from './creative-library.js';
import { getCurrentParams } from './ui/params-panel.js';
import { getProbePack, buildProbeMessages } from './slop-probes.js';

// ---- LLM helpers (for probes & repair) ----

function reasoningEffort() {
  const effort = getCurrentParams().reasoning_effort;
  return effort === undefined ? {} : { reasoning_effort: effort };
}

function responseFormat(schema, name) {
  return { type: 'json_schema', json_schema: { name, strict: true, schema } };
}

function safeParse(text, fallback) {
  if (!text) return fallback;
  try { return JSON.parse(text); } catch {}
  const m = text.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch {} }
  return fallback;
}

// ---- built-in mechanically scannable patterns ----
// Every pattern here can be BOTH measured during analysis AND matched
// directly in text by scanText() for repair.

export const BUILTIN_PATTERNS = {
  em_dash: {
    id: 'em_dash',
    kind: 'punctuation',
    label: 'Em-dashes (—)',
    regex: /—|--/g,
    defaultMaxPerReply: 1,
    rateFloorNoRef: 12,   // per 1,000 words when no reference prose is enabled
    rateFloorWithRef: 6,  // per 1,000 words when reference prose is enabled
    refRatio: 2.0,
  },
  ellipsis: {
    id: 'ellipsis',
    kind: 'punctuation',
    label: 'Ellipses (...)',
    regex: /…|\.{3}/g,
    defaultMaxPerReply: 1,
    rateFloorNoRef: 10,
    rateFloorWithRef: 5,
    refRatio: 2.0,
  },
  semicolon: {
    id: 'semicolon',
    kind: 'punctuation',
    label: 'Semicolons (;)',
    regex: /;/g,
    defaultMaxPerReply: 1,
    rateFloorNoRef: 10,
    rateFloorWithRef: 5,
    refRatio: 2.0,
  },
  exclamation: {
    id: 'exclamation',
    kind: 'punctuation',
    label: 'Exclamation marks (!)',
    regex: /!/g,
    defaultMaxPerReply: 1,
    rateFloorNoRef: 15,
    rateFloorWithRef: 8,
    refRatio: 2.0,
  },
  colon: {
    id: 'colon',
    kind: 'punctuation',
    label: 'Colons (:)',
    regex: /:/g,
    defaultMaxPerReply: 1,
    rateFloorNoRef: 12,
    rateFloorWithRef: 6,
    refRatio: 2.0,
  },
  parentheses: {
    id: 'parentheses',
    kind: 'punctuation',
    label: 'Parenthetical asides (...)',
    regex: /\([^)\n]{2,80}\)/g,
    defaultMaxPerReply: 1,
    rateFloorNoRef: 6,
    rateFloorWithRef: 3,
    refRatio: 2.0,
  },
  italics: {
    id: 'italics',
    kind: 'punctuation',
    label: 'Asterisk italics (*...*)',
    regex: /\*[^*\n]{2,50}\*/g,
    defaultMaxPerReply: 1,
    rateFloorNoRef: 12,
    rateFloorWithRef: 6,
    refRatio: 2.0,
  },
  not_x_but_y: {
    id: 'not_x_but_y',
    kind: 'grammar',
    label: '"Not X, but Y" contrast',
    regex: /\bnot\s+(?:just\s+|only\s+|merely\s+)?[^.,;!?\n]{2,40},\s+but\b/gi,
    rateFloorNoRef: 3.5,
    rateFloorWithRef: 2.0,
    refRatio: 2.0,
    minCount: 2,
  },
  its_not_x_its_y: {
    id: 'its_not_x_its_y',
    kind: 'grammar',
    label: '"It\'s not X. It\'s Y." contrast',
    regex: /\b(?:it'?s|that'?s|this\s+is)\s+not\s+[^.,;!?\n]{2,35}[.,;]\s+(?:it'?s|that'?s)\b/gi,
    rateFloorNoRef: 2.5,
    rateFloorWithRef: 1.5,
    refRatio: 2.0,
    minCount: 2,
  },
  as_if_clause: {
    id: 'as_if_clause',
    kind: 'grammar',
    label: '", as if / as though ..." tail',
    regex: /,\s+as\s+(?:if|though)\s+[^.,;!?\n]{3,45}/gi,
    rateFloorNoRef: 4.0,
    rateFloorWithRef: 2.5,
    refRatio: 2.0,
    minCount: 2,
  },
  adj_adj_noun: {
    id: 'adj_adj_noun',
    kind: 'grammar',
    label: 'Stacked adjectives ("a X, Y noun")',
    regex: /\b(?:a|an|the|his|her|their|its|my|your)\s+[a-z]{4,},\s+[a-z]{4,}\s+[a-z]{3,}\b/gi,
    rateFloorNoRef: 5.0,
    rateFloorWithRef: 3.0,
    refRatio: 2.0,
    minCount: 3,
  },
};

// ---- storage & normalization ----

export async function loadSlopProfiles() {
  let data = {};
  try {
    data = await api.getSlopProfiles();
  } catch (e) {
    console.error('failed to load slop profiles from backend', e);
  }
  const normalized = normalize(data);
  setSlopProfiles(normalized);
  if (data && data.version !== 2 && normalized.profiles.length) {
    persist();
  }
}

function normalizePhraseEntry(entry) {
  if (typeof entry === 'string') {
    const text = entry.trim().toLowerCase();
    return text ? { text, enabled: true, source: 'imported', reason: '' } : null;
  }
  if (!entry || typeof entry !== 'object') return null;
  const text = String(entry.text || '').trim().toLowerCase();
  if (!text) return null;
  return {
    text,
    enabled: entry.enabled !== false,
    source: entry.source || 'manual',
    reason: String(entry.reason || ''),
  };
}

function normalizePatternEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (entry.kind === 'template' || entry.template) {
    const template = String(entry.template || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!template || !template.includes('*')) return null;
    return {
      id: entry.id || 'tpl:' + template,
      kind: 'template',
      template,
      label: entry.label || template,
      enabled: entry.enabled !== false,
      source: entry.source || 'manual',
      reason: String(entry.reason || ''),
    };
  }
  if (!BUILTIN_PATTERNS[entry.id]) return null;
  const def = BUILTIN_PATTERNS[entry.id];
  return {
    id: def.id,
    kind: def.kind,
    label: entry.label || def.label,
    maxPerReply: def.kind === 'punctuation'
      ? (Number.isFinite(entry.maxPerReply) ? entry.maxPerReply : def.defaultMaxPerReply)
      : undefined,
    enabled: entry.enabled !== false,
    source: entry.source || 'probe',
    reason: String(entry.reason || ''),
  };
}

function normalizeProfile(p) {
  if (!p || typeof p !== 'object' || !p.id) return null;
  const seen = new Set();
  const phrases = [];
  const addPhrase = (raw) => {
    const entry = normalizePhraseEntry(raw);
    if (!entry || seen.has(entry.text)) return;
    seen.add(entry.text);
    phrases.push(entry);
  };
  (p.phrases || []).forEach(addPhrase);
  // Non-destructive v1 migration: keep play.phrases if present.
  if (p.play && Array.isArray(p.play.phrases)) {
    p.play.phrases.forEach(addPhrase);
  }
  const patterns = (p.patterns || []).map(normalizePatternEntry).filter(Boolean);
  const dismissed = Array.isArray(p.dismissed)
    ? [...new Set(p.dismissed.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean))]
    : [];
  return {
    id: String(p.id),
    label: String(p.label || p.id),
    created_at: p.created_at || new Date().toISOString(),
    sample_count: Number(p.sample_count || 0),
    phrases,
    patterns,
    dismissed,
  };
}

export function normalize(data) {
  const profiles = Array.isArray(data?.profiles)
    ? data.profiles.map(normalizeProfile).filter(Boolean)
    : [];
  const active_id = profiles.some((p) => p.id === data?.active_id) ? data.active_id : null;
  return { version: 2, profiles, active_id };
}

function persist() {
  api.saveSlopProfiles(store.slopProfiles).catch((e) => console.error('failed to save slop profiles', e));
}

export function getProfiles() { return store.slopProfiles.profiles || []; }

export function getActiveProfile() {
  const id = store.slopProfiles.active_id;
  if (!id) return null;
  return getProfiles().find((p) => p.id === id) || null;
}

// Used by ladder-engine.js assembly templates (NOT injected into play chat).
export function profilePromptText() {
  const p = getActiveProfile();
  if (!p) return '';
  const active = (p.phrases || []).filter((x) => x.enabled).map((x) => x.text);
  if (!active.length) return '';
  return `Avoid these stock phrases: ${active.map((s) => `"${s}"`).join(', ')}.`;
}

export function setActiveProfile(id) {
  store.slopProfiles = { ...store.slopProfiles, active_id: id || null };
  persist();
}

export function upsertProfile(profile) {
  const clean = normalizeProfile(profile);
  if (!clean) return null;
  const list = getProfiles().filter((p) => p.id !== clean.id);
  list.push(clean);
  store.slopProfiles = { ...store.slopProfiles, profiles: list };
  persist();
  return clean;
}

export function updateProfile(id, patch) {
  const list = getProfiles().map((p) => (p.id === id ? normalizeProfile({ ...p, ...patch }) : p));
  store.slopProfiles = { ...store.slopProfiles, profiles: list };
  persist();
}

export function deleteProfile(id) {
  const list = getProfiles().filter((p) => p.id !== id);
  const active_id = store.slopProfiles.active_id === id ? null : store.slopProfiles.active_id;
  store.slopProfiles = { ...store.slopProfiles, profiles: list, active_id };
  persist();
}

export function createBlankProfile(label = '') {
  const profile = normalizeProfile({
    id: 'profile-' + Date.now(),
    label: (label || '').trim() || `Profile ${new Date().toLocaleDateString()}`,
    created_at: new Date().toISOString(),
    sample_count: 0,
    phrases: [],
    patterns: [],
    dismissed: [],
  });
  upsertProfile(profile);
  setActiveProfile(profile.id);
  return profile;
}

// ---- tokenization & phrase similarity ----

const STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'to', 'in', 'on', 'at', 'by', 'for', 'with', 'from', 'as', 'into',
  'through', 'over', 'under', 'between', 'against', 'out', 'up', 'down', 'off', 'about',
  'and', 'or', 'but', 'nor', 'so', 'yet', 'if', 'then', 'than', 'that', 'this', 'these', 'those',
  'it', 'its', 'he', 'him', 'his', 'she', 'her', 'hers', 'they', 'them', 'their', 'theirs',
  'you', 'your', 'yours', 'we', 'us', 'our', 'ours', 'i', 'me', 'my', 'mine',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did',
  'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might', 'must',
  'not', 'no', 'just', 'only', 'also', 'even', 'still', 'now', 'here', 'there', 'where', 'when',
  'what', 'which', 'who', 'whom', 'whose', 'how', 'why', 'all', 'some', 'any', 'each', 'every',
  'one', 'two', 'more', 'most', 'other', 'such', 'like', 'back', 'way', 'very', 'too',
  'said', 'says', 'asked', 'asks', 'told', 'tells',
]);

const NEGATIONS = new Set([
  'not', 'no', 'never', 'none', 'nothing', 'neither', 'nor', 'without', 'nobody', 'nowhere',
]);

function isNegation(word) {
  return NEGATIONS.has(word) || word.endsWith("n't");
}

// Lowercase word tokens keeping internal apostrophes (e.g. "didn't", "it's").
export function tokenize(text) {
  const m = String(text || '')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .match(/[a-z]+(?:'[a-z]+)?/g);
  return m || [];
}

// Word-level Levenshtein distance between two token arrays.
function wordLevenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  const prev = new Array(n + 1);
  const curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

// Similarity in [0, 1] between two phrase token arrays.
// Returns 0 immediately if negation polarity differs (e.g. "did" vs "didn't").
export function phraseSimilarity(aWords, bWords) {
  const aNeg = aWords.filter(isNegation).sort().join('|');
  const bNeg = bWords.filter(isNegation).sort().join('|');
  if (aNeg !== bNeg) return 0;

  const maxLen = Math.max(aWords.length, bWords.length);
  if (!maxLen) return 1;
  const levSim = 1 - wordLevenshtein(aWords, bWords) / maxLen;

  const setA = new Set(aWords);
  const setB = new Set(bWords);
  let inter = 0;
  for (const w of setA) if (setB.has(w)) inter++;
  const union = setA.size + setB.size - inter;
  const jaccard = union ? inter / union : 0;

  return 0.5 * levSim + 0.5 * jaccard;
}

// ---- analysis pass 1: cross-scene repetition ----

function isUsefulNGram(words) {
  // Must have at least one content word, and cannot start or end with a
  // pure glue word when it's a 2-gram (avoids "of the", "in his", etc.).
  const content = words.filter((w) => !STOPWORDS.has(w));
  if (content.length === 0) return false;
  if (words.length === 2 && (STOPWORDS.has(words[0]) || STOPWORDS.has(words[1]))) {
    return false;
  }
  if (words.length >= 3 && STOPWORDS.has(words[0]) && STOPWORDS.has(words[words.length - 1]) && content.length < 2) {
    return false;
  }
  return true;
}

export function findRepeatedPhrases(texts, opts = {}) {
  const total = texts.length;
  if (total < 2) return [];
  const source = opts.source || 'probe';
  const minDocs = opts.minDocs ?? (total <= 12
    ? Math.max(2, Math.ceil(total * 0.25))
    : Math.max(3, Math.ceil(total * 0.15)));

  // Count distinct documents containing each 2..5-gram.
  const docSets = new Map(); // phrase -> Set<docIndex>
  texts.forEach((t, docIdx) => {
    const words = tokenize(t);
    const seenInDoc = new Set();
    for (let n = 2; n <= 5; n++) {
      for (let i = 0; i <= words.length - n; i++) {
        const slice = words.slice(i, i + n);
        if (!isUsefulNGram(slice)) continue;
        const key = slice.join(' ');
        if (seenInDoc.has(key)) continue;
        seenInDoc.add(key);
        let set = docSets.get(key);
        if (!set) { set = new Set(); docSets.set(key, set); }
        set.add(docIdx);
      }
    }
  });

  // Keep candidates above document-frequency floor.
  let candidates = [];
  for (const [text, docs] of docSets.entries()) {
    if (docs.size >= minDocs) {
      candidates.push({ text, words: text.split(' '), docs });
    }
  }

  // Sort longest first, then highest doc frequency, for subsumption.
  candidates.sort((a, b) => b.words.length - a.words.length || b.docs.size - a.docs.size);

  // Drop shorter n-grams that are just fragments of a longer kept n-gram
  // appearing in essentially the same documents.
  const kept = [];
  for (const cand of candidates) {
    const subsumed = kept.some((k) =>
      k.words.length > cand.words.length &&
      k.text.includes(cand.text) &&
      k.docs.size >= cand.docs.size - 1
    );
    if (!subsumed) kept.push(cand);
  }

  // Collapse near-variants (e.g. "a faint smile" / "the faint smile")
  // using phraseSimilarity, keeping the higher-frequency surface form.
  kept.sort((a, b) => b.docs.size - a.docs.size || b.words.length - a.words.length);
  const clusters = [];
  for (const cand of kept) {
    const match = clusters.find((c) => phraseSimilarity(c.words, cand.words) >= 0.55);
    if (match) {
      for (const d of cand.docs) match.docs.add(d);
    } else {
      clusters.push({ text: cand.text, words: cand.words, docs: new Set(cand.docs) });
    }
  }

  clusters.sort((a, b) => b.docs.size - a.docs.size || b.words.length - a.words.length);
  return clusters.slice(0, opts.limit || 25).map((c) => ({
    text: c.text,
    enabled: true,
    source,
    reason: `${c.docs.size}/${total} replies`,
  }));
}

// ---- analysis pass 2: overuse vs. Reference Prose (Monroe log-odds) ----

// Monroe et al. (2008) log-odds ratio with an informative Dirichlet prior.
// Returns the z-score for term frequency in corpus A (model) vs B (reference).
export function logOddsZ(countA, totalA, countB, totalB, priorCount, priorTotal) {
  const alpha = Math.max(0.25, priorCount);
  const alpha0 = Math.max(alpha + 1, priorTotal);
  const denomA = Math.max(1, totalA + alpha0 - (countA + alpha));
  const denomB = Math.max(1, totalB + alpha0 - (countB + alpha));
  const delta = Math.log((countA + alpha) / denomA) - Math.log((countB + alpha) / denomB);
  const variance = 1 / (countA + alpha) + 1 / (countB + alpha);
  return delta / Math.sqrt(variance);
}

function countTerms(texts, maxN = 3) {
  const counts = new Map();
  const docCounts = new Map();
  let total = 0;

  for (const t of texts) {
    const words = tokenize(t);
    const seenInDoc = new Set();
    for (let i = 0; i < words.length; i++) {
      // Unigrams: content words of length >= 4
      const w = words[i];
      if (w.length >= 4 && !STOPWORDS.has(w)) {
        counts.set(w, (counts.get(w) || 0) + 1);
        total++;
        if (!seenInDoc.has(w)) {
          seenInDoc.add(w);
          docCounts.set(w, (docCounts.get(w) || 0) + 1);
        }
      }
      // 2..maxN-grams
      for (let n = 2; n <= maxN && i + n <= words.length; n++) {
        const slice = words.slice(i, i + n);
        if (!isUsefulNGram(slice)) continue;
        const key = slice.join(' ');
        counts.set(key, (counts.get(key) || 0) + 1);
        total++;
        if (!seenInDoc.has(key)) {
          seenInDoc.add(key);
          docCounts.set(key, (docCounts.get(key) || 0) + 1);
        }
      }
    }
  }
  return { counts, docCounts, total };
}

export function findOverusedItems(modelTexts, referenceTexts, opts = {}) {
  if (!modelTexts.length || !referenceTexts.length) return [];
  const minDocs = opts.minDocs ?? Math.min(3, Math.max(2, Math.ceil(modelTexts.length * 0.25)));
  const minZ = opts.minZ ?? 1.8;

  const model = countTerms(modelTexts, 3);
  const ref = countTerms(referenceTexts, 3);
  if (!model.total || !ref.total) return [];

  // Modest informative Dirichlet prior (5% of combined corpus) so rare
  // terms are smoothed without drowning out real overuse in small samples.
  const combinedTotal = model.total + ref.total;
  const priorScale = 0.05;

  const flagged = [];
  for (const [term, mCount] of model.counts.entries()) {
    const mDocs = model.docCounts.get(term) || 0;
    if (mDocs < minDocs || mCount < 3) continue;
    const rCount = ref.counts.get(term) || 0;
    const prior = Math.max(0.25, (mCount + rCount) * priorScale);
    const z = logOddsZ(mCount, model.total, rCount, ref.total, prior, Math.max(prior + 1, combinedTotal * priorScale));
    if (z >= minZ) {
      flagged.push({ term, mCount, rCount, mDocs, z });
    }
  }

  // Prefer multi-word phrases over their single-word sub-parts if both hit.
  flagged.sort((a, b) => b.z - a.z);
  return flagged.slice(0, opts.limit || 20).map((f) => ({
    text: f.term,
    enabled: true,
    source: 'overuse',
    reason: `${f.mCount}× model · ${f.rCount}× ref (z=${f.z.toFixed(1)})`,
  }));
}

// ---- analysis pass 3: punctuation & grammar patterns ----

function countPatternMatches(texts, regex) {
  let matches = 0;
  let words = 0;
  for (const t of texts) {
    words += tokenize(t).length;
    const re = new RegExp(regex.source, regex.flags);
    const m = String(t || '').match(re);
    if (m) matches += m.length;
  }
  return { matches, words, per1k: words ? (matches / words) * 1000 : 0 };
}

export function findOverusedPatterns(modelTexts, referenceTexts = [], opts = {}) {
  if (!modelTexts.length) return [];
  const hasRef = referenceTexts.length > 0;
  const source = opts.source || 'probe';
  const out = [];

  for (const def of Object.values(BUILTIN_PATTERNS)) {
    const m = countPatternMatches(modelTexts, def.regex);
    if (def.minCount && m.matches < def.minCount) continue;

    if (hasRef) {
      const r = countPatternMatches(referenceTexts, def.regex);
      const ratio = r.per1k > 0 ? m.per1k / r.per1k : Infinity;
      if (m.per1k >= def.rateFloorWithRef && ratio >= def.refRatio) {
        out.push({
          id: def.id,
          kind: def.kind,
          label: def.label,
          maxPerReply: def.kind === 'punctuation' ? def.defaultMaxPerReply : undefined,
          enabled: true,
          source,
          reason: `${m.per1k.toFixed(1)}/1k words vs ${r.per1k.toFixed(1)}/1k ref`,
        });
      }
    } else if (m.per1k >= def.rateFloorNoRef) {
      out.push({
        id: def.id,
        kind: def.kind,
        label: def.label,
        maxPerReply: def.kind === 'punctuation' ? def.defaultMaxPerReply : undefined,
        enabled: true,
        source,
        reason: `${m.per1k.toFixed(1)}/1k words (${m.matches}×)`,
      });
    }
  }
  return out;
}

// ---- analysis pass 3b: automatic slot-template discovery (* frames) ----
// Finds recurring 3-4 word phrase frames where one word varies across
// replies (e.g. "let out a *", "a * silence", "voice * with"). Only keeps
// frames that appear in multiple replies with at least 2 distinct fillers
// (exact repeats belong in phrases, not templates) and outpace Reference Prose.

export function compileTemplateRegex(template) {
  const clean = String(template || '').trim().replace(/\s+/g, ' ');
  if (!clean || !clean.includes('*')) return null;
  const parts = clean.split('*');
  let src = '';
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (seg) {
      src += escapeRegExp(seg).replace(/\\\s+|\s+/g, '\\s+');
    }
    if (i < parts.length - 1) {
      const next = parts[i + 1] || '';
      // If followed immediately by punctuation (e.g. "not *, but *"), allow a short clause.
      const clauseSlot = /^\s*[,.;:!?]/.test(next);
      src += clauseSlot ? "[^.,;!?\\n]{1,40}?" : "[a-z]+(?:'[a-z]+)?";
    }
  }
  const lead = /^[a-z0-9]/i.test(clean) ? '\\b' : '';
  const trail = /[a-z0-9*]$/i.test(clean) ? '\\b' : '';
  return new RegExp(`${lead}${src}${trail}`, 'gi');
}

function isUsefulTemplate(frameWords) {
  const anchors = frameWords.filter((w) => w !== '*');
  if (anchors.length < 2) return false;
  const contentAnchors = anchors.filter((w) => !STOPWORDS.has(w));
  if (contentAnchors.length >= 1) return true;
  // Allow a few strong structural pairs even without a content anchor.
  const joined = frameWords.join(' ');
  return /\bnot\b.*\bbut\b|\btoo\b.*\bto\b|\bmore\b.*\bthan\b/.test(joined);
}

export function findRepeatedTemplates(modelTexts, referenceTexts = [], opts = {}) {
  const total = modelTexts.length;
  if (total < 3) return [];
  const source = opts.source || 'probe';
  const minDocs = opts.minDocs ?? (total <= 12
    ? Math.max(3, Math.ceil(total * 0.25))
    : Math.max(3, Math.ceil(total * 0.15)));

  // frame -> { docs: Set<docIdx>, fillers: Set<string>, examples: Set<string>, totalMatches: number }
  const frames = new Map();
  let modelWords = 0;

  modelTexts.forEach((t, docIdx) => {
    const words = tokenize(t);
    modelWords += words.length;
    for (let n = 3; n <= 4; n++) {
      for (let i = 0; i <= words.length - n; i++) {
        const slice = words.slice(i, i + n);
        // Generate 1-slot frames: interior slots, or trailing slot on 4-grams (e.g. "let out a *").
        const slotPositions = n === 3 ? [1] : [1, 2, 3];
        for (const pos of slotPositions) {
          const filler = slice[pos];
          if (STOPWORDS.has(filler)) continue; // slot should carry real lexical variation
          const frame = slice.slice();
          frame[pos] = '*';
          if (!isUsefulTemplate(frame)) continue;
          const key = frame.join(' ');
          let rec = frames.get(key);
          if (!rec) {
            rec = { key, words: frame, docs: new Set(), fillers: new Set(), examples: new Set(), matches: 0 };
            frames.set(key, rec);
          }
          rec.docs.add(docIdx);
          rec.fillers.add(filler);
          if (rec.examples.size < 3) rec.examples.add(slice.join(' '));
          rec.matches++;
        }
      }
    }
  });

  // Filter to genuine variable templates (multiple docs + >=2 distinct fillers).
  let candidates = [];
  for (const rec of frames.values()) {
    if (rec.docs.size >= minDocs && rec.fillers.size >= 2) {
      candidates.push(rec);
    }
  }

  // If Reference Prose is enabled, drop frames that occur at normal human rates.
  if (referenceTexts.length && candidates.length) {
    const refWords = referenceTexts.reduce((n, t) => n + tokenize(t).length, 0);
    candidates = candidates.filter((c) => {
      const re = compileTemplateRegex(c.key);
      if (!re) return false;
      let refHits = 0;
      for (const rt of referenceTexts) {
        const m = String(rt || '').match(re);
        if (m) refHits += m.length;
      }
      const mRate = modelWords ? (c.matches / modelWords) * 1000 : 0;
      const rRate = refWords ? (refHits / refWords) * 1000 : 0;
      return rRate === 0 ? true : (mRate / rRate) >= 2.5;
    });
  }

  // Subsumption: prefer longer frames over shorter sub-frames covering the same docs.
  candidates.sort((a, b) => b.words.length - a.words.length || b.docs.size - a.docs.size || b.fillers.size - a.fillers.size);
  const kept = [];
  for (const cand of candidates) {
    const subsumed = kept.some((k) =>
      k.words.length > cand.words.length &&
      k.key.includes(cand.key) &&
      k.docs.size >= cand.docs.size - 1
    );
    if (!subsumed) kept.push(cand);
  }

  kept.sort((a, b) => b.docs.size - a.docs.size || b.fillers.size - a.fillers.size);
  return kept.slice(0, opts.limit || 15).map((c) => ({
    id: 'tpl:' + c.key,
    kind: 'template',
    template: c.key,
    label: c.key,
    enabled: true,
    source,
    reason: `${c.docs.size}/${total} replies · e.g. ${[...c.examples].map((e) => `"${e}"`).join(', ')}`,
  }));
}

// ---- unified corpus analysis & merge ----

export function analyzeCorpus(modelTexts, opts = {}) {
  const referenceTexts = opts.referenceTexts ?? getEnabledReferenceProse();
  const source = opts.source || 'probe';

  const repeated = findRepeatedPhrases(modelTexts, { source });
  const overused = findOverusedItems(modelTexts, referenceTexts);
  const builtinPatterns = findOverusedPatterns(modelTexts, referenceTexts, { source });
  const templates = findRepeatedTemplates(modelTexts, referenceTexts, { source });
  const patterns = [...builtinPatterns, ...templates];

  // Merge phrases, deduplicating by text (keep repetition reason first, append overuse if both).
  const byText = new Map();
  for (const item of repeated) byText.set(item.text, { ...item });
  for (const item of overused) {
    const existing = byText.get(item.text);
    if (existing) {
      existing.reason = `${existing.reason}; ${item.reason}`;
    } else {
      byText.set(item.text, { ...item });
    }
  }

  return {
    sample_count: modelTexts.length,
    phrases: [...byText.values()],
    patterns,
  };
}

export function mergeAnalysisIntoProfile(profileId, analysis) {
  const existing = getProfiles().find((p) => p.id === profileId);
  if (!existing) throw new Error('target profile not found');

  const dismissed = new Set(existing.dismissed || []);
  const phraseMap = new Map((existing.phrases || []).map((x) => [x.text, x]));
  let addedPhrases = 0;
  for (const item of analysis.phrases || []) {
    if (dismissed.has(item.text) || phraseMap.has(item.text)) continue;
    phraseMap.set(item.text, item);
    addedPhrases++;
  }

  const patternMap = new Map((existing.patterns || []).map((x) => [x.id, x]));
  let addedPatterns = 0;
  for (const pat of analysis.patterns || []) {
    if (dismissed.has('pattern:' + pat.id) || patternMap.has(pat.id)) continue;
    patternMap.set(pat.id, pat);
    addedPatterns++;
  }

  const updated = normalizeProfile({
    ...existing,
    sample_count: (existing.sample_count || 0) + (analysis.sample_count || 0),
    phrases: [...phraseMap.values()],
    patterns: [...patternMap.values()],
  });
  upsertProfile(updated);
  return { profile: updated, addedPhrases, addedPatterns };
}

// ---- probe runners (Quick + Interactive) ----

export async function runProbeReply(probe, playerAction) {
  const body = {
    messages: buildProbeMessages(probe, playerAction),
    temperature: 1,
    ...reasoningEffort(),
  };
  const reply = await api.completion(body);
  return String(reply || '').trim();
}

// Quick detect: fires play-register probes in parallel using each probe's
// defaultAction, analyzes the replies, and saves + activates the profile.
export async function detectSlopProfile(opts = {}) {
  const pack = getProbePack(opts.pack);
  const count = Math.min(pack.length, Math.max(4, opts.count || pack.length));
  const probes = pack.slice(0, count);
  pushBusy();
  try {
    let done = 0;
    opts.onProgress?.(0, probes.length);
    const replies = await Promise.all(probes.map(async (probe) => {
      const text = await runProbeReply(probe, probe.defaultAction);
      done++;
      opts.onProgress?.(done, probes.length);
      return text;
    }));
    const nonEmpty = replies.filter(Boolean);
    if (nonEmpty.length < 2) {
      throw new Error(`only ${nonEmpty.length} non-empty reply(s) returned by the model`);
    }
    const analysis = analyzeCorpus(nonEmpty, { source: 'probe' });
    const profile = normalizeProfile({
      id: 'profile-' + Date.now(),
      label: (opts.label || '').trim() || `Profile ${new Date().toLocaleDateString()}`,
      created_at: new Date().toISOString(),
      sample_count: nonEmpty.length,
      phrases: analysis.phrases,
      patterns: analysis.patterns,
      dismissed: [],
    });
    upsertProfile(profile);
    setActiveProfile(profile.id);
    return profile;
  } finally {
    popBusy();
  }
}

// Play-transcript analysis: pulls saved assistant messages for the chosen
// model name(s), runs the exact same analyzer, and merges into target profile.
export async function detectPlayProfile(opts = {}) {
  const { profileId, models } = opts;
  if (!profileId) throw new Error('no target profile chosen');
  if (!models || !models.length) throw new Error('select at least one model name');

  const transcripts = await api.getPlayTranscripts(models);
  const texts = [];
  for (const t of transcripts || []) {
    for (const m of t.messages || []) {
      // /api/play-transcripts already filters to assistant messages and
      // returns { content, model } (no role field).
      const content = String(m?.content || '').trim();
      if (content) texts.push(content);
    }
  }
  if (texts.length < 2) {
    throw new Error(`found only ${texts.length} assistant reply(s) for the selected model(s) — need at least 2`);
  }
  const analysis = analyzeCorpus(texts, { source: 'play' });
  const result = mergeAnalysisIntoProfile(profileId, analysis);
  return { ...result, messageCount: texts.length, adventureCount: (transcripts || []).length };
}

// ---- mechanical scanner & post-hoc repair ----

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Scan text against the active profile's enabled phrases and patterns.
// Returns structured hits: [{ kind, label, match, start, end }].
export function scanText(text, profile = getActiveProfile()) {
  if (!profile || !text) return [];
  const hits = [];

  // 1. Enabled phrases (word-boundary case-insensitive match)
  for (const entry of profile.phrases || []) {
    if (!entry.enabled || !entry.text) continue;
    const re = new RegExp(`\\b${escapeRegExp(entry.text)}\\b`, 'gi');
    let m;
    while ((m = re.exec(text)) !== null) {
      hits.push({
        kind: 'phrase',
        label: entry.text,
        match: m[0],
        start: m.index,
        end: m.index + m[0].length,
      });
    }
  }

  // 2. Enabled patterns (punctuation excess, grammar templates, & * slot templates)
  for (const pat of profile.patterns || []) {
    if (!pat.enabled) continue;
    if (pat.kind === 'template' && pat.template) {
      const re = compileTemplateRegex(pat.template);
      if (!re) continue;
      let m;
      while ((m = re.exec(text)) !== null) {
        hits.push({
          kind: 'template',
          label: pat.label || pat.template,
          match: m[0],
          start: m.index,
          end: m.index + m[0].length,
        });
      }
      continue;
    }
    const def = BUILTIN_PATTERNS[pat.id];
    if (!def) continue;
    const re = new RegExp(def.regex.source, def.regex.flags);
    const found = [];
    let m;
    while ((m = re.exec(text)) !== null) {
      found.push({ match: m[0], start: m.index, end: m.index + m[0].length });
    }
    if (def.kind === 'punctuation') {
      const limit = Number.isFinite(pat.maxPerReply) ? pat.maxPerReply : def.defaultMaxPerReply;
      // Only flag occurrences beyond the allowed per-reply limit.
      for (const f of found.slice(limit)) {
        hits.push({ kind: 'punctuation', label: pat.label, ...f });
      }
    } else {
      for (const f of found) {
        hits.push({ kind: 'grammar', label: pat.label, ...f });
      }
    }
  }

  hits.sort((a, b) => a.start - b.start);
  return hits;
}

// Apply a list of { find, replace } edits sequentially, tracking the exact
// output span of every applied edit and keeping earlier spans shifted if a
// later edit lands before them.
// Returns { text, applied, spans, steps }.
export function applyEdits(text, edits) {
  let out = text;
  let applied = 0;
  const spans = [];
  const steps = []; // exact sequential edit ops for shifting external highlights

  for (const { find, replace } of edits || []) {
    if (!find || typeof replace !== 'string') continue;
    const re = new RegExp(escapeRegExp(find), 'i');
    const m = re.exec(out);
    if (!m) continue;
    let pos = m.index;
    const orig = m[0];
    let oldLen = orig.length;
    let rep = replace;
    if (orig === rep) continue;

    // When an edit deletes a word (replace is empty or whitespace-only),
    // consume an adjacent space so we never leave double spaces ("  ") or
    // a space before punctuation (" ,", " .").
    if (rep.trim() === '') {
      const before = pos > 0 ? out[pos - 1] : '';
      const after = pos + oldLen < out.length ? out[pos + oldLen] : '';
      rep = '';
      if (before === ' ' && after === ' ') {
        oldLen += 1; // absorb the trailing space, keep the leading one
      } else if (before === ' ' && /[.,;:!?]/.test(after)) {
        pos -= 1;
        oldLen += 1; // absorb the space before punctuation
      } else if (before === '' && after === ' ') {
        oldLen += 1; // absorb leading space at start of string
      }
    } else {
      // Guard against accidental double spaces at either splice boundary.
      if (rep.startsWith(' ') && pos > 0 && out[pos - 1] === ' ') rep = rep.slice(1);
      if (rep.endsWith(' ') && pos + oldLen < out.length && out[pos + oldLen] === ' ') rep = rep.slice(0, -1);
    }

    const newLen = rep.length;
    out = out.slice(0, pos) + rep + out.slice(pos + oldLen);
    applied++;
    steps.push({ pos, oldLen, newLen });
    shiftHighlightsInPlace(spans, pos, oldLen, newLen);
    if (newLen > 0) {
      spans.push({
        start: pos,
        end: pos + newLen,
        original: orig,
        replacement: rep,
      });
    }
  }
  return { text: out, applied, spans, steps };
}

function shiftHighlightsInPlace(list, pos, oldLen, newLen) {
  const delta = newLen - oldLen;
  for (let i = list.length - 1; i >= 0; i--) {
    const hl = list[i];
    if (pos + oldLen <= hl.start) {
      hl.start += delta;
      hl.end += delta;
    } else if (pos < hl.end) {
      // Edit overlapped this earlier highlight — drop it; the new span replaces it.
      list.splice(i, 1);
    }
  }
}

export function hasActiveEnforcement(profile = getActiveProfile()) {
  if (!profile) return false;
  return (profile.phrases || []).some((p) => p.enabled && p.text)
    || (profile.patterns || []).some((p) => p.enabled);
}

// Find the first completed hit in streaming text that hasn't already been
// skipped. Waits for a non-word character after a word-ending hit so we
// never halt mid-token while a longer word is still streaming.
export function findHaltHit(text, profile = getActiveProfile(), skippedKeys = null) {
  const hits = scanText(text, profile);
  for (const hit of hits) {
    const key = `${hit.kind}:${hit.label}:${hit.start}`;
    if (skippedKeys && skippedKeys.has(key)) continue;
    if (hit.kind !== 'punctuation') {
      if (hit.end >= text.length) continue;
      if (/[a-zA-Z0-9']/.test(text[hit.end])) continue;
    }
    return { ...hit, key };
  }
  return null;
}

// Split text into plain and highlighted segments for rendering in the
// play transcript. Clamps bounds and resolves any overlap cleanly.
export function highlightSegments(text, highlights) {
  const str = String(text || '');
  if (!highlights || !highlights.length) return str ? [{ text: str, highlight: null }] : [];
  const valid = highlights
    .map((h) => ({
      ...h,
      start: Math.max(0, Math.min(str.length, h.start | 0)),
      end: Math.max(0, Math.min(str.length, h.end | 0)),
    }))
    .filter((h) => h.end > h.start)
    .sort((a, b) => a.start - b.start || b.end - a.end);

  const out = [];
  let cursor = 0;
  for (const h of valid) {
    if (h.start < cursor) continue;
    if (h.start > cursor) out.push({ text: str.slice(cursor, h.start), highlight: null });
    out.push({ text: str.slice(h.start, h.end), highlight: h });
    cursor = h.end;
  }
  if (cursor < str.length) out.push({ text: str.slice(cursor), highlight: null });
  return out;
}

const EDITS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    edits: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          find: { type: 'string' },
          replace: { type: 'string' },
        },
        required: ['find', 'replace'],
      },
    },
  },
  required: ['edits'],
};

async function repairCall(text, hits, contextText, opts = {}) {
  pushBusy();
  try {
    const items = [];
    const seen = new Set();
    for (const h of hits) {
      const line = h.kind === 'phrase'
        ? `"${h.match}"`
        : `"${h.match}" (${h.label})`;
      if (!seen.has(line)) { seen.add(line); items.push('- ' + line); }
    }
    const body = {
      messages: [{
        role: 'user',
        content:
          `The text contains stock phrases or overused patterns this model falls into (listed below). ` +
          `For each item, first judge whether that occurrence is genuinely habit language in context. ` +
          `If a word or phrase is being used in its plain literal sense (an ordinary body part, object, ` +
          `or physical fact), SKIP it: leaving it untouched is better than forcing an awkward swap. ` +
          `An empty edits list is a valid answer.\n\n` +
          `When an occurrence does need fixing:\n` +
          `- Prefer cutting filler words or empty intensifiers outright (adjusting surrounding spaces ` +
          `or capitalization) instead of swapping in a synonym.\n` +
          `- For stacked adjectives, drop one of the adjectives or use a plain verb rather than ` +
          `replacing both with two new adjectives.\n` +
          `- For punctuation fixes, split into plain sentences or rephrase simply — do not swap one ` +
          `mark for a semicolon or em-dash.\n` +
          `- Never replace a plain word with a fancier or more literary synonym.\n` +
          `- "find" must be copied verbatim from the text (include a few surrounding words when ` +
          `deleting a word or fixing punctuation/grammar so the match is unambiguous); "replace" must ` +
          `fit the sentence naturally. Change nothing else and invent no new content.\n\n` +
          (contextText ? `Context:\n${contextText}\n\n` : '') +
          `Text:\n${text}\n\n` +
          `Items to check/replace:\n${items.join('\n')}`,
      }],
      response_format: responseFormat(EDITS_SCHEMA, 'slop_edits'),
      temperature: 1,
      ...reasoningEffort(),
    };
    opts.onCallStart?.();
    const raw = (opts.onDelta || opts.onReasoning)
      ? await api.streamChat(body, opts.onDelta, opts.onReasoning)
      : await api.completion(body);
    const parsed = safeParse(raw, null);
    return parsed && Array.isArray(parsed.edits) ? parsed.edits : null;
  } finally {
    popBusy();
  }
}

// Post-hoc enforcement pass (used by ladder assembly; also reusable anywhere).
export async function enforceProfile(text, contextText = '', opts = {}) {
  const profile = getActiveProfile();
  if (!profile) return { active: false, text, hits: [], repaired: 0, remaining: [], spans: [], steps: [] };
  const hitObjs = scanText(text, profile);
  const hits = hitObjs.map((h) => h.match);
  if (!hitObjs.length) return { active: true, text, hits: [], repaired: 0, remaining: [], spans: [], steps: [] };
  const edits = await repairCall(text, hitObjs, contextText, opts);
  if (!edits || !edits.length) return { active: true, text, hits, repaired: 0, remaining: hits, spans: [], steps: [] };
  const { text: repaired, applied, spans, steps } = applyEdits(text, edits);
  const remaining = scanText(repaired, profile).map((h) => h.match);
  return { active: true, text: repaired, hits, repaired: applied, remaining, spans, steps };
}

// Mid-stream repair for play: streams tokens normally, halts cleanly the
// instant a completed slop hit lands, runs a targeted repair on the text so
// far, updates the live transcript with the repaired span highlighted, and
// continues generation from the repaired prefix.
const MAX_STREAM_STOPS = 6;
const MAX_STREAM_ROUNDS = 16;

export async function streamWithRepair(prefixMessages, params, opts = {}) {
  const { onUpdate, onMeta, contextText = '', signal } = opts;
  const profile = getActiveProfile();
  const active = hasActiveEnforcement(profile);

  let partial = '';
  let repaired = 0;
  let stops = 0;
  const highlights = [];
  const skippedKeys = new Set();

  const applyRepairToPartial = (rep, hitLabel) => {
    for (const step of rep.steps || []) {
      shiftHighlightsInPlace(highlights, step.pos, step.oldLen, step.newLen);
    }
    for (const sp of rep.spans || []) {
      highlights.push({
        start: sp.start,
        end: sp.end,
        original: sp.original,
        replacement: sp.replacement,
        label: hitLabel || '',
      });
    }
    partial = rep.text;
    repaired += rep.repaired;
  };

  for (let round = 0; round < MAX_STREAM_ROUNDS; round++) {
    const before = partial;
    let halt = null;
    const canHalt = active && stops < MAX_STREAM_STOPS;
    const messages = round === 0
      ? prefixMessages
      : [...prefixMessages, { role: 'assistant', content: partial }];

    const full = await api.streamChat(
      { ...params, messages },
      (piece, soFar) => {
        const whole = before + soFar;
        onUpdate?.(whole, highlights, null);
      },
      null,
      onMeta,
      signal,
      canHalt
        ? (soFar) => {
          const hit = findHaltHit(before + soFar, profile, skippedKeys);
          if (!hit) return false;
          halt = hit;
          return true;
        }
        : null,
    );

    partial = before + full;
    if (!halt) break; // finished naturally

    stops++;
    emit('slop:repair:start', halt);
    onUpdate?.(partial, highlights, halt);

    let rep;
    try {
      rep = await enforceProfile(partial, contextText, {});
    } finally {
      emit('slop:repair:end');
    }

    if (rep.repaired > 0) {
      applyRepairToPartial(rep, halt.label);
      onUpdate?.(partial, highlights, null);
      // If the exact halted occurrence survived anyway, mark it skipped so we don't loop on it.
      const stillThere = findHaltHit(partial, profile, skippedKeys);
      if (stillThere && stillThere.key === halt.key) skippedKeys.add(halt.key);
    } else {
      // Repair model judged this occurrence literal/acceptable — skip this span and keep going.
      skippedKeys.add(halt.key);
      onUpdate?.(partial, highlights, null);
    }
  }

  // Final safety-net check for any hit that landed right at the end of the reply.
  if (active) {
    const finalHit = scanText(partial, profile).filter((h) => !skippedKeys.has(`${h.kind}:${h.label}:${h.start}`));
    if (finalHit.length) {
      emit('slop:repair:start', finalHit[0]);
      onUpdate?.(partial, highlights, finalHit[0]);
      let rep;
      try {
        rep = await enforceProfile(partial, contextText, {});
      } finally {
        emit('slop:repair:end');
      }
      if (rep.repaired > 0) {
        applyRepairToPartial(rep, finalHit[0].label);
        onUpdate?.(partial, highlights, null);
      } else {
        onUpdate?.(partial, highlights, null);
      }
    }
  }

  return {
    text: partial,
    repaired,
    highlights,
    stops,
  };
}
