// Surface 1 of the world: pick a Setting. A full-page list of settings,
// each with a description preview - select one (row click) to load its
// premises, or advance with the row's select button / double-click.
// The Conjure button lives here: creating a world starts at the top of
// the hierarchy.

import { api } from '../api.js';
import {
  store, on, isLocked,
  setSettings, setCurrentSetting, setCurrentSurface,
} from '../store.js';
import { selectSetting, lockIfBusy, baseItem, createDrawer, doDeleteSetting, createDoubleClickTracker } from './world-items.js';
import { openOnboarding } from './onboarding.js';
import { openCardImportModal } from './card-import-modal.js';
import { setControlsDisabled } from './dom-lock.js';
import { icon } from './icons.js';
import { toast } from './toast.js';

export function initSettingsSurface(container) {
  container.innerHTML = `
    <div class="browser">
      <section class="bcol">
        <header class="bcol-head">
          <h2 class="bcol-title">Settings<span class="bcol-info" tabindex="0" role="button" aria-label="What is a setting?" data-tip="A setting is the world the story takes place in: its places and ground rules.">${icon('help')}</span></h2>
          <div class="bcol-actions">
            <button class="btn btn-icon b-import" title="Import SillyTavern character card">${icon('download')}</button>
            <button class="btn btn-icon b-conjure" title="Conjure a story with AI">${icon('sparkle')}</button>
            <button class="btn btn-icon b-new" title="New setting">${icon('plus')}</button>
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
    selectSetting(item).catch((e) => toast(e.message, 'error'));
  }

  container.querySelector('.b-import').onclick = () => openCardImportModal();
  container.querySelector('.b-conjure').onclick = () => openOnboarding();
  container.querySelector('.b-new').onclick = () => openDrawer(null);

  function openDrawer(entity) {
    drawer.open({
      title: entity ? 'Edit Setting' : 'New Setting',
      kind: 'setting',
      entity,
      getContextText: () => '',
      saveFn: async (saved) => {
        await api.saveSetting(saved);
        setSettings(await api.listSettings());
        setCurrentSetting(saved);
        drawer.close();
        toast('Setting saved');
      },
    });
  }

  function advance(item) {
    return selectSetting(item)
      .then(() => setCurrentSurface('premises'))
      .catch((e) => toast(e.message, 'error'));
  }

  // Genre - Subgenre comes from the setting's ladder decisions record, so
  // only ladder-made settings carry it. Hand-made settings show no meta.
  function genreMeta(item) {
    const d = item.decisions;
    if (!d?.genre) return '';
    return d.subgenre ? `${d.genre} - ${d.subgenre}` : d.genre;
  }

  function render() {
    body.innerHTML = '';
    if (!store.settings.length) {
      body.innerHTML = `
        <div class="b-empty">
          <strong class="b-empty-title">No settings yet</strong>
          A setting is the world your stories take place in - its lore, locations, and ground rules.
          <div class="b-empty-actions">
            <button class="btn btn-primary" data-conjure="setting">${icon('sparkle')}<span>Conjure a story</span></button>
            <button class="btn" data-import-card>${icon('download')}<span>Import character card</span></button>
            <button class="btn" data-open="setting">${icon('plus')}<span>Start from scratch</span></button>
          </div>
        </div>`;
      body.querySelector('[data-conjure]').onclick = () => openOnboarding();
      body.querySelector('[data-import-card]').onclick = () => openCardImportModal();
      body.querySelector('[data-open]').onclick = () => openDrawer(null);
      lockIfBusy(body);
      return;
    }
    const ul = document.createElement('ul');
    ul.className = 'blist';
    store.settings.forEach((item) => {
      const li = baseItem(item, {
        selected: store.currentSetting?.id === item.id,
        rich: true,
        name: item.name,
        desc: item.description,
        meta: genreMeta(item),
        count: `Premises: ${item.premise_count ?? 0}`,
        onClick: () => rowClick(item),
        onSelect: {
          title: 'Choose this setting',
          go: () => advance(item),
        },
        onEdit: () => openDrawer(item),
        onDelete: () => doDeleteSetting(item),
      });
      ul.appendChild(li);
    });
    body.appendChild(ul);
    lockIfBusy(body);
  }

  // The settings list is the root of the whole hierarchy - fetch it at
  // init (renders start empty; 'settings:changed' fills them in).
  api.listSettings().then(setSettings).catch((e) => toast(e.message, 'error'));

  render();
  setControlsDisabled(container, isLocked());

  on('settings:changed', render);
  on('setting:selected', render);
  on('lock:changed', (locked) => setControlsDisabled(container, locked));
}
