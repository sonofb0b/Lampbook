// Opt-in native LLM tool calling during play.
// Separate from the automatic post-turn image pipeline: when enabled,
// active tool schemas are sent in `tools` on /v1/chat/completions, and
// chat.js runs a tool-call loop until the model finishes its prose reply.
//
// Requires a model + llama.cpp server (--jinja) that supports OpenAI-style
// tool calls. Off by default.

import { api } from './api.js';
import { getPrefs, savePrefs } from './prefs.js';
import { emit } from './store.js';
import { getAttachedCharacters } from './context.js';
import {
  WEATHER_KINDS,
  getImageGenConfig,
  findCharacterByName,
  generateArt,
} from './image-gen.js';
import { applyWeather } from './weather.js';

export const DEFAULT_TOOLS_CONFIG = {
  enabled: false,
  max_rounds: 3,
  tools: {
    roll_dice: true,
    generate_image: true,
    set_weather: true,
  },
  custom: [],
};

export function getToolsConfig() {
  const saved = getPrefs().tools || {};
  return {
    ...DEFAULT_TOOLS_CONFIG,
    ...saved,
    tools: { ...DEFAULT_TOOLS_CONFIG.tools, ...(saved.tools || {}) },
    custom: Array.isArray(saved.custom) ? saved.custom : [],
  };
}

export function saveToolsConfig(partial) {
  const cur = getToolsConfig();
  const merged = {
    ...cur,
    ...partial,
    tools: { ...cur.tools, ...(partial.tools || {}) },
    custom: partial.custom !== undefined ? partial.custom : cur.custom,
  };
  const p = savePrefs({ tools: merged });
  emit('tools:changed', merged);
  return p;
}

export function toolsEnabled() {
  const cfg = getToolsConfig();
  return !!cfg.enabled && getActiveToolDefinitions().length > 0;
}

// ---- built-in tool registry ----

function rollDice(expression) {
  const clean = String(expression || '1d20').replace(/\s+/g, '').toLowerCase();
  const m = clean.match(/^(\d*)d(\d+)([+-]\d+)?$/);
  if (!m) {
    return { error: `Invalid dice expression "${expression}". Use NdS or NdS+M (for example 1d20, 2d6+3).` };
  }
  const count = Math.min(Math.max(parseInt(m[1] || '1', 10), 1), 100);
  const sides = Math.min(Math.max(parseInt(m[2], 10), 2), 10000);
  const mod = m[3] ? parseInt(m[3], 10) : 0;
  const rolls = [];
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const r = 1 + Math.floor(Math.random() * sides);
    rolls.push(r);
    sum += r;
  }
  return { expression: clean, rolls, modifier: mod, total: sum + mod };
}

export const BUILTIN_TOOLS = [
  {
    id: 'roll_dice',
    title: 'Roll dice',
    description: 'Lets the model roll NdS(+M) dice for uncertain outcomes and use the real result.',
    definition: {
      type: 'function',
      function: {
        name: 'roll_dice',
        description: 'Roll standard tabletop dice (NdS or NdS+M) when an outcome is uncertain.',
        parameters: {
          type: 'object',
          properties: {
            expression: {
              type: 'string',
              description: 'Dice notation such as 1d20, 2d6+3, or 1d100.',
            },
            reason: {
              type: 'string',
              description: 'Brief note on what the roll is testing.',
            },
          },
          required: ['expression'],
        },
      },
    },
    async execute(args) {
      const res = rollDice(args?.expression);
      if (args?.reason) res.reason = String(args.reason);
      return res;
    },
  },
  {
    id: 'generate_image',
    title: 'Generate scene image',
    description: 'Lets the model request a background, action, or character image via the configured image server.',
    definition: {
      type: 'function',
      function: {
        name: 'generate_image',
        description: 'Generate a visual image for the current scene (background environment, foreground physical action, or character portrait).',
        parameters: {
          type: 'object',
          properties: {
            kind: {
              type: 'string',
              enum: ['background', 'action', 'character'],
              description: 'Which visual layer to generate.',
            },
            prompt: {
              type: 'string',
              description: 'Concise visual image-generation prompt describing what should be depicted.',
            },
            character: {
              type: 'string',
              description: 'Exact name of the featured character (for character or action images, if applicable).',
            },
          },
          required: ['kind', 'prompt'],
        },
      },
    },
    async execute(args, ctx) {
      const cfg = getImageGenConfig();
      if (!cfg.server_url) {
        return { ok: false, error: 'No image generation server URL is configured.' };
      }
      const kind = ['background', 'action', 'character'].includes(args?.kind) ? args.kind : 'action';
      const prompt = String(args?.prompt || '').trim();
      if (!prompt) return { ok: false, error: 'Prompt cannot be empty.' };
      const char = args?.character ? findCharacterByName(args.character, getAttachedCharacters()) : null;
      const art = await generateArt({ kind, prompt, character: char });
      if (ctx?.assistantMsg) {
        ctx.assistantMsg.visuals = { ...(ctx.assistantMsg.visuals || {}) };
        if (kind === 'background') ctx.assistantMsg.visuals.background = art;
        else ctx.assistantMsg.visuals.foreground = art;
      }
      return { ok: true, kind, url: art.url, character: art.character || '' };
    },
  },
  {
    id: 'set_weather',
    title: 'Set weather overlay',
    description: 'Lets the model change the active atmospheric weather overlay (none, rain, snow, fog, embers, storm).',
    definition: {
      type: 'function',
      function: {
        name: 'set_weather',
        description: 'Set or clear the visible weather overlay on the play stage.',
        parameters: {
          type: 'object',
          properties: {
            weather: {
              type: 'string',
              enum: WEATHER_KINDS,
              description: 'Weather overlay to display (use "none" to clear).',
            },
          },
          required: ['weather'],
        },
      },
    },
    async execute(args, ctx) {
      const w = WEATHER_KINDS.includes(args?.weather) ? args.weather : 'none';
      if (ctx?.assistantMsg) {
        ctx.assistantMsg.visuals = { ...(ctx.assistantMsg.visuals || {}), weather: w };
      }
      applyWeather(w);
      return { ok: true, weather: w };
    },
  },
];

function parseCustomSchema(raw) {
  if (!raw || !raw.trim()) return { type: 'object', properties: {} };
  try {
    const obj = JSON.parse(raw);
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
  } catch (e) { /* fall back to empty object schema */ }
  return { type: 'object', properties: {} };
}

export function getActiveToolDefinitions() {
  const cfg = getToolsConfig();
  if (!cfg.enabled) return [];
  const builtins = BUILTIN_TOOLS
    .filter((t) => cfg.tools[t.id])
    .map((t) => t.definition);
  const customs = (cfg.custom || [])
    .filter((t) => t && t.enabled !== false && t.name)
    .map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description || t.name,
        parameters: parseCustomSchema(t.parameters),
      },
    }));
  return [...builtins, ...customs];
}

async function executeCustomTool(custom, parsedArgs) {
  if (custom.kind === 'table') {
    const lines = String(custom.entries || '')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (!lines.length) return { error: `Random table "${custom.name}" has no entries.` };
    const pick = lines[Math.floor(Math.random() * lines.length)];
    return { result: pick, entries_count: lines.length };
  }
  // Default: HTTP endpoint via Go proxy (/api/tools/http)
  if (!custom.url) return { error: `Custom tool "${custom.name}" has no URL configured.` };
  const res = await api.callToolHTTP({
    url: custom.url,
    method: custom.method || 'POST',
    args: parsedArgs,
  });
  if (!res.ok) return { error: res.error || `HTTP ${res.status}: ${res.body || ''}` };
  try {
    return JSON.parse(res.body);
  } catch (e) {
    return { result: res.body };
  }
}

export async function executeToolCall(tc, ctx) {
  const name = tc?.function?.name || '';
  const rawArgs = tc?.function?.arguments || '{}';
  let parsedArgs = {};
  try {
    parsedArgs = rawArgs ? JSON.parse(rawArgs) : {};
  } catch (e) {
    return {
      id: tc.id || '',
      name,
      arguments: rawArgs,
      ok: false,
      result: { error: 'Malformed JSON arguments: ' + e.message },
    };
  }

  const cfg = getToolsConfig();
  const tool = BUILTIN_TOOLS.find((t) => cfg.tools[t.id] && t.definition.function.name === name);
  const custom = !tool
    ? (cfg.custom || []).find((t) => t && t.enabled !== false && t.name === name)
    : null;

  if (!tool && !custom) {
    return {
      id: tc.id || '',
      name,
      arguments: parsedArgs,
      ok: false,
      result: { error: `Unknown tool "${name}"` },
    };
  }

  try {
    const result = tool
      ? await tool.execute(parsedArgs, ctx)
      : await executeCustomTool(custom, parsedArgs);
    return {
      id: tc.id || '',
      name,
      arguments: parsedArgs,
      ok: !result?.error && result?.ok !== false,
      result,
    };
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    return {
      id: tc.id || '',
      name,
      arguments: parsedArgs,
      ok: false,
      result: { error: e.message || String(e) },
    };
  }
}
