// Built-in immutable MATURE / ROMANCE decision ladders.
// Only shown in the ladder picker and editor palette when "Enable mature /
// romance options" is turned on in Parameters (off by default).
//
// Unchanged rungs are cloned from DEFAULT_LADDERS so both sets stay in
// sync; only the new and adjusted rungs are defined here.

import { DEFAULT_LADDERS } from './ladder-defaults.js';

function cloneRung(kind, id, overrides = null) {
  const base = DEFAULT_LADDERS[kind].rungs.find((r) => r.id === id);
  if (!base) throw new Error(`missing default rung ${kind}.${id}`);
  const copy = structuredClone(base);
  return overrides ? { ...copy, ...overrides } : copy;
}

const LEAVE_UNSTATED = 'Leave unstated';
const ST_NO_MATTER = 'Nothing pressing - just the moment as it is';

// ---- Mature Setting ----
// Peoples live in the setting (with a physical-appearance rung for each
// picked people, shared with the default setting) and adds plain
// romantic/courtship norms alongside daily life.

const MATURE_SETTING_RUNGS = [
  cloneRung('setting', 'genre'),
  cloneRung('setting', 'subgenre'),
  cloneRung('setting', 'place'),
  cloneRung('setting', 'peoples'),
  cloneRung('setting', 'people_appearance_1'),
  cloneRung('setting', 'people_appearance_2'),
  cloneRung('setting', 'people_appearance_3'),
  cloneRung('setting', 'aspects'),
  cloneRung('setting', 'daily_life'),
  {
    id: 'romantic_norms', label: 'Romantic & sexual norms', kind: 'list', bounds: [1, 2],
    prompt: `We are designing a {{sel.genre}}{{sub}} setting: {{sel.place}}.
The peoples here: {{peopleLookSummary}}.
Daily life here:
{{sel.daily_life | bullets}}

List 8 ordinary social facts about romance, courtship, flirting, or sexual pairing among the people here - how people meet, how interest is shown, what arrangements or customs are common. Everyday social habits only, plainly stated. No plot, no drama, no titles.`,
  },
  cloneRung('setting', 'name'),
  {
    id: 'assembly', label: 'Assembly', kind: 'assembly', bounds: [0, 0],
    profileContext: `Genre: {{sel.genre}}{{sub}}. The place: {{sel.place}}.`,
    prompt: `Here is everything decided about a roleplay setting:

{{sel.name}}, {{sel.place}} - a {{sel.genre}}{{sub}} setting, inhabited by {{peopleLookSummary}}. It is marked out by {{sel.aspects}}. Daily life there involves {{sel.daily_life}}. When it comes to romance and pairing: {{sel.romantic_norms}}.

Write the description of this setting as prose. Invent nothing beyond what is written above - no additional places, characters, organizations, history, or features.{{#if style}}

{{style}}{{/if}}{{#if profileText}}

{{profileText}}{{/if}}

Write naturally: complete sentences with their ordinary connective words (the, and, there are, because), as if describing the place to someone about to visit. No headings, no lists, no title line - prose only.`,
    promptList: `Here is everything decided about a roleplay setting:

Name: {{sel.name}}
Genre: {{sel.genre}}{{sub}}
The place: {{sel.place}}
Peoples and how they look: {{peopleLookSummary}}
What marks this place out:
{{sel.aspects | bullets}}
Daily life:
{{sel.daily_life | bullets}}
Romantic norms:
{{sel.romantic_norms | bullets}}

Write the description of this setting as prose. Invent nothing beyond what is written above - no additional places, characters, organizations, history, or features.{{#if style}}

{{style}}{{/if}}{{#if profileText}}

{{profileText}}{{/if}}

Write naturally: complete sentences with their ordinary connective words (the, and, there are, because), as if describing the place to someone about to visit. No headings, no lists, no title line - prose only.`,
  },
  cloneRung('setting', 'style_pass'),
];

// ---- Mature Premise ----
// Pulls peoples from the setting's people_pool when available (falls back to
// rolling normally), guarantees a companion, adds an optional companion
// intimate-details rung (with "Leave unstated" at the top) and a plain
// companion standing rung.

function companionRung(id) {
  const r = cloneRung('premise', id);
  delete r.when; // companion is always included in the mature premise ladder
  return r;
}

const MATURE_PREMISE_RUNGS = [
  cloneRung('premise', 'player_gender'),
  cloneRung('premise', 'profession'),
  cloneRung('premise', 'peoples'),
  cloneRung('premise', 'player_appearance'),
  cloneRung('premise', 'player_name'),
  companionRung('companion_profession'),
  companionRung('companion_people'),
  companionRung('companion_gender'),
  companionRung('companion_name'),
  companionRung('companion_personality'),
  companionRung('companion_appearance'),
  {
    id: 'companion_intimate', label: 'Companion intimate details', kind: 'list', bounds: [1, 1],
    group: 'companion', decisionsKey: 'intimate',
    prepend: [LEAVE_UNSTATED],
    strip: { prefix: LEAVE_UNSTATED },
    defaultPick: '',
    prompt: `{{ctx}}The companion is {{sel.companion_name}}, a {{#if sel.companion_gender}}{{sel.companion_gender}} {{/if}}{{sel.companion_people}} {{sel.companion_profession}}. Their appearance: {{sel.companion_appearance}}.

List 6 plain, concrete physical descriptions of {{sel.companion_name}}'s intimate body and sexual anatomy, fitting their people, gender, and appearance. If they are genderless, alien, or shifting, describe whatever non-human, absent, or changeable physical features fit their people rather than assuming ordinary human anatomy. Physical facts only - proportions, build, markings, or features under their clothes. No personality, no mood, no euphemisms, no exaggeration. One line each.`,
  },
  {
    id: 'companion_standing', label: 'Relationship with you', kind: 'list', bounds: [1, 1],
    group: 'companion', decisionsKey: 'standing',
    prompt: `{{ctx}}The player is {{sel.player_name}}, a {{#if sel.player_gender}}{{sel.player_gender}} {{/if}}{{sel.people}} {{sel.profession}}. The companion is {{sel.companion_name}}, a {{#if sel.companion_gender}}{{sel.companion_gender}} {{/if}}{{sel.companion_people}} {{sel.companion_profession}} ({{sel.companion_personality}}).

List 8 distinct romantic or sexual dynamics that could currently exist between {{sel.companion_name}} and {{sel.player_name}}. Every single option must involve clear romantic attraction, flirting, sexual tension, a casual physical arrangement, or an active romantic/sexual relationship - not merely a professional or friendly connection. Keep each option grounded in ordinary adult life, with no melodrama, no debts, and no secret plots. One plain sentence each.`,
  },
  cloneRung('premise', 'atmosphere'),
  cloneRung('premise', 'duty'),
  cloneRung('premise', 'living'),
  cloneRung('premise', 'stage'),
  cloneRung('premise', 'matters'),
  cloneRung('premise', 'matters_level'),
  cloneRung('premise', 'matters_text'),
  cloneRung('premise', 'answers_to'),
  cloneRung('premise', 'environment'),
  cloneRung('premise', 'name'),
  {
    id: 'assembly', label: 'Assembly', kind: 'assembly', bounds: [0, 0],
    profileContext: `The player: a {{sel.people}} {{sel.profession}}. What fills their days: {{sel.duty}}.`,
    prompt: `Here is everything decided about a premise in a roleplay setting:

The premise "{{sel.name}}" follows the player, {{sel.player_name}}, a {{#if sel.player_gender}}{{sel.player_gender}} {{/if}}{{sel.people}} {{sel.profession}} - {{sel.player_appearance}}. {{sel.living}}. {{sel.matters_text}} They answer to {{sel.answers_to}}. {{sel.environment}} Their days are filled with {{sel.duty}}. The atmosphere: {{sel.atmosphere}}. Most of it centers on {{sel.stage}}.{{#if sel.companion_name}} Alongside them is {{sel.companion_name}}, a {{#if sel.companion_gender}}{{sel.companion_gender}} {{/if}}{{sel.companion_people}} {{sel.companion_profession}} - {{sel.companion_personality}}. {{sel.companion_appearance}}.{{#if sel.companion_intimate}} {{sel.companion_intimate}}.{{/if}}{{#if sel.companion_standing}} {{sel.companion_standing}}.{{/if}}{{/if}}{{#if castBlocks}} {{castBlocks}}{{/if}}{{#if depthBlocks}} {{depthBlocks}}{{/if}}

Write the description of this premise as prose. Invent nothing beyond what is written above - no additional people, places, organizations, or events. Refer to the player character by name and as the player - they are a person, not a type, so do not open by defining what they are ("The X is a..."). People and profession words are common nouns: keep them lowercase unless this setting's own wording capitalizes them.{{#if hasCastOthers}} The other people named in the material are part of this premise's cast. Say who they are and how they fit into the player's days, but do not put them in motion: no scenes, no dialogue, no events already underway.{{/if}}{{#if style}}

{{style}}{{/if}}{{#if profileText}}

{{profileText}}{{/if}}

This is a premise, not a scene: no opening moment, no dialogue, no events already in motion - the adventure that starts play is built separately. The duty is an ongoing circumstance of the player's life, not a task or a goal - write it as a plain fact of their world. No stakes language.

Write plainly and connectedly: complete sentences that flow into each other with everyday words (and, but, so, most days, because). Never compress into fragments, and do not weigh word choices - first plain word wins. No headings, no lists, no title line - prose only.`,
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
Companion: {{sel.companion_name}}, a {{#if sel.companion_gender}}{{sel.companion_gender}} {{/if}}{{sel.companion_people}} {{sel.companion_profession}} - {{sel.companion_personality}}; {{sel.companion_appearance}}{{#if sel.companion_intimate}}; {{sel.companion_intimate}}{{/if}}{{#if sel.companion_standing}}; {{sel.companion_standing}}{{/if}}{{/if}}{{#if castBlocks}}
{{castBlocks}}{{/if}}{{#if depthBlocks}}
{{depthBlocks}}{{/if}}

Write the description of this premise as prose. Invent nothing beyond what is written above - no additional people, places, organizations, or events. Refer to the player character by name and as the player - they are a person, not a type, so do not open by defining what they are ("The X is a..."). People and profession words are common nouns: keep them lowercase unless this setting's own wording capitalizes them.{{#if hasCastOthers}} The other people named in the material are part of this premise's cast. Say who they are and how they fit into the player's days, but do not put them in motion: no scenes, no dialogue, no events already underway.{{/if}}{{#if style}}

{{style}}{{/if}}{{#if profileText}}

{{profileText}}{{/if}}

This is a premise, not a scene: no opening moment, no dialogue, no events already in motion - the adventure that starts play is built separately. The duty is an ongoing circumstance of the player's life, not a task or a goal - write it as a plain fact of their world. No stakes language.

Write plainly and connectedly: complete sentences that flow into each other with everyday words (and, but, so, most days, because). Never compress into fragments, and do not weigh word choices - first plain word wins. No headings, no lists, no title line - prose only.`,
  },
  cloneRung('premise', 'style_pass'),
];

// ---- Mature Adventure ----
// Same grounded structure as the default adventure ladder, biased toward
// starting with the companion and opened up to off-duty, personal, and
// private moments alongside work or errands.

const MATURE_ADVENTURE_RUNGS = [
  {
    id: 'occasion', label: 'The occasion', kind: 'list', bounds: [1, 1],
    prompt: `{{stctx}}The player is {{sel.player_name}}, a {{sel.people}} {{sel.profession}}. What fills their days: {{sel.duty}}. Where it centers: {{sel.stage}}. Their circumstances: {{sel.matters_text || sel.matters_level || sel.matters}}.

List 8 occasions that could put {{sel.player_name}} somewhere specific at a given moment - mixing ordinary work or errands with off-duty hours, a shared meal or drink, winding down at the end of the day, a quiet stretch indoors, or time spent together. Grounded in this life; nothing dramatic in the option itself. Short phrases.`,
  },
  {
    id: 'place', label: 'Where exactly', kind: 'list', bounds: [1, 1],
    prompt: `{{stctx}}The occasion: {{sel.occasion}}. The premise centers on: {{sel.stage}}.

List 8 exact places in this setting where that occasion could put {{sel.player_name}} - each a specific spot someone could stand or sit, including private rooms or quiet corners where the occasion fits. Short labels.`,
  },
  cloneRung('adventure', 'conditions'),
  {
    id: 'presence', label: 'Who is there', kind: 'presence', bounds: [1, 1],
    key: 'presence', defaultPick: 'companion',
    toggles: [
      { id: 'higherSolo', label: 'Higher chance of starting alone', default: false },
      { id: 'companionBias', label: 'Higher chance of the companion', default: true, when: { field: 'companion' } },
      { id: 'allowBoth', label: 'Allow the companion AND one other', default: false, when: { field: 'companion' } },
    ],
  },
  cloneRung('adventure', 'counterpart'),
  cloneRung('adventure', 'counterpart_name'),
  cloneRung('adventure', 'counterpart_look'),
  cloneRung('adventure', 'counterpart_manner'),
  {
    id: 'matter', label: 'The matter at hand', kind: 'list', bounds: [1, 1],
    prepend: [ST_NO_MATTER],
    strip: { prefix: ST_NO_MATTER },
    defaultPick: '',
    prompt: `{{stctx}}The occasion: {{sel.occasion}}. The world right now: {{sel.conditions || 'ordinary'}}. {{whoLine}}

{{#if sel.presence == "solo"}}List 8 things that could be in front of the player at this moment - something concrete and immediate that invites a response. Small scale, answerable.{{else}}List 8 things that could be between the player and {{#if sel.presence == "both"}}the two of them{{else}}this person{{/if}} at this moment - something concrete and immediate that gives the player something to respond to: an ordinary favor, a comment or invitation, something they hand over, a moment of closeness, or simply what they are in the middle of. Small scale, answerable.{{/if}} No grand plots, no mysteries with hidden answers, no revelations about the past. Short phrases.`,
  },
  cloneRung('adventure', 'at_hand'),
  cloneRung('adventure', 'detail'),
  cloneRung('adventure', 'name'),
  cloneRung('adventure', 'assembly'),
  cloneRung('adventure', 'style_pass'),
];

export const MATURE_LADDERS = {
  setting: {
    ...DEFAULT_LADDERS.setting,
    id: 'mature',
    name: 'Mature setting',
    isDefault: true,
    rungs: MATURE_SETTING_RUNGS,
  },
  premise: {
    ...DEFAULT_LADDERS.premise,
    id: 'mature',
    name: 'Mature premise',
    isDefault: true,
    groups: { companion: {}, matters: {} },
    rungs: MATURE_PREMISE_RUNGS,
  },
  adventure: {
    ...DEFAULT_LADDERS.adventure,
    id: 'mature',
    name: 'Mature adventure',
    isDefault: true,
    rungs: MATURE_ADVENTURE_RUNGS,
  },
};
