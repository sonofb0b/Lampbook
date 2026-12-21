// Decision ladders: strict decomposed generation, one small decision at a
// time. See ladder-engine.js for the machinery and ladder-defaults.js for
// the four immutable default ladders. THIS file is the facade:
//
//   - it binds ladder definitions (defaults, or the player's custom
//     ladder files from data/ladders/) into the rung objects the wizard
//     (ui/ladder-modal.js) executes;
//   - it owns the pieces that are NOT ladder data: the decisions-record
//     digests downstream ladders condition on, the pre-made cast sel
//     seeding, and the character-extension fold.
//
// Custom ladders are full definition files (kind, templates, rungs) -
// editable, reorderable, removable, savable - and always fall back to the
// immutable defaults when absent or broken.

import {
  syncSel, buildDecisions, selFromDecisions, restoreFromDecisions,
  executeBlock, evalWhen, presetLocks, seedSel, selPath,
  presenceOutcomes, styleSourceFor, validateLadderDef,
  pickRandom, DIMENSION_SCALES,
} from './ladder-engine.js';
import { DEFAULT_LADDERS } from './ladder-defaults.js';
import { MATURE_LADDERS } from './ladder-mature.js';
import { matureModeEnabled } from './prefs.js';
import { store, on } from './store.js';

export { pickRandom, DIMENSION_SCALES, validateLadderDef };
export { DEFAULT_LADDERS, MATURE_LADDERS };

// ---- binding ----

// Bind one block into the rung shape the wizard drives: execute/when/pin
// closures over the def, plus the no-call kinds' data (chance, toggles).
function bindRung(def, block) {
  const rung = { ...block };
  if (block.kind === 'presence') {
    rung.weightedOutcomes = presenceOutcomes;
    rung.toggles = (block.toggles || []).map((t) => ({
      ...t,
      ...(t.when ? { when: (sel) => evalWhen(t.when, sel) } : {}),
    }));
  }
  if (block.when) rung.when = (sel) => evalWhen(block.when, sel);
  if (block.kind === 'style_pass') {
    // Runs only when there is style material to rewrite toward.
    rung.when = () => !!styleSourceFor(block);
  }
  if (block.pin) rung.pin = (sel) => selPath(sel, block.pin) || '';
  rung.execute = (desire, sel, opts) => executeBlock(def, block, desire, sel, opts);
  return rung;
}

// Bind a definition into the L-shape the wizard consumes: the generic
// engine ops curried against the def, rungs bound, plus the def itself
// (the picker and the editor work with it).
export function bindLadder(def) {
  return {
    def,
    id: def.id,
    kind: def.kind,
    label: def.label,
    name: def.name || def.label,
    recentKind: def.recentKind || def.kind,
    isDefault: !!def.isDefault || def.id === 'default',
    rungs: def.rungs.map((block) => bindRung(def, block)),
    seedSel: (sel, seed) => seedSel(def, sel, seed),
    syncSel: (rungState, sel) => syncSel(def, rungState, sel),
    buildDecisions: (rungState, sel) => buildDecisions(def, rungState, sel),
    selFromDecisions: (d, seed) => selFromDecisions(def, d, seed),
    restorePicks: (d) => restoreFromDecisions(def, d, null).picks,
    restoreFromDecisions: (d, seed) => restoreFromDecisions(def, d, seed),
    presetLocks: (sel) => presetLocks(def, sel),
  };
}

// ---- custom ladder files ----

// The player's ladder files, as loaded from the backend. Validated at
// load: a broken file logs and is skipped (its users fall back to the
// default of that kind).
let customDefs = [];

export function setLadders(files) {
  customDefs = [];
  for (const file of files || []) {
    const def = { ...file };
    if (!DEFAULT_LADDERS[def.kind]) {
      console.error(`ladder "${def.id}" has unknown kind "${def.kind}" - skipped`);
      continue;
    }
    // Inherit the default's engine-side plumbing unless overridden: a
    // custom ladder edits templates and rungs, not the sel/seeder
    // contracts (those are cross-ladder: records, digests, extensions).
    const base = DEFAULT_LADDERS[def.kind];
    def.id = file.id;
    def.label = base.label;
    def.recentKind = base.recentKind;
    def.version = file.version ?? base.version;
    def.templates = { ...base.templates, ...(file.templates || {}) };
    def.seeder = base.seeder;
    def.selExtras = base.selExtras;
    def.groups = base.groups;
    def.recordPresets = base.recordPresets;
    def.recordSel = base.recordSel;
    const errors = validateLadderDef(def);
    if (errors.length) {
      console.error(`ladder "${def.id}" (${def.kind}) failed validation - skipped:\n${errors.join('\n')}`);
      continue;
    }
    customDefs.push(def);
  }
}

export function listLadders() {
  const out = [];
  const showMature = matureModeEnabled();
  for (const kind of Object.keys(DEFAULT_LADDERS)) {
    out.push({ id: 'default', kind, name: `Default ${kind}`, isDefault: true });
    if (showMature && MATURE_LADDERS[kind]) {
      out.push({ id: MATURE_LADDERS[kind].id, kind, name: MATURE_LADDERS[kind].name, isDefault: true });
    }
    for (const def of customDefs.filter((d) => d.kind === kind)) {
      out.push({ id: def.id, kind, name: def.name || def.id, isDefault: false });
    }
  }
  return out;
}

export function listLaddersFor(kind) {
  return listLadders().filter((l) => l.kind === kind);
}

export function defaultLadderIdFor(kind) {
  return (matureModeEnabled() && MATURE_LADDERS[kind]) ? 'mature' : 'default';
}

// Resolve a ladder by kind + id ('default', 'mature', or a file id).
// Unknown or broken ids fall back to the default - a ladder referenced
// by old decisions records is never a dead end.
export function getLadder(kind, ladderId) {
  if (ladderId === 'mature' && MATURE_LADDERS[kind]) {
    return bindLadder(MATURE_LADDERS[kind]);
  }
  if (ladderId && ladderId !== 'default') {
    const def = customDefs.find((d) => d.id === ladderId && d.kind === kind);
    if (def) return bindLadder(def);
  }
  return bindLadder(DEFAULT_LADDERS[kind] || DEFAULT_LADDERS.setting);
}

// Wire up the store: called once at boot, reacts to every reload of the
// ladder file list (boot fetch and editor saves alike).
export function initLadders() {
  setLadders(store.ladders || []);
  on('ladders:changed', (files) => setLadders(files));
}

// ---- decisions-record digests ----
//
// Not ladder data: these read the CANONICAL record keys, so every ladder
// (default or custom) that records those keys feeds downstream context.
// A custom rung's picks do not flow into digests - the digest is the
// cross-ladder contract, deliberately stable.

// A decisions value can end with its own sentence punctuation. Parts are
// joined with "; " and the whole line ends with ".", so each part and each
// list item drops its trailing punctuation first - otherwise the context
// block reaches downstream prompts as "atmosphere.." or "herbs.;".
function digestPart(s) {
  return String(s ?? '').trim().replace(/[.,;:!?]+$/, '');
}

function digestList(arr) {
  return (arr || []).map(digestPart).filter(Boolean).join(', ');
}

export function settingDigest(setting) {
  const d = setting?.decisions;
  if (!d) return '';
  const parts = [];
  if (d.genre) parts.push(`genre: ${digestPart(d.genre)}${d.subgenre ? ` (${digestPart(d.subgenre)})` : ''}`);
  if (d.place) parts.push(`the place: ${digestPart(d.place)}`);
  if (d.peoples?.length) parts.push(`peoples: ${digestList(d.peoples)}`);
  if (d.aspects?.length) parts.push(`marked out by: ${digestList(d.aspects)}`);
  if (d.daily_life?.length) parts.push(`daily life: ${digestList(d.daily_life)}`);
  if (d.romantic_norms?.length) parts.push(`romantic norms: ${digestList(d.romantic_norms)}`);
  return parts.length ? `Decided when this setting was made - ${parts.join('; ')}.` : '';
}

export function premiseDigest(premise) {
  const d = premise?.decisions;
  if (!d) return '';
  const parts = [];
  if (d.name) parts.push(`premise: ${digestPart(d.name)}`);
  const playerWho = [d.player_gender, d.people, d.profession].filter(Boolean).map(digestPart).join(' ');
  if (d.player_name) parts.push(`the player: ${digestPart(d.player_name)}${playerWho ? `, a ${playerWho}` : ''}`);
  else if (d.profession && playerWho) parts.push(`the player: a ${playerWho}`);
  if (d.duty) parts.push(`what fills their days: ${digestPart(d.duty)}`);
  if (d.living) parts.push(`living and working: ${digestPart(d.living)}`);
  if (d.stage) parts.push(`it centers on: ${digestPart(d.stage)}`);
  if (d.matters?.description) parts.push(`their circumstances: ${digestPart(d.matters.description)}`);
  if (d.answers_to) parts.push(`they answer to: ${digestPart(d.answers_to)}`);
  if (d.environment && !/^ordinary/i.test(d.environment)) parts.push(`environment: ${digestPart(d.environment)}`);
  if (d.companion) {
    const standing = d.companion.standing ? `; ${digestPart(d.companion.standing)}` : '';
    const companionWho = [d.companion.gender, d.companion.people, d.companion.profession].filter(Boolean).map(digestPart).join(' ');
    parts.push(`companion: ${digestPart(d.companion.name)}${companionWho ? `, a ${companionWho}` : ''} - ${digestPart(d.companion.personality)}${standing}`);
  }
  const others = (d.preset_characters || []).filter((p) => p.role === 'other' && p.name);
  if (others.length) parts.push(`also in the cast: ${others.map((o) => digestPart(o.name)).join(', ')}`);
  return parts.length ? `Decided when this premise was made - ${parts.join('; ')}.` : '';
}

// ---- pre-made cast (premise ladder) ----
//
// Characters from the library handed roles BEFORE the ladder rolls:
// player/companion pre-decide the matching rungs (see ladder-defaults.js
// lock/pin declarations); "other" rides into the assembly as cast
// material and onto default_characters on accept.
export function applyPremisePresets(sel, presets) {
  sel.presets = { player: null, companion: null, others: [] };
  for (const { role, character } of presets || []) {
    if (!character) continue;
    if (role === 'player' && !sel.presets.player) sel.presets.player = character;
    else if (role === 'companion' && !sel.presets.companion) sel.presets.companion = character;
    else if (role === 'other') sel.presets.others.push(character);
  }
  const p = sel.presets.player;
  if (p) {
    sel.player_name = p.name;
    if (p.fields?.gender) sel.player_gender = p.fields.gender;
    if (p.fields?.people) sel.people = p.fields.people;
    if (p.fields?.profession) sel.profession = p.fields.profession;
    if (p.fields?.appearance) sel.player_appearance = p.fields.appearance;
  }
  const c = sel.presets.companion;
  if (c) {
    sel.companion = 'yes';
    sel.companion_name = c.name;
    if (c.fields?.gender) sel.companion_gender = c.fields.gender;
    if (c.fields?.people) sel.companion_people = c.fields.people;
    if (c.fields?.profession) sel.companion_profession = c.fields.profession;
    if (c.fields?.personality) sel.companion_personality = c.fields.personality;
    if (c.fields?.appearance) sel.companion_appearance = c.fields.appearance;
  }
  return sel;
}

// Kept for compatibility: the default premise ladder's lock set. The
// wizard uses the ACTIVE ladder's bound presetLocks (see bindLadder).
export function premisePresetLocks(sel) {
  return presetLocks(DEFAULT_LADDERS.premise, sel);
}

// ---- character extension ----

// Fold one extension's picked fields into a premise decisions record.
// The player's rolled personality (opt-in) travels with the depth - the
// premise's base record deliberately never holds it.
export function applyCharacterDepth(premiseDecisions, target, fields) {
  const sd = { ...(premiseDecisions || {}) };
  const depth = {};
  // Standing is a relationship between two people - never recorded for
  // the player target (the standing rung does not run there).
  for (const k of target === 'player'
    ? ['history', 'want', 'limit']
    : ['history', 'want', 'limit', 'standing']) {
    if (fields?.[k]) depth[k] = fields[k];
  }
  if (target === 'player' && fields?.personality) depth.personality = fields.personality;
  if (target === 'player') sd.player_depth = depth;
  else sd.companion_depth = depth;
  return sd;
}

// Field labels for the structured character fields the ladder produces
// (the character panel renders them; ladder.js owns the names).
export const CHARACTER_FIELDS = [
  ['gender', 'Gender'],
  ['people', 'People'],
  ['profession', 'Profession'],
  ['appearance', 'Appearance'],
  ['personality', 'Personality'],
  ['history', 'History'],
  ['want', 'What they want'],
  ['limit', 'Limit'],
  ['standing', 'Relationship with you'],
];