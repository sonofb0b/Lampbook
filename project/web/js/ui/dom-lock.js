export function setControlsDisabled(container, disabled) {
  container.querySelectorAll('button, input, textarea, select').forEach((el) => {
    if (disabled) {
      // Mark only what THIS sweep disables. A control that was already
      // disabled for its own reasons (semantic state - e.g. an extend
      // button whose role is a pre-made library character) must survive
      // the unlock sweep instead of being force-enabled by it.
      if (!el.disabled) {
        el.disabled = true;
        el.dataset.lockDisabled = '1';
      }
    } else if (el.dataset.lockDisabled) {
      el.disabled = false;
      delete el.dataset.lockDisabled;
    }
  });
}
