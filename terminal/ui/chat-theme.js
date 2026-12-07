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
    accent: '--utaru-accent',
    accent_old: '--accent',
    border: '--border',
    success: '--ok',
    warning: '--warn',
    error: '--danger',
    agent_message: '--utaru-agent',
    approval: '--utaru-approval',
    code: '--utaru-code',
    input: '--utaru-input',
  };
  const contrastTargets = {
    accent: '--utaru-accent-fg',
    accent_old: '--accent-fg',
    success: '--ok-fg',
    warning: '--warn-fg',
    error: '--danger-fg',
  };
  const safeImageUrl = /^(?:\/theme-images\/(?:built-in|custom)\/[^"'()\\\s]+\/[^"'()\\\s]+|data:image\/(?:png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/=]+)$/i;
  let initialTheme, cachedTheme, cachedValue, customApplied = false;

  function contrastInk(hex) {
    if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) return null;
    const [r, g, b] = [1, 3, 5].map(offset => {
      const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.179 ? '#ffffff' : '#111319';
  }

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
      for (const [region, property] of Object.entries(contrastTargets)) {
        const ink = contrastInk(custom?.colors?.[region]);
        if (ink) root.style.setProperty(property, ink);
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

  window.UtaruChatTheme = { initialTheme, cachedTheme, builtIn, properties, contrastInk, apply, cache };
  if (initialTheme) apply(initialTheme, cachedTheme);
})();
