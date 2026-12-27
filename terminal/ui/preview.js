'use strict'

// Keep the authenticated loader outside the opaque, script-enabled frame.
;(async () => {
  const frame = document.querySelector('iframe')
  const legacy = location.pathname.startsWith('/shared/') && !location.pathname.startsWith('/shared/public/')
  const root = legacy ? '/shared/' : location.pathname.split('/').slice(0, 3).join('/') + '/'
  document.title = decodeURIComponent(location.pathname.split('/').pop())
  const policy = "default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'"
  const cache = new Map()
  let remaining = 32 * 1024 * 1024

  function local(value, base) {
    if (!value || /^(?:[a-z]+:|\/\/|#)/i.test(value)) return null
    const url = new URL(value.startsWith('/') && !value.startsWith(root) ? root + value.slice(1) : value, base)
    if (url.origin !== location.origin || !url.pathname.startsWith(root)) return null
    return url
  }

  async function load(url) {
    if (cache.has(url.pathname)) return cache.get(url.pathname)
    if (cache.size >= 256) throw Error()
    const result = (async () => {
      const response = await fetch(url.pathname, { headers: { 'X-Utaru-Preview': 'source' }, redirect: 'error' })
      if (!response.ok) throw Error()
      const size = Number(response.headers.get('Content-Length'))
      if (!Number.isSafeInteger(size) || size < 0 || size > remaining) throw Error()
      remaining -= size
      return response.blob()
    })()
    cache.set(url.pathname, result)
    return result
  }

  async function data(url, mime) {
    const blob = await load(url)
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.onerror = reject
      reader.readAsDataURL(blob.slice(0, blob.size, mime))
    })
  }

  async function asset(value, base) {
    const url = local(value, base)
    const ext = url?.pathname.match(/\.(png|jpe?g|gif|webp|svg|avif|ico|woff2?|ttf|otf)$/i)?.[1].toLowerCase()
    if (!ext) return value
    const mime = /^(woff2?|ttf|otf)$/.test(ext) ? 'font/' + ext : 'image/' + ({ svg: 'svg+xml', jpg: 'jpeg' }[ext] || ext)
    return data(url, mime).catch(() => '')
  }

  async function css(text, base) {
    const pieces = text.split(/url\(\s*["']?([^"')]+?)["']?\s*\)/gi)
    for (let i = 1; i < pieces.length; i += 2) {
      const value = await asset(pieces[i], base)
      pieces[i] = 'url(' + JSON.stringify(value) + ')'
    }
    return pieces.join('')
  }

  const page = await (await load(location)).text()
  const doc = new DOMParser().parseFromString(page, 'text/html')
  for (const el of doc.querySelectorAll('base,meta[http-equiv],iframe,object,embed')) el.remove()
  for (const el of doc.querySelectorAll('script[src], link[rel~="stylesheet"], img[src], style, [style]')) {
    if (el.hasAttribute('style')) el.setAttribute('style', await css(el.getAttribute('style'), location))
    if (el.localName === 'style') el.textContent = await css(el.textContent, location)
    if (el.localName === 'img') {
      el.removeAttribute('srcset')
      el.setAttribute('src', await asset(el.getAttribute('src'), location))
    }
    if (el.localName === 'link') {
      const url = local(el.getAttribute('href'), location)
      if (!url || !/\.css$/i.test(url.pathname)) continue
      const style = doc.createElement('style')
      try { style.textContent = await css(await (await load(url)).text(), url) } catch { continue }
      el.replaceWith(style)
    }
    if (el.localName === 'script' && el.hasAttribute('src')) {
      const url = local(el.getAttribute('src'), location)
      if (!url || !/\.[cm]?js$/i.test(url.pathname)) continue
      try { el.setAttribute('src', await data(url, 'text/javascript')) } catch { el.remove() }
    }
  }
  const meta = doc.createElement('meta')
  meta.httpEquiv = 'Content-Security-Policy'
  meta.content = policy
  doc.head.prepend(meta)
  frame.srcdoc = '<!doctype html>' + doc.documentElement.outerHTML
})().catch(async () => {
  document.body.textContent = 'UTR-643'
  try {
    const lang = localStorage.getItem('utaru.language') || 'auto'
    const ru = lang === 'ru' || (lang === 'auto' && navigator.language.toLowerCase().startsWith('ru'))
    const response = await fetch('/languages/' + (ru ? 'Russian' : 'English') + '.ini')
    const catalog = window.TerminalI18n.parseCatalog(await response.text())
    const download = document.createElement('a')
    download.href = '?download'
    download.textContent = window.TerminalI18n.translate(catalog, 1103)
    document.body.append(' · ', window.TerminalI18n.translate(catalog, 1643), ' ', download)
  } catch { /* The error code remains available offline. */ }
})
