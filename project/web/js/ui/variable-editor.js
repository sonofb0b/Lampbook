// Renders an editable variable list into `container`. Mutates the
// `variables` array in place (rows edit the actual objects), and calls
// onChange(variables) after every edit. Reused by every editor that owns
// variables: characters, settings, premises, adventures.

import { coerceValue } from '../variables.js';
import { icon } from './icons.js';

const BUCKET_HELP = 'Buckets let you turn values into words. For example: label "low health" min 1 max 25, label "high health" min 26 max 50';

export function renderVariableEditor(container, variables, onChange) {
  container.innerHTML = '';

  variables.forEach((v, i) => container.appendChild(renderRow(container, variables, v, i, onChange)));

  const addBtn = document.createElement('button');
  addBtn.className = 'btn btn-ghost';
  addBtn.innerHTML = `${icon('plus')} <span>Add variable</span>`;
  addBtn.onclick = () => {
    variables.push({ name: '', value: '', enabled: true, has_descriptor: false, descriptors: [] });
    renderVariableEditor(container, variables, onChange);
    onChange(variables);
  };
  container.appendChild(addBtn);
}

function renderRow(container, variables, v, i, onChange) {
  const row = document.createElement('div');
  row.className = 'var-row';

  const nameInput = textInput(v.name, 'name', 'v-name', (val) => { v.name = val; onChange(variables); });
  const valueInput = textInput(String(v.value), 'value', 'v-value', (val) => { v.value = coerceValue(val); onChange(variables); });

  const enabledLabel = document.createElement('label');
  enabledLabel.className = 'check';
  const enabledCb = document.createElement('input');
  enabledCb.type = 'checkbox';
  enabledCb.checked = v.enabled;
  enabledCb.title = 'Enabled variables are sent to the model and shown in the HUD';
  enabledCb.onchange = () => { v.enabled = enabledCb.checked; onChange(variables); };
  enabledLabel.append(enabledCb, 'on');

  const descLabel = document.createElement('label');
  descLabel.className = 'check';
  const descCb = document.createElement('input');
  descCb.type = 'checkbox';
  descCb.checked = v.has_descriptor;
  descCb.title = BUCKET_HELP;
  descLabel.title = BUCKET_HELP;
  descCb.onchange = () => {
    v.has_descriptor = descCb.checked;
    renderVariableEditor(container, variables, onChange);
    onChange(variables);
  };
  descLabel.append(descCb, 'buckets');

  const removeBtn = document.createElement('button');
  removeBtn.className = 'btn btn-icon btn-icon-sm v-remove';
  removeBtn.title = 'Remove this variable';
  removeBtn.innerHTML = icon('close');
  removeBtn.onclick = () => {
    variables.splice(i, 1);
    renderVariableEditor(container, variables, onChange);
    onChange(variables);
  };

  row.append(nameInput, valueInput, enabledLabel, descLabel, removeBtn);
  if (v.has_descriptor) row.appendChild(renderDescriptors(container, variables, v, onChange));
  return row;
}

function renderDescriptors(container, variables, v, onChange) {
  const wrap = document.createElement('div');
  wrap.className = 'descriptor-editor';
  v.descriptors = v.descriptors || [];

  v.descriptors.forEach((d, di) => {
    const dRow = document.createElement('div');
    dRow.className = 'd-row';
    const labelInput = textInput(d.label, 'label', 'd-label', (val) => { d.label = val; onChange(variables); });
    const minInput = textInput(d.min ?? '', 'min', 'd-min', (val) => { d.min = val === '' ? undefined : Number(val); onChange(variables); });
    const maxInput = textInput(d.max ?? '', 'max', 'd-max', (val) => { d.max = val === '' ? undefined : Number(val); onChange(variables); });
    const rm = document.createElement('button');
    rm.className = 'btn btn-icon btn-icon-sm';
    rm.title = 'Remove this bucket';
    rm.innerHTML = icon('close');
    rm.onclick = () => {
      v.descriptors.splice(di, 1);
      renderVariableEditor(container, variables, onChange);
      onChange(variables);
    };
    dRow.append(labelInput, minInput, maxInput, rm);
    wrap.appendChild(dRow);
  });

  const addD = document.createElement('button');
  addD.className = 'btn btn-ghost';
  addD.title = BUCKET_HELP;
  addD.innerHTML = `${icon('plus')} <span>Add bucket</span>`;
  addD.onclick = () => {
    v.descriptors.push({ label: '', min: undefined, max: undefined });
    renderVariableEditor(container, variables, onChange);
    onChange(variables);
  };
  wrap.appendChild(addD);
  return wrap;
}

function textInput(value, placeholder, cls, onInput) {
  const el = document.createElement('input');
  el.className = cls;
  el.value = value;
  el.placeholder = placeholder;
  el.oninput = () => onInput(el.value);
  return el;
}