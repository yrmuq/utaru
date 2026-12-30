'use strict'

;(() => {
  const maxBytes = 24 * 1024 * 1024
  const leaf = path => path.split('/').at(-1)
  const parent = path => path.slice(0, Math.max(0, path.lastIndexOf('/')))
  const inside = (dir, name) => dir ? dir + '/' + name : name
  const named = name => name.trim() && !/[\\/\x00-\x1f\x7f]/.test(name) && !['.', '..', '.git'].includes(name) &&
    !name.startsWith('.utaru-') && new TextEncoder().encode(name).length <= 240
  const bytes = data => Uint8Array.from(atob(data), c => c.charCodeAt(0))
  function encode(text) {
    const raw = new TextEncoder().encode(text)
    let binary = ''
    for (let i = 0; i < raw.length; i += 8192) binary += String.fromCharCode(...raw.subarray(i, i + 8192))
    return btoa(binary)
  }

  function picker(folder, callback, multiple = true) {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = multiple
    if (folder) input.webkitdirectory = true
    input.onchange = () => callback([...input.files].map(file => ({ path: file.webkitRelativePath || file.name, file })))
    input.click()
  }

  async function dropped(transfer) {
    const roots = [...transfer.items].map(item => item.webkitGetAsEntry?.()).filter(Boolean)
    if (!roots.length) return [...transfer.files].map(file => ({ path: file.name, file }))
    const files = []
    async function visit(entry, dir) {
      if (files.length >= 1500) throw { code: 'UTR-663' }
      const path = inside(dir, entry.name)
      if (entry.isFile) {
        const file = await new Promise((resolve, reject) => entry.file(resolve, reject))
        files.push({ path, file })
      } else if (entry.isDirectory && entry.name !== '.git') {
        files.push({ path })
        const reader = entry.createReader()
        while (true) {
          const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject))
          if (!batch.length) break
          for (const child of batch) await visit(child, path)
        }
      }
    }
    for (const entry of roots) await visit(entry, '')
    return files
  }

  function dropZone(element, receive, fail, onState) {
    const accepts = event => event.dataTransfer?.types.includes('Files')
    let depth = 0
    const show = () => {
      element.classList.add('receiving')
      onState?.(true)
    }
    const hide = () => {
      depth = 0
      element.classList.remove('receiving')
      onState?.(false)
    }
    element.addEventListener('dragenter', event => {
      if (!accepts(event)) return
      event.preventDefault()
      depth++
      show()
    })
    element.addEventListener('dragover', event => {
      if (!accepts(event)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
      show()
    })
    element.addEventListener('dragleave', event => {
      if (!accepts(event)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0 || !element.contains(event.relatedTarget)) hide()
    })
    element.addEventListener('drop', event => {
      if (!accepts(event)) return
      event.preventDefault()
      event.stopPropagation()
      hide()
      void dropped(event.dataTransfer).then(receive).catch(fail)
    })
  }

  async function readFiles(items) {
    if (items.length > 1500 || items.reduce((total, item) => total + (item.file?.size || 0), 0) > maxBytes) {
      throw { code: 'UTR-663' }
    }
    const result = []
    for (const { path, file } of items) {
      if (!file) { result.push({ path }); continue }
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result.split(',')[1])
        reader.onerror = () => reject({ code: 'UTR-669' })
        reader.readAsDataURL(file)
      })
      result.push({ path, data })
    }
    return result
  }

  const modes = { md: 'markdown', yaml: 'yaml', yml: 'yaml', py: 'python', sh: 'shell', bash: 'shell',
    js: 'javascript', mjs: 'javascript', ts: 'text/typescript', json: 'application/json',
    xml: 'xml', svg: 'xml', css: 'css', html: 'htmlmixed' }
  let loading
  function loadEditor() {
    function script(src) {
      return new Promise((resolve, reject) => {
        const tag = document.createElement('script')
        tag.onload = resolve
        tag.onerror = reject
        tag.src = '/vendor/' + src + '.js'
        document.head.append(tag)
      })
    }
    loading ??= (async () => {
      await script('codemirror')
      await Promise.all(['xml', 'javascript', 'yaml', 'python', 'shell', 'css'].map(name => script('mode-' + name)))
      await Promise.all([script('mode-markdown'), script('mode-htmlmixed')])
    })()
    return loading
  }

  window.UtaruPackages = function ({ kind, root, api, element: el, control, t, errorText, refresh }) {
    const skills = kind === 'skills'
    const manifest = skills ? 'SKILL.md' : 'plugin.json'
    const call = (action, data) => api('/packages', { kind, action, ...data })
    const btn = (label, fn, cls = '') => control(label, label, fn, 'action ' + cls)
    const bar = el('div', 'package-bar')
    const toolbar = el('div', 'package-actions')
    const search = el('input', 'package-search')
    search.type = 'search'
    const notice = el('p', 'package-notice')
    notice.setAttribute('role', 'status')
    const readOnlyNote = el('div', 'package-readonly')
    readOnlyNote.hidden = true
    const dropOverlay = el('div', 'package-drop-overlay')
    dropOverlay.hidden = true
    const dropBox = el('div', 'package-drop-box')
    const dropPlus = el('span', 'package-drop-plus', '+')
    dropPlus.setAttribute('aria-hidden', 'true')
    const dropLabel = el('span', 'package-drop-label')
    dropBox.append(dropPlus, dropLabel)
    dropOverlay.append(dropBox)
    const noMatches = el('p', 'plugin-empty')
    const list = root.querySelector('.plugin-list')
    let items = [], readOnly = false, busy = false
    const fail = error => {
      notice.className = 'plugin-error'
      notice.textContent = errorText(error)
    }
    function feedback(text) {
      notice.className = 'package-notice'
      notice.textContent = text
    }
    function filter() {
      const term = search.value.trim().toLocaleLowerCase()
      const cards = [...list.querySelectorAll('.plugin-card')]
      for (const card of cards) card.hidden = !card.dataset.search?.includes(term)
      noMatches.hidden = !cards.length || cards.some(card => !card.hidden)
    }
    search.oninput = filter
    bar.append(search, toolbar, readOnlyNote, notice, noMatches)
    root.prepend(bar)
    root.append(dropOverlay)
    function modal(title, cls = '') {
      const dialog = el('dialog', 'package-dialog ' + cls)
      dialog.setAttribute('aria-label', title)
      const head = el('header', 'package-head')
      const close = control('×', t(741), () => {
        if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close()
      })
      head.append(el('strong', '', title), close)
      dialog.append(head)
      document.body.append(dialog)
      dialog.onclose = () => dialog.remove()
      dialog.showModal()
      return dialog
    }

    function manageTrash() {
      const dialog = modal(t(1342))
      const rows = el('div', 'package-trash')
      const status = el('p', 'plugin-error')
      dialog.append(el('p', 'plugin-hint', t(1398)), rows, status)
      async function load(action = 'trash', ticket) {
        rows.inert = true
        status.textContent = ''
        try {
          if (action !== 'trash') {
            await call(action, { ticket })
            await refresh()
          }
          const data = await call('trash')
          rows.replaceChildren()
          if (!data.items.length) rows.append(el('p', 'plugin-empty', t(1356)))
          for (const item of data.items) {
            const row = el('article', 'plugin-card')
            const date = new Date(item.deleted).toLocaleDateString(document.documentElement.lang)
            const actions = el('div', 'package-actions')
            actions.append(btn(t(1353), () => load('restore', item.ticket)), btn(t(1354), () => {
              if (confirm(t(1355, { name: item.id }))) void load('purge', item.ticket)
            }, 'danger'))
            actions.hidden = readOnly
            row.append(el('strong', '', item.id), el('small', 'plugin-dim', t(1357, { date })), actions)
            rows.append(row)
          }
        } catch (error) { status.textContent = errorText(error) }
        finally { rows.inert = false }
      }
      void load()
    }

    function editor(id, tree) {
      const dialog = modal('/' + kind + '/' + id, 'package-editor')
      const save = btn(t(14), commit, 'package-save')
      const status = el('span', 'package-editor-status')
      status.setAttribute('role', 'status')
      const body = el('div', 'package-workspace')
      const side = el('section', 'package-tree')
      const tools = el('div', 'package-actions')
      const nodes = el('div', 'package-nodes')
      const pane = el('section', 'package-code')
      const title = el('div', 'package-file-title')
      const display = el('div', 'package-display')
      const files = new Map(tree.files.map(entry => [entry.path, { ...entry }]))
      const expanded = new Set()
      let selected, current, dirty = !tree.version, writing = false, cm, changed = false, newline
      const area = el('textarea', 'package-plain')
      area.spellcheck = false
      area.readOnly = readOnly
      const placeholder = el('p', 'plugin-hint')
      const fileTools = el('div', 'package-actions')
      display.append(area, placeholder)
      pane.append(title, fileTools, display)
      const switcher = btn(t(1363), () => {
        if (body.classList.toggle('show-tree')) return
        cm?.refresh()
      }, 'package-toggle')
      const footer = el('footer', 'package-actions')
      footer.append(switcher, status, save)
      save.hidden = readOnly
      side.append(tools, nodes)
      body.append(side, pane)
      dialog.append(body, footer)
      function leave(event) {
        if (dirty) event.preventDefault()
      }
      window.addEventListener('beforeunload', leave)
      dialog.addEventListener('close', () => {
        window.removeEventListener('beforeunload', leave)
        cm?.toTextArea()
      })
      dialog.oncancel = event => {
        if (writing || (dirty && !confirm(t(1369)))) event.preventDefault()
      }
      function message(value, error = false) {
        status.textContent = value
        status.classList.toggle('plugin-error', error)
        save.disabled = writing || !dirty
      }
      function modified() {
        dirty = true
        message(t(1370))
      }
      function textChanged() {
        changed = true
        modified()
      }
      area.oninput = textChanged
      function flush() {
        if (current && changed) {
          let value = cm ? cm.getValue() : area.value
          if (newline === '\r\n') value = value.replace(/\r?\n/g, '\r\n')
          current.data = encode(value)
          changed = false
        }
      }
      function directory() {
        return selected && !current ? selected : parent(selected || '')
      }
      function ensureDirs() {
        for (const key of [...files.keys()]) {
          for (let dir = parent(key); dir; dir = parent(dir)) {
            if (!files.has(dir)) files.set(dir, { path: dir })
          }
        }
      }
      function draw() {
        ensureDirs()
        const children = new Map()
        for (const item of files.values()) {
          const dir = parent(item.path)
          if (!children.has(dir)) children.set(dir, [])
          children.get(dir).push(item)
        }
        const fragment = document.createDocumentFragment()
        function row(key, label, depth) {
          const button = btn(label, () => {
            if (key && files.get(key).data === undefined) {
              if (expanded.has(key)) expanded.delete(key)
              else expanded.add(key)
            }
            select(key)
          }, 'package-file')
          button.title = key || t(1380)
          button.style.paddingInlineStart = (6 + depth * 14) + 'px'
          button.setAttribute('aria-pressed', String(selected === key))
          fragment.append(button)
        }
        function render(dir, depth) {
          const values = children.get(dir) || []
          values.sort((a, b) => Number(a.data !== undefined) - Number(b.data !== undefined) || leaf(a.path).localeCompare(leaf(b.path)))
          for (const item of values) {
            const folder = item.data === undefined
            row(item.path, (folder ? expanded.has(item.path) ? '▾ ' : '▸ ' : '  ') + leaf(item.path), depth)
            if (folder && expanded.has(item.path)) render(item.path, depth + 1)
          }
        }
        row('', t(1380), 0)
        render('', 1)
        nodes.replaceChildren(fragment)
      }
      function select(key) {
        flush()
        selected = key
        const item = files.get(key)
        current = item?.data !== undefined ? item : null
        switcher.hidden = !current
        title.textContent = key || t(1380)
        fileTools.replaceChildren()
        if (!readOnly && key && key !== manifest) {
          fileTools.append(btn(t(1366), rename), btn(t(29), remove, 'danger'))
        }
        if (!readOnly && current) {
          const flag = el('input')
          flag.type = 'checkbox'
          flag.checked = Boolean(item.executable)
          flag.onchange = () => { item.executable = flag.checked; modified() }
          const mode = el('label', 'plugin-check')
          mode.append(flag, t(1397))
          fileTools.append(btn(t(1374), () => picker(false, picked => upload(picked, key), false), 'danger'), mode)
        }
        if (current) {
          pane.insertBefore(fileTools, display)
          body.classList.remove('show-tree')
        } else {
          side.insertBefore(fileTools, nodes)
          body.classList.add('show-tree')
        }
        let text
        if (current && current.data.length <= Math.ceil(2 * 1024 * 1024 / 3) * 4) {
          try {
            const decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes(current.data))
            if (!decoded.includes('\0')) text = decoded
          } catch { /* Leave binary data intact. */ }
        }
        const editable = text !== undefined
        placeholder.hidden = editable
        placeholder.textContent = t(current ? 1373 : 1372)
        if (editable) {
          newline = text.includes('\r\n') ? '\r\n' : '\n'
          if (cm) {
            cm.swapDoc(new CodeMirror.Doc(text, modes[leaf(key).split('.').pop().toLowerCase()] || null))
          } else area.value = text
        }
        if (cm) {
          cm.getWrapperElement().hidden = !editable
          if (editable) requestAnimationFrame(() => cm.refresh())
        } else area.hidden = !editable
        area.setAttribute('aria-label', key)
        draw()
      }
      function newEntry(folder) {
        const name = prompt(t(folder ? 1383 : 1382))?.trim()
        if (!name) return
        const dir = directory()
        const key = inside(dir, name)
        if (!named(name) || files.has(key)) return message(t(1381), true)
        files.set(key, folder ? { path: key } : { path: key, data: '' })
        expanded.add(dir)
        if (folder) expanded.add(key)
        modified()
        select(key)
        if (!folder) (cm || area).focus()
      }
      function rename() {
        const name = prompt(t(1366), leaf(selected))?.trim()
        if (!name || name === leaf(selected)) return
        const target = inside(parent(selected), name)
        if (!named(name) || files.has(target)) return message(t(1381), true)
        flush()
        for (const [key, file] of [...files]) {
          if (key === selected || key.startsWith(selected + '/')) {
            files.delete(key)
            file.path = target + key.slice(selected.length)
            files.set(file.path, file)
          }
        }
        expanded.add(target)
        modified()
        select(target)
      }
      function remove() {
        if (!confirm(t(1368, { name: selected }))) return
        const dir = parent(selected)
        for (const name of files.keys()) if (name === selected || name.startsWith(selected + '/')) files.delete(name)
        modified()
        select(dir)
      }
      async function upload(picked, replace) {
        try {
          const entries = await readFiles(picked)
          if (writing || !entries.length) return
          flush()
          const dir = directory()
          let last
          for (const entry of entries) {
            const key = replace || inside(dir, entry.path)
            const before = files.get(key)
            if (before && entry.data === undefined && before.data === undefined) continue
            if (before && (entry.data === undefined || before.data === undefined)) return message(t(1381), true)
            if (before && !replace && !confirm(t(1385, { name: key }))) continue
            files.set(key, { ...entry, path: key, executable: before?.executable })
            for (let path = parent(key); path; path = parent(path)) expanded.add(path)
            last = key
            modified()
          }
          if (last) select(last)
        } catch (error) { message(errorText(error), true) }
      }
      async function commit() {
        if (readOnly || writing || !dirty) return
        flush()
        writing = body.inert = true
        message(t(1378))
        try {
          const result = await call('save', { id, version: tree.version, files: [...files.values()] })
          tree.version = result.version
          dirty = false
          message(t(1371))
          void refresh()
        } catch (error) { message(errorText(error), true) }
        finally { writing = body.inert = false; save.disabled = !dirty }
      }
      dialog.addEventListener('keydown', event => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
          event.preventDefault()
          void commit()
        }
      })
      tools.hidden = readOnly
      tools.append(btn(t(1364), () => newEntry(false)), btn(t(1365), () => newEntry(true)),
        btn(t(1367), () => picker(false, upload)), btn(t(1396), () => picker(true, upload)))
      if (!readOnly) dropZone(side, upload, error => message(errorText(error), true))
      message(readOnly ? t(1390) : dirty ? t(1370) : '')
      select(files.has(manifest) ? manifest : '')
      loadEditor().then(() => {
        if (!dialog.open) return
        flush()
        cm = CodeMirror.fromTextArea(area, { lineNumbers: true, lineWrapping: true, readOnly,
          tabSize: 2, indentUnit: 2, inputStyle: 'contenteditable', dragDrop: false })
        cm.on('change', textChanged)
        select(selected)
      }).catch(() => {
        loading = undefined
        message(t(1393), true)
      })
    }

    function create() {
      const id = prompt(t(1358))?.trim()
      if (!id) return
      if (!named(id) || id.startsWith('.') || items.some(item => item.id === id)) return fail({ code: 'UTR-666' })
      const files = skills
        ? [{ path: manifest, data: encode('---\nname: ' + JSON.stringify(id) + '\ndescription: ""\n---\n\n# ' + id + '\n') }]
        : [{ path: manifest, data: encode(JSON.stringify({ name: id, version: '1.0.0', description: '' }, null, 2) + '\n') },
          { path: 'rules/AGENTS.md', data: encode('# ' + id + '\n') }]
      editor(id, { files })
    }

    function packages(entries, suggested = '') {
      const roots = entries.filter(entry => leaf(entry.path) === manifest && entry.data !== undefined)
        .map(entry => parent(entry.path))
      return roots.map(dir => {
        const prefix = dir ? dir + '/' : ''
        const files = entries.filter(item => item.path.startsWith(prefix) && item.path !== dir &&
          !roots.some(other => other !== dir && other.startsWith(prefix) && (item.path === other || item.path.startsWith(other + '/'))))
          .map(item => ({ ...item, path: item.path.slice(prefix.length) }))
        let name
        try {
          const content = new TextDecoder().decode(bytes(files.find(file => file.path === manifest).data))
          name = skills ? content.match(/^name:\s*["']?([^"'\r\n]+)["']?\s*$/m)?.[1]?.trim() : JSON.parse(content).name
        } catch { /* The server validates the manifest before installation. */ }
        return { id: leaf(dir) || suggested || name || '', files }
      })
    }

    function review(candidates) {
      if (!candidates.length) return fail({ code: skills ? 'UTR-664' : 'UTR-620' })
      const dialog = modal(t(1376))
      const list = el('div', 'package-review')
      const status = el('p', 'plugin-error')
      const rows = candidates.map(candidate => {
        const row = el('label', 'package-choice')
        const check = el('input')
        check.type = 'checkbox'
        check.checked = true
        const name = el('input')
        name.value = candidate.id
        name.setAttribute('aria-label', t(1383))
        const size = el('span', 'plugin-dim', t(1363) + ' · ' + candidate.files.filter(file => file.data !== undefined).length)
        row.append(check, name, size)
        const detail = el('details', 'package-contents')
        detail.append(el('summary', '', t(1386)), el('pre', '', candidate.files.map(file => file.path).join('\n')))
        list.append(row, detail)
        return { check, name, row, files: candidate.files }
      })
      let installing = false
      dialog.oncancel = event => { if (installing) event.preventDefault() }
      const install = btn(t(1376), async () => {
        const selected = rows.filter(r => r.check.checked && !r.check.disabled)
        const names = selected.map(r => r.name.value.trim())
        if (!selected.length) return
        if (names.some(name => !named(name) || name.startsWith('.')) || new Set(names).size !== names.length) {
          status.textContent = t(1381)
          return
        }
        installing = install.disabled = list.inert = true
        status.textContent = ''
        let count = 0
        try {
          for (const { name, files, check, row } of selected) {
            const id = name.value.trim()
            let version
            if (items.some(item => item.id === id)) {
              version = (await call('open', { id })).version
              if (!confirm(t(1361, { name: id }))) continue
            }
            await call('save', { id, files, version })
            check.checked = false
            check.disabled = name.disabled = true
            row.classList.add('installed')
            count++
          }
          dialog.close()
        } catch (error) { status.textContent = errorText(error) }
        finally {
          installing = install.disabled = list.inert = false
          if (count) {
            feedback(t(1362, { count }))
            await refresh()
            updateOverwriteWarning()
          }
        }
      }, 'package-save')
      function updateOverwriteWarning() {
        const overwrites = rows.some(({ check, name }) =>
          check.checked && !check.disabled && items.some(item => item.id === name.value.trim()))
        install.classList.toggle('danger', overwrites)
      }
      list.addEventListener('input', updateOverwriteWarning)
      updateOverwriteWarning()
      const content = el('div', 'dialog-scroll')
      content.append(el('p', '', t(1377)), el('p', 'plugin-hint', t(1389)), list)
      dialog.classList.add('dialog-stack')
      dialog.append(content, status, install)
    }

    async function prepare(get) {
      if (busy || readOnly) return
      busy = toolbar.inert = true
      feedback(t(1395))
      try {
        const candidates = await get()
        feedback(candidates.length ? '' : t(1384, { manifest }))
        if (candidates.length) review(candidates)
      } catch (error) { fail(error) }
      finally { busy = toolbar.inert = false }
    }
    function importLocal(selection) {
      return prepare(async () => {
        const entries = await readFiles(selection.filter(item => !item.path.split('/').includes('.git')))
        const archives = entries.filter(item => item.data && !item.path.includes('/') && /\.zip$/i.test(item.path))
        const rest = entries.filter(item => !archives.includes(item))
        const candidates = packages(rest)
        for (const { data } of archives) {
          const archive = await call('unpack', { data })
          candidates.push(...packages(archive.files))
        }
        return candidates
      })
    }
    function importGitHub() {
      const url = prompt(t(1359), 'https://github.com/')?.trim()
      if (!url) return
      return prepare(async () => {
        const archive = await call('github', { url })
        return packages(archive.files, archive.suggested)
      })
    }
    async function open(id) {
      try { editor(id, await call('open', { id })) }
      catch (error) { fail(error) }
    }
    async function remove(id) {
      try {
        const { version } = await call('open', { id })
        if (!confirm(t(1352, { name: id }))) return
        await call('delete', { id, version })
        await refresh()
        feedback('')
      } catch (error) { fail(error) }
    }
    function decorate(entry, card) {
      card.dataset.search = [entry.name, '/' + kind + '/' + entry.id + '/' + manifest, entry.description].join(' ').toLocaleLowerCase()
      const access = entry.projects?.length ? t(1348, { projects: entry.projects.join(', ') }) : t(1349)
      const actions = el('div', 'package-actions')
      const download = el('a', 'action', t(1350))
      download.href = '/api/packages/export?' + new URLSearchParams({ kind, id: entry.id })
      download.download = leaf(entry.id) + '.zip'
      actions.append(btn(t(readOnly ? 1386 : 597), () => open(entry.id)), download)
      if (!readOnly) actions.append(btn(t(1351), () => remove(entry.id), 'danger'))
      card.append(el('span', 'plugin-dim', access), actions)
    }
    function configure(data) {
      readOnly = data.readOnly
      items = data.items
      search.placeholder = t(1345)
      search.setAttribute('aria-label', search.placeholder)
      noMatches.textContent = t(1347)
      readOnlyNote.textContent = readOnly ? t(1375) : ''
      readOnlyNote.hidden = !readOnly
      dropLabel.textContent = document.documentElement.lang === 'ru' ? 'Перетащите сюда' : 'Drop here'
      toolbar.replaceChildren()
      if (!readOnly) toolbar.append(btn(t(skills ? 1337 : 1338), create, 'package-save'),
        btn(t(1339), () => picker(false, importLocal)), btn(t(1340), () => picker(true, importLocal)),
        btn(t(1341), importGitHub))
      toolbar.append(btn(t(1342), manageTrash))
    }
    const syncOverlay = active => {
      if (!active || readOnly) {
        dropOverlay.hidden = true
        return
      }
      const host = root.closest('#settings-dialog-body') || root
      const rect = host.getBoundingClientRect()
      const scale = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--interface-scale')) || 1
      dropOverlay.style.left = (rect.left / scale) + 'px'
      dropOverlay.style.top = (rect.top / scale) + 'px'
      dropOverlay.style.width = (rect.width / scale) + 'px'
      dropOverlay.style.height = (rect.height / scale) + 'px'
      dropLabel.textContent = document.documentElement.lang === 'ru' ? 'Перетащите сюда' : 'Drop here'
      dropOverlay.hidden = false
    }
    dropZone(root, importLocal, fail, syncOverlay)
    return { configure, decorate, filter, list: () => call('list') }
  }
})()
