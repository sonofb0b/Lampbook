// Pure logic for the variable system. No fetch, no DOM, no store access -
// everything here takes plain data in and returns plain data out.

// Merge variable layers root-to-leaf; a later layer overrides an earlier
// one by name. This is the "descriptions are cumulative, variables
// override" rule applied to variables specifically.
export function mergeVariables(layers) {
  const map = new Map();
  for (const layer of layers) {
    for (const v of layer || []) {
      map.set(v.name, v);
    }
  }
  return Array.from(map.values());
}

// A variable only resolves to a descriptor label if has_descriptor is on
// AND its value is numeric - text/boolean variables never get bucketed.
export function resolveDescriptor(variable) {
  if (!variable.has_descriptor || typeof variable.value !== 'number') return null;
  for (const d of variable.descriptors || []) {
    const min = d.min ?? -Infinity;
    const max = d.max ?? Infinity;
    if (variable.value >= min && variable.value <= max) return d.label;
  }
  return null;
}

// Best-effort type inference from a raw string: "true"/"false" become
// booleans, numeric strings become numbers, everything else stays text.
// Shared by manual entry (variable-editor.js) and AI generation
// (generate.js) so both paths land on the same value types.
export function coerceValue(raw) {
  if (typeof raw !== 'string') return raw;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  const n = Number(raw);
  if (raw.trim() !== '' && !isNaN(n)) return n;
  return raw;
}

// Text block injected into the system prompt: descriptor label when
// available, otherwise the raw value. Disabled variables are omitted.
export function formatVariablesForContext(variables) {
  return variables
    .filter((v) => v.enabled)
    .map((v) => {
      const d = resolveDescriptor(v);
      return `${v.name}: ${d !== null ? d : v.value}`;
    })
    .join('\n');
}

// JSON schema for the batched variable-check call. Numeric variables ask
// for an unrestricted delta (add to current value); text/boolean variables
// ask for the full new value directly.
export function buildVariableCheckSchema(variables) {
  const properties = {};
  variables.forEach((v) => {
    if (typeof v.value === 'number') {
      properties[v.name] = { type: 'number', description: 'amount to add to the current value; 0 if unchanged' };
    } else if (typeof v.value === 'boolean') {
      properties[v.name] = { type: 'boolean', description: 'new value; repeat current if unchanged' };
    } else {
      properties[v.name] = { type: 'string', description: 'new value; repeat current if unchanged' };
    }
  });
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}

// Applies a { name: value } update map to a variable list. Numeric
// variables treat the update as a delta; text/boolean treat it as a
// full replacement.
export function applyVariableUpdates(variables, updates) {
  if (!updates || typeof updates !== 'object') return variables;
  return variables.map((v) => {
    if (!Object.prototype.hasOwnProperty.call(updates, v.name)) return v;
    const u = updates[v.name];
    if (typeof v.value === 'number') {
      return typeof u === 'number' && Number.isFinite(u) ? { ...v, value: v.value + u } : v;
    }
    if (typeof v.value === 'boolean') {
      return typeof u === 'boolean' ? { ...v, value: u } : v;
    }
    return u == null ? v : { ...v, value: String(u) };
  });
}
