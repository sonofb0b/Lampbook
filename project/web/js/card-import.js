// SillyTavern character card import pipeline:
//   1. Macro / CBS resolution ({{char}}, {{user}}, {{// ...}}, etc.)
//   2. Verbatim segmentation so the model classifies by index and never
//      paraphrases or drops words when splitting into Setting / Premise /
//      Adventure / Character.
//   3. Natural-language format detection + opt-in prose reformatting.
//   4. Entity creation (Character, and for full import: Setting, Premise,
//      Adventure + sibling branches for alternate greetings, plus portrait upload).

import { api } from './api.js';
import { STRUCTURED_XTC, REWRITE_XTC } from './samplers.js';
import { getCurrentParams } from './ui/params-panel.js';
import { pushBusy, popBusy } from './store.js';
import { detectOpeningWeather } from './image-gen.js';
import { slug } from './id.js';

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
    console.error('card-import output failed to parse, raw text:', text);
    return fallback;
  }
}

// ---- CBS / Macro resolution (CCv3 spec) ----

function splitEscapedComma(str) {
  const out = [];
  let cur = '';
  for (let i = 0; i < str.length; i++) {
    if (str[i] === '\\' && str[i + 1] === ',') {
      cur += ',';
      i++;
    } else if (str[i] === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += str[i];
    }
  }
  out.push(cur);
  return out;
}

export function resolveCardMacros(text, { charName, userName }) {
  if (!text) return '';
  const charReplacement = charName || 'the character';
  const userReplacement = (userName || '').trim() || 'you';

  let out = String(text);
  // Hidden comments and comment macros
  out = out.replace(/\{\{\/\/[\s\S]*?\}\}/gi, '');
  out = out.replace(/\{\{hidden_key:[\s\S]*?\}\}/gi, '');
  out = out.replace(/\{\{comment:[\s\S]*?\}\}/gi, '');

  // {{random:...}} and {{pick:...}} / {{pick::...}}
  out = out.replace(/\{\{(?:random|pick)::?\s*([\s\S]*?)\}\}/gi, (_, body) => {
    const items = splitEscapedComma(body);
    return items[Math.floor(Math.random() * items.length)] ?? '';
  });

  // {{roll:N}} / {{roll:dN}}
  out = out.replace(/\{\{roll:\s*d?(\d+)\s*\}\}/gi, (_, nStr) => {
    const n = Math.max(1, parseInt(nStr, 10) || 1);
    return String(Math.floor(Math.random() * n) + 1);
  });

  // {{reverse:...}}
  out = out.replace(/\{\{reverse:([\s\S]*?)\}\}/gi, (_, body) => [...body].reverse().join(''));

  // {{char}}, <char>, <bot>
  out = out.replace(/\{\{char\}\}|<char>|<bot>/gi, charReplacement);

  // {{user}}, <user>
  out = out.replace(/\{\{user\}\}|<user>/gi, userReplacement);

  return out.trim();
}

// ---- Verbatim segmentation ----

// Splits a card field into verbatim blocks (paragraphs separated by blank
// lines). If a long field has no blank lines at all, splits on single line
// breaks so dense cards can still be partitioned without rewriting a word.
function splitFieldVerbatim(text, source) {
  const normalized = (text || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  let parts = normalized.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
  if (parts.length === 1 && normalized.includes('\n') && normalized.length > 350) {
    parts = normalized.split('\n').map((s) => s.trim()).filter(Boolean);
  }
  return parts.map((textPart) => ({ source, text: textPart }));
}

export function buildCardSegments(card, opts = {}) {
  const charName = card.nickname || card.name || '';
  const macroOpts = { charName, userName: opts.userName || '' };
  const raw = [];

  raw.push(...splitFieldVerbatim(resolveCardMacros(card.description, macroOpts), 'description'));
  raw.push(...splitFieldVerbatim(resolveCardMacros(card.personality, macroOpts), 'personality'));
  raw.push(...splitFieldVerbatim(resolveCardMacros(card.scenario, macroOpts), 'scenario'));
  if (opts.includeMesExample && card.mes_example) {
    raw.push(...splitFieldVerbatim(resolveCardMacros(card.mes_example, macroOpts), 'mes_example'));
  }

  return raw.map((seg, index) => ({ index, source: seg.source, text: seg.text }));
}

// Deterministic fallback when skipping AI analysis or if the model fails:
// description + personality (+ mes_example) -> character, scenario -> premise.
export function defaultManualSplit(card, opts = {}) {
  const charName = card.nickname || card.name || '';
  const macroOpts = { charName, userName: opts.userName || '' };

  const charParts = [
    resolveCardMacros(card.description, macroOpts),
    resolveCardMacros(card.personality, macroOpts),
  ];
  if (opts.includeMesExample && card.mes_example) {
    charParts.push(resolveCardMacros(card.mes_example, macroOpts));
  }
  const scenarioText = resolveCardMacros(card.scenario, macroOpts);

  return {
    settingName: card.name ? `${card.name}'s World` : 'Imported Setting',
    premiseName: card.name ? `${card.name}'s Story` : 'Imported Premise',
    adventureName: card.name ? `Meeting ${card.name}` : 'Opening Scene',
    sections: {
      setting: '',
      premise: scenarioText,
      adventure: '',
      character: charParts.filter(Boolean).join('\n\n'),
    },
    reformatFlags: {
      setting: { needed: false, reason: '' },
      premise: { needed: false, reason: '' },
      adventure: { needed: false, reason: '' },
      character: { needed: false, reason: '' },
    },
  };
}

// ---- AI analysis (classification + natural-language formatting check) ----

const CLASSIFY_SCHEMA = {
  type: 'object',
  properties: {
    setting_name: { type: 'string' },
    premise_name: { type: 'string' },
    adventure_name: { type: 'string' },
    assignments: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          index: { type: 'integer' },
          target: { type: 'string', enum: ['setting', 'premise', 'adventure', 'character', 'drop'] },
        },
        required: ['index', 'target'],
      },
    },
    formatting: {
      type: 'object',
      properties: {
        setting_needs_reformat: { type: 'boolean' },
        setting_reason: { type: 'string' },
        premise_needs_reformat: { type: 'boolean' },
        premise_reason: { type: 'string' },
        adventure_needs_reformat: { type: 'boolean' },
        adventure_reason: { type: 'string' },
        character_needs_reformat: { type: 'boolean' },
        character_reason: { type: 'string' },
      },
      required: [
        'setting_needs_reformat', 'setting_reason',
        'premise_needs_reformat', 'premise_reason',
        'adventure_needs_reformat', 'adventure_reason',
        'character_needs_reformat', 'character_reason',
      ],
    },
  },
  required: ['setting_name', 'premise_name', 'adventure_name', 'assignments', 'formatting'],
};

const FORMAT_CHECK_SCHEMA = {
  type: 'object',
  properties: {
    needs_reformat: { type: 'boolean' },
    reason: { type: 'string' },
  },
  required: ['needs_reformat', 'reason'],
};

export async function analyzeCardWithModel(card, opts = {}) {
  const mode = opts.mode || 'full';
  const segments = buildCardSegments(card, opts);
  const fallback = defaultManualSplit(card, opts);

  if (!segments.length) return fallback;

  pushBusy();
  try {
    if (mode === 'character') {
      const charText = fallback.sections.character;
      if (!charText) return fallback;
      const body = {
        messages: [{
          role: 'user',
          content:
            'Inspect the following character text from an imported roleplay card. ' +
            'Determine whether it is written in natural prose sentences, or whether it uses non-natural-language formatting ' +
            '(such as key-value sheets, bracketed tag syntax, bulleted trait lists, or abbreviated stat blocks).\n\n' +
            'Set needs_reformat to true if any substantial part is not natural prose, and give a short plain-language reason. ' +
            'Otherwise set needs_reformat to false and reason to an empty string.\n\n' +
            `Character text:\n${charText}`,
        }],
        ...STRUCTURED_XTC,
        ...reasoningEffort(),
        response_format: responseFormat(FORMAT_CHECK_SCHEMA, 'card_format_check'),
      };
      const text = await api.completion(body);
      const parsed = safeParse(text, null);
      if (parsed) {
        fallback.reformatFlags.character = {
          needed: !!parsed.needs_reformat,
          reason: (parsed.reason || '').trim(),
        };
      }
      return fallback;
    }

    // Full import: classify each verbatim segment by index + check natural-language formatting.
    const formattedSegments = segments
      .map((s) => `[${s.index}] (from ${s.source}):\n${s.text}`)
      .join('\n\n');

    const body = {
      messages: [{
        role: 'user',
        content:
          `You are sorting verbatim text segments from an imported roleplay character card for "${card.name || 'Unnamed'}" into four story layers:\n` +
          '- "setting": the overarching world, lore, geography, history, ground rules, or general atmosphere\n' +
          '- "premise": the story arc, scenario setup, ongoing relationship or hook, or player goal\n' +
          '- "adventure": the immediate starting situation, present location, or what is happening right now\n' +
          '- "character": the character\'s identity, appearance, personality, habits, speech, or personal history\n' +
          '- "drop": empty separators or out-of-character formatting artifacts that do not belong in the story\n\n' +
          'Assign every segment index to exactly one target. Do not rewrite or summarize any segment.\n' +
          'Also suggest short, fitting names for setting_name, premise_name, and adventure_name based on the card.\n' +
          'Finally, for each of the four story layers, check whether any text assigned to it uses non-natural-language formatting ' +
          '(such as key-value sheets, bracketed tag syntax, bulleted trait lists, or abbreviated stat blocks) instead of ordinary prose sentences. ' +
          'If so, set the corresponding *_needs_reformat flag to true with a brief plain-language reason; otherwise false with an empty reason.\n\n' +
          `Segments:\n${formattedSegments}`,
      }],
      ...STRUCTURED_XTC,
      ...reasoningEffort(),
      response_format: responseFormat(CLASSIFY_SCHEMA, 'card_classification'),
    };

    const text = await api.completion(body);
    const parsed = safeParse(text, null);
    if (!parsed || !Array.isArray(parsed.assignments)) {
      return fallback;
    }

    const buckets = { setting: [], premise: [], adventure: [], character: [] };
    const seen = new Set();
    for (const a of parsed.assignments) {
      if (typeof a?.index !== 'number' || seen.has(a.index)) continue;
      const seg = segments[a.index];
      if (!seg) continue;
      seen.add(a.index);
      if (a.target && buckets[a.target]) {
        buckets[a.target].push(seg.text);
      }
    }
    // Any segment the model forgot to list stays verbatim in its safest default bucket.
    for (const seg of segments) {
      if (seen.has(seg.index)) continue;
      if (seg.source === 'scenario') buckets.premise.push(seg.text);
      else buckets.character.push(seg.text);
    }

    const fmt = parsed.formatting || {};
    const sections = {
      setting: buckets.setting.join('\n\n'),
      premise: buckets.premise.join('\n\n'),
      adventure: buckets.adventure.join('\n\n'),
      character: buckets.character.join('\n\n'),
    };

    return {
      settingName: (parsed.setting_name || '').trim() || fallback.settingName,
      premiseName: (parsed.premise_name || '').trim() || fallback.premiseName,
      adventureName: (parsed.adventure_name || '').trim() || fallback.adventureName,
      sections,
      reformatFlags: {
        setting: { needed: !!sections.setting && !!fmt.setting_needs_reformat, reason: (fmt.setting_reason || '').trim() },
        premise: { needed: !!sections.premise && !!fmt.premise_needs_reformat, reason: (fmt.premise_reason || '').trim() },
        adventure: { needed: !!sections.adventure && !!fmt.adventure_needs_reformat, reason: (fmt.adventure_reason || '').trim() },
        character: { needed: !!sections.character && !!fmt.character_needs_reformat, reason: (fmt.character_reason || '').trim() },
      },
    };
  } finally {
    popBusy();
  }
}

// ---- Optional AI reformatting to natural prose ----

const REFORMAT_SCHEMA = {
  type: 'object',
  properties: {
    prose: { type: 'string' },
  },
  required: ['prose'],
};

export async function reformatSectionToProse(kind, text) {
  if (!text || !text.trim()) return text;
  pushBusy();
  try {
    const body = {
      messages: [{
        role: 'user',
        content:
          `Rewrite the following ${kind} notes into plain, natural prose paragraphs.\n` +
          'Keep every fact, detail, and trait from the source text. ' +
          'Do not invent new details, do not omit information, and do not add dramatic flourishes or filler.\n\n' +
          `Source text:\n${text}`,
      }],
      ...REWRITE_XTC,
      ...reasoningEffort(),
      response_format: responseFormat(REFORMAT_SCHEMA, 'card_reformat_prose'),
    };
    const out = await api.completion(body);
    const parsed = safeParse(out, null);
    return (parsed?.prose || '').trim() || text;
  } finally {
    popBusy();
  }
}

// ---- Saving imported entities ----

async function uploadPortraitDataURL(dataURL, charName) {
  if (!dataURL) return null;
  const res = await fetch(dataURL);
  const blob = await res.blob();
  const ext = blob.type === 'image/jpeg' ? 'jpg'
    : blob.type === 'image/webp' ? 'webp'
    : blob.type === 'image/gif' ? 'gif'
    : 'png';
  const file = new File([blob], `${slug(charName || 'card')}.${ext}`, { type: blob.type || 'image/png' });
  const uploaded = await api.uploadImage(file);
  return uploaded?.url || null;
}

function buildPreservedExtensions(card) {
  const out = {};
  if (card.extensions && Object.keys(card.extensions).length) {
    out.extensions = card.extensions;
  }
  if (card.unknown_fields && Object.keys(card.unknown_fields).length) {
    out.unknown_fields = card.unknown_fields;
  }
  return Object.keys(out).length ? out : undefined;
}

export async function saveImportedCard({
  card,
  mode,
  userName,
  characterName,
  characterDesc,
  settingName,
  settingDesc,
  premiseName,
  premiseDesc,
  adventureName,
  adventureDesc,
  includeAlternateGreetings,
}) {
  const stamp = Date.now();
  const charNameFinal = (characterName || card.name || 'Imported Character').trim();
  const macroOpts = { charName: card.nickname || charNameFinal, userName: userName || '' };

  let images;
  if (card.portrait_data_url) {
    const url = await uploadPortraitDataURL(card.portrait_data_url, charNameFinal);
    if (url) {
      images = [{ url, label: 'Card portrait', primary: true }];
    }
  }

  const character = {
    id: `${slug(charNameFinal)}-${stamp}`,
    name: charNameFinal,
    description: (characterDesc || '').trim(),
    variables: [],
    ...(images ? { images } : {}),
    ...(buildPreservedExtensions(card) ? { card_extensions: buildPreservedExtensions(card) } : {}),
  };
  await api.saveCharacter(character);

  if (mode === 'character') {
    return { character };
  }

  const setting = {
    id: `${slug(settingName || 'setting')}-${stamp}`,
    name: (settingName || `${charNameFinal}'s World`).trim(),
    description: (settingDesc || '').trim(),
    variables: [],
  };
  await api.saveSetting(setting);

  const premise = {
    id: `${slug(premiseName || 'premise')}-${stamp}`,
    setting_id: setting.id,
    name: (premiseName || `${charNameFinal}'s Story`).trim(),
    description: (premiseDesc || '').trim(),
    variables: [],
    default_characters: [character.id],
  };
  await api.savePremise(premise);

  const firstMes = resolveCardMacros(card.first_mes, macroOpts);
  const rootAdv = {
    id: `${slug(adventureName || 'adventure')}-${stamp}`,
    premise_id: premise.id,
    name: (adventureName || `Opening Scene`).trim(),
    description: (adventureDesc || '').trim(),
    variables: [],
    characters: [character.id],
    messages: firstMes ? [{ id: 1, role: 'assistant', content: firstMes }] : [],
    next_msg_id: firstMes ? 2 : 1,
    is_branch: false,
  };

  // Opening-weather detection for the root adventure and every alternate
  // greeting in one parallel batch (llama.cpp serves them from separate
  // slots). Descriptions come from the import itself - the store isn't
  // pointing at this story yet. A failed check just means no binding.
  const weatherCtx = { settingDesc: setting.description, premiseDesc: premise.description };
  const rootWeather = detectOpeningWeather(rootAdv, weatherCtx).catch((e) => {
    console.error('opening weather detection failed:', e);
    return null;
  });
  const greetingDetections = [];
  if (includeAlternateGreetings && Array.isArray(card.alternate_greetings) && card.alternate_greetings.length) {
    card.alternate_greetings.forEach((g, i) => {
      const altText = resolveCardMacros(g, macroOpts);
      if (!altText) return;
      const altAdv = {
        id: `greeting-${i + 2}-${stamp + i + 1}`,
        premise_id: premise.id,
        name: `${rootAdv.name} (Greeting ${i + 2})`,
        description: rootAdv.description,
        variables: [],
        characters: [character.id],
        messages: [{ id: 1, role: 'assistant', content: altText }],
        next_msg_id: 2,
        is_branch: true,
        parent_file: rootAdv.id,
        branch_from_message_id: 1,
        branch_kind: 'swipe',
      };
      greetingDetections.push({
        altAdv,
        weather: detectOpeningWeather(altAdv, weatherCtx).catch((e) => {
          console.error('opening weather detection failed:', e);
          return null;
        }),
      });
    });
  }

  const rootW = await rootWeather;
  if (rootW && rootW !== 'none') rootAdv.visuals = { weather: rootW };
  await api.saveAdventure(setting.id, premise.id, rootAdv, false);

  const branches = [];
  for (const { altAdv, weather } of greetingDetections) {
    const w = await weather;
    if (w && w !== 'none') altAdv.visuals = { weather: w };
    const savedBranch = await api.saveAdventure(setting.id, premise.id, altAdv, true);
    branches.push(savedBranch || altAdv);
  }

  return { character, setting, premise, adventure: rootAdv, branches };
}
