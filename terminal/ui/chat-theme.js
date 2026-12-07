'use strict';

(() => {
  const root = document.documentElement;
  const builtIn = ['dark', 'light', 'silver'];
  const properties = {
    background: '--terminal-bg', panel: '--bar-bg', menu: '--menu-bg', controls: '--tab-bg', selected: '--tab-active-bg',
    text: '--bar-fg', muted: '--subtle', accent: '--accent', border: '--border',
    success: '--ok', warning: '--warn', error: '--danger',
    user_message: '--utaru-user', agent_message: '--utaru-agent', code: '--utaru-code', input: '--utaru-input',
  };
  let initialTheme, cachedTheme, cachedValue, customApplied = false;
  try {
    const saved = localStorage.getItem('utaru.chatTheme');
    if (builtIn.includes(saved) || saved?.startsWith('custom:')) initialTheme = saved;
    cachedValue = localStorage.getItem('utaru.chatThemePalette');
    const custom = JSON.parse(cachedValue);
    if (custom?.id === initialTheme && initialTheme?.startsWith('custom:') && ['dark', 'light'].includes(custom.mode)) {
      cachedTheme = custom;
    }
  } catch { /* The application can still load its server preferences. */ }

  function apply(name, custom) {
    if (name) {
      const base = builtIn.includes(name) ? name : custom?.mode ?? 'dark';
      root.dataset.webChatTheme = base;
      root.dataset.theme = base === 'dark' ? 'dark' : 'light';
    } else delete root.dataset.webChatTheme;

    if (custom || customApplied) {
      for (const [region, property] of Object.entries(properties)) {
        const color = custom?.colors?.[region];
        if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) root.style.setProperty(property, color);
        else root.style.removeProperty(property);
      }
    }
    customApplied = Boolean(custom);
  }

  function cache(custom) {
    const value = custom ? JSON.stringify(custom) : null;
    if (value === cachedValue) return;
    try {
      if (value) localStorage.setItem('utaru.chatThemePalette', value);
      else localStorage.removeItem('utaru.chatThemePalette');
      cachedValue = value;
    } catch { /* The running interface can still use the theme. */ }
  }

  window.UtaruChatTheme = { initialTheme, cachedTheme, builtIn, properties, apply, cache };
  if (initialTheme) apply(initialTheme, cachedTheme);
})();
