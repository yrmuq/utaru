'use strict'

window.UtaruPlugins = function ({ api, t, errorText, element: el, control }) {
  const request = (action, data) => api('/plugins', { action, ...data })
  const number = value => value.toLocaleString(document.documentElement.lang || undefined)

  function dialog(title) {
    const dlg = el('dialog', 'bot-dialog plugin-dialog')
    dlg.setAttribute('aria-label', title)
    const head = el('div', 'bot-line bot-heading')
    head.append(el('h2', '', title), control('×', t(27), () => dlg.close()))
    const content = el('div', 'bot-fields')
    dlg.append(head, content)
    dlg.onclose = () => dlg.remove()
    document.body.append(dlg)
    dlg.showModal()
    return content
  }

  function extWarnings(entry) {
    if (!entry?.hasHooks && !entry?.hasMcp) return null
    const box = el('div', 'plugin-ext-warnings')
    if (entry.hasHooks) box.append(el('span', 'plugin-ext-warn', t(entry.portableHooks ? 1336 : 1290)))
    if (entry.hasMcp) {
      const suffix = entry.mcpNames?.length ? ` (${entry.mcpNames.join(', ')})` : ''
      box.append(el('span', 'plugin-ext-warn', t(1291) + suffix))
    }
    return box
  }

  async function preview(entry) {
    const content = dialog(entry.name)
    try {
      const data = await request('preview', { id: entry.id })
      const warnBox = extWarnings(data)
      if (warnBox) content.append(warnBox)
      if (Array.isArray(data.hookCommands) && data.hookCommands.length) {
        content.append(el('strong', '', t(1411)))
        for (const item of data.hookCommands) {
          const title = [item.event, item.matcher].filter(Boolean).join(' · ')
          content.append(el('span', 'plugin-dim', title), el('pre', '', item.command))
        }
      }
      if (Array.isArray(data.mcpServers) && data.mcpServers.length) {
        content.append(el('strong', '', t(1412)))
        for (const srv of data.mcpServers) {
          content.append(el('span', 'plugin-dim', srv.name), el('pre', '', srv.command || srv.url || ''))
        }
      }
      for (const { path, text } of data.files) content.append(el('strong', '', path), el('pre', '', text))
    } catch (e) {
      content.append(el('p', 'plugin-error', errorText(e)))
    }
  }

  function panel(root, project, bot, kind = 'plugins') {
    const skills = kind === 'skills'
    const choices = Object.assign(Object.create(null), bot?.plugins)
    const total = el('strong')
    total.setAttribute('aria-live', 'polite')
    const warning = el('p', 'plugin-warning')
    const error = el('p', 'plugin-error')
    error.setAttribute('role', 'alert')
    const list = el('div', 'plugin-list')
    const intro = bot ? null : el('p', 'plugin-hint')
    root.classList.add('plugin-panel')
    root.replaceChildren(...(intro ? [intro] : []), total, warning, error, list)
    let entries = [], revision, timer, drag, pending
    const manager = !bot && !project && window.UtaruPackages({
      kind, root, api, element: el, control, t, errorText,
      refresh: () => load('list', null, true),
    })

    function mode(entry) {
      return bot ? (choices[entry.id] ?? null) : entry.choice
    }
    function updateTotal() {
      if (skills) { total.hidden = true; return }
      const active = entries.filter(p => !p.error && (bot ? mode(p) ?? p.active : p.active))
      const tokens = active.reduce((sum, p) => sum + p.tokens, 0)
      total.textContent = t(963, { count: active.length, tokens: number(tokens) })
      warning.textContent = t(964)
      warning.hidden = tokens <= 10000
      total.hidden = !entries.length
    }

    function move(from, to) {
      if (from === to || from == null) return
      const order = entries.map(p => p.id)
      order.splice(to, 0, order.splice(from, 1)[0])
      void load('order', { order })
    }

    function row(entry, index) {
      const card = el('article', 'plugin-card')
      const head = el('div', 'plugin-line')
      const name = entry.name || entry.id
      head.append(el('strong', '', name))
      if (entry.version) head.append(el('span', 'plugin-dim', entry.version))
      if (!project && !bot && !skills) {
        const handle = el('span', 'plugin-grip', '⠿')
        handle.title = t(973)
        handle.draggable = true
        handle.ondragstart = event => {
          drag = index
          event.dataTransfer.setData('text/plain', entry.id)
          event.dataTransfer.effectAllowed = 'move'
        }
        handle.ondragend = () => {
          drag = null
          for (const other of list.children) other.classList.remove('plugin-target')
        }
        card.ondragover = event => {
          if (drag == null) return
          event.preventDefault()
          card.classList.add('plugin-target')
        }
        card.ondragleave = event => {
          if (!card.contains(event.relatedTarget)) card.classList.remove('plugin-target')
        }
        card.ondrop = event => {
          event.preventDefault()
          move(drag, index)
          drag = null
          card.classList.remove('plugin-target')
        }
        head.prepend(handle)
        for (const [step, symbol, label] of [[-1, '↑', 974], [1, '↓', 975]]) {
          const btn = control(symbol, t(label, { name }), () => move(index, index + step))
          btn.disabled = !entries[index + step]
          head.append(btn)
        }
      }
      card.append(head)
      if (skills) card.append(el('span', 'plugin-dim', '/skills/' + entry.id + '/SKILL.md'))
      else if (entry.author || name !== entry.id) {
        card.append(el('span', 'plugin-dim', [entry.id, entry.author].filter(Boolean).join(' · ')))
      }
      if (entry.description) card.append(el('p', '', entry.description))
      const warnBox = extWarnings(entry)
      if (warnBox) card.append(warnBox)
      if (entry.error) {
        card.append(el('p', 'plugin-error', entry.error + ' · ' + t(TerminalI18n.errorId(entry.error))))
      }
      if (manager) manager.decorate(entry, card)
      if (skills || entry.error) return card
      card.append(el('span', 'plugin-dim', t(965, {
        count: entry.count, size: number(entry.bytes), tokens: number(entry.tokens),
      })))
      const actions = el('div', 'plugin-actions')
      const show = control(t(966), t(966), () => preview(entry), 'action')
      actions.append(show)
      if (project || bot) {
        const select = el('select')
        select.setAttribute('aria-label', name)
        const inherited = bot ? entry.active : entry.inherited
        select.add(new Option(t(inherited ? 967 : 968), ''))
        select.add(new Option(t(969), 'true'))
        select.add(new Option(t(970), 'false'))
        select.value = String(mode(entry) ?? '')
        select.onchange = () => {
          const value = select.value === '' ? null : select.value === 'true'
          if (bot) {
            if (value === null) delete choices[entry.id]
            else choices[entry.id] = value
            updateTotal()
          } else void load('set', { id: entry.id, value })
        }
        actions.append(select)
      } else {
        const label = el('label', 'plugin-check')
        const input = el('input')
        input.type = 'checkbox'
        input.checked = entry.active
        input.setAttribute('aria-label', name)
        input.onchange = () => load('set', { id: entry.id, value: input.checked })
        label.append(input, t(971))
        actions.append(label)
      }
      card.append(actions)
      return card
    }

    async function load(action = 'list', data, force = false) {
      if (!force && pending && (pending.action !== 'list' || action === 'list')) return
      clearTimeout(timer)
      const current = pending = { action }
      if (action !== 'list') list.inert = true
      try {
        const operations = !manager || action !== 'list' ? await request(action, { project:project || undefined, ...data }) : null
        const catalog = manager ? await manager.list() : null
        const items = catalog?.items || operations
        if (pending !== current) return
        const key = JSON.stringify([document.documentElement.lang, items, catalog?.readOnly])
        error.textContent = ''
        if (key !== revision || action !== 'list') {
          revision = key
          entries = items
          if (manager) manager.configure(catalog)
          if (intro) intro.textContent = t(project ? 976 : skills ? 1389 : 962)
          list.replaceChildren(...entries.map(row))
          if (!entries.length) list.append(el('p', 'plugin-empty', t(skills ? 1346 : 972)))
          if (manager) manager.filter()
          updateTotal()
        }
      } catch (e) {
        if (pending !== current) return
        revision = null
        error.textContent = errorText(e)
        if (action !== 'list') list.replaceChildren(...entries.map(row))
      } finally {
        if (pending !== current) return
        pending = null
        list.inert = false
        timer = setTimeout(() => {
          if (root.isConnected && !root.hidden && root.closest('dialog[open]')) void load()
        }, 5000)
      }
    }
    warning.hidden = true
    return { load, choices }
  }

  function projectSettings(project) {
    const body = dialog(t(961) + ' · ' + project)
    const nav = el('div', 'bot-tabs')
    const tab = control(t(960), t(960), () => view.load(), 'action')
    tab.setAttribute('aria-pressed', 'true')
    nav.append(tab)
    const section = el('section')
    body.append(nav, section)
    const view = panel(section, project)
    void view.load()
  }

  return { panel, projectSettings, preview }
}
