'use strict'

window.UtaruChatFiles = function (t) {
  function node(tag, name, text = '') {
    const n = document.createElement(tag)
    n.className = name
    n.textContent = text
    return n
  }

  const viewer = node('dialog', 'photo-viewer')
  const stage = node('div', 'photo-stage')
  const photo = node('img', 'photo-original')
  photo.draggable = false
  stage.append(photo)
  const bar = node('div', 'photo-bar')
  const caption = node('span', 'photo-caption')
  const download = node('a', 'photo-control', '⇩')
  document.body.append(viewer)
  let gallery = [], index = 0, scale = 1, start

  function zoom(delta) {
    scale = Math.max(1, Math.min(6, scale + delta))
    photo.style.maxWidth = photo.style.maxHeight = (100 * scale) + '%'
    photo.style.width = scale === 1 ? 'auto' : (photo.naturalWidth * scale) + 'px'
    if (scale === 1) stage.scrollTo(0, 0)
    else stage.scrollTo((stage.scrollWidth - stage.clientWidth) / 2, (stage.scrollHeight - stage.clientHeight) / 2)
  }

  function show(step) {
    index = (index + step + gallery.length) % gallery.length
    const img = gallery[index]
    photo.referrerPolicy = 'no-referrer'
    photo.src = img.src
    photo.alt = img.alt
    const name = img.alt || t(365)
    caption.textContent = (gallery.length > 1 ? `${index + 1} / ${gallery.length} · ` : '') + name
    download.href = img.src
    download.download = name
    download.rel = 'noopener noreferrer'
    download.target = '_blank'
    download.title = t(1103)
    for (const b of bar.querySelectorAll('button')) {
      b.title = t(Number(b.dataset.labelId))
      b.setAttribute('aria-label', b.title)
    }
    prev.hidden = next.hidden = gallery.length < 2
    zoom(-10)
  }
  function control(symbol, id, action) {
    const b = node('button', 'photo-control', symbol)
    b.type = 'button'
    b.dataset.labelId = id
    b.onclick = action
    return b
  }
  const prev = control('‹', 1099, () => show(-1))
  const next = control('›', 1100, () => show(1))
  bar.append(caption, prev, next, control('−', 1101, () => zoom(-.5)), control('+', 1102, () => zoom(.5)),
    download, control('×', 27, () => viewer.close()))
  viewer.append(stage, bar)
  viewer.onclose = () => { gallery = []; photo.removeAttribute('src'); download.removeAttribute('href') }
  viewer.onclick = e => { if (e.target === viewer || e.target === stage) viewer.close() }
  viewer.onkeydown = e => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      show(e.key === 'ArrowLeft' ? -1 : 1)
    }
  }
  photo.ondblclick = () => zoom(scale > 1 ? -10 : 1)
  stage.onwheel = e => { e.preventDefault(); zoom(e.deltaY > 0 ? -.5 : .5) }
  stage.ontouchstart = e => { start = e.touches.length === 1 && scale === 1 ? e.touches[0] : null }
  stage.ontouchend = e => {
    if (!start) return
    const dx = e.changedTouches[0].clientX - start.clientX
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(e.changedTouches[0].clientY - start.clientY)) show(dx > 0 ? -1 : 1)
    start = null
  }

  function bindImages(container) {
    for (const img of container.querySelectorAll('img[src]')) {
      img.classList.add('photo-zoom')
      img.tabIndex = 0
      img.setAttribute('role', 'button')
      img.onclick = event => {
        event.preventDefault()
        event.stopPropagation()
        gallery = [...container.querySelectorAll('img[src]')]
        index = gallery.indexOf(img)
        if (index < 0) return
        viewer.showModal()
        show(0)
      }
      img.onkeydown = e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); img.click() }
      }
    }
  }

  function icon(name) {
    const type = /\.(zip|gz|bz2|7z|xz|tar|rar)$/i.test(name) ? 'archive'
      : /\.(js|ts|jsx|tsx|mjs|css|html|py|rb|sh|sql|go|java|c|h|cpp|rs|php|json|yaml|yml|xml)$/i.test(name) ? 'code'
        : /\.(txt|log|md|csv|ini|pdf|docx?|rtf|toml)$/i.test(name) ? 'text' : 'file'
    const marks = { text: 'M8 11h8M8 14h8M8 17h5', code: 'M9 11-3 3 3 3m6-6 3 3-3 3m-2-7-2 8',
      archive: 'M10 3v1h2v2h-2v2h2v2h-2v2h2v2h-2v3h3v-3h-1', file: '' }
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('class', 'file-icon file-' + type)
    svg.setAttribute('aria-hidden', 'true')
    const path = document.createElementNS(svg.namespaceURI, 'path')
    path.setAttribute('d', 'M5 2h10l5 5v15H4V2zm10 0v5h5' + marks[type])
    svg.append(path)
    return svg
  }

  function render(container, files = [], skills = [], remove) {
    container.replaceChildren()
    container.hidden = !files.length && !skills.length
    function add(kind, i, name, tile) {
      if (remove) {
        const close = node('button', 'icon-btn danger', '×')
        close.type = 'button'
        close.setAttribute('aria-label', t(331, { name }))
        close.onclick = () => remove(kind, i)
        tile.append(close)
      }
      container.append(tile)
    }
    skills.forEach((skill, i) => {
      const name = skill.name || skill
      add('skills', i, name, node('span', 'skill-pill', 'skill: ' + name))
    })
    files.forEach((file, i) => {
      const name = typeof file === 'string' ? file : file.name || t(365)
      const url = file.data && file.mime?.startsWith('image/') ? `data:${file.mime};base64,${file.data}` : file.url
      const tile = node('span', 'attachment-tile')
      const local = /^\/(?:shared|(?:api\/uploads|uploads|projects)\/[^/]+)\/[^/]/.test(url)
      if ((file.type === 'image' || file.mime) && (local || /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(url))) {
        const img = node('img', 'web-message-preview')
        img.src = url
        img.alt = img.title = name
        tile.append(img)
      } else {
        const card = node(local ? 'a' : 'span', 'file-card')
        if (local) { card.href = url; card.target = '_blank'; card.rel = 'noopener noreferrer' }
        card.title = name
        card.append(icon(name), node('span', '', name))
        tile.append(card)
        const media = ['audio', 'video'].includes(file.kind)
        const cells = /\.(?:xlsx?|ods|csv|tsv)$/i.test(name)
        if (file.data) {
          const size = Math.floor(file.data.length * 3 / 4) - (file.data.match(/=*$/)?.[0].length || 0)
          tile.append(node('small', 'file-size', size >= 1e6 ? (size / 1e6).toFixed(1) + ' MB' : Math.ceil(size / 1000) + ' KB'))
        }
        if (remove && (media || cells || /\.(?:pdf|docx?|odt|pptx?|odp)$/i.test(name))) {
          const select = node('button', 'file-range', file.range || t(1312))
          select.type = 'button'
          select.title = t(media ? 1315 : cells ? 1314 : 1313)
          select.onclick = () => {
            const value = window.prompt(select.title, file.range || '')
            if (value === null) return
            if (value.length > 120 || /\p{Cc}/u.test(value)) return window.alert(t(1660))
            file.range = value.trim()
            select.textContent = file.range || t(1312)
          }
          tile.append(select)
        } else if (file.range) tile.append(node('small', 'file-range', file.range))
      }
      add('files', i, name, tile)
    })
    bindImages(container)
  }

  return { render, bindImages }
}
