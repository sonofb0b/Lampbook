// The amber-terminal SYS readout - the terminal theme's counterpart to
// field-notes' region map, proving the extras slot works for both
// themes. A diegetic status panel: current sampling parameters, machine
// state (idle/generating), and transcript length, read like a terminal
// system monitor. Re-renders on busy/selection changes and whenever a
// modal closes (parameter edits happen inside the Parameters modal, and
// params-panel's state is module-level with no change event of its own).

import { registerThemeExtra } from '../theme-extras.js';
import { store, on } from '../../store.js';
import { getCurrentParams } from '../params-panel.js';
import { icon } from '../icons.js';

registerThemeExtra('amber-terminal', {
  id: 'sysmon',
  title: 'SYS readout',
  description: 'A diegetic system monitor: sampling parameters, machine state, and transcript length, read like a terminal.',
}, (panel) => {
  panel.innerHTML = `
    <div class="sysmon">
      <div class="sysmon-head">${icon('sliders')}<span>SYS</span></div>
      <div class="sysmon-body"></div>
    </div>
  `;
  const body = panel.querySelector('.sysmon-body');

  function render() {
    const params = getCurrentParams();
    const msgCount = store.currentAdventure?.messages?.length ?? 0;
    const rows = [
      ['state', store.busy ? 'GENERATING' : 'IDLE'],
      ['temp', params.temperature ?? '—'],
      ['top_k', params.top_k ?? '—'],
      ['top_p', params.top_p ?? '—'],
      ['min_p', params.min_p ?? '—'],
      ['xtc', params.xtc_probability ? `${params.xtc_probability}/${params.xtc_threshold}` : 'off'],
      ['max_tokens', params.max_tokens ?? '—'],
      ['msgs', msgCount],
    ];
    body.innerHTML = rows.map(([k, v]) => {
      const busy = k === 'state' && store.busy;
      return `<div class="sysmon-row"><span class="sysmon-key">${k}</span><span class="sysmon-val${busy ? ' is-busy' : ''}">${v}</span></div>`;
    }).join('');
  }

  render();
  const unsubs = [
    on('busy:changed', render),
    on('adventure:selected', render),
    on('adventure:changed', render),
    on('adventures:changed', render),
    on('modal:changed', render), // params modal close -> refresh readouts
  ];
  return () => unsubs.forEach((u) => u());
});