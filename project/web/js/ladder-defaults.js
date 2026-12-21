// The four DEFAULT ladders, expressed as plain data in the block format
// the engine (ladder-engine.js) executes. These are IMMUTABLE: the editor
// can view and duplicate them, never edit or delete them - the player
// always has a working ladder to fall back on, and every decisions record
// made before custom ladders existed still resolves against them.
//
// A ladder definition is:
//   id          'default' (custom ladders get their own file id)
//   kind        which generation flow it belongs to: setting | premise |
//               adventure | character
//   label       the kind's plain name (the wizard's title)
//   version     decisions-record version
//   templates   ladder-level macros ({{ctx}}, {{whoLine}}, ...) - editable
//               once, used by every rung that references them
//   seeder      engine seeder name for sel seeding from an ancestor record
//   selExtras   decisions-record keys copied verbatim into sel (pools,
//               preset ids, applied extensions)
//   groups      decisions groups ({companion: {...}, matters: {...}}):
//               nested record objects built from member rungs
//   recordPresets   premise only: fold the pre-made cast ids into the record
//   recordSel   sel keys copied into the decisions record (character target)
//   rungs       the blocks, in chain order
//
// A block (rung) is:
//   id          unique within the ladder; the wizard's state key
//   label       shown on the card
//   kind        list | names | text | rank | narrow | pool | chance |
//               presence | assembly | style_pass  (engine executors)
//   key         sel field the pick lands in (default: id)
//   decisionsKey  key in the decisions record (default: key)
//   group       decisions group this pick belongs to
//   bounds      [min, max] pick counts
//   prompt      the editable template (assembly: prose material; blocks may
//               also carry promptList for the list-material shape)
//   when        declarative run condition ({field/equals/any/all/not})
//   prepend     client-prepended escape options (templates)
//   strip       {prefix|suffix} - a pick that IS the escape records as ''
//   defaultPick / fallbackPick  edit-mode restore rules
//   ...and the kind-specific mechanics flags (see the engine's executeBlock)

// Shared macros -------------------------------------------------------------

// Premise/character rungs condition on the setting they live under.
const CTX = `{{#if context}}The setting this premise belongs to:
{{context}}

{{/if}}`;

// Adventure rungs condition on the premise they belong to.
const STCTX = `{{#if context}}The premise this adventure happens in:
{{context}}

{{/if}}`;

// Subgenre qualifier: " (age of sail)" or nothing.
const SUB = `{{#if sel.subgenre}} ({{sel.subgenre}}){{/if}}`;

// Who line for an adventure prompt: one sentence per presence outcome.
const WHO_LINE = `{{#if sel.presence == "companion"}}{{sel.companion.name}} ({{sel.companion.profession}}) is with you{{#if sel.counterpart_manner}}, {{sel.counterpart_manner}}{{/if}}.{{else}}{{#if sel.presence == "both"}}{{sel.companion.name}} ({{sel.companion.profession}}) is with you, along with {{sel.counterpart_name || sel.counterpart}}{{#if sel.counterpart_manner}}, {{sel.counterpart_manner}}{{/if}}.{{else}}{{#if sel.presence == "other"}}{{sel.counterpart_name || 'Someone'}} ({{sel.counterpart}}) is there{{#if sel.counterpart_manner}}, {{sel.counterpart_manner}}{{/if}}.{{else}}You are alone here.{{/if}}{{/if}}{{/if}}`;

// The presence line for the adventure assembly material (labels only,
// no trailing sentence - the material adds its own punctuation).
const PRESENCE_LINE = `{{#if companionPresent}}{{#if sel.presence == "both"}}{{sel.companion.name}} ({{sel.companion.profession}}) and {{sel.counterpart_name || sel.counterpart}} ({{sel.counterpart}}){{#if sel.counterpart_manner}}, {{sel.counterpart_manner}}{{/if}}{{else}}{{sel.companion.name}} ({{sel.companion.profession}}){{#if sel.counterpart_manner}}, {{sel.counterpart_manner}}{{/if}}{{/if}}{{else}}{{#if sel.presence == "other"}}{{sel.counterpart_name || 'Someone'}} ({{sel.counterpart}}){{#if sel.counterpart_manner}}, {{sel.counterpart_manner}}{{/if}}{{/if}}{{/if}}`;

// Companion note for the adventure assembly material.
const COMPANION_NOTE = `(The present companion is the premise's companion - personality: {{sel.companion.personality}}; look: {{sel.companion.appearance}})`;

// Client-prepended escape options (the model is ASKED to include them,
// never trusted to).
const ST_NO_CONDITIONS = 'Nothing worth noting - an ordinary moment';
const ST_NO_MATTER = 'Nothing pressing - just the moment as it is';
const CHAR_JUST_THERE = 'Nothing in particular - they are just there.';

// Setting -------------------------------------------------------------------

// Peoples line for the setting assembly: each picked people with its
// physical description, joined with "; ".
const PEOPLE_LOOK_SUMMARY = `{{sel.peoples.0}} ({{sel.people_appearance_1}}){{#if sel.peoples.1}}; {{sel.peoples.1}} ({{sel.people_appearance_2}}){{/if}}{{#if sel.peoples.2}}; {{sel.peoples.2}} ({{sel.people_appearance_3}}){{/if}}`;

// One physical-appearance rung per picked people: the setting decides
// which peoples live here (1-3), then describes what each one looks
// like. Runs only for the peoples actually picked.
function peopleAppearanceRung(index) {
  const num = index + 1;
  return {
    id: `people_appearance_${num}`,
    label: `How they look (${num})`,
    kind: 'list',
    bounds: [1, 1],
    when: { field: `peoples.${index}` },
    prompt: `We are designing a {{sel.genre}}{{sub}} setting: {{sel.place}}.
One of the peoples who live here: {{sel.peoples.${index}}}.

List 6 plain, distinct physical descriptions of what {{sel.peoples.${index}}} look like - build, height, skin, hair, eyes, or any notable physical traits that distinguish them. Physical facts only. No personality, no temperament, no mood. One or two sentences each.`,
  };
}

const SETTING_TEMPLATES = {
  sub: SUB,
  peopleLookSummary: PEOPLE_LOOK_SUMMARY,
};

const SETTING_RUNGS = [
  {
    id: 'genre', label: 'Genre', kind: 'list', bounds: [1, 1],
    prompt: `A roleplay app needs a setting - the world its stories take place in.
{{#if desire}}The user's request: "{{desire}}".

List 8 distinct genres the request could belong to. Well-known genres only, one or two words each.{{else}}The user gave no request - list broadly distinct, story-friendly options.

List 24 distinct genres the request could belong to. Well-known genres only, one or two words each.{{/if}}`,
  },
  {
    id: 'subgenre', label: 'Subgenre', kind: 'list', bounds: [1, 1],
    prepend: ['{{sel.genre}} (standard)'],
    strip: { suffix: '(standard)' },
    fallbackPick: '{{sel.genre}} (standard)',
    prompt: `Genre: {{sel.genre}}.
List 10 subgenres or distinct variants of {{sel.genre}} - established varieties a reader of {{sel.genre}} would recognize, not invented mashups. Short phrases.`,
  },
  {
    id: 'place', label: 'Kind of place', kind: 'list', bounds: [1, 1],
    prompt: `Genre: {{sel.genre}}{{sub}}.
List 10 kinds of places that stories in {{sel.genre}} are typically set in. A kind of place, not a specific named location - concrete enough that one could be built as a story location (e.g. for westerns: a frontier mining town, a cattle-drive trail, a border fort).`,
  },
  {
    id: 'peoples', label: 'Peoples', kind: 'list', bounds: [1, 3],
    prompt: `We are designing a {{sel.genre}}{{sub}} setting: {{sel.place}}.
List 10 distinct peoples of this setting - species, ancestries, constructs, or whatever term this setting itself would use for kinds of people. Plain words without a leading "The" - these are kinds of people, not factions or titled groups. Not defined by what they do or where they live: a people is not a job, a trade, or a team. Lowercase unless this setting's own wording capitalizes them. Short labels. If the setting has only humans, list its distinct human cultures or origins instead.`,
  },
  peopleAppearanceRung(0),
  peopleAppearanceRung(1),
  peopleAppearanceRung(2),
  {
    id: 'aspects', label: 'Distinguishing features', kind: 'list', bounds: [2, 4],
    prompt: `We are designing a {{sel.genre}}{{sub}} setting: {{sel.place}}.
List 12 things that distinguish this kind of {{sel.place}} from other places - its physical structure, what is inside it, how it is organized, what it contains. Environmental features only: things a person can see, enter, use, or be blocked by. No people, groups, events, or plot. No titles: start each item directly with the feature, plainly stated.`,
  },
  {
    id: 'daily_life', label: 'Daily life', kind: 'list', bounds: [1, 2],
    prompt: `We are designing a {{sel.genre}}{{sub}} setting: {{sel.place}}.
Its distinguishing features:
{{sel.aspects | bullets}}

List 8 things an ordinary day here involves BECAUSE of the features above - each daily detail must exist because of at least one of them. What people do, what they need and how they get it, what they avoid, what a newcomer would notice first. Small everyday facts, not lore and not plot. No titles: start each item directly with the fact, plainly stated.`,
  },
  {
    // One call, two outputs (see the prompt for why the corpus is REAL
    // toponyms). Copies of corpus or taken names dropped mechanically.
    id: 'name', label: 'Name', kind: 'names', bounds: [1, 1],
    excludeRecent: true,
    poolFor: 'name_pool',
    recordItemsAs: 'name_candidates',
    prompt: `Two-part naming task for a {{sel.genre}}{{sub}} setting.

First, list 15 REAL place names that fit the world of {{sel.genre}} - actual toponyms (towns, cities, districts, harbors, landmarks) from the kinds of places and eras {{sel.genre}} stories evoke. Real names only, no invented ones, no descriptions.

Then invent 6 new names for a {{sel.place}} in this setting, matching the naming style of your list - similar construction, sounds, and length - without copying or closely imitating any name on it.{{#if excludeNames}}
Do not reuse any of these already-taken names: {{excludeNames}}.{{/if}}`,
  },
  {
    id: 'assembly', label: 'Assembly', kind: 'assembly', bounds: [0, 0],
    profileContext: `Genre: {{sel.genre}}{{sub}}. The place: {{sel.place}}.`,
    prompt: `Here is everything decided about a roleplay setting:

{{sel.name}}, {{sel.place}} - a {{sel.genre}}{{sub}} setting{{#if sel.peoples}}, inhabited by {{peopleLookSummary}}{{/if}}. It is marked out by {{sel.aspects}}. Daily life there involves {{sel.daily_life}}.

Write the description of this setting as prose. Invent nothing beyond what is written above - no additional places, characters, organizations, history, or features.{{#if style}}

{{style}}{{/if}}{{#if profileText}}

{{profileText}}{{/if}}

Write naturally: complete sentences with their ordinary connective words (the, and, there are, because), as if describing the place to someone about to visit. No headings, no lists, no title line - prose only.`,
    promptList: `Here is everything decided about a roleplay setting:

Name: {{sel.name}}
Genre: {{sel.genre}}{{sub}}
The place: {{sel.place}}{{#if sel.peoples}}
Peoples and how they look: {{peopleLookSummary}}{{/if}}
What marks this place out:
{{sel.aspects | bullets}}
Daily life:
{{sel.daily_life | bullets}}

Write the description of this setting as prose. Invent nothing beyond what is written above - no additional places, characters, organizations, history, or features.{{#if style}}

{{style}}{{/if}}{{#if profileText}}

{{profileText}}{{/if}}

Write naturally: complete sentences with their ordinary connective words (the, and, there are, because), as if describing the place to someone about to visit. No headings, no lists, no title line - prose only.`,
  },
  {
    // Content pinned: every fact, name, and the order of ideas survive -
    // only wording and rhythm change. Runs only when there is style
    // material to rewrite toward (the wizard shows what it would send).
    id: 'style_pass', label: 'Style pass', kind: 'style_pass', bounds: [0, 0],
    styleSource: 'voice+directives',
    profileContext: `Genre: {{sel.genre}}{{sub}}. The place: {{sel.place}}.`,
    prompt: `Here is a finished text:

{{assemblyText}}

Rewrite it in the manner of the style material below. Keep every fact, name, and detail, and the order in which ideas appear - change only the wording, sentence rhythm, and phrasing. Do not add or remove information, and do not invent anything. Output only the rewritten text.

Style material (manner of, never content of):
{{styleMaterial}}`,
  },
];

// Premise ------------------------------------------------------------------

const PREMISE_TEMPLATES = {
  ctx: CTX,
};

const PREMISE_RUNGS = [
  {
    // No model call: a client roll over the fixed gender list (seeded by
    // the premise seeder), so naming and appearance prompts know which
    // gender they are describing.
    id: 'player_gender', label: 'Player gender', kind: 'pool', bounds: [1, 1],
    fromPool: 'player_gender_pool',
    lock: { when: { field: 'presets.player.fields.gender' }, valueFrom: 'presets.player.fields.gender' },
  },
  {
    // The menu is built even when the pick is pre-decided: the pool feeds
    // the companion rungs and every later character roll against this
    // premise (decided values are guaranteed in, see ensureFrom).
    id: 'profession', label: 'Profession', kind: 'list', bounds: [1, 1],
    poolFor: 'profession_pool',
    pin: 'presets.player.fields.profession',
    ensureFrom: ['presets.player.fields.profession', 'presets.companion.fields.profession'],
    prompt: `{{ctx}}List 12 professions that would exist in this setting - work that actually needs doing here, not adventurer classes. Lowercase common nouns, not titles: "hull scrapper", not "Hull Scrapper". Short labels.`,
  },
  {
    id: 'peoples', label: 'Peoples', kind: 'list', bounds: [1, 1], key: 'people',
    poolFor: 'people_pool',
    preferPool: 'people_pool',
    pin: 'presets.player.fields.people',
    ensureFrom: ['presets.player.fields.people', 'presets.companion.fields.people'],
    prompt: `{{ctx}}List 10 distinct peoples of this setting - species, ancestries, constructs, or whatever term this setting itself would use for kinds of people. Plain words without a leading "The" - these are kinds of people, not factions or titled groups ("ashen folk", not "The Ashen"). Not defined by what they do or where they live, either: a people is not a job, a trade, or a team, so no profession-like or activity-based names and no hyphenated compounds built from activities. Lowercase unless this setting's own wording capitalizes them. Short labels. If the setting has only humans, list its distinct human cultures or origins instead.`,
  },
  {
    id: 'player_appearance', label: 'Player appearance', kind: 'list', bounds: [1, 1],
    lock: { when: { field: 'presets.player.fields.appearance' }, valueFrom: 'presets.player.fields.appearance' },
    prompt: `{{ctx}}List 8 distinct appearances for a {{#if sel.player_gender}}{{sel.player_gender}} {{/if}}{{sel.people}} {{sel.profession}} in this setting, for the player character. Physical facts only: build, clothing, gear, one notable mark, reflecting their people and gender where relevant. No personality, no mood, no manner of movement - no "weary", no "purposeful", no "calculating gaze"; that is what personalities are for. One line each.`,
  },
  {
    id: 'player_name', label: 'Player name', kind: 'names', bounds: [1, 1],
    poolFor: 'player_name_corpus',
    lock: { when: { field: 'presets.player' }, valueFrom: 'presets.player.name' },
    corpusPrompt: `{{ctx}}Naming task for the player character in this setting.

Name the closest real-world naming tradition for a {{#if sel.player_gender}}{{sel.player_gender}} {{/if}}{{sel.people}} {{sel.profession}} here - the time, place, and social world whose ordinary first names would sound right. Answer in one short phrase.

Then list 15 ordinary first names in use in that tradition{{#if sel.player_gender}} fitting a {{sel.player_gender}} character{{/if}}: common names, the kind a clerk would read without pausing, not rare or stylish ones.

Then list 15 first names that are overused in stories of this kind - the stock names that keep turning up in fiction like this.

First names only in both lists: one name per person, no family names, no nicknames, no titles.`,
    prompt: `Invent exactly 6 new first names for a {{#if sel.player_gender}}{{sel.player_gender}} {{/if}}{{sel.people}} {{sel.profession}} in this setting.

{{#if tradition}}The closest real-world naming tradition here: {{tradition}}

{{/if}}Use these ordinary first names as your model:
{{corpus | bullets}}{{#if slop}}

These first names are overused in stories of this kind - do not use them, and do not make a close variation of one:
{{slop}}{{/if}}

Match the model names in construction and sound, and keep each name about as long as theirs, without copying or closely imitating any of them. Keep the names plain and unremarkable, the kind a neighbor would use without a second look - not the names of a story's leads. Invent names the model list could have contained. First names only: one name per person, no family names, no nicknames, no titles.{{#if excludeNames}}
Do not reuse any of these already-taken names: {{excludeNames}}.{{/if}}`,
  },
  {
    // No call: a client-side coin flip; the whole companion block below
    // hangs off this pick via when(). deriveFromGroup: the coin is not
    // recorded, it is derived from the companion group's presence.
    id: 'companion_chance', label: 'Companion?', kind: 'chance', chance: 0.5,
    key: 'companion', deriveFromGroup: 'companion',
  },
  {
    id: 'companion_profession', label: 'Companion profession', kind: 'narrow', bounds: [1, 1],
    when: { field: 'companion', equals: 'yes' },
    group: 'companion', decisionsKey: 'profession',
    fromPool: 'profession_pool', excludePick: 'profession',
    samePick: 'profession', sameChance: 0.5, max: 8,
    lock: { when: { field: 'presets.companion.fields.profession' }, valueFrom: 'presets.companion.fields.profession' },
    narrow: `{{ctx}}Professions that exist in this setting:
{{candidates | bullets}}

Which of these might plausibly work alongside a {{sel.profession}}? Respond with the labels, unchanged.`,
  },
  {
    // Rolls from the same pool as the player (same people allowed) -
    // pure client RNG over the closed pool.
    id: 'companion_people', label: 'Companion people', kind: 'pool', bounds: [1, 1],
    when: { field: 'companion', equals: 'yes' },
    group: 'companion', decisionsKey: 'people',
    fromPool: 'people_pool',
    lock: { when: { field: 'presets.companion.fields.people' }, valueFrom: 'presets.companion.fields.people' },
  },
  {
    // No model call: a client roll over the partner-preference pool
    // (all options when none are checked).
    id: 'companion_gender', label: 'Companion gender', kind: 'pool', bounds: [1, 1],
    when: { field: 'companion', equals: 'yes' },
    group: 'companion', decisionsKey: 'gender',
    fromPool: 'partner_gender_pool',
    lock: { when: { field: 'presets.companion.fields.gender' }, valueFrom: 'presets.companion.fields.gender' },
  },
  {
    id: 'companion_name', label: 'Companion name', kind: 'names', bounds: [1, 1],
    when: { field: 'companion', equals: 'yes' },
    group: 'companion', decisionsKey: 'name',
    excludeRecent: true, excludeSel: ['player_name'],
    excludePools: ['player_name_corpus'],
    lock: { when: { field: 'presets.companion' }, valueFrom: 'presets.companion.name' },
    corpusPrompt: `{{ctx}}Naming task for the companion character in this setting.

Name the closest real-world naming tradition for a {{#if sel.companion_gender}}{{sel.companion_gender}} {{/if}}{{sel.companion_people}} {{sel.companion_profession}} here - the time, place, and social world whose ordinary first names would sound right. Answer in one short phrase.

Then list 15 ordinary first names in use in that tradition{{#if sel.companion_gender}} fitting a {{sel.companion_gender}} character{{/if}}: common names, the kind a clerk would read without pausing, not rare or stylish ones.

Then list 15 first names that are overused in stories of this kind - the stock names that keep turning up in fiction like this.

First names only in both lists: one name per person, no family names, no nicknames, no titles.`,
    prompt: `Invent exactly 6 new first names for a {{#if sel.companion_gender}}{{sel.companion_gender}} {{/if}}{{sel.companion_people}} {{sel.companion_profession}} in this setting.

{{#if tradition}}The closest real-world naming tradition here: {{tradition}}

{{/if}}Use these ordinary first names as your model:
{{corpus | bullets}}{{#if slop}}

These first names are overused in stories of this kind - do not use them, and do not make a close variation of one:
{{slop}}{{/if}}

Match the model names in construction and sound, and keep each name about as long as theirs, without copying or closely imitating any of them. Keep the names plain and unremarkable, the kind a neighbor would use without a second look - not the names of a story's leads. Invent names the model list could have contained. First names only: one name per person, no family names, no nicknames, no titles.{{#if excludeNames}}
Do not reuse any of these already-taken names: {{excludeNames}}.{{/if}}`,
  },
  {
    id: 'companion_personality', label: 'Companion personality', kind: 'list', bounds: [1, 1],
    when: { field: 'companion', equals: 'yes' },
    group: 'companion', decisionsKey: 'personality',
    lock: { when: { field: 'presets.companion.fields.personality' }, valueFrom: 'presets.companion.fields.personality' },
    prompt: `{{ctx}}List 10 distinct personalities a {{sel.companion_people}} {{sel.companion_profession}} in this setting might have. One line each: temperament above all, and how they treat strangers. No titles: do not name or label each personality - start the line directly with the temperament.`,
  },
  {
    id: 'companion_appearance', label: 'Companion appearance', kind: 'list', bounds: [1, 1],
    when: { field: 'companion', equals: 'yes' },
    group: 'companion', decisionsKey: 'appearance',
    lock: { when: { field: 'presets.companion.fields.appearance' }, valueFrom: 'presets.companion.fields.appearance' },
    prompt: `{{ctx}}List 8 distinct appearances for a {{#if sel.companion_gender}}{{sel.companion_gender}} {{/if}}{{sel.companion_people}} {{sel.companion_profession}} in this setting, for a companion character. Physical facts only: build, clothing, gear, one notable mark, reflecting their people and gender where relevant. No personality, no mood, no manner of movement - no "weary", no "purposeful", no "calculating gaze"; that is what personalities are for. One line each.`,
  },
  {
    id: 'atmosphere', label: 'Atmosphere', kind: 'list', bounds: [1, 1],
    prompt: `{{ctx}}List 10 atmospheres this setting's stories could carry - weather, light, pace, and pressure, NOT emotions: festive, airless, raid-season, slow-burning. One or two words each.`,
  },
  {
    // A duty is a DIRECTION adventures grow from, not a task: enumerate
    // the closed duty pool, narrow to the 3 that best fit the rolled
    // atmosphere, the client rolls among those.
    id: 'duty', label: 'Duties', kind: 'narrow', bounds: [1, 1],
    max: 3, matchWithin: true,
    enumerate: `{{ctx}}List 12 routine duties a {{sel.people}} {{sel.profession}} handles in this setting - the regular work of the role, not adventures. A short phrase each: the work, with one concrete detail.`,
    narrow: `{{ctx}}Duties a {{sel.people}} {{sel.profession}} handles here:
{{candidates | bullets}}

Which 3 of these best fit a {{sel.atmosphere}} tone? Respond with exactly 3 of the labels, unchanged.`,
  },
  {
    id: 'living', label: 'Living & working', kind: 'list', bounds: [1, 1],
    prompt: `{{ctx}}List 10 living-and-working arrangements for a {{sel.people}} {{sel.profession}} in this setting - where they sleep, where the work happens, and how the two relate (same roof, across town, no fixed home). One line each.`,
  },
  {
    // Deliberately NOT "where the story takes place": "story" invites the
    // model's high-stakes register. Anchored to the duties instead.
    id: 'stage', label: 'Location', kind: 'list', bounds: [1, 1],
    prompt: `{{ctx}}List 8 parts of this setting where a {{sel.people}} {{sel.profession}}'s duties could take them - areas, districts, landmarks, routes. Short labels.`,
  },
  {
    // The gate: rank the closed dimension pool (enum-enforced), the
    // client rolls one of the top 3.
    id: 'matters', label: 'Something of import', kind: 'rank', bounds: [1, 1],
    group: 'matters', decisionsKey: 'dimension',
    prompt: `{{ctx}}Which 3 of these most shape the daily life of a {{sel.people}} {{sel.profession}} in this setting? Rank them, most shaping first, and say in a few words why each.
Dimensions: {{dimensions}}`,
  },
  {
    // No call: a client roll over the chosen dimension's authored scale.
    id: 'matters_level', label: 'Condition', kind: 'pool', bounds: [1, 1],
    group: 'matters', decisionsKey: 'level',
    fromScale: 'matters',
  },
  {
    // Pure phrasing: a scale level turned into world-voiced prose.
    id: 'matters_text', label: 'Additional detail', kind: 'text', bounds: [1, 1],
    group: 'matters', decisionsKey: 'description',
    prompt: `{{ctx}}In one or two plain sentences, state what being {{sel.matters_level}} means for a {{sel.people}} {{sel.profession}} in this setting: what they have, what they lack, what it costs them day to day. Concrete facts only - no metaphors, no imagery, no symbolism, no mood-building.`,
  },
  {
    id: 'answers_to', label: 'Answers to', kind: 'list', bounds: [1, 1],
    prepend: ['Nobody - they answer to themselves'],
    prompt: `{{ctx}}List 8 people, groups, or arrangements that a {{sel.people}} {{sel.profession}} answers to in this setting - or include "nobody - they answer to themselves" if that is real here. Short labels.`,
  },
  {
    id: 'environment', label: 'Environment', kind: 'list', bounds: [1, 1],
    prepend: ['Ordinary weather - nothing unusual'],
    prompt: `{{ctx}}List 8 real environmental conditions that work and daily life in this setting involves - weather, seasons, temperature, hazards, light. Real, ordinary conditions only: no invented concepts, technologies, or practices. Short labels.`,
  },
  {
    // Four fixed pairs, two titles each. The pairs fix what is named and
    // in what order; the wording is free, so the pool covers several
    // angles instead of one shape.
    id: 'name', label: 'Premise title', kind: 'list', bounds: [1, 1],
    pairOutput: { groups: 4, perGroup: 2 },
    excludeNames: true,
    prompt: `{{ctx}}Everything decided about this premise:
The player: {{sel.player_name}}, a {{sel.people}} {{sel.profession}}.
Their days: {{sel.living}}
What they do: {{sel.duty}}
Where it centers: {{sel.stage}}
The atmosphere: {{sel.atmosphere}}
Around them: {{sel.environment}}{{#if sel.companion_name}}
Alongside them: {{sel.companion_name}}, a {{sel.companion_people}} {{sel.companion_profession}}{{/if}}

Give four pairs of titles, two titles per pair. Each title names the pair's two things in the order given, as one natural phrase - the first thing first, then the second:
1. what the player does, then the place
2. a time or season, then the place
3. the player's people{{#if sel.people}} ({{sel.people}}){{/if}}, then the place
4. what the player does, then the player's people{{#if sel.people}} ({{sel.people}}){{/if}}

Use the actual things from the material above - the real work, place, time, and people - never the category words themselves. Do not name the place the same way in every title: use its name where it fits, and a concrete part or feature of it from the material where that reads better. "The player's people" means the group or kind the player belongs to, not their companion and not their job. Take the time or season from what the setting and material support - do not invent weather or seasons the setting does not have. Write each title the way a person living this life would say it: it should say what the life is, plainly, with no drama, no promise of events, and nothing that sounds like a project, a report, or a novel's title. Vary the wording inside each pair - the pairs fix what is named and in what order, not how it is said. No two titles may open the same way or repeat the same phrasing for the work; each of the eight should read as its own title. No subtitles, no colons, no chains of nouns.{{#if excludeNames}}
Do not reuse any of these already-taken titles: {{excludeNames}}.{{/if}}`,
  },
  {
    id: 'assembly', label: 'Assembly', kind: 'assembly', bounds: [0, 0],
    profileContext: `The player: a {{sel.people}} {{sel.profession}}. What fills their days: {{sel.duty}}.`,
    prompt: `Here is everything decided about a premise in a roleplay setting:

The premise "{{sel.name}}" follows the player, {{sel.player_name}}, a {{#if sel.player_gender}}{{sel.player_gender}} {{/if}}{{sel.people}} {{sel.profession}} - {{sel.player_appearance}}. {{sel.living}}. {{sel.matters_text}} They answer to {{sel.answers_to}}. {{sel.environment}} Their days are filled with {{sel.duty}}. The atmosphere: {{sel.atmosphere}}. Most of it centers on {{sel.stage}}.{{#if sel.companion_name}} Alongside them works {{sel.companion_name}}, a {{#if sel.companion_gender}}{{sel.companion_gender}} {{/if}}{{sel.companion_people}} {{sel.companion_profession}} - {{sel.companion_personality}}. {{sel.companion_appearance}}.{{/if}}{{#if castBlocks}} {{castBlocks}}{{/if}}{{#if depthBlocks}} {{depthBlocks}}{{/if}}

Write the description of this premise as prose. Invent nothing beyond what is written above - no additional people, places, organizations, or events. Refer to the player character by name and as the player - they are a person, not a type, so do not open by defining what they are ("The X is a..."). People and profession words are common nouns: keep them lowercase unless this setting's own wording capitalizes them.{{#if hasCastOthers}} The other people named in the material are part of this premise's cast. Say who they are and how they fit into the player's days, but do not put them in motion: no scenes, no dialogue, no events already underway.{{/if}}{{#if style}}

{{style}}{{/if}}{{#if profileText}}

{{profileText}}{{/if}}

This is a premise, not a scene: no opening moment, no dialogue, no events already in motion - the adventure that starts play is built separately. The duty is an ongoing circumstance of the player's life, not a task or a goal - write it as a plain fact of their world. No stakes language.

Write plainly and connectedly: complete sentences that flow into each other with everyday words (and, but, so, most days, because). Never compress into fragments, and do not weigh word choices - first plain word wins. For the rhythm only - not the content, and not the name - aim for something like: "Corin sleeps above the pump-house and spends his days patching hull seams; the money never quite stretches to week's end, and the harbor fog sets the pace of everything." No headings, no lists, no title line - prose only.`,
    promptList: `Here is everything decided about a premise in a roleplay setting:

Name: {{sel.name}}
The player: {{sel.player_name}}, a {{#if sel.player_gender}}{{sel.player_gender}} {{/if}}{{sel.people}} {{sel.profession}}
Appearance: {{sel.player_appearance}}
Living and working: {{sel.living}}
Circumstances: {{sel.matters_text}}
Answers to: {{sel.answers_to}}
Environment: {{sel.environment}}
What fills their days: {{sel.duty}}
Atmosphere: {{sel.atmosphere}}
Where it centers: {{sel.stage}}{{#if sel.companion_name}}
Companion: {{sel.companion_name}}, a {{#if sel.companion_gender}}{{sel.companion_gender}} {{/if}}{{sel.companion_people}} {{sel.companion_profession}} - {{sel.companion_personality}}; {{sel.companion_appearance}}{{/if}}{{#if castBlocks}}
{{castBlocks}}{{/if}}{{#if depthBlocks}}
{{depthBlocks}}{{/if}}

Write the description of this premise as prose. Invent nothing beyond what is written above - no additional people, places, organizations, or events. Refer to the player character by name and as the player - they are a person, not a type, so do not open by defining what they are ("The X is a..."). People and profession words are common nouns: keep them lowercase unless this setting's own wording capitalizes them.{{#if hasCastOthers}} The other people named in the material are part of this premise's cast. Say who they are and how they fit into the player's days, but do not put them in motion: no scenes, no dialogue, no events already underway.{{/if}}{{#if style}}

{{style}}{{/if}}{{#if profileText}}

{{profileText}}{{/if}}

This is a premise, not a scene: no opening moment, no dialogue, no events already in motion - the adventure that starts play is built separately. The duty is an ongoing circumstance of the player's life, not a task or a goal - write it as a plain fact of their world. No stakes language.

Write plainly and connectedly: complete sentences that flow into each other with everyday words (and, but, so, most days, because). Never compress into fragments, and do not weigh word choices - first plain word wins. For the rhythm only - not the content, and not the name - aim for something like: "Corin sleeps above the pump-house and spends his days patching hull seams; the money never quite stretches to week's end, and the harbor fog sets the pace of everything." No headings, no lists, no title line - prose only.`,
  },
  {
    id: 'style_pass', label: 'Style pass', kind: 'style_pass', bounds: [0, 0],
    styleSource: 'voice+directives',
    profileContext: `The player: a {{sel.people}} {{sel.profession}}. What fills their days: {{sel.duty}}.`,
    prompt: `Here is a finished text:

{{assemblyText}}

Rewrite it in the manner of the style material below. Keep every fact, name, and detail, and the order in which ideas appear - change only the wording, sentence rhythm, and phrasing. Do not add or remove information, and do not invent anything. Output only the rewritten text.

Style material (manner of, never content of):
{{styleMaterial}}`,
  },
];

// The premise branch of the character assembly (the re-assembly of the
// premise with the extension's depth folded in) - identical to the
// premise ladder's assembly prompts.
const CHAR_PREMISE_ASSEMBLY_PROMPT = `Here is everything decided about a premise in a roleplay setting:

The premise "{{sel.name}}" follows the player, {{sel.player_name}}, a {{#if sel.player_gender}}{{sel.player_gender}} {{/if}}{{sel.people}} {{sel.profession}} - {{sel.player_appearance}}. {{sel.living}}. {{sel.matters_text}} They answer to {{sel.answers_to}}. {{sel.environment}} Their days are filled with {{sel.duty}}. The atmosphere: {{sel.atmosphere}}. Most of it centers on {{sel.stage}}.{{#if sel.companion_name}} Alongside them works {{sel.companion_name}}, a {{#if sel.companion_gender}}{{sel.companion_gender}} {{/if}}{{sel.companion_people}} {{sel.companion_profession}} - {{sel.companion_personality}}. {{sel.companion_appearance}}.{{/if}}{{#if castBlocks}} {{castBlocks}}{{/if}}{{#if extensionDepthBlock}} {{extensionDepthBlock}}{{/if}}

Write the description of this premise as prose. Invent nothing beyond what is written above - no additional people, places, organizations, or events. Refer to the player character by name and as the player - they are a person, not a type, so do not open by defining what they are ("The X is a..."). People and profession words are common nouns: keep them lowercase unless this setting's own wording capitalizes them.{{#if hasCastOthers}} The other people named in the material are part of this premise's cast. Say who they are and how they fit into the player's days, but do not put them in motion: no scenes, no dialogue, no events already underway.{{/if}}{{#if style}}

{{style}}{{/if}}{{#if profileText}}

{{profileText}}{{/if}}

This is a premise, not a scene: no opening moment, no dialogue, no events already in motion - the adventure that starts play is built separately. The duty is an ongoing circumstance of the player's life, not a task or a goal - write it as a plain fact of their world. No stakes language.

Write plainly and connectedly: complete sentences that flow into each other with everyday words (and, but, so, most days, because). Never compress into fragments, and do not weigh word choices - first plain word wins. For the rhythm only - not the content, and not the name - aim for something like: "Corin sleeps above the pump-house and spends his days patching hull seams; the money never quite stretches to week's end, and the harbor fog sets the pace of everything." No headings, no lists, no title line - prose only.`;

const CHAR_PREMISE_ASSEMBLY_PROMPT_LIST = `Here is everything decided about a premise in a roleplay setting:

Name: {{sel.name}}
The player: {{sel.player_name}}, a {{#if sel.player_gender}}{{sel.player_gender}} {{/if}}{{sel.people}} {{sel.profession}}
Appearance: {{sel.player_appearance}}
Living and working: {{sel.living}}
Circumstances: {{sel.matters_text}}
Answers to: {{sel.answers_to}}
Environment: {{sel.environment}}
What fills their days: {{sel.duty}}
Atmosphere: {{sel.atmosphere}}
Where it centers: {{sel.stage}}{{#if sel.companion_name}}
Companion: {{sel.companion_name}}, a {{#if sel.companion_gender}}{{sel.companion_gender}} {{/if}}{{sel.companion_people}} {{sel.companion_profession}} - {{sel.companion_personality}}; {{sel.companion_appearance}}{{/if}}{{#if castBlocks}}
{{castBlocks}}{{/if}}{{#if extensionDepthBlock}}
{{extensionDepthBlock}}{{/if}}

Write the description of this premise as prose. Invent nothing beyond what is written above - no additional people, places, organizations, or events. Refer to the player character by name and as the player - they are a person, not a type, so do not open by defining what they are ("The X is a..."). People and profession words are common nouns: keep them lowercase unless this setting's own wording capitalizes them.{{#if hasCastOthers}} The other people named in the material are part of this premise's cast. Say who they are and how they fit into the player's days, but do not put them in motion: no scenes, no dialogue, no events already underway.{{/if}}{{#if style}}

{{style}}{{/if}}{{#if profileText}}

{{profileText}}{{/if}}

This is a premise, not a scene: no opening moment, no dialogue, no events already in motion - the adventure that starts play is built separately. The duty is an ongoing circumstance of the player's life, not a task or a goal - write it as a plain fact of their world. No stakes language.

Write plainly and connectedly: complete sentences that flow into each other with everyday words (and, but, so, most days, because). Never compress into fragments, and do not weigh word choices - first plain word wins. For the rhythm only - not the content, and not the name - aim for something like: "Corin sleeps above the pump-house and spends his days patching hull seams; the money never quite stretches to week's end, and the harbor fog sets the pace of everything." No headings, no lists, no title line - prose only.`;

// Adventure -----------------------------------------------------------------

const ADVENTURE_TEMPLATES = {
  stctx: STCTX,
  whoLine: WHO_LINE,
  presenceLine: PRESENCE_LINE,
  companionNote: COMPANION_NOTE,
};

const ADVENTURE_RUNGS = [
  {
    id: 'occasion', label: 'The occasion', kind: 'list', bounds: [1, 1],
    prompt: `{{stctx}}The player is {{sel.player_name}}, a {{sel.people}} {{sel.profession}}. What fills their days: {{sel.duty}}. Where it centers: {{sel.stage}}. Their circumstances: {{sel.matters_text || sel.matters_level || sel.matters}}.

List 8 occasions that could put {{sel.player_name}} somewhere specific at a given moment - reasons to be out and about that grow from this life: the ordinary rounds of the work, something just beginning, something to deliver or collect, being sent somewhere, an errand of their own, a stretch of time to fill. Grounded in the circumstances; nothing dramatic in the option itself. Short phrases.`,
  },
  {
    id: 'place', label: 'Where exactly', kind: 'list', bounds: [1, 1],
    prompt: `{{stctx}}The occasion: {{sel.occasion}}. The premise centers on: {{sel.stage}}.

List 8 exact places in this setting where that occasion could put {{sel.player_name}} - each a specific spot someone could stand, not a kind of place. Short labels.`,
  },
  {
    id: 'conditions', label: 'The world right now', kind: 'list', bounds: [1, 1],
    prepend: [ST_NO_CONDITIONS],
    strip: { prefix: ST_NO_CONDITIONS },
    defaultPick: '',
    prompt: `{{stctx}}The occasion: {{sel.occasion}}. {{#if hasStandingEnvironment}}The standing environment: {{sel.environment}}. {{/if}}List 8 things the world is doing at this moment - weather, light, temperature, noise, the texture of the hour - that fit. Real, ordinary conditions only: no invented concepts, nothing symbolic. Short labels.`,
  },
  {
    // No model call: a weighted CLIENT roll over scene-presence outcomes.
    // The weight formula is engine-side; the toggles (below) are the
    // player's bias and ARE ladder data.
    id: 'presence', label: 'Who is there', kind: 'presence', bounds: [1, 1],
    key: 'presence', defaultPick: 'other',
    toggles: [
      { id: 'higherSolo', label: 'Higher chance of starting alone', default: true },
      { id: 'companionBias', label: 'Higher chance of the companion', default: true, when: { field: 'companion' } },
      { id: 'allowBoth', label: 'Allow the companion AND one other', default: false, when: { field: 'companion' } },
    ],
  },
  {
    // Only runs when an OTHER person is in the scene (with or without the
    // companion); the presence rung already decided that.
    id: 'counterpart', label: 'Who exactly', kind: 'list', bounds: [1, 1],
    when: { any: [{ field: 'presence', equals: 'other' }, { field: 'presence', equals: 'both' }] },
    prompt: `{{stctx}}The occasion: {{sel.occasion}}. They are at: {{sel.place}}. The world right now: {{sel.conditions || 'ordinary'}}.

{{#if sel.presence == "both"}}Their companion {{sel.companion.name}} is already there. List 8 OTHER people who could also be there at that moment, given the occasion{{else}}List 8 people who could be there at that moment, given the occasion{{/if}} - people who belong to this life and plausibly share this moment of it: tied to the work, the place, or the player's circumstances. Each option: their role in the player's life in a few words. No strangers with errands, no one arrived from nowhere, no one remarkable.`,
  },
  {
    id: 'counterpart_name', label: 'Their name', kind: 'names', bounds: [1, 1],
    when: { any: [{ field: 'presence', equals: 'other' }, { field: 'presence', equals: 'both' }] },
    excludeRecent: true, excludeSel: ['player_name', 'companion.name'],
    excludePools: ['player_name_corpus'],
    roleFilter: 'counterpart',
    corpusPrompt: `{{stctx}}Naming task for a person in this setting: {{sel.counterpart}}, at {{sel.place}}.

Name the closest real-world naming tradition for a person like this in this setting - the time, place, and social world whose ordinary first names would sound right. Answer in one short phrase.

Then list 15 ordinary first names in use in that tradition: common names, the kind a clerk would read without pausing, not rare or stylish ones.

Then list 15 first names that are overused in stories of this kind - the stock names that keep turning up in fiction like this.

First names only in both lists: one name per person, no family names, no nicknames, no titles.`,
    prompt: `Invent exactly 6 new first names for this person in this setting: {{sel.counterpart}}, at {{sel.place}}.

{{#if tradition}}The closest real-world naming tradition here: {{tradition}}

{{/if}}Use these ordinary first names as your model:
{{corpus | bullets}}{{#if slop}}

These first names are overused in stories of this kind - do not use them, and do not make a close variation of one:
{{slop}}{{/if}}

Match the model names in construction and sound, and keep each name about as long as theirs, without copying or closely imitating any of them. Keep the names plain and unremarkable, the kind a neighbor would use without a second look - not the names of a story's leads. Invent names the model list could have contained. First names only: one name per person, no family names, no nicknames, no titles. Do not make the person's role part of the name - no titles, honorifics, or role words.{{#if excludeNames}}
Do not reuse any of these already-taken names: {{excludeNames}}.{{/if}}`,
  },
  {
    id: 'counterpart_look', label: 'Their look', kind: 'list', bounds: [1, 1],
    when: { any: [{ field: 'presence', equals: 'other' }, { field: 'presence', equals: 'both' }] },
    prompt: `{{stctx}}List 8 one-line looks for the following person in this setting: {{sel.counterpart}}, at {{sel.place}}. Physical facts only: build, clothing, one notable feature. No personality, no mood, no manner of movement - that is what the manner rung is for.`,
  },
  {
    // Runs for the companion too: personality is who they are, manner is
    // how they occupy this scene. The tone-carrier of the opening.
    id: 'counterpart_manner', label: 'How they are', kind: 'list', bounds: [1, 1],
    when: { all: [{ field: 'presence' }, { not: { field: 'presence', equals: 'solo' } }] },
    prompt: `{{stctx}}The occasion: {{sel.occasion}}. The world right now: {{sel.conditions || 'ordinary'}}.

List 8 ways the following person could be acting right now, at this moment, given the occasion - their bearing in this scene: how they occupy themselves, how they respond to the player, what they are in the middle of. Concretely behavioral - what they are doing and how, not adjectives about their soul. Short phrases.

The person: {{#if sel.presence == "companion"}}{{sel.companion.name}} ({{sel.companion.profession}}; personality: {{sel.companion.personality}}){{else}}{{sel.counterpart_name || sel.counterpart}} ({{sel.counterpart}}){{/if}}.`,
  },
  {
    // The pivot: concrete, immediate, answerable - adapts to whether a
    // person is present. No escape-dependencies below it.
    id: 'matter', label: 'The matter at hand', kind: 'list', bounds: [1, 1],
    prepend: [ST_NO_MATTER],
    strip: { prefix: ST_NO_MATTER },
    defaultPick: '',
    prompt: `{{stctx}}The occasion: {{sel.occasion}}. The world right now: {{sel.conditions || 'ordinary'}}. {{whoLine}}

{{#if sel.presence == "solo"}}List 8 things that could be in front of the player at this moment - something concrete and immediate that invites a response: a door waiting to be knocked, a task waiting to be picked up, something odd that draws the eye, something about to need them. Small scale, answerable.{{else}}List 8 things that could be between the player and {{#if sel.presence == "both"}}the two of them{{else}}this person{{/if}} at this moment - something concrete and immediate that gives the player something to respond to: something they want, ask, offer, hand over, complain about, or are in the middle of. Small scale, answerable.{{/if}} No grand plots, no mysteries with hidden answers, no revelations about the past. Short phrases.`,
  },
  {
    // Ordinary furniture of the scene - the affordances a player can reach
    // for. [1,3] of 10: a few salient objects woven in, not an inventory.
    id: 'at_hand', label: 'Item detail', kind: 'list', bounds: [1, 3],
    prompt: `{{stctx}}Where they are: {{sel.place}}. The occasion: {{sel.occasion}}.

List 10 concrete things present in that place right now - objects, fixtures, tools, traces of the work - things a person could see, pick up, or trip over. Ordinary and specific. Short labels.`,
  },
  {
    // The detail: a specific thing that implies something without
    // explaining it. This is what keeps an opening from feeling assembled.
    id: 'detail', label: 'Extra detail', kind: 'list', bounds: [1, 1],
    prompt: `{{stctx}}Where: {{sel.place}}. The world right now: {{sel.conditions || 'ordinary'}}.{{#if sel.counterpart}} Present: {{sel.counterpart}}.{{/if}}

List 8 small, concrete details that could be present there - things that say something about the place or the people in it without explaining anything: a worn spot, an improvised fix, a trace of habit, something someone left behind, something that doesn't (or does) belong. Each a specific physical thing, not a mood. Short phrases.`,
  },
  {
    // Literal logbook label, no corpus - same policy as the premise title.
    id: 'name', label: 'Title', kind: 'list', bounds: [1, 1],
    excludeNames: true,
    prompt: `{{stctx}}Everything decided about this adventure:
The player: {{sel.player_name}}, a {{sel.people}} {{sel.profession}}; the occasion: {{sel.occasion}}; where: {{sel.place}}{{#if sel.counterpart}}; present: {{sel.counterpart_name || sel.counterpart}}{{/if}}.

Give 6 titles for this adventure, named like an entry in a logbook or a shift roster: two to ten plain words naming the time, the place, or the task. For example: "Berth Four, Morning Watch", "Ledger Backlog in the Rain", "Lost on the Green Sea, Late at Night". Vary the pattern between titles. No drama, no subtitles, no story-style titling.{{#if excludeNames}}
Do not reuse any of these already-taken titles: {{excludeNames}}.{{/if}}`,
  },
  {
    // The assembly is the OPENING NARRATION ITSELF - second person,
    // present tense, ending on a beat the player can answer. Style is
    // carried by exemplars (the openings bank), never by adjectives.
    id: 'assembly', label: 'Assembly', kind: 'assembly', bounds: [0, 0],
    profileContext: `The player: {{sel.player_name}}, a {{sel.people}} {{sel.profession}}. Where: {{sel.place}}.`,
    prompt: `Here is everything decided about the opening adventure of a roleplay scene:

The adventure "{{sel.name}}": you are at {{sel.place}}, {{sel.occasion}}. {{#if sel.conditions}}{{sel.conditions}}. {{/if}}{{#if presenceLine}}Present: {{presenceLine}}. {{else}}You are alone here. {{/if}}The matter at hand: {{sel.matter || 'nothing pressing - just the moment as it is'}}. Also here: {{sel.at_hand}}{{#if sel.detail}}. A telling detail: {{sel.detail}}{{/if}}.{{#if companionPresent}} {{companionNote}}{{/if}}

Write the opening narration of play - the passage the player reads when this adventure begins. Second person, present tense: the player is "you". The narration never refers to the player in the third person and never names them in its own voice; if their name comes up, it is because someone says it.{{#if style}}

{{style}}{{/if}}{{#if profileText}}

{{profileText}}{{/if}}{{#if openings}}

Write in the manner of these sample openings - their person, tense, rhythm, sentence shape, paragraph shape, and tone. Use NONE of their content: not their characters, places, objects, or events.

{{openings}}

{{/if}}Work only with what is decided above - no additional people, places, organizations, or backstory. The person present (when there is one) acts and speaks; what they say follows from what is decided about them and the occasion, and may name the player. A person is named at most once with their role or title attached; every later mention is their name alone or a pronoun. Ground the moment in the senses early. Use the telling detail once, where it lands naturally. End at a beat the player can answer - the person's line, a look, an unfinished gesture, the thing in front of you - not a question addressed to the player, and no "What do you do?". No headings, no lists, no title line - narration only.`,
    promptList: `Here is everything decided about the opening adventure of a roleplay scene:

Name: {{sel.name}}
The player: {{sel.player_name}}, a {{sel.people}} {{sel.profession}}
Where: {{sel.place}}
Occasion: {{sel.occasion}}
The world: {{sel.conditions || '(ordinary, nothing worth noting)'}}
Present: {{presenceLine || '(nobody - you are alone here)'}}
The matter at hand: {{sel.matter || '(nothing pressing)'}}
Also here: {{sel.at_hand || '(nothing salient)'}}
Telling detail: {{sel.detail || '(none)'}}{{#if companionPresent}}
{{companionNote}}{{/if}}

Write the opening narration of play - the passage the player reads when this adventure begins. Second person, present tense: the player is "you". The narration never refers to the player in the third person and never names them in its own voice; if their name comes up, it is because someone says it.{{#if style}}

{{style}}{{/if}}{{#if profileText}}

{{profileText}}{{/if}}{{#if openings}}

Write in the manner of these sample openings - their person, tense, rhythm, sentence shape, paragraph shape, and tone. Use NONE of their content: not their characters, places, objects, or events.

{{openings}}

{{/if}}Work only with what is decided above - no additional people, places, organizations, or backstory. The person present (when there is one) acts and speaks; what they say follows from what is decided about them and the occasion, and may name the player. A person is named at most once with their role or title attached; every later mention is their name alone or a pronoun. Ground the moment in the senses early. Use the telling detail once, where it lands naturally. End at a beat the player can answer - the person's line, a look, an unfinished gesture, the thing in front of you - not a question addressed to the player, and no "What do you do?". No headings, no lists, no title line - narration only.`,
  },
  {
    // Adventures rewrite toward the openings bank as well as the voice.
    id: 'style_pass', label: 'Style pass', kind: 'style_pass', bounds: [0, 0],
    styleSource: 'voice+openings',
    profileContext: `The player: {{sel.player_name}}, a {{sel.people}} {{sel.profession}}. Where: {{sel.place}}.`,
    prompt: `Here is a finished text:

{{assemblyText}}

Rewrite it in the manner of the style material below. Keep every fact, name, and detail, and the order in which ideas appear - change only the wording, sentence rhythm, and phrasing. Do not add or remove information, and do not invent anything. Output only the rewritten text.

Style material (manner of, never content of):
{{styleMaterial}}`,
  },
];

// Character -----------------------------------------------------------------
//
// One ladder, two halves: identity and depth. Three
// ways in, differing only in where the identity facts come from; the
// assembly is dual-mode - standalone: a library bio; premise path: the
// PREMISE's own re-assembly with the depth folded in.

const CHARACTER_TEMPLATES = {
  ctx: CTX,
};

const CHARACTER_RUNGS = [
  {
    // No model call: a client roll over the fixed gender list (seeded by
    // the character seeder), so naming and appearance prompts know which
    // gender they are describing.
    id: 'gender', label: 'Gender', kind: 'pool', bounds: [1, 1],
    key: 'char_gender', decisionsKey: 'gender',
    fromPool: 'char_gender_pool',
  },
  {
    id: 'people', label: 'People', kind: 'list', bounds: [1, 1],
    key: 'char_people', decisionsKey: 'people',
    preferPool: 'people_pool',
    prompt: `{{ctx}}List 10 distinct peoples a character could belong to{{#if context}} in this setting{{else}} - species, ancestries, cultures, or kinds of people{{/if}}. Plain words without a leading "The" - these are kinds of people, not factions or titled groups. Not defined by what they do or where they live, either: a people is not a job, a trade, or a team, so no profession-like or activity-based names and no hyphenated compounds built from activities. Lowercase unless the setting's own wording capitalizes them. Short labels.`,
  },
  {
    id: 'profession', label: 'Profession', kind: 'list', bounds: [1, 1],
    key: 'char_profession', decisionsKey: 'profession',
    preferPool: 'profession_pool',
    prompt: `{{ctx}}The character is {{sel.char_people}}{{#if context}} in this setting{{/if}}.

List 12 professions that would exist for them - work that actually needs doing{{#if context}} here{{/if}}, not adventurer classes. Lowercase common nouns, not titles: "hull scrapper", not "Hull Scrapper". Short labels.`,
  },
  {
    id: 'name', label: 'Name', kind: 'names', bounds: [1, 1],
    key: 'char_name', decisionsKey: 'name',
    excludeRecent: true, excludeSel: ['player_name', 'companion.name'],
    excludePools: ['player_name_corpus'],
    corpusPrompt: `{{ctx}}Naming task for this character.

Name the closest real-world naming tradition for a {{#if sel.char_gender}}{{sel.char_gender}} {{/if}}{{sel.char_people}} {{sel.char_profession}}{{#if context}} in this setting{{/if}} - the time, place, and social world whose ordinary first names would sound right. Answer in one short phrase.

Then list 15 ordinary first names in use in that tradition{{#if sel.char_gender}} fitting a {{sel.char_gender}} character{{/if}}: common names, the kind a clerk would read without pausing, not rare or stylish ones.

Then list 15 first names that are overused in stories of this kind - the stock names that keep turning up in fiction like this.

First names only in both lists: one name per person, no family names, no nicknames, no titles.`,
    prompt: `Invent exactly 6 new first names for a {{#if sel.char_gender}}{{sel.char_gender}} {{/if}}{{sel.char_people}} {{sel.char_profession}}{{#if context}} in this setting{{/if}}.

{{#if tradition}}The closest real-world naming tradition here: {{tradition}}

{{/if}}Use these ordinary first names as your model:
{{corpus | bullets}}{{#if slop}}

These first names are overused in stories of this kind - do not use them, and do not make a close variation of one:
{{slop}}{{/if}}

Match the model names in construction and sound, and keep each name about as long as theirs, without copying or closely imitating any of them. Keep the names plain and unremarkable, the kind a neighbor would use without a second look - not the names of a story's leads. Invent names the model list could have contained. First names only: one name per person, no family names, no nicknames, no titles.{{#if excludeNames}}
Do not reuse any of these already-taken names: {{excludeNames}}.{{/if}}`,
  },
  {
    // The player's personality belongs to the user by default - the rung
    // only rolls when they opt in (the start card sets sel.player_personality).
    id: 'personality', label: 'Personality', kind: 'list', bounds: [1, 1],
    key: 'char_personality', decisionsKey: 'personality',
    when: { any: [{ not: { field: 'target', equals: 'player' } }, { field: 'player_personality' }] },
    prompt: `{{ctx}}List 10 distinct personalities a {{sel.char_people}} {{sel.char_profession}}{{#if context}} in this setting{{/if}} might have. One line each: temperament above all, and how they treat strangers. No titles: do not name or label each personality - start the line directly with the temperament.`,
  },
  {
    id: 'appearance', label: 'Appearance', kind: 'list', bounds: [1, 1],
    key: 'char_appearance', decisionsKey: 'appearance',
    prompt: `{{ctx}}List 8 distinct appearances for a {{#if sel.char_gender}}{{sel.char_gender}} {{/if}}{{sel.char_people}} {{sel.char_profession}} in this setting, for this character. Physical facts only: build, clothing, gear, one notable mark, reflecting their people and gender where relevant. No personality, no mood, no manner of movement - no "weary", no "purposeful", no "calculating gaze"; that is what personalities are for. One line each.`,
  },
  {
    // Proper nouns dropped MECHANICALLY: a capitalized mid-item word the
    // context itself uses passes; anything else is an invention and dies.
    id: 'history', label: 'History', kind: 'list', bounds: [1, 1],
    key: 'char_history', decisionsKey: 'history',
    properNounFilter: true,
    prompt: `{{ctx}}The character: {{sel.char_name}}, a {{sel.char_people}} {{sel.char_profession}}{{#if sel.char_personality}} ({{sel.char_personality}}){{/if}}{{#if sel.player_name}}. The player is {{sel.player_name}}{{/if}}.

List 8 things that happened to them before now. Each one noteworthy - the kind of event that stays worth mentioning years later, whether it took years or a single afternoon. State the event only: no consequence drawn from it, no lesson, no turning point. Lowercase, no proper nouns: people, places, groups, and ships go by plain labels unless this setting itself names them. Short phrases.`,
  },
  {
    id: 'want', label: 'What they want', kind: 'list', bounds: [1, 1],
    key: 'char_want', decisionsKey: 'want',
    prompt: `{{ctx}}The character: {{sel.char_name}}, a {{sel.char_people}} {{sel.char_profession}}.

List 8 things {{sel.char_name}} wants. WANTS THAT RECUR OR PERSIST - things that keep coming back week after week: something they keep needing, working toward, failing to get, or putting off. A want should say something about who they are - not a one-off craving ("a glass of cold cider" is a moment, not a want), and not a grand ambition or a quest. Short phrases.`,
  },
  {
    id: 'limit', label: 'Limit', kind: 'list', bounds: [1, 1],
    key: 'char_limit', decisionsKey: 'limit',
    prompt: `{{ctx}}The character: {{sel.char_name}}, a {{sel.char_people}} {{sel.char_profession}}.

List 8 things {{sel.char_name}} will not do, or cannot do. Start each with a verb - a plain statement of refusal or inability, not a trait of theirs. Concrete. Short phrases.`,
  },
  {
    // Player-related rung: only when the seed carries a player, and never
    // for the player target ("where they stand with the player" would be
    // self-referential - the character IS the player).
    id: 'standing', label: 'Relationship with you', kind: 'list', bounds: [1, 1],
    key: 'char_standing', decisionsKey: 'standing',
    when: { all: [{ not: { field: 'target', equals: 'player' } }, { field: 'player_name' }] },
    prepend: [CHAR_JUST_THERE],
    prompt: `{{ctx}}The player: {{sel.player_name}}, a {{sel.people}} {{sel.profession}}. The character: {{sel.char_name}}, a {{sel.char_people}} {{sel.char_profession}}{{#if sel.char_personality}} ({{sel.char_personality}}){{/if}}.

List 8 brief statements of where {{sel.char_name}} stands with the player - the standing state between the two. Cover the plain range: sometimes there's nothing in particular between them, or it's only their job, they might simply like the player's company, it could be a friendship, or maybe a grudge, debt, or obligation - include those last only when they are real here. Each item one short plain sentence.`,
  },
  {
    // Dual-mode final rung: standalone assembles a library bio; the
    // premise path re-assembles the PREMISE with the depth folded in
    // (no splicing, no separate bio). The prompt/promptList are built
    // after CHARACTER_RUNGS (see DEFAULT_LADDERS) because they embed the
    // standalone-bio templates below.
    id: 'assembly', label: 'Assembly', kind: 'assembly', bounds: [0, 0],
    profileContext: `The character: {{sel.char_name}}, a {{sel.char_people}} {{sel.char_profession}}.`,
  },
];

// The character ladder's own style pass: rewrites toward the voice/
// directives material; the premise path means the re-assembled premise
// description (same as the premise ladder's own).
const CHARACTER_STYLE_PASS = {
  id: 'style_pass', label: 'Style pass', kind: 'style_pass', bounds: [0, 0],
  styleSource: 'voice+directives',
  profileContext: `The character: {{sel.char_name}}, a {{sel.char_people}} {{sel.char_profession}}.`,
  prompt: `Here is a finished text:

{{assemblyText}}

Rewrite it in the manner of the style material below. Keep every fact, name, and detail, and the order in which ideas appear - change only the wording, sentence rhythm, and phrasing. Do not add or remove information, and do not invent anything. Output only the rewritten text.

Style material (manner of, never content of):
{{styleMaterial}}`,
};

// The standalone character bio assembly (both material shapes) and the
// premise-branch assembly - split out so the dual-mode template below
// stays readable. These MUST be declared before DEFAULT_LADDERS (the
// registry map below references them at module init).

const CHAR_ASSEMBLY_STANDALONE_PROMPT = `Here is everything decided about a character for a roleplay game:

{{sel.char_name}}, a {{#if sel.char_gender}}{{sel.char_gender}} {{/if}}{{sel.char_people}} {{sel.char_profession}} - {{sel.char_appearance}}.{{#if sel.char_personality}} {{sel.char_personality}}.{{/if}} Before now: {{sel.char_history | trim}}. They want {{sel.char_want | trim}}. They will not, or cannot, {{sel.char_limit | trim}}.{{#if sel.char_standing}} Where they stand with the player: {{sel.char_standing | trim}}.{{/if}}

Write the character's description as prose. Invent nothing beyond what is written above - no additional people, places, organizations, or events. Refer to the character by name; people and profession words are common nouns: keep them lowercase unless the setting's own wording capitalizes them.{{#if style}}

{{style}}{{/if}}{{#if profileText}}

{{profileText}}{{/if}}

Write plainly and connectedly: complete sentences that flow with everyday words (and, but, so, most days). No explaining why - state facts, not reasons. No dialogue: what this person says belongs to play, not the description. No headings, no lists, no title line - prose only.`;

const CHAR_ASSEMBLY_STANDALONE_PROMPT_LIST = `Here is everything decided about a character for a roleplay game:

Name: {{sel.char_name}}
{{#if sel.char_gender}}Gender: {{sel.char_gender}}
{{/if}}People: {{sel.char_people}}
Profession: {{sel.char_profession}}
Appearance: {{sel.char_appearance}}
{{#if sel.char_personality}}Personality: {{sel.char_personality | trim}}
{{/if}}Before now: {{sel.char_history | trim}}
What they want: {{sel.char_want | trim}}
Will not or cannot: {{sel.char_limit | trim}}{{#if sel.char_standing}}
Where they stand with the player: {{sel.char_standing | trim}}{{/if}}

Write the character's description as prose. Invent nothing beyond what is written above - no additional people, places, organizations, or events. Refer to the character by name; people and profession words are common nouns: keep them lowercase unless the setting's own wording capitalizes them.{{#if style}}

{{style}}{{/if}}{{#if profileText}}

{{profileText}}{{/if}}

Write plainly and connectedly: complete sentences that flow with everyday words (and, but, so, most days). No explaining why - state facts, not reasons. No dialogue: what this person says belongs to play, not the description. No headings, no lists, no title line - prose only.`;

// ---- the registry ----

export const DEFAULT_LADDERS = {
  setting: {
    id: 'default', kind: 'setting', label: 'setting', recentKind: 'setting', version: 2,
    templates: SETTING_TEMPLATES,
    rungs: SETTING_RUNGS,
    selExtras: ['name_pool'],
  },
  premise: {
    id: 'default', kind: 'premise', label: 'premise', recentKind: 'premise', version: 2,
    templates: PREMISE_TEMPLATES,
    seeder: 'premise',
    rungs: PREMISE_RUNGS,
    selExtras: ['profession_pool', 'people_pool', 'player_name_corpus', 'preset_characters', 'player_depth', 'companion_depth'],
    groups: {
      companion: { nullWhen: { not: { field: 'companion', equals: 'yes' } }, nullValue: null },
      matters: {},
    },
    recordPresets: true,
  },
  adventure: {
    id: 'default', kind: 'adventure', label: 'adventure', recentKind: 'adventure', version: 2,
    templates: ADVENTURE_TEMPLATES,
    rungs: ADVENTURE_RUNGS,
    seeder: 'adventure',
  },
  character: {
    id: 'default', kind: 'character', label: 'character', recentKind: 'character', version: 2,
    templates: CHARACTER_TEMPLATES,
    rungs: [...CHARACTER_RUNGS, CHARACTER_STYLE_PASS],
    seeder: 'character',
    recordSel: ['target'],
  },
};

// Splice the dual-mode prompts into the character assembly block
// (kept out of CHARACTER_RUNGS above only for readability).
{
  const asm = DEFAULT_LADDERS.character.rungs.find((b) => b.id === 'assembly');
  asm.prompt = `{{#if sel.target == "standalone"}}${CHAR_ASSEMBLY_STANDALONE_PROMPT}{{else}}${CHAR_PREMISE_ASSEMBLY_PROMPT}{{/if}}`;
  asm.promptList = `{{#if sel.target == "standalone"}}${CHAR_ASSEMBLY_STANDALONE_PROMPT_LIST}{{else}}${CHAR_PREMISE_ASSEMBLY_PROMPT_LIST}{{/if}}`;
}