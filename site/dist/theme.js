// Run before styles paint so a saved choice never flashes the system theme.
(() => {
  const key = 'quna:theme';
  const root = document.documentElement;
  const system = matchMedia('(prefers-color-scheme: dark)');
  const compact = matchMedia('(max-width: 760px)');
  const labels = {light:'光明地', dark:'阴暗地', system:'跟随地'};
  const valid = value => ['light', 'dark', 'system'].includes(value) ? value : 'system';
  const read = () => { try { return valid(localStorage.getItem(key)); } catch { return 'system'; } };
  let preference = read(), picker, trigger, options;

  function apply() {
    root.dataset.themePreference = preference;
    root.dataset.theme = preference === 'system' ? (system.matches ? 'dark' : 'light') : preference;
    if (options) for (const input of options.querySelectorAll('input')) {
      input.checked = input.value === preference;
      input.nextElementSibling.textContent = labels[input.value] + (input.checked ? '自习' : '爬行');
    }
  }
  function inline() { return compact.matches && picker?.closest('.mobile-menu-panel'); }
  function close(restoreFocus = false) {
    if (!options || inline()) return;
    options.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger.focus({preventScroll:true});
  }
  function arrange() {
    if (!picker) return;
    const embedded = Boolean(inline());
    picker.classList.toggle('theme-inline', embedded);
    trigger.hidden = embedded;
    options.hidden = !embedded;
    trigger.setAttribute('aria-expanded', String(embedded));
  }

  apply();
  system.addEventListener('change', () => { if (preference === 'system') apply(); });
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) { preference = read(); apply(); }
  });
  window.addEventListener('pageshow', () => { preference = read(); apply(); });
  compact.addEventListener('change', arrange);
  document.addEventListener('mobile-shell-change', arrange);
  document.addEventListener('DOMContentLoaded', () => {
    picker = document.querySelector('.theme-picker');
    if (!picker) return;
    const inHeader = picker.closest('.site-head');
    picker.innerHTML = `<button type="button" class="theme-trigger text-button" aria-expanded="false" aria-controls="theme-options" aria-label="外观" title="外观">${inHeader ? '<svg class="ink" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 4a8 8 0 0 1 0 16Z" fill="currentColor"/></svg><span>外观</span>' : '外观'}</button>
      <fieldset class="theme-options" id="theme-options" hidden><legend>外观</legend>
        ${Object.keys(labels).map(value => `<label><input type="radio" name="site-theme" value="${value}"><span></span></label>`).join('')}
      </fieldset>`;
    trigger = picker.querySelector('.theme-trigger');
    options = picker.querySelector('.theme-options');
    apply(); arrange();
    trigger.addEventListener('click', () => {
      options.hidden = !options.hidden;
      trigger.setAttribute('aria-expanded', String(!options.hidden));
    });
    options.addEventListener('change', event => {
      if (!event.target.matches('input[name="site-theme"]')) return;
      preference = valid(event.target.value);
      try { localStorage.setItem(key, preference); } catch {}
      apply();
    });
    document.addEventListener('click', event => { if (!picker.contains(event.target)) close(); });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !event.defaultPrevented && !options.hidden && !inline()) {
        event.preventDefault(); close(true);
      }
    });
    picker.addEventListener('focusout', event => {
      if (event.relatedTarget && !picker.contains(event.relatedTarget)) close();
    });
  });
})();
