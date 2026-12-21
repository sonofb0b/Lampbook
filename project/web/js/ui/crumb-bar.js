// The floating breadcrumb trail: the persistent "where am I" map for the
// three world surfaces. It sits bottom-center of the screen, hidden on
// the play stage (the scene header's Edit button is the way back from
// there); modals stack above it and cover it. The crumbs themselves keep
// their existing look and "Choose setting..." placeholder text - selecting a
// setting/premise/adventure fills them in, and each crumb navigates to
// its surface. Their presence spells out that a story needs three things:
// setting -> premise -> adventure.
//
// The Return to play button (leftmost, set apart from the trail) is the
// inverse of the scene header's Edit button: for when the World button was
// clicked by accident or the player changed their mind mid-browse. It
// restores from store.playContext - the hierarchy snapshot taken when play
// was last entered - so browsing around the world surfaces (selecting
// other settings/adventures, etc.) can't move its target. It is disabled
// until play has been entered at least once this session.

import { store, on, isLocked, setCurrentSurface, pushBusy, popBusy, setPremises, setAdventures, setCurrentSetting, setCurrentPremise, setCurrentAdventure } from '../store.js';
import { api } from '../api.js';
import { icon } from './icons.js';
import { toast } from './toast.js';

const WORLD_SURFACES = ['settings', 'premises', 'adventures'];

export function initCrumbBar() {
  const host = document.createElement('div');
  host.id = 'crumbFloat';
  host.hidden = true;
  host.innerHTML = `
    <div class="crumbbar">
      <button class="crumb crumb-return" title="Back to the adventure you were last playing">${icon('play')}<span>Return to play</span></button>
      <span class="crumb-sep crumb-return-sep">|</span>
      <button class="crumb crumb-setting"></button>
      <span class="crumb-sep">&rsaquo;</span>
      <button class="crumb crumb-premise"></button>
      <span class="crumb-sep">&rsaquo;</span>
      <button class="crumb crumb-adventure"></button>
    </div>
  `;
  document.body.appendChild(host);

  const settingBtn = host.querySelector('.crumb-setting');
  const premiseBtn = host.querySelector('.crumb-premise');
  const adventureBtn = host.querySelector('.crumb-adventure');

  settingBtn.onclick = () => setCurrentSurface('settings');
  premiseBtn.onclick = () => setCurrentSurface('premises');
  adventureBtn.onclick = () => setCurrentSurface('adventures');
  host.querySelector('.crumb-return').onclick = () => returnToPlay();

  // Re-walk the playContext snapshot down the hierarchy (same pattern as
  // restoreLastSession) so the browser state matches what is being
  // returned to: the live selection may have moved while browsing, and
  // the full adventure record (with messages) may not be what's loaded.
  async function returnToPlay() {
    const ctx = store.playContext;
    if (!ctx) return;
    pushBusy();
    try {
      const setting = store.settings.find((s) => s.id === ctx.settingId);
      if (!setting) throw new Error('The setting you were playing in no longer exists');
      setCurrentSetting(setting);
      setPremises(await api.listPremises(setting.id));
      const premise = store.premises.find((s) => s.id === ctx.premiseId);
      if (!premise) throw new Error('The premise you were playing in no longer exists');
      setCurrentPremise(premise);
      setAdventures(await api.listAdventures(setting.id, premise.id));
      setCurrentAdventure(await api.loadAdventure(setting.id, premise.id, ctx.adventureId));
      setCurrentSurface('play');
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      popBusy();
    }
  }

  function render() {
    host.hidden = !WORLD_SURFACES.includes(store.surface);
    const locked = isLocked();
    settingBtn.textContent = store.currentSetting ? store.currentSetting.name : 'Choose setting...';
    settingBtn.disabled = locked;
    settingBtn.classList.toggle('is-set', !!store.currentSetting);
    premiseBtn.textContent = store.currentPremise ? store.currentPremise.name : 'Choose premise...';
    premiseBtn.disabled = locked || !store.currentSetting;
    premiseBtn.classList.toggle('is-set', !!store.currentPremise);
    adventureBtn.textContent = store.currentAdventure ? store.currentAdventure.name : 'Choose adventure...';
    adventureBtn.disabled = locked || !store.currentPremise;
    adventureBtn.classList.toggle('is-set', !!store.currentAdventure);
    const returnBtn = host.querySelector('.crumb-return');
    returnBtn.disabled = locked || !store.playContext;
    // .is-set is the crumbs' "clickable / active" look - apply it whenever
    // there is a play session to return to, regardless of lock state.
    returnBtn.classList.toggle('is-set', !!store.playContext);
  }

  render();
  on('surface:changed', render);
  on('setting:selected', render);
  on('premise:selected', render);
  on('adventure:selected', render);
  on('lock:changed', render);
}
