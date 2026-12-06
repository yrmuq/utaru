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
    try { return value ? new URL(value, location.href) : null; }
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

  window.UtaruChatMarkup = function (text, copy) {
    const markup = window.marked.parse(text, { gfm: true, breaks: true, walkTokens: preserveCodePipes });
    const fragment = window.DOMPurify.sanitize(markup, sanitization);
    for (const link of fragment.querySelectorAll('a[href]')) {
      const url = webUrl(link.getAttribute('href'));
      if (!['http:', 'https:', 'mailto:'].includes(url?.protocol)) link.removeAttribute('href');
      else {
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
    }
    for (const image of fragment.querySelectorAll('img[src]')) {
      const source = image.getAttribute('src');
      const url = webUrl(source);
      const raster = /^data:image\/(?:avif|gif|jpe?g|png|webp);base64,[a-z0-9+/=\s]+$/i.test(source);
      const web = ['http:', 'https:'].includes(url?.protocol) &&
        (url.origin !== location.origin || /^\/(?:assets|avatars)\//.test(url.pathname));
      if (!raster && !web) image.removeAttribute('src');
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
