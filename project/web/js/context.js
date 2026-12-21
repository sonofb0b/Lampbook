// Derives "what's true right now" from the store: the assembled system
// prompt, and the effective (merged) variable set. This is the one place
// the Setting -> Premise -> Characters -> Adventure -> latest message
// cumulative/override chain is implemented.

import { store } from './store.js';
import { mergeVariables, formatVariablesForContext } from './variables.js';
import { voicePromptText, directivesPromptText } from './creative-library.js';

export function getAttachedCharacters() {
  const characterIds = store.currentAdventure?.characters || store.currentPremise?.default_characters || [];
  return characterIds.map((id) => store.characters.find((c) => c.id === id)).filter(Boolean);
}

// Variable chain, later layers win on name collision:
// setting -> premise -> each attached character -> adventure defaults -> latest message snapshot.
export function getCurrentVariables() {
  const layers = [
    store.currentSetting?.variables,
    store.currentPremise?.variables,
    ...getAttachedCharacters().map((c) => c.variables),
    store.currentAdventure?.variables,
  ];
  const msgs = store.currentAdventure?.messages || [];
  const last = msgs[msgs.length - 1];
  if (last?.variables) layers.push(last.variables);
  return mergeVariables(layers);
}

// Description chain is purely additive (no overriding) - every ancestor's
// description contributes, most general first. The active prose voice and
// directives land AFTER all the world content (recency gives them weight)
// but BEFORE the current state block, so the model reads them as "how to
// write" rather than "what is true". This is the injection point that
// makes the creative library's voices shape the transcript the user
// actually reads, not just one-shot entity drafts.
export function buildSystemPrompt() {
  const parts = [];
  if (store.currentSetting?.description) parts.push(store.currentSetting.description);
  if (store.currentPremise?.description) parts.push(store.currentPremise.description);
  getAttachedCharacters().forEach((c) => {
    if (c.description) parts.push(`${c.name}: ${c.description}`);
  });
  if (store.currentAdventure?.description) parts.push(store.currentAdventure.description);

  const style = [voicePromptText(), directivesPromptText()].filter(Boolean).join('\n');
  if (style) parts.push(style);

  const vars = getCurrentVariables();
  if (vars.length) parts.push('Current state:\n' + formatVariablesForContext(vars));

  return parts.join('\n\n');
}

// Pulls live effective values into a copy of a character's permanent
// variable set. Does NOT save anything - the caller (character panel)
// still has to explicitly persist it. This is the "manual writeback"
// step: sync, review, then save.
export function syncCharacterFromLive(character) {
  const live = getCurrentVariables();
  return {
    ...character,
    variables: (character.variables || []).map((v) => {
      const match = live.find((lv) => lv.name === v.name);
      return match ? { ...v, value: match.value } : v;
    }),
  };
}
