import { THEMES, setTheme } from '../theme.js';
import { store, on } from '../store.js';

export function initThemeSwitcher(container) {
  container.innerHTML = `<label>Theme <select class="themeSelect"></select></label>`;
  const select = container.querySelector('.themeSelect');
  select.innerHTML = THEMES.map((t) => `<option value="${t.id}">${t.label}</option>`).join('');
  select.value = store.theme;
  select.onchange = () => setTheme(select.value);

  // Keeps the dropdown in sync if the theme is ever changed some other
  // way (e.g. loadTheme() resolving after this panel already rendered
  // with the default).
  on('theme:changed', (theme) => { select.value = theme; });
}
