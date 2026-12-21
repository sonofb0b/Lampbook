// User-curated "creative library": reusable content that shapes AI
// generation, aimed directly at the "LLM slop" problem - the tendency to
// converge on the same adjectives, tropes, and phrasing across separate
// generations. Four pieces:
//
//   voices        - full prose-style definitions (technique + an exemplar
//                   line of prose). Single-select: one active voice at a
//                   time, or none. Injected into BOTH entity generation
//                   prompts and the chat system prompt, because the prose
//                   the user actually reads is the transcript.
//   openings      - curated sample opening scenes. The adventure ladder's
//                   assembly writes the opening narration "in the manner
//                   of" a few randomly chosen enabled samples - their
//                   person, tense, rhythm, and shape, NEVER their content.
//                   This is the working style lever for openings: models
//                   imitate example prose far more reliably than they
//                   follow style instructions.
//   directives    - short one-line style rules, multi-select, joined into
//                   the same prompts.
// Version note: the on-disk file is version 3 (openings added in v3; a
// v2 file migrates with all curated sections intact and openings seeded).
//   seed groups   - simple word pools. Two words are drawn per generation
//                   and fused into one seed phrase ("aqua hills",
//                   "velvet revolts") that flavors the result without
//                   dictating it. Recently drawn words are avoided, so
//                   long play doesn't loop through the same seeds.
//   refinement    - two-phase steps. The optional `find` pass quotes
//     steps        problems (schema-constrained list); the `apply` pass
//                  fixes ONLY those findings, word for word elsewhere.
//                  Empty findings skip the step entirely - a clean draft
//                  never gets churned by a blind rewrite pass.
//
// Backend-persisted (single file via /api/creative-library), not
// localStorage - loadCreativeLibrary() pulls it into store.creativeLibrary
// once at boot, and every get/set below reads/writes that in-memory copy
// synchronously, matching the app's memory-first/disk-second pattern.
// Every set fires an async save in the background; nothing here blocks
// on the network, and callers never need to await anything.
//
// setVoices/setDirectives/setSeedGroups/setRefinementSteps update
// store.creativeLibrary DIRECTLY rather than through store.js's
// setCreativeLibrary (which emits 'creative-library:changed'). That
// event exists so the panel can pick up the real data once the initial
// async load resolves - it deliberately does NOT fire on every in-panel
// edit, because the panel already reflects its own edits in the DOM as
// they happen, and re-emitting on every keystroke (a text input's
// oninput calls a setter on every character) would trigger a full
// re-render mid-edit and steal focus from whatever the user is typing
// into.
//
// Versioning: the on-disk shape is versioned. A version-3 file is used
// as-is; a version-2 file migrates with curated sections intact and the
// openings bank seeded; a legacy file (version-1, from before
// voices/two-phase steps) is migrated section by section - and any section still exactly matching
// the old shipped stock defaults is replaced with the new stock rather
// than migrated, so untouched installs land on the new defaults while
// genuinely customized content survives.

import { api } from './api.js';
import { store, setCreativeLibrary } from './store.js';
import { DEFAULT_OPENINGS } from './opening-samples.js';

export async function loadCreativeLibrary() {
  let lib = {};
  try {
    lib = await api.getCreativeLibrary();
  } catch (e) {
    console.error('failed to load creative library from backend, using defaults', e);
  }
  const seeded = normalize(lib);
  setCreativeLibrary(seeded);
  // Persist the migrated/seeded result so the backend file is version 2
  // from here on - a harmless no-op on every subsequent load.
  try {
    await api.saveCreativeLibrary(seeded);
  } catch (e) {
    console.error('failed to persist creative library', e);
  }
}

// Shipped defaults are copied in, never handed out by reference: the
// panels edit their lists in place (push/splice), and mutating a default
// array would also destroy the master copy Restore defaults reads from.
function clone(x) {
  return JSON.parse(JSON.stringify(x));
}

function normalize(lib) {
  if (lib.version === 4 || lib.version === 3 || lib.version === 2) {
    // An explicit empty list means the user deleted every entry in that
    // section - keep it empty. Only a missing field (a file written
    // before that section existed) gets the shipped defaults. Deleted
    // defaults come back through Restore defaults, not on reload.
    return {
      version: 4,
      voices: Array.isArray(lib.voices) ? clone(lib.voices) : clone(DEFAULT_VOICES),
      directives: Array.isArray(lib.directives) ? clone(lib.directives) : clone(DEFAULT_DIRECTIVES),
      seed_groups: Array.isArray(lib.seed_groups) ? clone(lib.seed_groups) : clone(DEFAULT_SEED_GROUPS),
      refinement_steps: healRefinementSteps(Array.isArray(lib.refinement_steps) ? clone(lib.refinement_steps) : clone(DEFAULT_REFINEMENT_STEPS)),
      openings: Array.isArray(lib.openings) ? clone(lib.openings) : clone(DEFAULT_OPENINGS),
      reference_prose: Array.isArray(lib.reference_prose) ? clone(lib.reference_prose) : [],
    };
  }

  // Legacy file (or fresh install): decide per section whether it is
  // still stock (replace with the new stock) or customized (migrate).
  const stockSnippets = sig(lib.style_snippets, (s) => `${s.id}:${s.text}`) === sig(LEGACY_STYLE_SNIPPETS, (s) => `${s.id}:${s.text}`);
  const stockSeeds = sig(lib.seed_groups, (g) => `${g.id}:${(g.elements || []).join(',')}`) === sig(LEGACY_SEED_GROUPS, (g) => `${g.id}:${(g.elements || []).join(',')}`);
  const stockSteps = sig(lib.refinement_steps, (s) => `${s.id}:${s.instruction || s.apply}`) === sig(LEGACY_REFINEMENT_STEPS, (s) => `${s.id}:${s.instruction || s.apply}`);

  const directives = stockSnippets
    ? clone(DEFAULT_DIRECTIVES)
    : (lib.style_snippets || []).map((s) => ({ id: s.id, label: s.label, text: s.text, enabled: s.enabled }));
  const seed_groups = stockSeeds ? clone(DEFAULT_SEED_GROUPS) : clone(lib.seed_groups || []);
  const refinement_steps = stockSteps
    ? clone(DEFAULT_REFINEMENT_STEPS)
    : healRefinementSteps((lib.refinement_steps || []).map((s) => ({ id: s.id, label: s.label, enabled: s.enabled, find: '', apply: s.instruction })));

  return {
    version: 4,
    voices: Array.isArray(lib.voices) ? clone(lib.voices) : clone(DEFAULT_VOICES),
    directives: directives?.length ? directives : clone(DEFAULT_DIRECTIVES),
    seed_groups: seed_groups?.length ? seed_groups : clone(DEFAULT_SEED_GROUPS),
    refinement_steps: refinement_steps?.length ? refinement_steps : clone(DEFAULT_REFINEMENT_STEPS),
    openings: Array.isArray(lib.openings) ? clone(lib.openings) : clone(DEFAULT_OPENINGS),
    reference_prose: Array.isArray(lib.reference_prose) ? clone(lib.reference_prose) : [],
  };
}

// ---- reference prose ----

export function getReferenceProse() { return store.creativeLibrary.reference_prose || []; }
export function setReferenceProse(list) {
  store.creativeLibrary = { ...store.creativeLibrary, reference_prose: list };
  persist();
}
export function getEnabledReferenceProse() {
  return getReferenceProse()
    .filter((r) => r && r.enabled && String(r.text || '').trim())
    .map((r) => String(r.text).trim());
}

// ---- openings ----

export function getOpenings() { return store.creativeLibrary.openings || []; }
export function setOpenings(list) {
  store.creativeLibrary = { ...store.creativeLibrary, openings: list };
  persist();
}

// The adventure assembly's style lever: a few distinct enabled samples,
// chosen by client RNG so successive assembly rerolls see different
// exemplars (and don't overfit one sample's content).
export function pickOpeningSamples(count = 3) {
  const pool = (store.creativeLibrary.openings || []).filter((o) => o.enabled && o.text && o.text.trim());
  const out = [];
  for (let i = 0; i < count && pool.length; i++) {
    out.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0].text.trim());
  }
  return out.map((t, i) => `--- Sample opening ${i + 1} ---\n${t}`).join('\n\n');
}

// Self-repair for a broken intermediate state that shipped in some data
// files: steps carrying the v2 ids but with EMPTY find AND apply text (a
// file written between the v1->v2 rename and the text being added). Such
// steps are no-ops at generation time - refineDraft() would send a prompt
// with no instruction - so any default-id step with both fields blank gets
// its shipped text restored. Deliberate blanking is not a use case (that
// is what the enabled checkbox is for), so nothing of value is lost.
// Customized steps (either field non-empty) are left untouched.
function healRefinementSteps(steps) {
  const defaultsById = new Map(DEFAULT_REFINEMENT_STEPS.map((d) => [d.id, d]));
  return (steps || []).map((s) => {
    const d = defaultsById.get(s.id);
    if (!d) return s;
    if (!String(s.find || '').trim() && !String(s.apply || '').trim()) {
      return { ...s, label: s.label || d.label, find: d.find, apply: d.apply };
    }
    return s;
  });
}

function sig(list, keyFn) {
  return (list || []).map(keyFn).sort().join('|');
}

function persist() {
  api.saveCreativeLibrary(store.creativeLibrary).catch((e) => console.error('failed to save creative library', e));
}

// ---- voices ----

export function getVoices() { return store.creativeLibrary.voices || []; }
export function setVoices(list) {
  store.creativeLibrary = { ...store.creativeLibrary, voices: list };
  persist();
}

// The active voice rendered as prompt text. Exactly one voice may be
// enabled; none enabled = no style injection. The exemplar line matters
// as much as the technique text - models imitate example prose far more
// reliably than they follow adjectives.
export function voicePromptText() {
  const v = getVoices().find((x) => x.enabled);
  if (!v || !v.text) return '';
  const ex = v.example ? `\nVoice exemplar: "${v.example}"` : '';
  return `Prose voice: ${v.text}${ex}`;
}

// ---- directives ----

export function getDirectives() { return store.creativeLibrary.directives || []; }
export function setDirectives(list) {
  store.creativeLibrary = { ...store.creativeLibrary, directives: list };
  persist();
}

export function directivesPromptText() {
  const enabled = getDirectives().filter((s) => s.enabled).map((s) => s.text).filter(Boolean);
  return enabled.length ? `Style rules: ${enabled.join(' ')}` : '';
}

// ---- seed groups ----

export function getSeedGroups() { return store.creativeLibrary.seed_groups || []; }
export function setSeedGroups(list) {
  store.creativeLibrary = { ...store.creativeLibrary, seed_groups: list };
  persist();
}

// Words drawn recently are deprioritized until the pool is exhausted, so
// repeated generations don't loop through the same handful of words.
let recentSeedWords = [];
const MAX_RECENT_SEED_WORDS = 48;

function pickSeedWords(count = 2, record = true) {
  const pool = getSeedGroups()
    .filter((g) => g.enabled)
    .flatMap((g) => g.elements || [])
    .map((e) => String(e || '').trim())
    .filter(Boolean);
  if (!pool.length) return null;

  const fresh = pool.filter((w) => !recentSeedWords.includes(w));
  const source = fresh.length >= count ? fresh : pool;

  const remaining = [...source];
  const picks = [];
  for (let i = 0; i < count && remaining.length; i++) {
    picks.push(remaining.splice(Math.floor(Math.random() * remaining.length), 1)[0]);
  }
  if (record) {
    picks.forEach((w) => recentSeedWords.push(w));
    if (recentSeedWords.length > MAX_RECENT_SEED_WORDS) {
      recentSeedWords = recentSeedWords.slice(-MAX_RECENT_SEED_WORDS);
    }
  }
  return picks.length ? picks : null;
}

// Note on the phrasing: nothing here is "optional" or "if it fits" - an
// LLM treats optional instructions as ignorable ones. Instead the seed
// is mandated ("make it the signature") with a hard boundary ("the seed
// decides flavor, not substance"), which keeps the seed shaping the
// result without letting it override the user's request or context.
// Split out so interfaces that SHOW the phrase first (the Conjure setup,
// the ladder wizard's Modifications section) can build the instruction
// around the exact phrase the user saw, instead of drawing a different
// one behind their back.
export function seedInstructionFor(phrase) {
  return (
    `Seed phrase: "${phrase}". Fuse the two seed words into one signature image (reorder them if ` +
    `it reads better) and make that image the signature of the result - its imagery, atmosphere, and theming ` +
    `grow out of it. The user's request and the provided context decide what the result IS; the seed decides ` +
    `its flavor, not its substance. Read the seed as atmosphere, never as a literal object that must appear.`
  );
}

export function seedPromptText() {
  const picks = pickSeedWords(2);
  if (!picks) return '';
  return seedInstructionFor(picks.join(' '));
}

// Fold an already-drawn preview phrase into the recent-words rotation.
// seedPromptText picks and records in one step; a shown-first phrase is
// the reverse order - drawn (unrecorded) by sampleSeedPhrase, recorded
// here when it is actually put to use.
export function recordSeedPhrase(phrase) {
  const words = String(phrase || '').split(/\s+/).map((w) => w.trim()).filter(Boolean);
  if (!words.length) return;
  recentSeedWords.push(...words);
  if (recentSeedWords.length > MAX_RECENT_SEED_WORDS) {
    recentSeedWords = recentSeedWords.slice(-MAX_RECENT_SEED_WORDS);
  }
}

// A preview phrase drawn WITHOUT recording - used by the onboarding flow
// to show the user what the seed mechanism produces. Never affects the
// recent-word rotation real generations use.
export function sampleSeedPhrase() {
  const picks = pickSeedWords(2, false);
  return picks ? picks.join(' ') : null;
}

// ---- refinement steps ----

export function getRefinementSteps() { return store.creativeLibrary.refinement_steps || []; }
export function setRefinementSteps(list) {
  store.creativeLibrary = { ...store.creativeLibrary, refinement_steps: list };
  persist();
}
export function getEnabledRefinementSteps() { return getRefinementSteps().filter((s) => s.enabled); }

// ---- shipped defaults: lookup & restore ----
// Deleting a built-in entry removes it from the saved library, so these
// helpers exist to detect what is missing and put it back. Keyed by the
// same section names the library surfaces use. Reference prose has no
// shipped defaults (the list is entirely user-written).

const DEFAULTS_BY_SECTION = {
  voices: () => DEFAULT_VOICES,
  directives: () => DEFAULT_DIRECTIVES,
  seeds: () => DEFAULT_SEED_GROUPS,
  openings: () => DEFAULT_OPENINGS,
  refine: () => DEFAULT_REFINEMENT_STEPS,
};

const ITEMS_BY_SECTION = {
  voices: () => getVoices(),
  directives: () => getDirectives(),
  seeds: () => getSeedGroups(),
  openings: () => getOpenings(),
  refine: () => getRefinementSteps(),
};

const SETTERS_BY_SECTION = {
  voices: setVoices,
  directives: setDirectives,
  seeds: setSeedGroups,
  openings: setOpenings,
  refine: setRefinementSteps,
};

// The shipped entries for a section, or [] for sections with none.
export function sectionDefaults(section) {
  const get = DEFAULTS_BY_SECTION[section];
  return get ? get() : [];
}

// How many shipped entries are currently missing from a section (i.e.
// deleted by the user). Drives the Restore defaults button.
export function missingDefaultCount(section) {
  if (!store.creativeLibrary.version) return 0; // library not loaded yet
  const defaults = sectionDefaults(section);
  if (!defaults.length) return 0;
  const present = new Set((ITEMS_BY_SECTION[section]?.() || []).map((x) => x.id));
  return defaults.filter((d) => !present.has(d.id)).length;
}

// Re-adds every shipped default whose id is missing. Existing entries
// are left exactly as they are (edited defaults keep their edits), and
// missing ones are appended in shipped order. Returns how many came back.
export function restoreSectionDefaults(section) {
  if (!store.creativeLibrary.version) return 0;
  const defaults = sectionDefaults(section);
  const set = SETTERS_BY_SECTION[section];
  const get = ITEMS_BY_SECTION[section];
  if (!defaults.length || !set || !get) return 0;
  const items = get();
  const present = new Set(items.map((x) => x.id));
  const missing = defaults.filter((d) => !present.has(d.id)).map(clone);
  if (!missing.length) return 0;
  // Mutate in place rather than assigning a new array: the panels hold
  // the list they got from the getter and re-render from it after every
  // edit, so swapping in a fresh array would leave them looking at the
  // old list.
  items.push(...missing);
  set(items);
  return missing.length;
}

// ============================================================================
// Shipped defaults (version 2)
// ============================================================================

const DEFAULT_VOICES = [
  { id: 'cosmic-dread', label: 'Cosmic dread', enabled: false,
    text: 'Write in the tradition of cosmic horror: formal, faintly archaic diction; dread that accumulates through implication rather than shock; the ordinary rendered with quiet wrongness; sentences that gather speed toward a revelation and then flinch from it.',
    example: 'The tide had withdrawn far past any line the charts allowed, and the shapes it left on the flats were, as near as Mrs. Petherbridge could say, the idea of a star rather than a star itself.' },
  { id: 'hardboiled', label: 'Hardboiled', enabled: false,
    text: 'Write hardboiled: short declarative sentences, world-weary wit, cynicism worn like a coat; emotion shown through gesture and understatement, never named; metaphors drawn from the street, the office, the cheap end of town.',
    example: 'She had the kind of smile you pay for by the hour. The office smelled like the last honest thing in it had died in the ashtray, and I poured two fingers and waited for the lie.' },
  { id: 'lurid-pulp', label: 'Lurid pulp', enabled: false,
    text: 'Write lurid pulp: muscular verbs and saturated color; danger on every page; atmosphere thick with incense, rust, and blood; characters defined by what they do, and momentum over reflection.',
    example: 'The corridor breathed out spice-smoke and old murder. Korvo went in anyway, knife low, because behind that door was the one thing left in the world he had not yet failed.' },
  { id: 'whimsy', label: 'Whimsy', enabled: false,
    text: 'Write with whimsical warmth: small impossibilities treated as ordinary; delight in everyday things turned sideways; kindness as a narrative force; sentences that amble and then land softly.',
    example: 'The letterbox was humming the town anthem again, which meant either the postman was early or the mailbox had opinions about Tuesdays. Miss Vell ruled out the postman; it was Wednesday.' },
  { id: 'grimdark', label: 'Grimdark', enabled: false,
    text: 'Write grimdark: cold, controlled, unsparing; consequences are permanent, victories cost, the world is indifferent to merit; dark humor as the only pressure valve.',
    example: 'They burned the bridge behind them, which the sergeant called strategy and the men called mercy: it meant no one would ever have to walk back the way they came.' },
  { id: 'cozy-hearth', label: 'Cozy hearth', enabled: false,
    text: 'Write cozy: stakes that are small and human, warmth as the point; conflict resolved through care, food, and community; sensory comfort in bread, rain on glass, lamplight, wool.',
    example: 'The storm rattled the shutters and the bakery rattled back, pan for pan, and by the time the loaves came out even the wind had given up and settled in to wait for one.' },
  { id: 'fairy-tale', label: 'Fairy tale', enabled: false,
    text: 'Write as a fairy tale: simple, formal cadence; archetypes over psychology; the strange delivered matter-of-factly; a narrator who is wise and a little sly; dark edges softened by the telling.',
    example: 'There was once a miller\'s daughter who was clever in the way foxes are clever - which is to say, enough to win every time, never enough to stop.' },
  { id: 'gothic-romance', label: 'Gothic romance', enabled: false,
    text: 'Write gothic romance: lush, fevered, candlelit; longing elevated to weather; beauty laced with threat; long musical sentences with secrets folded into the dependent clauses.',
    example: 'The house had been waiting for her - she felt it in the hush of the hall - the way mirrors wait: patiently, and to a purpose.' },
  { id: 'terse-western', label: 'Terse western', enabled: false,
    text: 'Write a terse western: spare declaratives under big skies; land as a character; violence sudden and unornamented; honor expressed in few words or none at all.',
    example: 'Dust came off the road ahead of the riders. Elias counted four, set down the coffee, and picked up the rifle, and did not hurry over either.' },
  { id: 'high-fantasy', label: 'High fantasy', enabled: false,
    text: 'Write a high fantasy saga: elevated diction, oaths and lineages; geography given mythic weight; a melancholy of ages beneath every triumph; sentences with a drumbeat of meter in them.',
    example: 'The beacons of Aeld Verrar had not burned in an age, and when the first one lit, old men wept who had no tears left over for anything else.' },
  { id: 'cyberpunk', label: 'Cyberpunk', enabled: false,
    text: 'Write cyberpunk: high technology described by wear and habit, never by spec sheet; neon reflected in standing rain; slang worn smooth by use; corporations as weather; clipped, night-paced sentences.',
    example: 'The rain had that acid tang that meant the scrubbers uptown were down again. Nia dipped her chip in the gutter static - old habit, dead habit - and the noodle stall blessed her anyway.' },
  { id: 'baroque-intrigue', label: 'Baroque intrigue', enabled: false,
    text: 'Write courtly intrigue: manners as weapons; elaborate courtesy with a blade in it; opulence described in inventory; ambition routed through etiquette.',
    example: 'The ambassador\'s congratulations were so warm that afterward the duke found himself checking, absently, for the wound.' },
  { id: 'documentary-plain', label: 'Documentary plain', enabled: false,
    text: 'Write documentary plain: camera-eye description, no editorializing; facts arranged so their weight speaks; plain nouns doing the work that adjectives would cheapen.',
    example: 'The settlement sat where the two rivers narrowed to one. Eleven buildings, nine occupied; a school; a generator run three hours a day; the mine closed four years and still fenced.' },
];

const DEFAULT_DIRECTIVES = [
  { id: 'no-purple-prose', label: 'No purple prose', enabled: false,
    text: 'Avoid overwrought language; when two words will do, use the plainer one.' },
  { id: 'concrete-nouns', label: 'Concrete nouns', enabled: false,
    text: 'Favor concrete nouns and active verbs over abstract summary.' },
  { id: 'understatement', label: 'Understatement', enabled: false,
    text: 'Understate the dramatic; leave the strongest emotion unsaid.' },
  { id: 'sense-grounded', label: 'Sensory grounding', enabled: false,
    text: 'Ground every scene in at least two senses besides sight.' },
  { id: 'motion-endings', label: 'End on motion', enabled: false,
    text: 'End passages on an image or action, not on a summary or explanation.' },
  { id: 'sparse-tags', label: 'Sparse dialogue tags', enabled: false,
    text: 'Use said and asked for dialogue tags, or none; avoid theatrical tag verbs.' },
  { id: 'no-head-hopping', label: 'One point of view', enabled: false,
    text: 'Stay in one point of view; never narrate thoughts the focal character could not know.' },
  { id: 'no-stock-imagery', label: 'No stock imagery', enabled: false,
    text: 'Never use stock images: shivers down spines, breaths one didn\'t know one was holding, hearts hammering, time slowing.' },
];

const DEFAULT_SEED_GROUPS = [
  { id: 'qualities', name: 'Qualities', enabled: true,
    elements: ['aqua', 'verdant', 'ashen', 'gilded', 'crimson', 'opaline', 'umber', 'iridescent', 'obsidian', 'saffron', 'pearly', 'russet'] },
  { id: 'places', name: 'Places', enabled: true,
    elements: ['hills', 'spires', 'coastlines', 'tundra', 'archipelagos', 'canyons', 'marshes', 'steppes', 'glaciers', 'deltas', 'reefs', 'mesas'] },
  { id: 'materials', name: 'Materials', enabled: true,
    elements: ['velvet', 'iron', 'porcelain', 'glass', 'brine', 'mercury', 'brass', 'salt', 'amber', 'bone', 'driftwood', 'ceramic'] },
  { id: 'phenomena', name: 'Phenomena', enabled: true,
    elements: ['storms', 'tides', 'eclipses', 'auroras', 'echoes', 'sparks', 'monsoons', 'migrations', 'frost', 'heat-lightning', 'droughts', 'silences'] },
  { id: 'arcana', name: 'Arcana', enabled: true,
    elements: ['arcana', 'rites', 'ciphers', 'oracles', 'relics', 'sigils', 'psalms', 'auguries', 'hymnals', 'omens', 'liturgy', 'grimoires'] },
  { id: 'works', name: 'Human works', enabled: true,
    elements: ['markets', 'strikes', 'festivals', 'lighthouses', 'foundries', 'caravans', 'revolts', 'operas', 'auctions', 'ferries', 'towers', 'gardens'] },
];

const DEFAULT_REFINEMENT_STEPS = [
  { id: 'purge-cliches', label: 'Purge clichés', enabled: true,
    find: 'List every stock phrase, cliché, or overused image in the text - for example: a shiver down the spine, a breath they didn\'t know they were holding, little did they know, time seemed to slow, the silence was deafening. Quote each occurrence exactly as written. Also list any invented name or term that sounds mass-produced (generic compound names like Eldenmoor or Thornevale). If the text is clean, return an empty list.',
    apply: 'The text contains the clichés quoted in the findings below. Rewrite the text replacing ONLY those quoted parts - everything else must remain exactly as it is, word for word, including the name. Each replacement must be specific to this context, never another stock alternative.' },
  { id: 'sharpen-specifics', label: 'Sharpen specifics', enabled: true,
    find: 'List every sentence or phrase in the text vague enough to describe almost any story - generic stakes (everything would change), generic behavior (a look of determination), filler adjectives that add no image. Quote each exactly as written. If the text is already specific, return an empty list.',
    apply: 'The text contains the vague passages quoted in the findings below. Rewrite the text replacing ONLY those quoted parts with concrete, specific detail that fits this context. Everything else must remain exactly as it is, word for word, including the name.' },
  { id: 'consistency-check', label: 'Consistency check', enabled: false,
    find: '',
    apply: 'Compare the text against the context. If and only if something contradicts the context, fix that contradiction and change nothing else. If there are no contradictions, return the text completely unchanged, word for word.' },
  { id: 'trim-fat', label: 'Trim the fat', enabled: false,
    find: '',
    apply: 'Cut filler words and redundant sentences from the text. Every piece of information must survive; only the padding goes. If nothing can be cut, return the text unchanged.' },
  { id: 'punch-voice', label: 'Rhythm pass', enabled: false,
    find: '',
    apply: 'Edit the text\'s rhythm only: vary sentence lengths, break repetitive patterns, sharpen cadence. All content - every fact, image, and meaning - must remain exactly the same. This is a rhythm pass, not a rewrite.' },
];

// ============================================================================
// Legacy stock defaults (version 1) - used only to recognize an untouched
// install during migration, so it can be moved onto the new stock instead
// of dragging retired content forward.
// ============================================================================

const LEGACY_STYLE_SNIPPETS = [
  { id: 'concrete-detail', label: 'Concrete detail', enabled: true,
    text: 'Use concrete, specific sensory details rather than generic or abstract descriptions.' },
  { id: 'sentence-variety', label: 'Sentence variety', enabled: true,
    text: 'Vary sentence structure and length; avoid repetitive rhythms.' },
  { id: 'unexpected-choices', label: 'Unexpected choices', enabled: true,
    text: 'Prefer unexpected but coherent narrative choices over the most predictable, common one.' },
  { id: 'no-purple-prose', label: 'No purple prose', enabled: false,
    text: 'Avoid overwrought or flowery language; keep prose grounded and clear.' },
];

const LEGACY_SEED_GROUPS = [
  { id: 'mundane-objects', name: 'Mundane objects', enabled: true,
    elements: ['a broken clock', 'a torn page', 'spilled ink', 'a locked door', 'a coin from nowhere', 'a burnt letter'] },
  { id: 'sensory', name: 'Sensory details', enabled: true,
    elements: ['the smell of rain', 'a taste of salt', 'a sound at night', 'a color that shouldn\'t exist'] },
  { id: 'unresolved', name: 'Unresolved threads', enabled: true,
    elements: ['a broken promise', 'a recurring dream', 'a scar with no story', 'a missing name', 'an empty grave'] },
];

const LEGACY_REFINEMENT_STEPS = [
  { id: 'declicheify', label: 'Remove clichés', enabled: true,
    instruction: 'Identify any clichéd, overused, or generic elements (stock phrases, predictable tropes, names that sound AI-generated) and replace them with more specific, surprising alternatives that still fit the context.' },
  { id: 'sharpen', label: 'Sharpen specificity', enabled: true,
    instruction: 'Rewrite to replace vague or generic statements with concrete, specific details. Cut any sentence that could apply to almost anything.' },
  { id: 'voice', label: 'Punch up voice', enabled: false,
    instruction: 'Improve the prose rhythm and voice - vary sentence length, cut filler words, make it more vivid without becoming overwrought.' },
  { id: 'consistency', label: 'Consistency check', enabled: false,
    instruction: 'Check for any contradictions with the provided context and fix them if found. If there are no contradictions, make only minimal changes.' },
];