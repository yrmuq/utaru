'use strict';

(() => {
  const root = document.documentElement;
  const builtIn = ['dark', 'light', 'silver'];
  const properties = {
    background: '--terminal-bg',
    header: '--header-bg',
    sidebar: '--sidebar-bg',
    windows: '--window-bg',
    status: '--status-bg',
    menu: '--menu-bg',
    controls: '--tab-bg',
    selected: '--tab-active-bg',
    text: '--bar-fg',
    muted: '--subtle',
    accent: '--accent',
    border: '--border',
    success: '--ok',
    warning: '--warn',
    error: '--danger',
    user_message: '--utaru-user',
    agent_message: '--utaru-agent',
    approval: '--utaru-approval',
    code: '--utaru-code',
    input: '--utaru-input',
  };
  const safeImageUrl = /^(?:\/theme-images\/(?:built-in|custom)\/[^"'()\\\s]+\/[^"'()\\\s]+|data:image\/(?:png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/=]+)$/i;
  let initialTheme, cachedTheme, cachedValue, customApplied = false;
  try {
    const saved = localStorage.getItem('utaru.chatTheme');
    if (builtIn.includes(saved) || saved?.startsWith('custom:')) initialTheme = saved;
    cachedValue = localStorage.getItem('utaru.chatThemePalette');
    const custom = JSON.parse(cachedValue);
    if (custom?.id === initialTheme && (builtIn.includes(initialTheme) || initialTheme?.startsWith('custom:')) &&
        ['dark', 'light'].includes(custom.mode)) {
      cachedTheme = custom;
    }
  } catch { /* The application can still load its server preferences. */ }

  function clearBackgroundImage() {
    root.style.removeProperty('--utaru-bg-image');
    root.style.removeProperty('--utaru-bg-size');
    root.style.removeProperty('--utaru-bg-repeat');
    root.style.removeProperty('--utaru-bg-position');
  }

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
      const bgUrl = custom?.backgroundImage?.url;
      if (typeof bgUrl === 'string' && safeImageUrl.test(bgUrl)) {
        const tile = custom.backgroundImage.mode === 'tile';
        root.style.setProperty('--utaru-bg-image', `url("${bgUrl}")`);
        root.style.setProperty('--utaru-bg-size', tile ? 'auto' : '100% 100%');
        root.style.setProperty('--utaru-bg-repeat', tile ? 'repeat' : 'no-repeat');
        root.style.setProperty('--utaru-bg-position', tile ? 'top left' : 'center');
      } else {
        clearBackgroundImage();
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
