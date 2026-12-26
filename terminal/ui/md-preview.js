'use strict'

;(async () => {
  const root = document.getElementById('md-app')
  const langPref = (() => {
    try { return localStorage.getItem('utaru.language') || 'auto' } catch { return 'auto' }
  })()
  const isRu = langPref === 'ru' || (langPref === 'auto' && navigator.language.toLowerCase().startsWith('ru'))
  const labels = isRu
    ? {
        raw: 'Исходник',
        rendered: 'Оформление',
        copy: 'Копировать',
        copied: 'Скопировано',
        download: 'Скачать',
        toc: 'Содержание',
        loadError: 'Не удалось загрузить файл.',
        alerts: { note: 'Заметка', tip: 'Совет', important: 'Важно', warning: 'Внимание', caution: 'Осторожно' },
      }
    : {
        raw: 'Source',
        rendered: 'Rendered',
        copy: 'Copy',
        copied: 'Copied',
        download: 'Download',
        toc: 'Contents',
        loadError: 'Could not load the file.',
        alerts: { note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution' },
      }

  const decodedPath = (() => {
    try { return decodeURIComponent(location.pathname) } catch { return location.pathname }
  })()
  const segments = decodedPath.split('/').filter(Boolean)
  const fileName = segments.at(-1) || 'document.md'
  const parentPath = segments.length > 1 ? segments.slice(0, -1).join('/') + '/' : ''
  document.title = `${fileName} — Utaru`

  function el(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  function safeUrl(raw) {
    if (!raw) return null
    const cleaned = raw.trim().replace(/^(?:sandbox:|file:\/\/)(?=\/(?:projects|uploads|shared)\/)/, '')
    if (/^(?:javascript|vbscript|data):/i.test(cleaned)) return null
    try {
      const resolved = new URL(cleaned, location.href)
      if (!['http:', 'https:', 'mailto:'].includes(resolved.protocol)) return null
      if (resolved.origin === location.origin && /^\/shared\/private(?:\/|$)/.test(decodeURIComponent(resolved.pathname))) {
        return null
      }
      return resolved
    } catch {
      return null
    }
  }

  async function copyText(text, btn) {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.append(ta)
      ta.select()
      try { document.execCommand('copy') } catch { /* ignore */ }
      ta.remove()
    }
    const prev = btn.textContent
    btn.textContent = labels.copied
    btn.dataset.copied = 'true'
    clearTimeout(btn._copyTimer)
    btn._copyTimer = setTimeout(() => {
      btn.textContent = prev
      delete btn.dataset.copied
    }, 1500)
  }

  function slugify(text, seen) {
    const base = text
      .toLowerCase()
      .trim()
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-') || 'section'
    const count = seen.get(base) || 0
    seen.set(base, count + 1)
    return count === 0 ? base : `${base}-${count + 1}`
  }

  function renderMarkdown(markdown) {
    const container = el('article', 'md-body')
    if (!window.marked || !window.DOMPurify) {
      const pre = el('pre', 'md-raw', markdown)
      container.append(pre)
      return { article: container, headings: [] }
    }
    window.marked.use({ gfm: true, breaks: false })
    const rawHtml = window.marked.parse(markdown)
    const fragment = window.DOMPurify.sanitize(rawHtml, {
      USE_PROFILES: { html: true },
      RETURN_DOM_FRAGMENT: true,
      ALLOW_DATA_ATTR: false,
      ADD_TAGS: ['input'],
      ADD_ATTR: ['type', 'checked', 'disabled'],
      FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'textarea', 'select', 'option', 'button', 'audio', 'video', 'source'],
      FORBID_ATTR: ['style', 'id', 'name', 'srcset', 'form', 'autofocus', 'tabindex', 'accesskey'],
    })

    // Sanitize inputs: allow only disabled checkboxes from GFM task lists
    for (const input of [...fragment.querySelectorAll('input')]) {
      if (input.getAttribute('type') === 'checkbox') {
        input.disabled = true
        input.closest('li')?.classList.add('md-task-item')
      } else {
        input.remove()
      }
    }

    // Sanitize links and images
    for (const anchor of [...fragment.querySelectorAll('a')]) {
      const href = anchor.getAttribute('href')
      if (href && href.startsWith('#')) continue
      const resolved = safeUrl(href)
      if (!resolved) {
        anchor.replaceWith(...anchor.childNodes)
        continue
      }
      anchor.setAttribute('href', resolved.href)
      if (resolved.origin !== location.origin) {
        anchor.target = '_blank'
        anchor.rel = 'noopener noreferrer'
      }
    }

    for (const img of [...fragment.querySelectorAll('img')]) {
      const resolved = safeUrl(img.getAttribute('src'))
      if (!resolved || resolved.origin !== location.origin) {
        img.remove()
        continue
      }
      img.setAttribute('src', resolved.href)
      img.loading = 'lazy'
    }

    // Style GitHub-style alert blockquotes (> [!NOTE], > [!TIP], ...)
    for (const bq of [...fragment.querySelectorAll('blockquote')]) {
      const firstP = bq.firstElementChild
      if (!firstP || firstP.tagName !== 'P') continue
      const match = firstP.innerHTML.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:<br\s*\/?>|\s*\n|\s+)?/i)
      if (!match) continue
      const kind = match[1].toLowerCase()
      bq.classList.add('md-alert')
      bq.dataset.alert = kind
      const title = el('span', 'md-alert-title', labels.alerts[kind] || match[1])
      firstP.innerHTML = firstP.innerHTML.slice(match[0].length)
      if (!firstP.textContent.trim() && !firstP.children.length) firstP.remove()
      bq.prepend(title)
    }

    // Wrap tables for clean horizontal scrolling
    for (const table of [...fragment.querySelectorAll('table')]) {
      const wrap = el('div', 'md-table-wrap')
      table.replaceWith(wrap)
      wrap.append(table)
    }

    // Enhance fenced code blocks with language badge + copy button
    for (const pre of [...fragment.querySelectorAll('pre')]) {
      const code = pre.querySelector('code')
      const codeText = (code || pre).textContent || ''
      const langClass = code?.className?.match(/\blanguage-([a-z0-9_+-]+)\b/i)?.[1] || ''
      const block = el('div', 'md-code-block')
      const head = el('div', 'md-code-head')
      head.append(el('span', 'md-code-lang', langClass || 'code'))
      const copyBtn = el('button', 'md-code-copy', labels.copy)
      copyBtn.type = 'button'
      copyBtn.onclick = () => void copyText(codeText, copyBtn)
      head.append(copyBtn)
      pre.replaceWith(block)
      block.append(head, pre)
    }

    // Add heading anchors and collect TOC items
    const seenSlugs = new Map()
    const headings = []
    for (const heading of [...fragment.querySelectorAll('h1, h2, h3, h4')]) {
      const titleText = heading.textContent.trim()
      if (!titleText) continue
      const id = slugify(titleText, seenSlugs)
      heading.id = id
      const level = Number(heading.tagName.slice(1))
      headings.push({ id, level, text: titleText })
      const link = el('a', 'md-heading-anchor', '#')
      link.href = '#' + id
      link.setAttribute('aria-label', titleText)
      heading.append(link)
    }

    container.append(fragment)
    return { article: container, headings }
  }

  // Build topbar
  const topbar = el('header', 'md-topbar')
  const titleWrap = el('div', 'md-title-wrap')
  titleWrap.append(el('span', 'md-doc-badge', 'MD'))
  const titleMeta = el('div', 'md-title-meta')
  titleMeta.append(el('span', 'md-filename', fileName))
  if (parentPath) titleMeta.append(el('span', 'md-path', parentPath))
  titleWrap.append(titleMeta)

  const actions = el('div', 'md-actions')
  const toggleBtn = el('button', 'md-btn', labels.raw)
  toggleBtn.type = 'button'
  const copyAllBtn = el('button', 'md-btn', labels.copy)
  copyAllBtn.type = 'button'
  const downloadLink = el('a', 'md-btn', labels.download)
  downloadLink.href = '?download'
  actions.append(toggleBtn, copyAllBtn, downloadLink)
  topbar.append(titleWrap, actions)

  const shell = el('div', 'md-shell')
  const card = el('div', 'md-card')
  shell.append(card)
  root.replaceChildren(topbar, shell)

  try {
    const response = await fetch(location.pathname, {
      headers: { 'X-Utaru-Preview': 'source' },
      redirect: 'error',
    })
    if (!response.ok) throw new Error(String(response.status))
    const markdown = await response.text()
    const { article, headings } = renderMarkdown(markdown)
    const rawPre = el('pre', 'md-raw', markdown)
    rawPre.hidden = true

    let toc = null
    if (headings.length >= 4) {
      toc = el('details', 'md-toc')
      toc.append(el('summary', '', `${labels.toc} (${headings.length})`))
      const list = el('ul', 'md-toc-list')
      const minLevel = Math.min(...headings.map(h => h.level))
      for (const h of headings) {
        const li = el('li', 'md-toc-item')
        li.dataset.level = String(Math.min(4, Math.max(1, h.level - minLevel + 1)))
        const a = el('a', '', h.text)
        a.href = '#' + h.id
        li.append(a)
        list.append(li)
      }
      toc.append(list)
    }

    if (toc) card.append(toc)
    card.append(article, rawPre)

    let showingRaw = false
    toggleBtn.onclick = () => {
      showingRaw = !showingRaw
      article.hidden = showingRaw
      if (toc) toc.hidden = showingRaw
      rawPre.hidden = !showingRaw
      toggleBtn.textContent = showingRaw ? labels.rendered : labels.raw
      toggleBtn.dataset.active = String(showingRaw)
    }
    copyAllBtn.onclick = () => void copyText(markdown, copyAllBtn)

    if (location.hash.length > 1) {
      const targetId = decodeURIComponent(location.hash.slice(1))
      const target = document.getElementById(targetId)
      if (target) target.scrollIntoView()
    }
  } catch {
    toggleBtn.hidden = true
    copyAllBtn.hidden = true
    card.replaceChildren(el('div', 'md-error', labels.loadError))
  }
})()
