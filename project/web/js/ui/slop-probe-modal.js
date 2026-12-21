// Interactive play-register probe modal: shows unrelated opening scenes
// one by one while the user types a response. Each submitted scene fires
// its model reply in the background while the user moves on to the next
// scene, then analyzes all collected replies into a new slop profile.

import { abortGeneration } from '../api.js';
import { getProbePack } from '../slop-probes.js';
import { runProbeReply, analyzeCorpus, upsertProfile, setActiveProfile } from '../slop-profiles.js';
import { showModal, hideModal } from './modal.js';

export function openInteractiveProbeModal(opts = {}) {
  const pack = getProbePack(opts.pack);
  const probes = pack.slice(0, opts.count || pack.length);
  const label = (opts.label || '').trim() || `Profile ${new Date().toLocaleDateString()}`;

  let index = 0;
  let cancelled = false;
  let sent = 0;
  let completed = 0;
  let emptyCount = 0;
  let lastError = '';
  const replies = [];
  const pending = [];

  const root = document.createElement('div');
  root.className = 'modal-body';

  function cancel() {
    cancelled = true;
    abortGeneration();
    hideModal();
    opts.onCancel?.();
  }

  function fireProbe(probe, action) {
    sent++;
    const p = runProbeReply(probe, action)
      .then((text) => {
        if (cancelled) return;
        if (text) replies.push(text);
        else emptyCount++;
      })
      .catch((e) => {
        if (!cancelled && e.name !== 'AbortError') {
          lastError = e.message || String(e);
          console.error('interactive probe reply failed', probe.id, e);
        }
      })
      .finally(() => {
        completed++;
        updateProgress();
      });
    pending.push(p);
    updateProgress();
  }

  let progressEl = null;
  function updateProgress() {
    if (!progressEl) return;
    progressEl.textContent = sent
      ? `Background replies: ${completed} of ${sent} finished`
      : 'Replies generate in the background as you move through the scenes.';
  }

  async function finish() {
    if (sent < 2) {
      renderWait('Need at least 2 scenes submitted to analyze.', true);
      return;
    }
    renderWait(`Waiting for background replies (${completed} of ${sent} finished)...`, false);
    await Promise.all(pending);
    if (cancelled) return;

    if (replies.length < 2) {
      const detail = lastError
        ? `Last error: ${lastError}`
        : `Got ${replies.length} non-empty reply(s) and ${emptyCount} empty reply(s) out of ${sent}.`;
      renderWait(`Not enough replies succeeded to build a profile. ${detail}`, true);
      return;
    }

    const analysis = analyzeCorpus(replies, { source: 'probe' });
    const profile = upsertProfile({
      id: 'profile-' + Date.now(),
      label,
      created_at: new Date().toISOString(),
      sample_count: replies.length,
      phrases: analysis.phrases,
      patterns: analysis.patterns,
      dismissed: [],
    });
    setActiveProfile(profile.id);
    hideModal();
    opts.onDone?.(profile);
  }

  function renderWait(message, isError) {
    root.innerHTML = '';
    const head = document.createElement('h3');
    head.textContent = isError ? 'Interactive detection stopped' : 'Finishing slop analysis';
    const msg = document.createElement('p');
    msg.className = 'hint';
    msg.textContent = message;
    progressEl = isError ? null : msg;

    const actions = document.createElement('div');
    actions.className = 'modal-actions';
    const btn = document.createElement('button');
    btn.className = 'btn btn-ghost';
    btn.textContent = isError ? 'Close' : 'Cancel';
    btn.onclick = cancel;
    actions.appendChild(btn);

    root.append(head, msg, actions);
  }

  function renderStep() {
    if (index >= probes.length) {
      finish();
      return;
    }
    const probe = probes[index];
    root.innerHTML = '';

    const head = document.createElement('h3');
    head.textContent = `Scene ${index + 1} of ${probes.length}: ${probe.title}`;

    const scene = document.createElement('div');
    scene.className = 'lib-card';
    scene.style.whiteSpace = 'pre-wrap';
    scene.textContent = probe.opening;

    const input = document.createElement('textarea');
    input.rows = 3;
    input.placeholder = `Type what you do or say (default: "${probe.defaultAction}")`;

    progressEl = document.createElement('p');
    progressEl.className = 'hint';
    updateProgress();

    const submit = (useDefault) => {
      const action = useDefault ? probe.defaultAction : (input.value.trim() || probe.defaultAction);
      fireProbe(probe, action);
      index++;
      renderStep();
    };

    input.onkeydown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        submit(false);
      }
    };

    const actions = document.createElement('div');
    actions.className = 'modal-actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'btn btn-ghost';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.onclick = cancel;

    const skipBtn = document.createElement('button');
    skipBtn.className = 'btn btn-ghost';
    skipBtn.textContent = 'Skip';
    skipBtn.onclick = () => { index++; renderStep(); };

    const defaultBtn = document.createElement('button');
    defaultBtn.className = 'btn btn-ghost';
    defaultBtn.textContent = 'Use default';
    defaultBtn.onclick = () => submit(true);

    const nextBtn = document.createElement('button');
    nextBtn.className = 'btn';
    nextBtn.textContent = index === probes.length - 1 ? 'Send & analyze' : 'Send & next';
    nextBtn.onclick = () => submit(false);

    actions.append(cancelBtn, skipBtn, defaultBtn, nextBtn);
    root.append(head, scene, input, progressEl, actions);
    setTimeout(() => input.focus(), 0);
  }

  renderStep();
  showModal(root, cancel);
}
