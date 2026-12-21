// Play-stage visual presentation:
//   - Collapsible Stage Art Pane beside the transcript (transparent so
//     foreground cutouts overlay directly onto the scene background)
//   - Automatic sync of scene background (#backgroundLayer override) and
//     weather overlay (#weatherLayer) when switching adventures/surfaces
//   - Manual 3-option image generation drawer (Background / Action / Character)
//     triggered per-message or from the art pane.

import { api } from '../api.js';
import {
  store, on, emit, touchCurrentAdventure, setCurrentAdventure,
  pushBusy, popBusy,
} from '../store.js';
import { getAttachedCharacters } from '../context.js';
import {
  WEATHER_KINDS,
  getImageGenConfig,
  saveImageGenConfig,
  resolveEffectiveVisuals,
  draftPromptForKind,
  generateArt,
  findCharacterByName,
  getPrimaryCharacterImage,
  findOpeningCharacter,
  generateOpeningVisuals,
} from '../image-gen.js';
import { applySceneBackground } from '../visuals.js';
import { applyWeather } from '../weather.js';
import { openPanelModal } from './panel-modal.js';
import { hideModal } from './modal.js';
import { confirmDialog } from './dialog.js';
import { icon } from './icons.js';
import { toast } from './toast.js';

function openLightbox(art) {
  if (!art?.url) return;
  const title = art.character ? `${art.kind}: ${art.character}` : (art.kind || 'Scene art');
  openPanelModal(title, (body) => {
    const wrap = document.createElement('div');
    wrap.className = 'art-lightbox';
    const img = document.createElement('img');
    img.src = art.url;
    img.alt = art.prompt || 'Generated scene art';
    wrap.appendChild(img);
    if (art.prompt) {
      const p = document.createElement('p');
      p.className = 'art-lightbox-prompt';
      p.textContent = art.prompt;
      wrap.appendChild(p);
    }
    body.appendChild(wrap);
  });
}

// Manual 3-option image generator modal (Background / Action / Character).
export function openManualImageDrawer(adventure, msgIndex) {
  if (!adventure) return;
  const msgs = adventure.messages || [];
  const idx = (msgIndex !== undefined && msgIndex >= 0 && msgIndex < msgs.length)
    ? msgIndex
    : msgs.length - 1;
  const targetMsg = msgs[idx];
  if (!targetMsg) {
    toast('Send a message first before generating scene art', 'error');
    return;
  }

  openPanelModal('Generate scene image', (body) => {
    const chars = getAttachedCharacters();
    const wrap = document.createElement('div');
    wrap.className = 'art-drawer';
    wrap.innerHTML = `
      <div class="art-drawer-tabs" role="tablist">
        <button type="button" class="btn art-tab active" data-kind="background">Background</button>
        <button type="button" class="btn art-tab" data-kind="action">Action</button>
        <button type="button" class="btn art-tab" data-kind="character">Character</button>
      </div>
      <label class="field art-char-field" hidden>
        <span class="field-label">Character (optional — uses reference image if attached)</span>
        <select class="art-char-select"></select>
      </label>
      <label class="field">
        <span class="field-label">Image prompt</span>
        <textarea class="art-prompt" rows="4" placeholder="Describe the scene, action, or character — or click Draft prompt to have the LLM write one from this turn"></textarea>
      </label>
      <div class="form-actions">
        <button type="button" class="btn art-draft">${icon('sparkle')}<span>Draft prompt</span></button>
        <button type="button" class="btn btn-primary art-go">${icon('image')}<span>Generate</span></button>
      </div>
    `;
    body.appendChild(wrap);

    let selectedKind = 'background';
    const tabs = wrap.querySelectorAll('.art-tab');
    const charField = wrap.querySelector('.art-char-field');
    const charSelect = wrap.querySelector('.art-char-select');
    const promptEl = wrap.querySelector('.art-prompt');
    const draftBtn = wrap.querySelector('.art-draft');
    const goBtn = wrap.querySelector('.art-go');

    charSelect.innerHTML = '<option value="">(auto / none)</option>';
    for (const c of chars) {
      const hasRef = !!getPrimaryCharacterImage(c);
      const opt = document.createElement('option');
      opt.value = c.name;
      opt.textContent = hasRef ? `${c.name} (has ref image)` : c.name;
      charSelect.appendChild(opt);
    }

    function setKind(k) {
      selectedKind = k;
      tabs.forEach((t) => t.classList.toggle('active', t.dataset.kind === k));
      charField.hidden = k === 'background';
      const existing = k === 'background' ? targetMsg.visuals?.background : targetMsg.visuals?.foreground;
      if (existing?.prompt && (!existing.kind || existing.kind === k)) {
        promptEl.value = existing.prompt;
        if (existing.character) charSelect.value = existing.character;
      }
    }

    tabs.forEach((t) => { t.onclick = () => setKind(t.dataset.kind); });
    setKind('background');

    draftBtn.onclick = async () => {
      pushBusy();
      draftBtn.disabled = true;
      goBtn.disabled = true;
      try {
        const res = await draftPromptForKind(selectedKind, adventure, idx, charSelect.value);
        if (res?.prompt) promptEl.value = res.prompt;
        if (res?.character && !charSelect.value) {
          const matched = findCharacterByName(res.character, chars);
          if (matched) charSelect.value = matched.name;
        }
      } catch (e) {
        if (e.name !== 'AbortError') toast('Prompt draft failed: ' + e.message, 'error');
      } finally {
        draftBtn.disabled = false;
        goBtn.disabled = false;
        popBusy();
      }
    };

    goBtn.onclick = async () => {
      const prompt = promptEl.value.trim();
      if (!prompt) {
        toast('Enter a prompt or click Draft prompt first', 'error');
        return;
      }
      pushBusy();
      draftBtn.disabled = true;
      goBtn.disabled = true;
      try {
        const char = selectedKind !== 'background'
          ? findCharacterByName(charSelect.value, chars)
          : null;
        const art = await generateArt({ kind: selectedKind, prompt, character: char });
        targetMsg.visuals = { ...(targetMsg.visuals || {}) };
        if (selectedKind === 'background') {
          targetMsg.visuals.background = art;
        } else {
          targetMsg.visuals.foreground = art;
        }
        touchCurrentAdventure();
        if (store.currentSetting && store.currentPremise && store.currentAdventure) {
          await api.saveAdventure(store.currentSetting.id, store.currentPremise.id, store.currentAdventure);
        }
        hideModal();
        toast(`Generated ${selectedKind} image`);
      } catch (e) {
        if (e.name !== 'AbortError') toast('Image generation failed: ' + e.message, 'error');
      } finally {
        draftBtn.disabled = false;
        goBtn.disabled = false;
        popBusy();
      }
    };
  });
}

// ---- opening-image generation (adventure creation + art pane button) ----

// Shared post-save ask for freshly created adventures. Only asks when
// image generation is enabled in the Images panel - the per-turn auto
// toggles are independent and not consulted here. Hands-off: on yes the
// prompts are drafted and rendered, saved to the adventure, and the
// stage picks them up through the store.
export async function askToGenerateOpeningArt({ adventure, settingId, premiseId, ctx = {} } = {}) {
  return askToGenerateOpeningArtBatch({
    adventures: adventure ? [adventure] : [],
    settingId,
    premiseId,
    ctx,
  });
}

// Same ask, one answer covering several adventures (card import: the
// root adventure plus every alternate-greeting branch).
export async function askToGenerateOpeningArtBatch({ adventures, settingId, premiseId, ctx = {} } = {}) {
  if (!getImageGenConfig().enabled) return false;
  if (store.busy) {
    toast('Wait for the current operation to finish first', 'error');
    return false;
  }
  if (store.modalOpen) return false;
  const list = (adventures || []).filter(Boolean);
  if (!list.length) return false;

  const character = findOpeningCharacter(list[0], ctx);
  const artLine = character
    ? `an opening scene background plus character art for ${character.name}`
    : 'an opening scene background';
  const extra = list.length > 1
    ? ` and its ${list.length - 1} alternate greeting${list.length - 1 === 1 ? '' : 's'}`
    : '';
  const ok = await confirmDialog({
    title: 'Generate opening images?',
    message: `Generate opening images for this adventure${extra}? This creates ${artLine}. ` +
      `The prompts are drafted from the story's descriptions and the images are shown on the ` +
      `stage before play begins. Opening images can also be generated from the art pane.`,
    confirmText: 'Generate',
    cancelText: 'Not now',
  });
  if (!ok) return false;

  pushBusy();
  let generated = 0;
  try {
    toast('Generating opening images…');
    for (const adv of list) {
      const changed = await generateOpeningVisuals(adv, ctx, (s) => emit('turn:status', s));
      if (!changed) continue;
      generated++;
      const sid = settingId || store.currentSetting?.id;
      const pid = premiseId || store.currentPremise?.id;
      if (sid && pid) {
        const saved = await api.saveAdventure(sid, pid, adv);
        if (store.currentAdventure?.id === adv.id) {
          setCurrentAdventure(saved || adv);
        }
      } else if (store.currentAdventure?.id === adv.id) {
        touchCurrentAdventure();
      }
    }
    if (generated > 0) toast('Opening images ready');
    else toast('Opening images failed - check the Images panel and the image server', 'error');
  } catch (e) {
    if (e.name !== 'AbortError') toast('Opening image generation failed: ' + e.message, 'error');
  } finally {
    emit('turn:status', '');
    popBusy();
  }
  return generated > 0;
}

// Mounts the Stage Art Pane inside #playSurface and keeps scene background
// + weather in sync with the active adventure.
export function initStageArtPane(paneEl) {
  const playSurface = document.getElementById('playSurface');

  paneEl.innerHTML = `
    <div class="stage-art-head">
      <span class="stage-art-title">Scene</span>
      <div class="stage-art-tools">
        <select class="stage-art-weather" title="Weather overlay"></select>
        <button type="button" class="btn btn-icon btn-icon-sm stage-art-opening" title="Generate opening images for this adventure (background and character art)">${icon('sparkle')}</button>
        <button type="button" class="btn btn-icon btn-icon-sm stage-art-gen" title="Generate Background / Action / Character image">${icon('image')}</button>
        <button type="button" class="btn btn-icon btn-icon-sm stage-art-collapse" title="Collapse art pane">${icon('close')}</button>
      </div>
    </div>
    <div class="stage-art-body">
      <div class="stage-art-empty">No foreground art yet.<br>Use the image button on any message or above to manually generate Background, Action, or Character art, or the sparkle button to generate opening images for this adventure.</div>
      <img class="stage-art-img" hidden alt="">
    </div>
    <div class="stage-art-foot" hidden>
      <span class="stage-art-caption"></span>
      <button type="button" class="btn btn-icon btn-icon-sm stage-art-clear-fg" title="Clear foreground image">${icon('trash')}</button>
    </div>
  `;

  const weatherSel = paneEl.querySelector('.stage-art-weather');
  for (const w of WEATHER_KINDS) {
    const opt = document.createElement('option');
    opt.value = w;
    opt.textContent = w === 'none' ? 'Clear' : w[0].toUpperCase() + w.slice(1);
    weatherSel.appendChild(opt);
  }

  const imgEl = paneEl.querySelector('.stage-art-img');
  const emptyEl = paneEl.querySelector('.stage-art-empty');
  const footEl = paneEl.querySelector('.stage-art-foot');
  const captionEl = paneEl.querySelector('.stage-art-caption');

  let activeForeground = null;

  imgEl.onclick = () => openLightbox(activeForeground);

  paneEl.querySelector('.stage-art-gen').onclick = () => {
    openManualImageDrawer(store.currentAdventure);
  };

  paneEl.querySelector('.stage-art-opening').onclick = () => {
    const adv = store.currentAdventure;
    if (!adv) return;
    askToGenerateOpeningArt({
      adventure: adv,
      settingId: store.currentSetting?.id,
      premiseId: store.currentPremise?.id,
      ctx: {
        settingDesc: store.currentSetting?.description,
        premiseDesc: store.currentPremise?.description,
      },
    }).catch((e) => console.error('opening image generation failed:', e));
  };

  paneEl.querySelector('.stage-art-collapse').onclick = () => {
    saveImageGenConfig({ pane_collapsed: true });
  };

  weatherSel.onchange = async () => {
    const w = weatherSel.value;
    applyWeather(w);
    const adv = store.currentAdventure;
    if (!adv) return;
    const last = adv?.messages?.[adv.messages.length - 1];
    if (last) {
      last.visuals = { ...(last.visuals || {}), weather: w };
    } else {
      // No messages yet: the opening baseline owns the weather.
      adv.visuals = { ...(adv.visuals || {}), weather: w };
    }
    touchCurrentAdventure();
    if (store.currentSetting && store.currentPremise) {
      api.saveAdventure(store.currentSetting.id, store.currentPremise.id, adv).catch(() => {});
    }
  };

  paneEl.querySelector('.stage-art-clear-fg').onclick = async () => {
    const adv = store.currentAdventure;
    if (!adv) return;
    // Clear the most recent foreground image on whichever message owns it,
    // falling back to the opening baseline foreground when no message has one.
    let cleared = false;
    for (let i = adv.messages.length - 1; i >= 0; i--) {
      if (adv.messages[i]?.visuals?.foreground) {
        delete adv.messages[i].visuals.foreground;
        cleared = true;
        break;
      }
    }
    if (!cleared && adv.visuals?.foreground) delete adv.visuals.foreground;
    touchCurrentAdventure();
    if (store.currentSetting && store.currentPremise) {
      api.saveAdventure(store.currentSetting.id, store.currentPremise.id, adv).catch(() => {});
    }
  };

  function sync() {
    const cfg = getImageGenConfig();
    const inPlay = store.surface === 'play' && !!store.currentAdventure;

    if (!cfg.enabled || !inPlay) {
      // Leaving play: the play surface stays mounted under the incoming
      // one until the transition covers it. Keep the art pane, scene
      // background and weather intact until the shell hides it, or the
      // pane pops out at the very start of the transition.
      if (store.surface !== 'play' && !playSurface.hidden) return;
      paneEl.hidden = true;
      playSurface.classList.remove('art-pane-left', 'art-pane-right');
      applySceneBackground(null);
      applyWeather('none');
      return;
    }

    const vis = resolveEffectiveVisuals(store.currentAdventure);
    applySceneBackground(vis.background?.url ? { url: vis.background.url, opacity: 1 } : null);
    applyWeather(vis.weather || 'none');
    weatherSel.value = vis.weather || 'none';

    const side = cfg.pane_side === 'right' ? 'right' : 'left';
    playSurface.classList.toggle('art-pane-left', side === 'left' && !cfg.pane_collapsed);
    playSurface.classList.toggle('art-pane-right', side === 'right' && !cfg.pane_collapsed);

    paneEl.hidden = !!cfg.pane_collapsed;

    activeForeground = vis.foreground;
    if (vis.foreground?.url) {
      imgEl.src = vis.foreground.url;
      imgEl.hidden = false;
      emptyEl.hidden = true;
      footEl.hidden = false;
      const label = vis.foreground.character
        ? `${vis.foreground.kind === 'action' ? 'Action' : 'Character'}: ${vis.foreground.character}`
        : (vis.foreground.kind === 'action' ? 'Action' : 'Character');
      captionEl.textContent = label;
    } else {
      imgEl.src = '';
      imgEl.hidden = true;
      emptyEl.hidden = false;
      footEl.hidden = true;
    }
  }

  sync();
  on('adventure:selected', sync);
  on('adventure:changed', sync);
  on('surface:changed', sync);
  on('surface:settled', sync);
  on('imagegen:changed', sync);
}
