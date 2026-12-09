'use strict';

(() => {
  const root = document.documentElement;
  const builtIn = ['dark', 'light', 'silver'];
  const hexPattern = /^#[0-9a-f]{6}$/i;
  const properties = {
    background: '--terminal-bg',
    header: '--header-bg',
    sidebar: '--sidebar-bg',
    windows: '--window-bg',
    status: '--status-bg',
    menu: '--menu-bg',
    submenu: '--submenu-bg',
    buttons: '--tab-bg',
    selected: '--tab-active-bg',
    light_text: '--utaru-light-text',
    dark_text: '--utaru-dark-text',
    light_muted: '--utaru-light-muted',
    dark_muted: '--utaru-dark-muted',
    accent: '--utaru-accent',
    link: '--link',
    border: '--border',
    light_border: '--utaru-light-border',
    dark_border: '--utaru-dark-border',
    success: '--ok',
    warning: '--warn',
    error: '--danger',
    agent_message: '--utaru-agent',
    approval: '--utaru-approval',
    vault_approval: '--utaru-vault-approval',
    code: '--utaru-code',
    input: '--utaru-input',
  };
  const surfaceInks = {
    background: { fg: '--bar-fg', muted: '--subtle', outline: '--contrast-outline' },
    header: { fg: '--header-fg', muted: '--header-muted', outline: '--header-outline' },
    sidebar: { fg: '--sidebar-fg', muted: '--sidebar-muted', outline: '--sidebar-outline' },
    windows: { fg: '--window-fg', muted: '--window-muted', outline: '--window-outline' },
    status: { fg: '--status-fg', muted: '--status-muted', outline: '--status-outline' },
    menu: { fg: '--menu-fg', muted: '--menu-muted', outline: '--menu-outline' },
    submenu: { fg: '--submenu-fg', muted: '--submenu-muted', outline: '--submenu-outline' },
    buttons: { fg: '--buttons-fg', muted: '--buttons-muted', outline: '--buttons-outline' },
    selected: { fg: '--selected-fg', muted: '--selected-muted', outline: '--selected-outline' },
    approval: { fg: '--approval-fg', muted: '--approval-muted', outline: '--approval-outline' },
    vault_approval: { fg: '--vault-approval-fg', muted: '--vault-approval-muted', outline: '--vault-approval-outline' },
    input: { fg: '--input-fg', muted: '--input-muted', outline: '--input-outline' },
    code: { fg: '--code-fg', outline: '--code-outline' },
    agent_message: { fg: '--agent-fg', muted: '--agent-muted', outline: '--agent-outline' },
    accent: { fg: '--utaru-accent-fg', muted: '--utaru-accent-muted', outline: '--utaru-accent-outline' },
    success: { fg: '--ok-fg', outline: '--ok-outline' },
    warning: { fg: '--warn-fg', outline: '--warn-outline' },
    error: { fg: '--danger-fg', outline: '--danger-outline' },
  };
  const safeImageUrl = /^(?:\/theme-images\/(?:built-in|custom)\/[^"'()\\\s]+\/[^"'()\\\s]+|data:image\/(?:png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/=]+)$/i;
  let initialTheme, cachedTheme, cachedValue, customApplied = false;

  function isDarkColor(hex) {
    if (typeof hex !== 'string' || !hexPattern.test(hex)) return null;
    const [r, g, b] = [1, 3, 5].map(offset => {
      const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.179;
  }

  function contrastInk(hex, lightInk = '#e4e6ed', darkInk = '#20283a') {
    const dark = isDarkColor(hex);
    if (dark === null) return null;
    return dark ? lightInk : darkInk;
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
      const colors = custom?.colors;
      for (const [region, property] of Object.entries(properties)) {
        const color = colors?.[region];
        if (typeof color === 'string' && hexPattern.test(color)) root.style.setProperty(property, color);
        else root.style.removeProperty(property);
      }
      const lightText = hexPattern.test(colors?.light_text || '') ? colors.light_text : '#e4e6ed';
      const darkText = hexPattern.test(colors?.dark_text || '') ? colors.dark_text : '#20283a';
      const lightMuted = hexPattern.test(colors?.light_muted || '') ? colors.light_muted : '#a2aab9';
      const darkMuted = hexPattern.test(colors?.dark_muted || '') ? colors.dark_muted : '#545d70';
      const lightBorder = hexPattern.test(colors?.light_border || '') ? colors.light_border : '#d6dce8';
      const darkBorder = hexPattern.test(colors?.dark_border || '') ? colors.dark_border : '#283042';
      for (const [region, target] of Object.entries(surfaceInks)) {
        const surfaceColor = colors?.[region] ??
          (region === 'menu' ? colors?.buttons : region === 'submenu' ? colors?.input : region === 'agent_message' ? colors?.background : null);
        const darkSurface = isDarkColor(surfaceColor);
        if (darkSurface === null) {
          root.style.removeProperty(target.fg);
          if (target.muted) root.style.removeProperty(target.muted);
          root.style.removeProperty(target.outline);
        } else {
          root.style.setProperty(target.fg, darkSurface ? lightText : darkText);
          if (target.muted) root.style.setProperty(target.muted, darkSurface ? lightMuted : darkMuted);
          root.style.setProperty(target.outline, darkSurface ? lightBorder : darkBorder);
        }
      }
      const bgHex = hexPattern.test(colors?.background || '') ? colors.background.toLowerCase() : '';
      const agentHex = hexPattern.test(colors?.agent_message || '') ? colors.agent_message.toLowerCase() : bgHex;
      root.toggleAttribute('data-agent-bordered', Boolean(bgHex && agentHex && bgHex !== agentHex));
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
