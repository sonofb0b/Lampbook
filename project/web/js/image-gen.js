// Image generation configuration, split post-turn visual checks, and
// generation helpers for the 3-tier stage visual system:
//   - background (scene setting, overrides #backgroundLayer during play)
//   - weather    (lightweight canvas overlay: none/rain/snow/fog/embers/storm)
//   - foreground (action or character portrait/full-body with optional cutout)
//
// Each auto-check is a small, separate json_schema completion so the model
// focuses on one decision at a time; independent checks run in parallel
// against llama.cpp's multiple slots.

import { api } from './api.js';
import { store, emit } from './store.js';
import { getPrefs, savePrefs } from './prefs.js';
import { getAttachedCharacters } from './context.js';
import { getCurrentParams } from './ui/params-panel.js';
import { STRUCTURED_XTC } from './samplers.js';

export const WEATHER_KINDS = ['none', 'rain', 'snow', 'fog', 'embers', 'storm'];

export const DEFAULT_IMAGE_GEN = {
  enabled: false,
  backend: 'a1111', // 'openai' | 'a1111' | 'comfyui'
  server_url: 'http://127.0.0.1:7860',
  api_key: '',
  model: '',
  steps: 25,
  cfg_scale: 7,
  sampler: '',
  comfy_workflow: '',
  comfy_ref_workflow: '',
  ref_mode: 'auto', // 'auto' | 'img2img' | 'edits' | 'none'
  denoising: 0.65,
  bg_width: 1024,
  bg_height: 576,
  fg_width: 640,
  fg_height: 896,
  style_prefix: '',
  negative_prompt: '',
  cutout: true,
  cutout_color: '#00ff00',
  cutout_prompt: 'solid bright green background, isolated subject',
  cutout_tolerance: 48,
  auto_background: false,
  auto_weather: false,
  auto_action: false,
  auto_character: false,
  pane_side: 'left', // 'left' | 'right'
  pane_collapsed: false,
};

export function getImageGenConfig() {
  return { ...DEFAULT_IMAGE_GEN, ...(getPrefs().image_gen || {}) };
}

export function saveImageGenConfig(partial) {
  const merged = { ...getImageGenConfig(), ...partial };
  const p = savePrefs({ image_gen: merged });
  emit('imagegen:changed', merged);
  return p;
}

function reasoningEffort() {
  const effort = getCurrentParams().reasoning_effort;
  return effort === undefined ? {} : { reasoning_effort: effort };
}

// ---- character helpers ----

export function getPrimaryCharacterImage(char) {
  const imgs = char?.images;
  if (!Array.isArray(imgs) || !imgs.length) return null;
  return imgs.find((i) => i.primary) || imgs[0];
}

export function findCharacterByName(name, pool) {
  if (!name) return null;
  const target = name.trim().toLowerCase();
  if (!target) return null;
  const list = pool || getAttachedCharacters();
  return list.find((c) => (c.name || '').trim().toLowerCase() === target)
    || list.find((c) => (c.name || '').trim().toLowerCase().includes(target))
    || (store.characters || []).find((c) => (c.name || '').trim().toLowerCase() === target)
    || null;
}

export function characterVisualSummary(char) {
  if (!char) return '';
  const parts = [];
  if (char.fields?.people) parts.push(char.fields.people);
  if (char.fields?.profession) parts.push(char.fields.profession);
  if (char.fields?.appearance) parts.push(char.fields.appearance);
  if (!parts.length && char.description) parts.push(char.description);
  return parts.join('; ').trim();
}

// ---- effective visual state across message history ----

// Walks backwards through adventure messages (up to upToIndex, default end)
// to resolve the active background, weather, and foreground image at that
// point in the story.
export function resolveEffectiveVisuals(adventure, upToIndex) {
  const msgs = adventure?.messages || [];
  const end = upToIndex !== undefined ? Math.min(upToIndex, msgs.length - 1) : msgs.length - 1;
  let background = null;
  let foreground = null;
  let weather = 'none';
  let weatherSet = false;

  for (let i = end; i >= 0; i--) {
    const v = msgs[i]?.visuals;
    if (!v) continue;
    if (!background && v.background?.url) background = v.background;
    if (!foreground && v.foreground?.url) foreground = v.foreground;
    if (!weatherSet && v.weather) {
      weather = v.weather;
      weatherSet = true;
    }
    if (background && foreground && weatherSet) break;
  }
  // Adventure-level opening visuals (bound at creation) are the baseline;
  // any message-level visuals found above override them.
  const base = adventure?.visuals || {};
  if (!background && base.background?.url) background = base.background;
  if (!foreground && base.foreground?.url) foreground = base.foreground;
  if (!weatherSet && base.weather) weather = base.weather;
  return { background, foreground, weather };
}

// ---- context formatting for visual checks ----

function buildSceneContext(adventure, targetMsgIndex) {
  const msgs = adventure?.messages || [];
  const end = targetMsgIndex !== undefined ? targetMsgIndex : msgs.length - 1;
  const recent = msgs.slice(Math.max(0, end - 3), end + 1);
  const transcript = recent
    .map((m) => `${m.role === 'user' ? 'Player' : 'Story'}: ${m.content || ''}`)
    .join('\n\n');

  const chars = getAttachedCharacters();
  const charBlock = chars.length
    ? chars.map((c) => `- ${c.name}: ${characterVisualSummary(c) || 'no visual notes'}`).join('\n')
    : '(none listed)';

  const prev = resolveEffectiveVisuals(adventure, end - 1);

  return {
    settingName: store.currentSetting?.name || '',
    settingDesc: store.currentSetting?.description || '',
    premiseDesc: store.currentPremise?.description || '',
    adventureDesc: adventure?.description || '',
    transcript,
    latestText: msgs[end]?.content || '',
    characters: chars,
    charBlock,
    prevBackgroundPrompt: prev.background?.prompt || '',
    prevWeather: prev.weather || 'none',
    hasPreviousBackground: !!prev.background?.url,
  };
}

async function runSchemaCheck(name, schema, promptText) {
  const body = {
    messages: [{ role: 'user', content: promptText }],
    response_format: {
      type: 'json_schema',
      json_schema: { name, schema, strict: true },
    },
    ...STRUCTURED_XTC,
    ...reasoningEffort(),
  };
  const text = await api.completion(body);
  return JSON.parse(text);
}

// ---- split post-turn checks ----

export async function checkBackgroundChange(ctx) {
  const schema = {
    type: 'object',
    properties: {
      changed: { type: 'boolean' },
      prompt: { type: 'string' },
    },
    required: ['changed', 'prompt'],
    additionalProperties: false,
  };

  const prevNote = ctx.hasPreviousBackground
    ? `Current displayed background: ${ctx.prevBackgroundPrompt || '(already set)'}`
    : 'No background image has been generated yet for this scene.';

  const prompt =
    `Decide whether the scene's physical location or environment changed in the latest turn, ` +
    `or needs an initial background image because none is shown yet.\n` +
    `If changed is true, write a concise visual image-generation prompt describing only the environment, ` +
    `architecture, lighting, and atmosphere without characters in the foreground.\n` +
    `If changed is false, return an empty string for prompt.\n\n` +
    `Setting: ${ctx.settingName}\n${ctx.settingDesc}\n` +
    `Scene: ${ctx.adventureDesc}\n` +
    `${prevNote}\n\n` +
    `Recent exchange:\n${ctx.transcript}`;

  return runSchemaCheck('background_check', schema, prompt);
}

// ---- opening-weather detection (adventure creation) ----

// Pure prompt assembly for the opening-weather check so it can be read and
// tweaked without touching the call around it. openingText (a verbatim
// first storyteller message, if the adventure already has one) is the
// strongest signal and lands after the descriptions.
export function buildOpeningWeatherPrompt(settingDesc, premiseDesc, adventureDesc, openingText) {
  return (
    `Read the opening scene of an interactive story and decide what the weather or atmosphere ` +
    `is at the exact moment the story begins.\n\n` +
    `Setting: ${settingDesc || '(none)'}\n\n` +
    `Premise: ${premiseDesc || '(none)'}\n\n` +
    `Opening scene: ${adventureDesc || '(none)'}\n\n` +
    (openingText ? `Opening message:\n${openingText}\n\n` : '') +
    `Choose exactly one of: ${WEATHER_KINDS.join(', ')}.\n\n` +
    `"none" covers clear or mild conditions, scenes that happen indoors or underground, ` +
    `and any scene that simply doesn't say.\n` +
    `"rain" is falling rain or drizzle.\n` +
    `"snow" is falling snow.\n` +
    `"fog" is fog, mist, or heavy haze.\n` +
    `"embers" is drifting sparks, ash, or cinders from fire.\n` +
    `"storm" is a storm with lightning and thunder.\n\n` +
    `Judge the scene as written, not the story's overall mood. If the scene could plausibly ` +
    `go either way, choose "none".`
  );
}

// Runs at adventure creation and returns the opening scene's weather kind.
// Reads the store's current setting/premise unless explicit descriptions
// are passed (the Conjure flow isn't in the store yet when it saves).
// Throws on failure - callers are expected to catch and save unbound.
export async function detectOpeningWeather(adventure, ctx = {}) {
  const schema = {
    type: 'object',
    properties: {
      weather: { type: 'string', enum: WEATHER_KINDS },
    },
    required: ['weather'],
    additionalProperties: false,
  };
  const openingMsg = (adventure?.messages || []).find((m) => m.role === 'assistant');
  const prompt = buildOpeningWeatherPrompt(
    ctx.settingDesc ?? store.currentSetting?.description,
    ctx.premiseDesc ?? store.currentPremise?.description,
    adventure?.description,
    openingMsg?.content,
  );
  const res = await runSchemaCheck('opening_weather', schema, prompt);
  return WEATHER_KINDS.includes(res?.weather) ? res.weather : 'none';
}

// ---- opening-image generation (adventure creation / art pane) ----

// Pure prompt assembly for the opening background image prompt. The
// adventure description is the primary material; setting and premise are
// grounding, and a verbatim first storyteller message (card imports) is
// the strongest signal when present.
export function buildOpeningBackgroundPrompt(settingDesc, premiseDesc, adventureDesc, openingText) {
  return (
    `Write an image-generation prompt for the background of the opening scene of an interactive story.\n\n` +
    `Setting: ${settingDesc || '(none)'}\n\n` +
    `Premise: ${premiseDesc || '(none)'}\n\n` +
    `Opening scene: ${adventureDesc || '(none)'}\n\n` +
    (openingText ? `Opening message:\n${openingText}\n\n` : '') +
    `Describe only the environment: the place, its architecture, the lighting, and the atmosphere. ` +
    `Do not include people or characters. Keep the prompt concise.`
  );
}

// Pure prompt assembly for the opening character-art prompt.
export function buildOpeningCharacterPrompt(character, settingDesc, premiseDesc, adventureDesc, openingText) {
  const name = character?.name || 'the character';
  const summary = characterVisualSummary(character) || '(no appearance notes)';
  return (
    `Write an image-generation prompt for character art of a person present in the opening scene of an interactive story.\n\n` +
    `Setting: ${settingDesc || '(none)'}\n\n` +
    `Premise: ${premiseDesc || '(none)'}\n\n` +
    `Opening scene: ${adventureDesc || '(none)'}\n\n` +
    (openingText ? `Opening message:\n${openingText}\n\n` : '') +
    `Character: ${name}\n${summary}\n\n` +
    `Describe only this character as they appear in the opening scene: their expression, posture, and clothing, ` +
    `using the notes above. Do not describe scenery or background. Keep the prompt concise.`
  );
}

const OPENING_IMAGE_SCHEMA = {
  type: 'object',
  properties: { prompt: { type: 'string' } },
  required: ['prompt'],
  additionalProperties: false,
};

async function draftOpeningBackgroundPrompt(settingDesc, premiseDesc, adventureDesc, openingText) {
  const res = await runSchemaCheck(
    'opening_background',
    OPENING_IMAGE_SCHEMA,
    buildOpeningBackgroundPrompt(settingDesc, premiseDesc, adventureDesc, openingText),
  );
  return typeof res?.prompt === 'string' ? res.prompt.trim() : '';
}

async function draftOpeningCharacterPrompt(character, settingDesc, premiseDesc, adventureDesc, openingText) {
  const res = await runSchemaCheck(
    'opening_character',
    OPENING_IMAGE_SCHEMA,
    buildOpeningCharacterPrompt(character, settingDesc, premiseDesc, adventureDesc, openingText),
  );
  return typeof res?.prompt === 'string' ? res.prompt.trim() : '';
}

function resolveCastForAdventure(adventure) {
  const ids = Array.isArray(adventure?.characters)
    ? adventure.characters
    : (store.currentPremise?.default_characters || []);
  return ids
    .map((id) => (store.characters || []).find((c) => c.id === id))
    .filter(Boolean);
}

// Which character, if any, should get opening character art. Ladder-made
// adventures record who is present at the opening in their decisions
// record (solo / companion / other / both); manual adventures and card
// imports rely on the attached cast. A library character matching the
// present person is preferred over a description-only stand-in so
// reference images carry over.
export function findOpeningCharacter(adventure, ctx = {}) {
  const cast = Array.isArray(ctx.characters)
    ? ctx.characters.filter(Boolean)
    : resolveCastForAdventure(adventure);
  const byName = (name) => {
    if (!name) return null;
    const target = String(name).trim().toLowerCase();
    const match = (c) => (c.name || '').trim().toLowerCase() === target;
    return cast.find(match) || (store.characters || []).find(match) || null;
  };
  const premiseDecisions = ctx.premiseDecisions ?? store.currentPremise?.decisions;
  const playerIds = new Set((premiseDecisions?.preset_characters || [])
    .filter((p) => p.role === 'player')
    .map((p) => p.id)
    .filter(Boolean));
  const nonPlayerCast = cast.filter((c) => !playerIds.has(c.id) && c.origin_role !== 'player');

  const d = adventure?.decisions;
  if (d?.presence) {
    if (d.presence === 'solo') return null;
    if (d.presence === 'companion' || d.presence === 'both') {
      const companion = premiseDecisions?.companion;
      const compChar = byName(companion?.name)
        || nonPlayerCast.find((c) => c.origin_role === 'companion');
      if (compChar) return compChar;
      if (companion?.name) {
        return {
          id: '',
          name: companion.name,
          description: '',
          fields: {
            people: companion.people || '',
            profession: companion.profession || '',
            appearance: companion.appearance || '',
          },
        };
      }
    }
    if (d.presence === 'other') {
      const otherChar = byName(d.counterpart_name)
        || nonPlayerCast.find((c) => c.origin_role === 'other');
      if (otherChar) return otherChar;
      if (d.counterpart_name || d.counterpart_look) {
        return {
          id: '',
          name: d.counterpart_name || 'Someone',
          description: '',
          fields: {
            profession: d.counterpart || '',
            appearance: d.counterpart_look || '',
          },
        };
      }
    }
    // "both" already picked the companion above; if the record named
    // nobody usable, fall through to the attached cast.
  }
  return nonPlayerCast[0] || null;
}

// Runs the opening image generation hands-off: drafts the background and
// character prompts (in parallel - two LLM slots), then renders the images
// one after the other so a local GPU isn't hit with two renders at once.
// Writes results onto adventure.visuals (keeping any bound weather) and
// returns true when at least one image landed. Callers save the adventure.
export async function generateOpeningVisuals(adventure, ctx = {}, onStatus) {
  if (!adventure) return false;
  const settingDesc = ctx.settingDesc ?? store.currentSetting?.description;
  const premiseDesc = ctx.premiseDesc ?? store.currentPremise?.description;
  const openingMsg = (adventure.messages || []).find((m) => m.role === 'assistant');
  const openingText = openingMsg?.content || '';
  const character = findOpeningCharacter(adventure, ctx);

  onStatus?.('Drafting opening image prompts...');
  const [bgPrompt, charPrompt] = await Promise.all([
    draftOpeningBackgroundPrompt(settingDesc, premiseDesc, adventure.description, openingText)
      .catch((e) => {
        console.error('opening background prompt failed:', e);
        return '';
      }),
    character
      ? draftOpeningCharacterPrompt(character, settingDesc, premiseDesc, adventure.description, openingText)
        .catch((e) => {
          console.error('opening character prompt failed:', e);
          return '';
        })
      : Promise.resolve(''),
  ]);

  const visuals = { ...(adventure.visuals || {}) };
  let changed = false;

  if (bgPrompt) {
    onStatus?.('Generating opening background...');
    try {
      visuals.background = await generateArt({ kind: 'background', prompt: bgPrompt });
      changed = true;
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      console.error('opening background generation failed:', e);
    }
  }
  if (charPrompt && character) {
    onStatus?.('Generating opening character art...');
    try {
      visuals.foreground = await generateArt({ kind: 'character', prompt: charPrompt, character });
      changed = true;
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      console.error('opening character generation failed:', e);
    }
  }
  if (changed) adventure.visuals = visuals;
  return changed;
}

export async function checkWeatherChange(ctx) {
  const schema = {
    type: 'object',
    properties: {
      changed: { type: 'boolean' },
      weather: { type: 'string', enum: WEATHER_KINDS },
    },
    required: ['changed', 'weather'],
    additionalProperties: false,
  };

  const prompt =
    `Decide whether the visible outdoor weather or atmospheric particle effect in the scene changed ` +
    `(or should be cleared because the scene moved indoors).\n` +
    `Allowed weather values: ${WEATHER_KINDS.join(', ')}.\n` +
    `Current weather overlay: ${ctx.prevWeather}.\n` +
    `If the weather did not change, set changed to false and repeat the current weather.\n\n` +
    `Scene: ${ctx.adventureDesc}\n\n` +
    `Recent exchange:\n${ctx.transcript}`;

  return runSchemaCheck('weather_check', schema, prompt);
}

export async function checkActionHappened(ctx) {
  const schema = {
    type: 'object',
    properties: {
      happened: { type: 'boolean' },
      character: { type: 'string' },
      prompt: { type: 'string' },
    },
    required: ['happened', 'character', 'prompt'],
    additionalProperties: false,
  };

  const prompt =
    `Decide whether a major physical action or direct physical interaction between characters took place in the latest turn ` +
    `(such as combat, embracing, grabbing, falling, or a dramatic physical act) that warrants a dedicated action illustration.\n` +
    `Routine conversation, walking, adjusting clothing, or standing still is false.\n` +
    `If happened is true, write a concise visual image-generation prompt for the foreground subject(s), pose, and clothing ` +
    `using the character appearances below (omit scenery and background details), and put the primary named character's exact name in character ` +
    `(or empty string if none). If happened is false, leave character and prompt empty.\n\n` +
    `Characters:\n${ctx.charBlock}\n\n` +
    `Recent exchange:\n${ctx.transcript}`;

  return runSchemaCheck('action_check', schema, prompt);
}

export async function checkFeaturedCharacter(ctx) {
  const schema = {
    type: 'object',
    properties: {
      present: { type: 'boolean' },
      character: { type: 'string' },
      prompt: { type: 'string' },
    },
    required: ['present', 'character', 'prompt'],
    additionalProperties: false,
  };

  const prompt =
    `Decide whether another named character (besides the player) is actively present or focused on in the latest turn.\n` +
    `If present is true, put that character's exact name in character and write a concise visual image-generation ` +
    `prompt for a portrait or full-body view of them as they currently appear, reflecting their expression, ` +
    `posture, clothing, and appearance notes (omit scenery and background details).\n` +
    `If no other named character is present, set present to false and leave character and prompt empty.\n\n` +
    `Characters:\n${ctx.charBlock}\n\n` +
    `Recent exchange:\n${ctx.transcript}`;

  return runSchemaCheck('character_check', schema, prompt);
}

// Manual prompt drafter used by the per-message 3-option image drawer.
export async function draftPromptForKind(kind, adventure, msgIndex, chosenCharName = '') {
  const ctx = buildSceneContext(adventure, msgIndex);
  const schema = {
    type: 'object',
    properties: {
      prompt: { type: 'string' },
      character: { type: 'string' },
    },
    required: ['prompt', 'character'],
    additionalProperties: false,
  };

  let instruction = '';
  if (kind === 'background') {
    instruction =
      `Write a concise visual image-generation prompt for the current scene's background environment, ` +
      `lighting, and atmosphere without foreground characters. Leave character empty.`;
  } else if (kind === 'action') {
    instruction =
      `Write a concise visual image-generation prompt illustrating the foreground physical action or ` +
      `interaction from the latest turn, using the character appearance notes below. Put the primary ` +
      `named character's name in character (or empty string if none).`;
  } else {
    const focus = chosenCharName ? `Focus specifically on the character named "${chosenCharName}". ` : '';
    instruction =
      `${focus}Write a concise visual image-generation prompt for a portrait or full-body view of the ` +
      `featured character as they currently appear in the latest turn (expression, posture, clothing, ` +
      `and appearance notes). Put their exact name in character.`;
  }

  const prompt =
    `${instruction}\n\n` +
    `Setting: ${ctx.settingName}\n${ctx.settingDesc}\n` +
    `Scene: ${ctx.adventureDesc}\n` +
    `Characters:\n${ctx.charBlock}\n\n` +
    `Recent exchange:\n${ctx.transcript}`;

  return runSchemaCheck('draft_image_prompt', schema, prompt);
}

// ---- image generation request builder ----

export async function generateArt({ kind, prompt, character = null, signal = null, overrides = {} }) {
  const cfg = { ...getImageGenConfig(), ...overrides };
  if (!cfg.server_url) {
    throw new Error('Image generation server URL is not configured (open Images in the header)');
  }

  const isForeground = kind === 'action' || kind === 'character';
  const refImg = isForeground && character ? getPrimaryCharacterImage(character) : null;

  const promptParts = [];
  if (cfg.style_prefix?.trim()) promptParts.push(cfg.style_prefix.trim());
  promptParts.push(prompt.trim());
  if (isForeground && cfg.cutout && cfg.cutout_prompt?.trim()) {
    promptParts.push(cfg.cutout_prompt.trim());
  }

  let comfyWorkflow = cfg.comfy_workflow || '';
  if (cfg.backend === 'comfyui' && refImg && cfg.comfy_ref_workflow?.trim()) {
    comfyWorkflow = cfg.comfy_ref_workflow;
  }

  // Decide ref_mode: 'auto' uses the backend's natural reference path
  // (ComfyUI uploads + substitutes {{ref_image}}; A1111/OpenAI only use
  // img2img/edits when explicitly selected so plain txt2img doesn't break).
  let refMode = cfg.ref_mode || 'auto';
  if (refMode === 'auto') {
    refMode = cfg.backend === 'comfyui' ? 'comfy' : 'none';
  }

  const req = {
    backend: cfg.backend,
    server_url: cfg.server_url,
    api_key: cfg.api_key || '',
    model: cfg.model || '',
    prompt: promptParts.join(', '),
    negative_prompt: cfg.negative_prompt || '',
    width: isForeground ? Number(cfg.fg_width) || 640 : Number(cfg.bg_width) || 1024,
    height: isForeground ? Number(cfg.fg_height) || 896 : Number(cfg.bg_height) || 576,
    steps: Number(cfg.steps) || 25,
    cfg_scale: Number(cfg.cfg_scale) || 7,
    sampler: cfg.sampler || '',
    comfy_workflow: comfyWorkflow,
    ref_image_url: (refImg && refMode !== 'none') ? refImg.url : '',
    ref_mode: refMode,
    denoising: Number(cfg.denoising) || 0.65,
    cutout: isForeground && !!cfg.cutout,
    cutout_color: cfg.cutout_color || 'auto',
    cutout_tolerance: Number(cfg.cutout_tolerance) || 48,
  };

  const res = await api.generateImage(req, signal);
  return {
    url: res.url,
    prompt: prompt.trim(),
    kind,
    character: character?.name || '',
  };
}

// Standalone portrait generation for the Character editor.
export async function generateCharacterPortrait(char, customPrompt, signal = null) {
  const basePrompt = (customPrompt || '').trim()
    || `character portrait of ${char.name || 'character'}, ${characterVisualSummary(char) || 'detailed appearance'}`;
  return generateArt({
    kind: 'character',
    prompt: basePrompt,
    character: null, // standalone generation doesn't need an existing ref
    signal,
  });
}

// ---- post-turn orchestrator ----

// Runs all enabled split checks in parallel, then generates any needed
// images sequentially (to avoid GPU VRAM contention) and writes them onto
// assistantMsg.visuals. Errors are caught per-item so a down image server
// never breaks chat saving.
export async function runPostTurnVisuals(adventure, assistantMsg, onStatus) {
  const cfg = getImageGenConfig();
  if (!cfg.enabled) return false;
  if (!cfg.auto_background && !cfg.auto_weather && !cfg.auto_action && !cfg.auto_character) {
    return false;
  }

  const existing = assistantMsg.visuals || {};
  const needBg = cfg.auto_background && !existing.background?.url;
  const needWeather = cfg.auto_weather && !existing.weather;
  const needAction = cfg.auto_action && !existing.foreground?.url;
  const needChar = cfg.auto_character && !existing.foreground?.url;
  if (!needBg && !needWeather && !needAction && !needChar) {
    return false;
  }

  const msgIndex = adventure.messages.indexOf(assistantMsg);
  const ctx = buildSceneContext(adventure, msgIndex >= 0 ? msgIndex : adventure.messages.length - 1);

  onStatus?.('Checking scene visuals...');

  // Run independent checks concurrently across llama.cpp slots.
  const [bgRes, weatherRes, actionRes] = await Promise.all([
    needBg
      ? checkBackgroundChange(ctx).catch((e) => { console.error('bg check failed:', e); return null; })
      : Promise.resolve(null),
    needWeather
      ? checkWeatherChange(ctx).catch((e) => { console.error('weather check failed:', e); return null; })
      : Promise.resolve(null),
    needAction
      ? checkActionHappened(ctx).catch((e) => { console.error('action check failed:', e); return null; })
      : Promise.resolve(null),
  ]);

  let charRes = null;
  if (needChar && !(actionRes?.happened && actionRes.prompt?.trim())) {
    charRes = await checkFeaturedCharacter(ctx).catch((e) => {
      console.error('character check failed:', e);
      return null;
    });
  }

  const visuals = { ...(assistantMsg.visuals || {}) };
  let changed = false;

  if (weatherRes?.changed && WEATHER_KINDS.includes(weatherRes.weather)) {
    visuals.weather = weatherRes.weather;
    changed = true;
  }

  // Generate images sequentially so local GPUs aren't hit with 2 simultaneous renders.
  if (bgRes?.changed && bgRes.prompt?.trim()) {
    onStatus?.('Generating scene background...');
    try {
      visuals.background = await generateArt({ kind: 'background', prompt: bgRes.prompt });
      changed = true;
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      console.error('background image generation failed:', e);
    }
  }

  if (actionRes?.happened && actionRes.prompt?.trim()) {
    onStatus?.('Generating action illustration...');
    try {
      const char = findCharacterByName(actionRes.character, ctx.characters);
      visuals.foreground = await generateArt({ kind: 'action', prompt: actionRes.prompt, character: char });
      changed = true;
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      console.error('action image generation failed:', e);
    }
  } else if (charRes?.present && charRes.prompt?.trim()) {
    onStatus?.(`Generating ${charRes.character || 'character'} portrait...`);
    try {
      const char = findCharacterByName(charRes.character, ctx.characters);
      visuals.foreground = await generateArt({ kind: 'character', prompt: charRes.prompt, character: char });
      changed = true;
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      console.error('character image generation failed:', e);
    }
  }

  if (changed) {
    assistantMsg.visuals = visuals;
  }
  return changed;
}
