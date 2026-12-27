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

  const ruAlphabet = 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ';
  const ruItemPattern = /^([ \t]*)([А-ЯЁ])\.[ \t]+(.*)$/;
  const listHeaderPattern = /^[ \t]*(?:\d+\.|[-*+])[ \t]+/;
  const topListPattern = /^(?:\d+\.|[-*+])[ \t]+/;
  const nestedListPattern = /^[ \t]+(?:\d+\.|[-*+]|[А-ЯЁ]\.)[ \t]+/;
  const leadingWsPattern = /^([ \t\u00A0\u1680\u2000-\u200D\u202F\u205F\u2060\u3000\uFEFF]+)(.*)$/;
  const ruMarkerPrefix = 'UTARURUMARKER';
  const ruMarkerPattern = /^UTARURUMARKER([А-ЯЁ])END\s?/;

  function normalizeLeadingWs(ws) {
    return ws
      .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
      .replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g, ' ');
  }

  function encodeIndent(ws) {
    let encoded = '';
    for (let i = 0; i < ws.length; ) {
      const ch = ws[i];
      let j = i + 1;
      while (j < ws.length && ws[j] === ch) j++;
      encoded += (ch === '\t' ? 'T' : 'S') + String(j - i);
      i = j;
    }
    return encoded;
  }

  function decodeIndent(encoded) {
    return encoded.replace(/([ST])(\d+)/g, (_, kind, count) => (kind === 'T' ? '\t' : ' ').repeat(Number(count)));
  }

  function restoreIndents(fragment, tokenBase) {
    if (!tokenBase) return;
    const regex = new RegExp(`${tokenBase}((?:[ST]\\d+)+)END`, 'g');
    const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
    const targets = [];
    while (walker.nextNode()) {
      if (walker.currentNode.nodeValue?.includes(tokenBase)) targets.push(walker.currentNode);
    }
    for (const textNode of targets) {
      const value = textNode.nodeValue;
      regex.lastIndex = 0;
      const parts = [];
      let last = 0;
      let match;
      while ((match = regex.exec(value))) {
        if (match.index > last) parts.push(document.createTextNode(value.slice(last, match.index)));
        const span = document.createElement('span');
        span.className = 'web-indent';
        span.textContent = decodeIndent(match[1]);
        parts.push(span);
        last = match.index + match[0].length;
      }
      if (last < value.length) parts.push(document.createTextNode(value.slice(last)));
      if (parts.length) textNode.replaceWith(...parts);
    }
  }

  function isNextRuLetter(prev, next) {
    const i1 = ruAlphabet.indexOf(prev);
    const i2 = ruAlphabet.indexOf(next);
    if (i1 < 0 || i2 <= i1) return false;
    if (i2 === i1 + 1) return true;
    if (prev === 'Е' && next === 'Ж') return true;
    if (prev === 'И' && next === 'К') return true;
    if (prev === 'Щ' && next === 'Э') return true;
    return false;
  }

  function preprocessChatMarkdown(source, indentTokenBase = '') {
    if (typeof source !== 'string' || !source) return source;
    const lines = source.replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let fence = null;
    let blankRun = 0;
    let prevNonBlank = '';
    let inList = false;

    for (let i = 0; i < lines.length; ) {
      const rawLine = lines[i];
      const fenceMatch = /^[ \t]*(`{3,}|~{3,})/.exec(rawLine);
      if (fenceMatch) {
        const marker = fenceMatch[1];
        if (!fence) fence = { char: marker[0], len: marker.length };
        else if (marker[0] === fence.char && marker.length >= fence.len && /^[ \t]*[`~]+[ \t]*$/.test(rawLine)) fence = null;
        blankRun = 0;
        inList = false;
        out.push(rawLine);
        prevNonBlank = rawLine;
        i++;
        continue;
      }
      if (fence) {
        out.push(rawLine);
        i++;
        continue;
      }
      let line = rawLine;
      if (indentTokenBase) {
        const wsMatch = leadingWsPattern.exec(line);
        if (wsMatch) line = normalizeLeadingWs(wsMatch[1]) + wsMatch[2];
      }
      if (!line.trim()) {
        blankRun++;
        inList = false;
        if (blankRun <= 1) out.push('');
        i++;
        continue;
      }

      const startMatch = ruItemPattern.exec(line);
      if (startMatch && (!indentTokenBase || !startMatch[1] || inList)) {
        const run = [{ indent: startMatch[1], letter: startMatch[2], body: startMatch[3], blankBefore: false }];
        let j = i + 1;
        while (j < lines.length) {
          let look = j;
          let skippedBlank = false;
          while (look < lines.length && !lines[look].trim()) {
            skippedBlank = true;
            look++;
          }
          if (look >= lines.length) break;
          const nextMatch = ruItemPattern.exec(lines[look]);
          if (nextMatch && nextMatch[1] === startMatch[1] && isNextRuLetter(run[run.length - 1].letter, nextMatch[2])) {
            run.push({ indent: nextMatch[1], letter: nextMatch[2], body: nextMatch[3], blankBefore: skippedBlank });
            j = look + 1;
            continue;
          }
          if (!skippedBlank && !/^[ \t]*(?:`{3,}|~{3,})/.test(lines[look]) && /^[ \t]{2,}\S/.test(lines[look])) {
            run[run.length - 1].body += '\n' + lines[look].trim();
            j = look + 1;
            continue;
          }
          break;
        }
        if (run.length >= 2) {
          const nestUnderList = listHeaderPattern.test(prevNonBlank);
          const itemIndent = nestUnderList ? startMatch[1] + '   ' : startMatch[1];
          const contIndent = itemIndent + '   ';
          for (let k = 0; k < run.length; k++) {
            if (k > 0 && run[k].blankBefore) out.push('');
            const parts = run[k].body.split('\n');
            out.push(`${itemIndent}${k + 1}. ${ruMarkerPrefix}${run[k].letter}END ${parts[0]}`);
            for (let p = 1; p < parts.length; p++) out.push(`${contIndent}${parts[p]}`);
          }
          blankRun = 0;
          inList = true;
          prevNonBlank = lines[j - 1];
          i = j;
          continue;
        }
      }

      blankRun = 0;
      if (indentTokenBase) {
        const indentMatch = /^([ \t]+)(.*)$/.exec(line);
        if (indentMatch) {
          if (inList && nestedListPattern.test(line)) {
            out.push(line);
          } else {
            inList = false;
            out.push(`${indentTokenBase}${encodeIndent(indentMatch[1])}END${indentMatch[2]}`);
          }
        } else {
          inList = topListPattern.test(line);
          out.push(line);
        }
      } else {
        out.push(line);
      }
      prevNonBlank = line;
      i++;
    }
    return out.join('\n');
  }

  function styleRuLetterLists(fragment) {
    for (const ol of [...fragment.querySelectorAll('ol')]) {
      const items = [...ol.children].filter(child => child.tagName === 'LI');
      if (items.length < 2) continue;
      const markers = [];
      let allMatched = true;
      for (const li of items) {
        const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
        let firstText = null;
        while (walker.nextNode()) {
          if (walker.currentNode.nodeValue) {
            firstText = walker.currentNode;
            break;
          }
        }
        const match = firstText && ruMarkerPattern.exec(firstText.nodeValue);
        if (!match) {
          allMatched = false;
          break;
        }
        markers.push({ li, textNode: firstText, letter: match[1], length: match[0].length });
      }
      if (!allMatched) continue;
      ol.classList.add('ru-letter-list');
      for (const { li, textNode, letter, length } of markers) {
        textNode.nodeValue = textNode.nodeValue.slice(length);
        const marker = document.createElement('span');
        marker.className = 'ru-letter-marker';
        marker.textContent = `${letter}.`;
        const body = document.createElement('div');
        body.className = 'ru-letter-body';
        while (li.firstChild) body.append(li.firstChild);
        li.append(marker, body);
      }
    }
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

  window.UtaruChatMarkup = function (text, copy, project, options) {
    const { text: extracted, embeds } = extractEmbeds(text);
    const indentTokenBase = options?.preserveLeadingWhitespace
      ? `UTARUIND${Math.random().toString(36).slice(2, 10).toUpperCase()}`
      : '';
    const prepared = preprocessChatMarkdown(extracted, indentTokenBase);
    const markup = window.marked.parse(prepared, { gfm: true, breaks: true, walkTokens(token) {
      preserveCodePipes(token);
      if (token.type === 'link' || token.type === 'image') token.href = projectUrl(token.href, project);
    } });
    const fragment = window.DOMPurify.sanitize(markup, sanitization);
    styleRuLetterLists(fragment);
    restoreIndents(fragment, indentTokenBase);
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
