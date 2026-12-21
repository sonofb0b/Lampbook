// Surface 2 of the world: pick a Premise within the chosen setting.
// Reached by selecting a setting on the settings surface (row select
// button or double-click) or via the crumb trail. The giant BACK button
// returns to the settings surface.

import { api } from '../api.js';
import {
  store, on, isLocked,
  setPremises, setCurrentPremise, setCurrentSurface,
} from '../store.js';
import { settingDigest } from '../ladder.js';
import { selectPremise, lockIfBusy, baseItem, createDrawer, doDeletePremise, createDoubleClickTracker } from './world-items.js';
import { setControlsDisabled } from './dom-lock.js';
import { icon } from './icons.js';
import { toast } from './toast.js';

export function initPremisesSurface(container) {
  container.innerHTML = `
    <div class="browser">
      <section class="bcol">
        <header class="bcol-head">
          <div class="wsurf-left">
            <button class="btn w-back" title="Back to settings">${icon('back')}<span>Back</span></button>
            <h2 class="bcol-title">Premises<span class="bcol-info" tabindex="0" role="button" aria-label="What is a premise?" data-tip="A premise is a person's life inside a setting: who the player is, what they do, who they know, and which part of the world they're in. Characters are created here, but characters can also be created standalone and attached at the adventure level.">${icon('help')}</span></h2>
          </div>
          <div class="bcol-actions">
            <button class="btn btn-icon b-new" title="New premise">${icon('plus')}</button>
          </div>
        </header>
        <div class="bcol-body"></div>
      </section>
    </div>
  `;

  const body = container.querySelector('.bcol-body');
  const drawer = createDrawer(container.querySelector('.browser'));

  // Double-click detection is manual - see createDoubleClickTracker for
  // why native dblclick can never reach this list.
  const doubleClick = createDoubleClickTracker();
  function rowClick(item) {
    if (doubleClick(item.id)) {
      advance(item);
      return;
    }
    selectPremise(item).catch((e) => toast(e.message, 'error'));
  }

  container.querySelector('.w-back').onclick = () => setCurrentSurface('settings');
  container.querySelector('.b-new').onclick = () => openDrawer(null);

  function openDrawer(entity) {
    if (!store.currentSetting) { toast('Choose a setting first', 'error'); return; }
    drawer.open({
      title: entity ? 'Edit Premise' : 'New Premise',
      kind: 'premise',
      entity,
      // Setting description plus, when the setting was ladder-made, a
      // digest of its decisions record - the premise rungs condition on
      // what the setting actually contains.
      getContextText: () => [store.currentSetting.description, settingDigest(store.currentSetting)]
        .filter(Boolean).join('\n\n'),
      getSeed: () => store.currentSetting?.decisions,
      saveFn: async (saved) => {
        await api.savePremise(saved);
        setPremises(await api.listPremises(store.currentSetting.id));
        setCurrentPremise(saved);
        drawer.close();
        toast('Premise saved');
      },
    });
  }

  function advance(item) {
    return selectPremise(item)
      .then(() => setCurrentSurface('adventures'))
      .catch((e) => toast(e.message, 'error'));
  }

  function render() {
    container.querySelector('.bcol').classList.toggle('is-dim', !store.currentSetting);
    body.innerHTML = '';
    if (!store.currentSetting) {
      body.innerHTML = `
        <div class="b-empty">Choose a setting to see its premises.
          <div class="b-empty-actions"><button class="btn" data-go>${icon('back')}<span>Go to settings</span></button></div>
        </div>`;
      body.querySelector('[data-go]').onclick = () => setCurrentSurface('settings');
      lockIfBusy(body);
      return;
    }
    if (!store.premises.length) {
      body.innerHTML = `
        <div class="b-empty">
          <strong class="b-empty-title">No premises yet</strong>
          A premise is the finer details of the setting, from the perspective of a person's life. Where they are in the world, who they are, what they do, and who they know. Characters are created here, but characters can also be created standalone and attached at the adventure level.
          <div><button class="btn" data-open="premise">${icon('plus')}<span>New premise</span></button></div>
        </div>`;
      body.querySelector('[data-open]').onclick = () => openDrawer(null);
      lockIfBusy(body);
      return;
    }
    const ul = document.createElement('ul');
    ul.className = 'blist';
    store.premises.forEach((item) => {
      const li = baseItem(item, {
        selected: store.currentPremise?.id === item.id,
        rich: true,
        name: item.name,
        desc: item.description,
        count: `Adventures: ${item.adventure_count ?? 0}`,
        onClick: () => rowClick(item),
        onSelect: {
          title: 'Choose this premise',
          go: () => advance(item),
        },
        onEdit: () => openDrawer(item),
        onDelete: () => doDeletePremise(item),
      });
      ul.appendChild(li);
    });
    body.appendChild(ul);
    lockIfBusy(body);
  }

  render();
  setControlsDisabled(container, isLocked());

  // Selection changes can clear descendant state, so 'setting:selected'
  // re-renders here too; data fetches happen in world-items' select
  // helpers, and the fetched setPremises emits 'premises:changed'.
  on('premises:changed', render);
  on('setting:selected', render);
  on('premise:selected', render);
  on('lock:changed', (locked) => setControlsDisabled(container, locked));
}
