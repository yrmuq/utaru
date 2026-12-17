'use strict';

(function () {
  const sanitization = {
    USE_PROFILES: { html: true },
    RETURN_DOM_FRAGMENT: true,
    ALLOW_DATA_ATTR: false,
    FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'option', 'audio', 'video', 'source'],
    FORBID_ATTR: ['class', 'style', 'id', 'name', 'srcset', 'form', 'autofocus', 'tabindex', 'accesskey'],
  };

  function webUrl(value) {
    try {
      if (!value) return null;
      const url = new URL(value, location.href);
      if (url.origin === location.origin && /^\/shared\/private(?:\/|$)/.test(decodeURIComponent(url.pathname))) return null;
      return url;
    }
    catch { return null; }
  }

  function preserveCodePipes(token) {
    if (token.type !== 'table') return;
    // Older Utaru chats accepted unescaped pipes in inline code inside tables.
    const raw = token.raw.replace(/(?<!\x60)(\x60+)([^\r\n]*?)\1(?!\x60)/g, (_, fence, code) =>
      fence + code.replace(/(\\*)\|/g, (pipe, escapes) => escapes.length % 2 ? pipe : '\\' + pipe) + fence);
    if (raw === token.raw) return;
    const [table] = window.marked.lexer(raw);
    if (table?.type === 'table') {
      token.header = table.header;
      token.rows = table.rows;
      token.align = table.align;
    }
  }

  function projectUrl(value, project) {
    if (!value) return value;
    const path = value.replace(/^(?:sandbox:|file:\/\/)(?=\/(?:projects|uploads|shared)\/)/, '');
    if (path.startsWith('/') || !project || /^(?:[a-z]+:|#|\?)/i.test(path)) return path;
    return '/projects/' + encodeURIComponent(project) + '/' + path.replace(/^\.\//, '');
  }

  function embedCard(embed) {
    const t = typeof window.terminalText === 'function' ? window.terminalText : null;
    const card = document.createElement('div');
    card.className = 'web-embed-card';
    const header = document.createElement('div');
    header.className = 'web-embed-header';
    const title = document.createElement('span');
    title.className = 'web-embed-title';
    title.textContent = embed.title || t?.(1300) || 'Embedded report';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'action web-embed-toggle';
    toggle.textContent = t?.(1301) || 'Open full size';
    toggle.onclick = () => {
      const next = card.dataset.expanded !== 'true';
      if (next) card.dataset.expanded = 'true';
      else delete card.dataset.expanded;
      toggle.textContent = next ? (t?.(1302) || 'Collapse') : (t?.(1301) || 'Open full size');
    };
    header.append(title, toggle);
    const frame = document.createElement('iframe');
    frame.className = 'web-embed-frame';
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('loading', 'lazy');
    frame.title = title.textContent;
    if (embed.height) frame.style.setProperty('--embed-height', `${embed.height}px`);
    const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;">`;
    const baseStyle = `<style>html,body{margin:0;padding:10px;font-family:system-ui,-apple-system,sans-serif;font-size:13px;line-height:1.45;background:transparent;color:inherit;}</style>`;
    const raw = embed.html.trim();
    const doc = /^\s*<!doctype|^\s*<html/i.test(raw)
      ? raw.replace(/<head[^>]*>/i, match => `${match}${csp}`)
      : `<!doctype html><html><head><meta charset="utf-8">${csp}${baseStyle}</head><body>${raw}</body></html>`;
    frame.srcdoc = doc;
    card.append(header, frame);
    return card;
  }

  function extractEmbeds(source) {
    if (typeof source !== 'string' || !source.includes('<agent-embed')) return { text: source, embeds: [] };
    const embeds = [];
    const tokenBase = `UTARUEMBED${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
    const text = source.replace(/<agent-embed\b([^>]*)>([\s\S]*?)<\/agent-embed>/gi, (_, attrs, html) => {
      const titleMatch = /\btitle\s*=\s*(?:"([^"]{1,160})"|'([^']{1,160})')/i.exec(attrs || '');
      const heightMatch = /\bheight\s*=\s*(?:"(\d{2,4})"|'(\d{2,4})'|(\d{2,4}))/i.exec(attrs || '');
      const parsedHeight = heightMatch ? Number(heightMatch[1] || heightMatch[2] || heightMatch[3]) : 0;
      const height = Number.isFinite(parsedHeight) && parsedHeight >= 100 ? Math.min(720, parsedHeight) : 0;
      const index = embeds.length;
      const token = `${tokenBase}SLOT${index}END`;
      embeds.push({ token, title: (titleMatch?.[1] || titleMatch?.[2] || '').trim(), height, html: String(html || '') });
      return `\n\n${token}\n\n`;
    });
    return { text, embeds };
  }

  window.UtaruChatMarkup = function (text, copy, project) {
    const { text: prepared, embeds } = extractEmbeds(text);
    const markup = window.marked.parse(prepared, { gfm: true, breaks: true, walkTokens(token) {
      preserveCodePipes(token);
      if (token.type === 'link' || token.type === 'image') token.href = projectUrl(token.href, project);
    } });
    const fragment = window.DOMPurify.sanitize(markup, sanitization);
    if (embeds.length) {
      const byToken = new Map(embeds.map(item => [item.token, item]));
      for (const p of [...fragment.querySelectorAll('p')]) {
        const key = p.textContent.trim();
        if (byToken.has(key)) p.replaceWith(embedCard(byToken.get(key)));
      }
    }
    for (const link of fragment.querySelectorAll('a[href]')) {
      const url = webUrl(projectUrl(link.getAttribute('href'), project));
      if (!['http:', 'https:', 'mailto:'].includes(url?.protocol)) link.removeAttribute('href');
      else {
        link.href = url.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
    }
    for (const image of fragment.querySelectorAll('img[src]')) {
      const source = projectUrl(image.getAttribute('src'), project);
      const url = webUrl(source);
      const raster = /^data:image\/(?:avif|gif|jpe?g|png|webp);base64,[a-z0-9+/=\s]+$/i.test(source);
      const web = ['http:', 'https:'].includes(url?.protocol) &&
        (url.origin !== location.origin || /^\/(?:assets|avatars)\//.test(url.pathname) ||
          /^\/(?:projects|uploads|shared|api\/uploads)\/.+\.(?:avif|gif|jpe?g|png|webp)$/i.test(url.pathname));
      if (!raster && !web) image.removeAttribute('src');
      if (web) image.src = url.href;
      image.loading = 'lazy';
      image.referrerPolicy = 'no-referrer';
    }
    for (const input of fragment.querySelectorAll('input')) {
      if (input.type === 'checkbox') input.disabled = true;
      else input.remove();
    }
    for (const table of fragment.querySelectorAll('table')) {
      const wrapper = document.createElement('div');
      wrapper.className = 'web-table';
      table.replaceWith(wrapper);
      wrapper.append(table);
    }
    for (const pre of fragment.querySelectorAll('pre')) {
      const wrapper = document.createElement('div');
      wrapper.className = 'web-code-block';
      pre.replaceWith(wrapper);
      wrapper.append(pre, copy(pre.textContent.replace(/\n$/, '')));
    }
    return fragment;
  };
})();
