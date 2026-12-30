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
    link: { fg: '--link-fg', muted: '--link-muted', outline: '--link-outline' },
    success: { fg: '--ok-fg', outline: '--ok-outline' },
    warning: { fg: '--warn-fg', outline: '--warn-outline' },
    error: { fg: '--danger-fg', outline: '--danger-outline' },
  };
  const safeImageUrl = /^(?:\/theme-images\/(?:built-in|custom)\/[^"'()\\\s]+\/[^"'()\\\s]+|data:image\/(?:png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/=]+)$/i;
  let initialTheme, initialLightTheme = 'light', initialDarkTheme = 'dark';
  let cachedTheme, cachedLightTheme, cachedDarkTheme;
  let cachedValue, cachedLightValue, cachedDarkValue, customApplied = false;

  function validThemeChoice(value) {
    return builtIn.includes(value) || Boolean(value?.startsWith('custom:'));
  }

  function readCachedPalette(key, expectedId) {
    const raw = localStorage.getItem(key);
    try {
      const parsed = JSON.parse(raw);
      if (parsed?.id === expectedId && validThemeChoice(expectedId) && ['dark', 'light'].includes(parsed.mode)) {
        return { raw, parsed };
      }
    } catch { /* Ignore invalid cached palette. */ }
    return { raw, parsed: undefined };
  }

  function relativeLuminance(hex) {
    if (typeof hex !== 'string' || !hexPattern.test(hex)) return null;
    const [r, g, b] = [1, 3, 5].map(offset => {
      const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function contrastRatio(hexA, hexB) {
    const lumA = relativeLuminance(hexA);
    const lumB = relativeLuminance(hexB);
    if (lumA === null || lumB === null) return null;
    const light = Math.max(lumA, lumB);
    const dark = Math.min(lumA, lumB);
    return (light + 0.05) / (dark + 0.05);
  }

  function isDarkColor(hex) {
    const lum = relativeLuminance(hex);
    return lum === null ? null : lum < 0.179;
  }

  function contrastInk(hex, lightInk = '#e4e6ed', darkInk = '#20283a') {
    const lightRatio = contrastRatio(hex, lightInk);
    const darkRatio = contrastRatio(hex, darkInk);
    if (lightRatio === null || darkRatio === null) {
      const dark = isDarkColor(hex);
      return dark === null ? null : (dark ? lightInk : darkInk);
    }
    const bestThemeInk = lightRatio >= darkRatio ? lightInk : darkInk;
    if (Math.max(lightRatio, darkRatio) >= 3) return bestThemeInk;
    const whiteRatio = contrastRatio(hex, '#ffffff') ?? 0;
    const blackRatio = contrastRatio(hex, '#111319') ?? 0;
    return whiteRatio >= blackRatio ? '#ffffff' : '#111319';
  }

  try {
    const saved = localStorage.getItem('utaru.chatTheme');
    if (saved === 'auto' || validThemeChoice(saved)) initialTheme = saved;
    const savedLight = localStorage.getItem('utaru.chatThemeLight');
    if (validThemeChoice(savedLight)) initialLightTheme = savedLight;
    const savedDark = localStorage.getItem('utaru.chatThemeDark');
    if (validThemeChoice(savedDark)) initialDarkTheme = savedDark;
    const mainCache = readCachedPalette('utaru.chatThemePalette', initialTheme);
    cachedValue = mainCache.raw;
    cachedTheme = mainCache.parsed;
    const lightCache = readCachedPalette('utaru.chatThemePaletteLight', initialLightTheme);
    cachedLightValue = lightCache.raw;
    cachedLightTheme = lightCache.parsed;
    const darkCache = readCachedPalette('utaru.chatThemePaletteDark', initialDarkTheme);
    cachedDarkValue = darkCache.raw;
    cachedDarkTheme = darkCache.parsed;
  } catch { /* The application can still load its server preferences. */ }

  function clearBackgroundImage() {
    root.style.removeProperty('--utaru-bg-image');
    root.style.removeProperty('--utaru-bg-size');
    root.style.removeProperty('--utaru-bg-repeat');
    root.style.removeProperty('--utaru-bg-position');
  }

  function apply(name, custom) {
    root.dataset.contour = name || root.dataset.theme || 'dark';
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
          const fg = contrastInk(surfaceColor, lightText, darkText);
          const useLight = fg === lightText || fg === '#ffffff';
          root.style.setProperty(target.fg, fg);
          if (target.muted) root.style.setProperty(target.muted, useLight ? lightMuted : darkMuted);
          root.style.setProperty(target.outline, useLight ? lightBorder : darkBorder);
        }
      }
      const barBg = colors?.windows ?? colors?.header;
      if (typeof barBg === 'string' && hexPattern.test(barBg)) root.style.setProperty('--bar-bg', barBg);
      else root.style.removeProperty('--bar-bg');
      const vividAccent = colors?.link ?? colors?.accent;
      if (typeof vividAccent === 'string' && hexPattern.test(vividAccent)) {
        root.style.setProperty('--accent', vividAccent);
        const accentFg = contrastInk(vividAccent, lightText, darkText);
        if (accentFg) root.style.setProperty('--accent-fg', accentFg);
      } else {
        root.style.removeProperty('--accent');
        root.style.removeProperty('--accent-fg');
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
      cachedTheme = custom || undefined;
    } catch { /* The running interface can still use the theme. */ }
  }

  function cacheForMode(mode, custom) {
    const key = mode === 'light' ? 'utaru.chatThemePaletteLight' : 'utaru.chatThemePaletteDark';
    const prev = mode === 'light' ? cachedLightValue : cachedDarkValue;
    const value = custom ? JSON.stringify(custom) : null;
    if (value === prev) return;
    try {
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
      if (mode === 'light') {
        cachedLightValue = value;
        cachedLightTheme = custom || undefined;
      } else {
        cachedDarkValue = value;
        cachedDarkTheme = custom || undefined;
      }
    } catch { /* The running interface can still use the theme. */ }
  }

  window.UtaruChatTheme = {
    initialTheme, initialLightTheme, initialDarkTheme,
    cachedTheme, cachedLightTheme, cachedDarkTheme,
    builtIn, properties, contrastInk, apply, cache, cacheForMode,
  };
  if (initialTheme === 'auto') {
    const systemDark = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
    apply(systemDark ? initialDarkTheme : initialLightTheme, systemDark ? cachedDarkTheme : cachedLightTheme);
  } else if (initialTheme) {
    apply(initialTheme, cachedTheme);
  }
})();
