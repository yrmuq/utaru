'use strict'

const byId = id => document.getElementById(id)
const layout = byId('sidebar-scroll')
const workspace = byId('terminal-view')
const sidebar = byId('sidebar')
const dialog = byId('dialog')
const dark = matchMedia('(prefers-color-scheme: dark)')
const narrow = matchMedia('(max-width: 680px)')
const expanded = new Set(JSON.parse(localStorage.getItem('utaru.expanded') || '[]'))
let snapshot = { profiles: [], projects: [], pending: [], unavailable: [], sessions: [] }
let english, catalog, active, terminal, fit, socket, reconnect, drag, snapshotKey, dialogAction
let pollRequested = false
let loading = false
let sidebarWidth = Number(localStorage.getItem('utaru.sidebarWidth')) || 300

function t(id, vars) {
  const language = catalog?.entries[id] ? catalog : english
  return window.TerminalI18n.translate(language, id, vars)
}
window.terminalText = t

function element(tag, className = '', label = '') {
  const node = document.createElement(tag)
  node.className = className
  node.textContent = label
  return node
}

function control(symbol, title, action, className = 'icon-btn') {
  const node = element('button', className, symbol)
  node.type = 'button'
  node.title = title
  node.setAttribute('aria-label', title)
  node.addEventListener('click', action)
  return node
}

function status(text, error = false) {
  byId('status-text').textContent = text
  byId('status').dataset.error = String(error)
  byId('status').hidden = !text
}

function report(error) {
  if (error.code === 'UTR-020') refresh()
  status(error.code ? `${error.code} · ${t(100 + Number(error.code.slice(-3))) || error.message}` : t(13), true)
}

async function api(path, body) {
  const response = await fetch('/api' + path, body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  const value = await response.json()
  if (!response.ok) throw Object.assign(new Error(value.message), { code: value.code })
  return value
}

async function refresh() {
  if (loading) {
    pollRequested = true
    return
  }
  loading = true
  try {
    const next = await api('/state')
    const key = JSON.stringify(next)
    if (key !== snapshotKey) {
      snapshotKey = key
      snapshot = next
      render()
    }
  } catch (error) {
    report(error)
  } finally {
    loading = false
    if (pollRequested) {
      pollRequested = false
      void refresh()
    }
  }
}

function providerLabel(provider) {
  return provider === 'antigravity' ? 'Antigravity' : 'Codex'
}

function profile(id) {
  return snapshot.profiles.find(item => item.id === id)
}

function badge(account) {
  const node = element('span', 'badge', account ? providerLabel(account.provider)[0] : '·')
  if (account) {
    node.dataset.provider = account.provider
    node.title = `${providerLabel(account.provider)} · ${account.label}`
  }
  node.setAttribute('aria-hidden', 'true')
  return node
}

function field(name, label, options = {}) {
  const container = element('label', '', label)
  const input = element(options.values ? 'select' : 'input')
  input.name = name
  input.required = Boolean(options.required)
  if (options.values) {
    for (const [value, text] of options.values) {
      const option = element('option', '', text)
      option.value = value
      input.append(option)
    }
  } else {
    input.type = 'text'
    input.autocomplete = 'off'
    input.maxLength = options.limit || 160
  }
  if (options.value !== undefined) input.value = options.value
  container.append(input)
  return container
}

function ask(title, fields, action, { main = t(14), danger = false } = {}) {
  byId('dialog-title').textContent = title
  byId('dialog-fields').replaceChildren(...fields)
  byId('dialog-save').textContent = main
  byId('dialog-save').classList.toggle('danger', danger)
  dialogAction = action
  dialog.showModal()
  dialog.querySelector('input, select')?.focus()
}

function newAccount() {
  ask(t(10), [
    field('provider', t(15), { values: [['antigravity', 'Antigravity'], ['codex', 'Codex']] }),
    field('label', t(16), { required: true, limit: 64 }),
  ], async form => {
    await api('/profiles', Object.fromEntries(form))
    await refresh()
  })
}

function projectAccounts() {
  return [['', t(17)], ...snapshot.profiles.map(account => [account.id, account.label])]
}

function newProject() {
  ask(t(9), [field('name', t(18), { required: true }), field('profile', t(19), { values: projectAccounts() })],
    async form => {
      await api('/projects', { name: form.get('name'), profile: form.get('profile') || null })
      expanded.add(form.get('name'))
      saveExpanded()
      await refresh()
    })
}

async function bind(name, assignedProfile) {
  await api('/projects/bind', { name, profile: assignedProfile || null })
  await refresh()
}

function projectOptions(project) {
  ask(t(20, { name: project.name }), [
    field('name', t(18), { required: true, value: project.name }),
    field('profile', t(19), { values: projectAccounts(), value: project.profile || '' }),
  ], async form => {
    const name = form.get('name')
    if (name !== project.name) {
      await api('/projects/rename', { name: project.name, newName: name })
      if (expanded.delete(project.name)) expanded.add(name)
      saveExpanded()
    }
    const owner = form.get('profile') || null
    if (owner !== project.profile) await bind(name, owner)
    await refresh()
  })
}

function deleteProject(project) {
  ask(t(21, { name: project.name }), [
    element('p', '', t(22, { count: project.chats.length })),
    field('confirm', t(28, { name: project.name }), { required: true }),
  ], async form => {
    await api('/projects/delete', { name: project.name, confirm: form.get('confirm') })
    expanded.delete(project.name)
    saveExpanded()
    await refresh()
  }, { main: t(29), danger: true })
}

function saveExpanded() {
  localStorage.setItem('utaru.expanded', JSON.stringify([...expanded]))
}

function renderChat(project, chat) {
  const owner = profile(chat.profile)
  const row = element('div', 'chat-row')
  const session = snapshot.sessions.find(item => item.chat === chat.id && item.profile === chat.profile && item.project === project.name)
  if (session?.id === active) row.classList.add('active')
  const title = chat.title || t(30)
  const button = control('', title, () => {
    if (session) selectSession(session.id)
    else void start({ profile: chat.profile, project: project.name, chat: chat.id, mode: 'resume' })
  }, 'chat-row-btn')
  button.append(badge(owner), element('span', 'chat-row-title', title), element('span', 'chat-row-meta', owner?.label))
  if (chat.profile !== project.profile) button.append(element('span', 'chat-row-meta', t(31)))
  row.append(button)
  return row
}

function renderProject(project) {
  const block = element('div', 'project-block')
  const row = element('div', 'project-row')
  row.draggable = true
  row.addEventListener('dragstart', event => {
    drag = project.name
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('application/x-utaru-project', project.name)
  })
  row.addEventListener('dragend', () => {
    drag = null
    layout.querySelectorAll('[data-drag-over]').forEach(node => delete node.dataset.dragOver)
  })
  const isOpen = expanded.has(project.name)
  const toggle = control((isOpen ? '▾ ' : '▸ ') + project.name, project.name, () => {
    if (!expanded.delete(project.name)) expanded.add(project.name)
    saveExpanded()
    render()
  }, 'project-name')
  toggle.setAttribute('aria-expanded', String(isOpen))
  const actions = element('div', 'project-actions')
  if (project.profile) {
    actions.append(
      control('+', t(32), () => void start({ profile: project.profile, project: project.name, mode: 'new' })),
      control('>_', t(33), () => void start({ profile: project.profile, project: project.name, mode: 'shell' })),
    )
  }
  actions.append(
    control('⋯', t(20, { name: project.name }), () => projectOptions(project)),
    control('×', t(21, { name: project.name }), () => deleteProject(project), 'icon-btn danger'),
  )
  row.append(toggle, actions)
  block.append(row)
  if (isOpen) {
    const children = element('div', 'project-children')
    const chats = project.chats.filter(chat => !chat.archived)
    for (const chat of chats) children.append(renderChat(project, chat))
    if (project.chats.length === 0) children.append(element('div', 'project-no-chats', t(34)))
    const archived = project.chats.filter(chat => chat.archived)
    if (archived.length) {
      const archive = element('details', 'project-archive')
      archive.append(element('summary', 'project-no-chats', t(35, { count: archived.length })))
      for (const chat of archived) archive.append(renderChat(project, chat))
      children.append(archive)
    }
    block.append(children)
  }
  return block
}

function renderAccount(account, projects) {
  const group = element('section', 'account')
  const header = element('div', 'account-header')
  header.append(badge(account), element('h2', '', account?.label || t(17)))
  if (account) {
    if (snapshot.unavailable.includes(account.id)) {
      header.append(control('!', t(36), () => status('UTR-018 · ' + t(36), true)))
    }
    header.append(control('⇥', t(37), () => void start({ profile: account.id, mode: 'login' })))
  }
  group.append(header)
  const children = element('div', 'account-children')
  if (!projects.length) children.append(element('p', 'account-empty', t(38)))
  for (const project of projects) children.append(renderProject(project))
  group.append(children)
  group.addEventListener('dragover', event => {
    if (!drag) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    group.dataset.dragOver = 'true'
  })
  group.addEventListener('dragleave', event => {
    if (!group.contains(event.relatedTarget)) delete group.dataset.dragOver
  })
  group.addEventListener('drop', event => {
    event.preventDefault()
    delete group.dataset.dragOver
    const name = drag
    drag = null
    if (name) void bind(name, account?.id).catch(report)
  })
  return group
}

function sessionLabel(session) {
  const owner = profile(session.profile)
  let action = session.mode === 'login' ? t(37) : session.mode === 'shell' ? t(33) : t(39)
  if (session.chat) {
    action = snapshot.projects.find(project => project.name === session.project)?.chats
      .find(chat => chat.id === session.chat && chat.profile === session.profile)?.title || action
  }
  return [session.project, action, owner?.label].filter(Boolean).join(' · ')
}

function render() {
  if (!drag) {
    const scroll = layout.scrollTop
    const priorFocus = layout.contains(document.activeElement) && document.activeElement.getAttribute('aria-label')
    const actions = snapshot.profiles.map(account => renderAccount(account, snapshot.projects.filter(project => project.profile === account.id)))
    actions.push(renderAccount(null, snapshot.projects.filter(project => !project.profile)))
    for (const operation of snapshot.pending) {
      actions.push(control(t(40, { name: operation.oldName }), t(40, { name: operation.oldName }), async () => {
        try {
          await api('/projects/retry', { id: operation.id })
          await refresh()
        } catch (error) {
          report(error)
        }
      }, 'action'))
    }
    layout.replaceChildren(...actions)
    layout.scrollTop = scroll
    if (priorFocus) [...layout.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === priorFocus)?.focus()
  }
  const tabs = snapshot.sessions.map(session => {
    const tab = element('div', 'tab')
    tab.setAttribute('aria-current', String(session.id === active))
    const label = sessionLabel(session) + (session.project && !session.writable ? ` · ${t(31)}` : '')
    tab.append(
      control(label, label, () => selectSession(session.id), 'tab-select'),
      control('×', t(41), async () => {
        try {
          await api('/sessions/stop', { id: session.id })
          await refresh()
        } catch (error) { report(error) }
      }),
    )
    return tab
  })
  byId('tabs').replaceChildren(...tabs)
  if (active && !snapshot.sessions.some(session => session.id === active)) selectSession(snapshot.sessions[0]?.id || null, true)
}

function resizeTerminal() {
  fit?.fit()
  if (terminal && socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ cols: terminal.cols, rows: terminal.rows }))
  }
}

function connect(id) {
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const connection = new WebSocket(`${scheme}//${location.host}/ws/${id}`)
  socket = connection
  connection.binaryType = 'arraybuffer'
  connection.onopen = () => {
    if (socket !== connection) return
    terminal.reset()
    resizeTerminal()
  }
  connection.onmessage = event => {
    if (socket !== connection) return
    if (typeof event.data !== 'string') terminal.write(new Uint8Array(event.data))
    else {
      const exit = JSON.parse(event.data).exit
      if (exit) status('UTR-033 · ' + t(133), true)
      void refresh()
    }
  }
  connection.onclose = () => {
    if (active !== id || socket !== connection) return
    void refresh()
    reconnect = setTimeout(() => {
      if (active === id && socket === connection) connect(id)
    }, 1400)
  }
}

function selectSession(id, skipRender = false) {
  if (id === active) return
  active = id
  clearTimeout(reconnect)
  socket?.close()
  socket = null
  terminal?.dispose()
  terminal = null
  fit = null
  workspace.replaceChildren()
  workspace.hidden = !id
  byId('empty').hidden = Boolean(id)
  if (id) {
    terminal = new window.Terminal({ fontFamily: '"JetBrains Mono", monospace', fontSize: 13, scrollback: 10000 })
    fit = new window.FitAddon.FitAddon()
    terminal.loadAddon(fit)
    terminal.open(workspace)
    applyTheme()
    const encoder = new TextEncoder()
    terminal.onData(input => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(encoder.encode(input))
    })
    connect(id)
    resizeTerminal()
    terminal.focus()
  }
  if (!skipRender) render()
}

async function start(payload) {
  status(t(42))
  try {
    const result = await api('/sessions/start', payload)
    snapshot.sessions = snapshot.sessions.filter(session => session.id !== result.id).concat(result)
    if (narrow.matches) setSidebar(false)
    selectSession(result.id)
    status('')
    await refresh()
  } catch (error) {
    report(error)
  }
}

function applyTheme() {
  const current = byId('theme').value
  const isDark = current === 'dark' || (current === 'auto' && dark.matches)
  document.documentElement.dataset.theme = isDark ? 'dark' : 'light'
  if (terminal) terminal.options.theme = isDark
    ? { background: '#111319', foreground: '#e4e6ed', cursor: '#a4baff', selectionBackground: '#374365' }
    : { background: '#fafbff', foreground: '#20283a', cursor: '#2e509c', selectionBackground: '#cad8f7' }
}

async function applyLanguage() {
  const selected = byId('language').value
  const russian = selected === 'ru' || (selected === 'auto' && navigator.language.toLowerCase().startsWith('ru'))
  english ??= window.TerminalI18n.parseCatalog(await fetch('/languages/English.ini').then(response => response.text()))
  catalog = russian
    ? window.TerminalI18n.parseCatalog(await fetch('/languages/Russian.ini').then(response => response.text())) : english
  document.documentElement.lang = catalog.code
  document.querySelectorAll('[data-text]').forEach(node => { node.textContent = t(node.dataset.text) })
  document.querySelectorAll('[data-title]').forEach(node => {
    node.title = t(node.dataset.title)
    node.setAttribute('aria-label', node.title)
  })
  document.querySelectorAll('[data-label]').forEach(node => node.setAttribute('aria-label', t(node.dataset.label)))
  window.TerminalAuth?.refresh()
  render()
}

function setSidebar(open) {
  sidebar.classList.toggle('collapsed', !open)
  byId('sidebar-resizer').classList.toggle('hidden', !open)
  byId('sidebar-toggle-btn').setAttribute('aria-pressed', String(open))
  resizeTerminal()
}

byId('sidebar-toggle-btn').onclick = () => setSidebar(sidebar.classList.contains('collapsed'))
byId('new-account').onclick = newAccount
byId('new-project').onclick = newProject
byId('dismiss-status').onclick = () => status('')
byId('dialog-cancel').onclick = () => dialog.close()
byId('dialog-form').onsubmit = async event => {
  event.preventDefault()
  const submit = byId('dialog-save')
  submit.disabled = true
  try {
    await dialogAction(new FormData(event.currentTarget))
    dialog.close()
  } catch (error) {
    report(error)
  } finally {
    submit.disabled = false
  }
}
byId('sidebar-resizer').onpointerdown = event => {
  const handle = event.currentTarget
  handle.setPointerCapture(event.pointerId)
  handle.classList.add('dragging')
  handle.onpointermove = move => {
    sidebarWidth = Math.max(200, Math.min(560, move.clientX))
    sidebar.style.width = sidebarWidth + 'px'
    resizeTerminal()
  }
  handle.onlostpointercapture = () => {
    handle.onpointermove = null
    handle.classList.remove('dragging')
    localStorage.setItem('utaru.sidebarWidth', String(sidebarWidth))
  }
}
sidebar.style.width = sidebarWidth + 'px'
byId('theme').value = localStorage.getItem('utaru.theme') || 'auto'
byId('language').value = localStorage.getItem('utaru.language') || 'auto'
byId('theme').onchange = event => {
  localStorage.setItem('utaru.theme', event.target.value)
  applyTheme()
}
byId('language').onchange = event => {
  localStorage.setItem('utaru.language', event.target.value)
  void applyLanguage().catch(report)
}
dark.addEventListener('change', applyTheme)
new ResizeObserver(resizeTerminal).observe(byId('workspace'))
setSidebar(!narrow.matches)
applyTheme()
void applyLanguage().then(refresh).catch(report)
setInterval(refresh, 4500)
