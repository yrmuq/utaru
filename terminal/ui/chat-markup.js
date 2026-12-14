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

  function projectUrl(value, project) {
    if (!value) return value;
    const path = value.replace(/^(?:sandbox:|file:\/\/)(?=\/(?:projects|uploads)\/)/, '');
    if (path.startsWith('/') || !project || /^(?:[a-z]+:|#|\?)/i.test(path)) return path;
    return '/projects/' + encodeURIComponent(project) + '/' + path.replace(/^\.\//, '');
  }

  window.UtaruChatMarkup = function (text, copy, project) {
    const markup = window.marked.parse(text, { gfm: true, breaks: true, walkTokens(token) {
      preserveCodePipes(token);
      if (token.type === 'link' || token.type === 'image') token.href = projectUrl(token.href, project);
    } });
    const fragment = window.DOMPurify.sanitize(markup, sanitization);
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
          /^\/(?:projects|uploads|api\/uploads)\/.+\.(?:avif|gif|jpe?g|png|webp)$/i.test(url.pathname));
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
