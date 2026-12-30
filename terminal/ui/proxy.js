'use strict'

window.UtaruProxy = function ({ api, t, errorText, element: el, control, root }) {
  const box = (cls, ...nodes) => {
    const node = el('div', cls)
    node.append(...nodes)
    return node
  }
  const action = (label, fn, tone = '') => {
    const cls = tone === true ? 'action primary' : tone ? 'action ' + tone : 'action'
    return control(t(label), t(label), fn, cls)
  }
  const section = (label, headerAction = null, ...nodes) => {
    const wrap = el('div', 'proxy-section')
    const head = el('div', 'proxy-section-head')
    head.append(el('span', 'proxy-section-title', label))
    if (headerAction) head.append(headerAction)
    wrap.append(head, ...nodes)
    return wrap
  }
  const status = el('div', 'proxy-status-slot')
  status.setAttribute('role', 'status')
  const alert = el('p', 'plugin-error')
  alert.setAttribute('role', 'alert')
  const body = el('div', 'proxy-body')
  const editor = el('div', 'proxy-editor')
  const editorError = el('p', 'plugin-error')
  const editorWrap = box('proxy-box', editor)
  editorWrap.hidden = true
  const heading = el('div', 'proxy-head')
  root.replaceChildren(heading, alert, editorWrap, status, body)
  let state, timer, saving, signature, editorRevision = 0, refreshRevision = 0
  const names = { off: 1006, connecting: 1007, online: 1008, failed: 1009 }
  const problems = { timeout: 1425, dns: 1426, tls: 1427, response: 1428, network: 1429 }
  const problemText = kind => Object.hasOwn(problems, kind) ? t(problems[kind]) : ''
  const events = { connected: 1008, disconnected: 1006, lost: 1080, restored: 1081, switched: 1082,
    subscription: 1083, update: 1084, failed: 1009, install: 1063, rollback: 1064, refreshed: 1065 }
  const when = seconds => new Date(seconds * 1000).toLocaleString(document.documentElement.lang)
  const dot = value => el('span', 'proxy-dot proxy-' + value)
  const row = (...nodes) => box('proxy-row', ...nodes)
  const title = text => el('strong', '', text)
  const caption = text => el('span', 'proxy-caption', text)
  const request = (action, data) => api('/proxy', { action, ...data })

  function field(parent, label, value = '', options, type = 'text') {
    const node = el(options ? 'select' : type === 'area' ? 'textarea' : 'input')
    if (options) {
      for (const [k, text] of options) node.add(new Option(typeof text === 'number' ? t(text) : text, k))
    } else if (type !== 'area') node.type = type
    const wrap = el('label', 'proxy-field')
    if (type === 'checkbox') node.checked = value
    else node.value = value
    node.autocomplete = type === 'password' ? 'new-password' : 'off'
    node.spellcheck = false
    const name = typeof label === 'number' ? t(label) : label
    node.setAttribute('aria-label', name)
    wrap.append(el('span', '', name), node)
    parent.append(wrap)
    return node
  }

  function showEditor(name, save, connect, readonly = false) {
    editorRevision++
    const head = row(title(name), control('×', t(27), closeEditor, 'icon-btn'))
    head.classList.add('proxy-editor-head')
    editor.replaceChildren(head)
    editorError.textContent = ''
    editorWrap.hidden = false
    const form = el('div', 'proxy-form')
    const footer = box('proxy-editor-footer', editorError, action(814, closeEditor))
    if (!readonly) {
      footer.append(action(815, () => save(false), !connect))
      if (connect) footer.append(action(1004, () => save(true), true))
    }
    editor.append(form, footer)
    editorWrap.scrollIntoView({ block: 'nearest' })
    return form
  }
  function closeEditor() {
    editorRevision++
    editorWrap.hidden = true
    editor.replaceChildren()
    editorError.textContent = ''
  }

  async function openProfileEditor(id) {
    const revision = ++editorRevision
    alert.textContent = ''
    try {
      const existing = await request('inspect', { id })
      if (revision === editorRevision) profileEditor(id, existing)
    } catch (e) {
      if (revision === editorRevision) alert.textContent = errorText(e)
    }
  }

  function profileEditor(id, existing = null) {
    let inputs = {}
    let seed = existing ? { ...(existing.fields || {}), json: existing.json || '' } : null
    const readonly = Boolean(existing?.readonly)
    const isActive = Boolean(id && (id === state?.active || id === state?.desired))
    const form = showEditor(t(id ? 597 : 1002), async connect => {
      const profile = { name: name.value.trim() }
      for (const [key, node] of Object.entries(inputs)) profile[key] = node.value
      if (type.value !== 'xray') profile.protocol = type.value
      const previous = new Set(state.profiles.map(p => p.id))
      const result = await perform('save', { id, profile }, true)
      if (connect && result) {
        const added = result.profiles.filter(p => !previous.has(p.id))
        const target = id || result.savedId || (added.length === 1 && added[0].id)
        if (target && result.profiles.some(p => p.id === target)) await perform('connect', { id: target })
        else alert.textContent = t(1631)
      }
    }, !readonly && !isActive, readonly)
    const type = field(form, 1011, existing ? existing.type : initialType, [['socks', 'SOCKS5'], ['http', 'HTTP'], ['xray', 'Xray']])
    const name = field(form, 823, existing?.name || '')
    const mode = field(form, 1012, existing ? existing.mode : 'link', [['link', 1013], ['manual', 1014], ['json', 1015]])
    const fields = el('div', 'proxy-form')
    form.append(fields)
    function add(key, label, defaultValue = '', options, kind) {
      const seeded = seed && Object.hasOwn(seed, key) ? seed[key] : defaultValue
      const node = field(fields, label, seeded, options, kind)
      inputs[key] = node
      if (kind === 'password') {
        if (existing?.hasSecret && (key === 'uuid' || key === 'password')) node.placeholder = t(601)
        const eye = control('◉', t(1016), () => {
          node.type = node.type === 'password' ? 'text' : 'password'
          eye.setAttribute('aria-pressed', String(node.type === 'text'))
        })
        const holder = node.parentElement
        holder.append(box('proxy-secret', node, eye))
      }
      return node
    }
    function applyReadonly() {
      if (!readonly) return
      for (const controlNode of form.querySelectorAll('input, select, textarea')) controlNode.disabled = true
    }
    function render() {
      const xray = type.value === 'xray'
      mode.parentElement.hidden = !xray
      inputs = {}
      fields.replaceChildren()
      if (xray && mode.value === 'link') {
        add('link', 1017, '', null, 'password').placeholder = 'vless://…'
        seed = null
        applyReadonly()
        return
      }
      if (xray && mode.value === 'json') {
        add('json', 1018, '', null, 'area').placeholder = '{"protocol":"vless","settings":{…}}'
        fields.append(caption(t(1067)))
        seed = null
        applyReadonly()
        return
      }
      const protocol = xray && add('protocol', 1019, 'vless',
        [['vless', 'VLESS'], ['vmess', 'VMess'], ['trojan', 'Trojan'], ['shadowsocks', 'Shadowsocks']])
      add('address', 1020)
      add('port', 1021, xray ? 443 : type.value === 'http' ? 8080 : 1080, null, 'number')
      if (!xray) {
        add('username', 1022)
        add('password', 1023, '', null, 'password')
        if (type.value === 'http') add('security', 1024, 'none', [['none', 'HTTP'], ['tls', 'HTTPS']])
        seed = null
        applyReadonly()
        return
      }
      const fixed = { ...inputs }
      function setup() {
        const previous = inputs
        const keep = (k, ...args) => {
          const n = add(k, ...args)
          if (!seed && previous[k] && (!n.options || [...n.options].some(o => o.value === previous[k].value))) {
            n.value = previous[k].value
          }
          return n
        }
        inputs = { ...fixed }
        while (fields.childElementCount > 3) fields.lastChild.remove()
        const p = protocol.value
        if (['vless', 'vmess'].includes(p)) keep('uuid', 'UUID', '', null, 'password')
        else keep('password', 1023, '', null, 'password')
        if (p === 'vless') {
          keep('flow', 'Flow', '', [['', 1025], ['xtls-rprx-vision', 'Vision'], ['xtls-rprx-vision-udp443', 'Vision UDP 443']])
          keep('encryption', 1026, 'none')
        } else if (p !== 'trojan') keep('cipher', 1026, p === 'vmess' ? 'auto' : 'aes-256-gcm')
        const network = keep('network', 1027, 'raw', [['raw', 'TCP / RAW'], ['xhttp', 'XHTTP'], ['ws', 'WebSocket'],
          ['grpc', 'gRPC'], ['httpupgrade', 'HTTPUpgrade'], ['kcp', 'mKCP']])
        const security = keep('security', 1024, p === 'shadowsocks' ? 'none' : 'tls',
          [['none', 1025], ['tls', 'TLS'], ['reality', 'REALITY']])
        if (security.value !== 'none') {
          keep('sni', 'SNI')
          keep('fp', 'Fingerprint', 'chrome')
          if (security.value === 'reality') {
            keep('pbk', 1028)
            keep('sid', 'Short ID')
            keep('spx', 'SpiderX')
            keep('pqv', 'ML-DSA-65')
          } else keep('alpn', 'ALPN')
        }
        if (['xhttp', 'ws', 'httpupgrade'].includes(network.value)) {
          keep('host', 'Host')
          keep('path', 'Path', '/')
          if (network.value === 'xhttp') {
            keep('mode', 1029, 'auto', ['auto', 'packet-up', 'stream-up', 'stream-one'].map(k => [k, k]))
            keep('extra', 'Extra JSON', '')
          }
        }
        if (network.value === 'grpc') {
          keep('serviceName', 'Service name')
          keep('authority', 'Authority')
          keep('mode', 1029, 'gun', [['gun','Gun'], ['multi','Multi']])
        }
        if (network.value === 'kcp') keep('seed', 'Seed')
        seed = null
        protocol.onchange = network.onchange = security.onchange = setup
        applyReadonly()
      }
      setup()
    }
    type.onchange = mode.onchange = render
    render()
  }

  function subscriptionEditor() {
    const form = showEditor(t(1030), () => perform('subscribe', {
      name: name.value, url: url.value.trim(), hours: hours.valueAsNumber,
    }, true))
    const name = field(form, 823)
    const url = field(form, 1031, '', null, 'password')
    const hours = field(form, 1032, 24, null, 'number')
    form.append(caption(t(1073)))
  }

  function policyEditor() {
    const s = state.settings
    const form = showEditor(t(1033), () => {
      const settings = { interval: interval.valueAsNumber, strategy: strategy.value,
        exclude: exclude.value.split(/[\s,]+/).filter(Boolean) }
      for (const [key, node] of checks) settings[key] = node.checked
      return perform('settings', { settings }, true)
    })
    const checks = ['automatic','fallback','restore','block','local','dns'].map((key, index) =>
      [key, field(form, 1034 + index, s[key], null, 'checkbox')])
    const strategy = field(form, 1040, s.strategy, [['order', 1041], ['latency', 1042]])
    const interval = field(form, 1043, s.interval, null, 'number')
    const exclude = field(form, 1044, s.exclude.join('\n'), null, 'area')
    exclude.placeholder = 'example.com\n192.168.10.0/24'
    form.append(caption(t(1072)))
  }

  function move(from, to) {
    if (from == null || from === to) return
    const order = state.profiles.map(p => p.id)
    order.splice(to, 0, order.splice(from, 1)[0])
    void perform('order', { order })
  }

  function info(p) {
    if (!p?.checked) return ''
    return [p.failed ? problemText(p.problemKind) || t(1009) : [p.ip, p.country, t(1045, { ms: p.latency })].filter(Boolean).join(' · '),
      when(p.checked)].join(' · ')
  }

  function profileCard(p, index) {
    const active = p.id === state.active
    const target = p.id === state.desired
    const card = box('proxy-card')
    const checkBtn = control('↻', t(1047), () => perform('test', { id: p.id }), 'icon-btn')
    const editBtn = control('✎', t(597), () => void openProfileEditor(p.id), 'icon-btn')
    const deleteBtn = control('×', t(1069), () => remove('remove', p), 'icon-btn danger')
    if (active || target || p.sub) {
      deleteBtn.disabled = true
      if (active || target) deleteBtn.title = t(1638)
    }
    const nameEl = title(p.name)
    if (active || target) nameEl.classList.add('proxy-card-active-name')
    const head = row(
      dot(active ? state.phase : p.failed ? 'failed' : p.checked ? 'online' : 'off'),
      nameEl,
      box('proxy-card-actions', checkBtn, editBtn, deleteBtn),
    )
    head.classList.add('proxy-card-head')
    card.append(head)
    if (target) card.append(el('span', 'proxy-primary-tag', t(1046)))
    if (p.checked) card.append(caption(info(p)))
    const footer = box('proxy-card-footer')
    if (!active && (!target || state.phase === 'failed')) footer.append(action(1004, () => perform('connect', { id: p.id }), true))
    footer.append(el('span', 'proxy-proto-pill', p.protocol === 'socks' ? 'SOCKS5' : p.protocol.toUpperCase()))
    const reorder = box('proxy-card-meta')
    for (const [delta, sym, label] of [[-1, '↑', 974], [1, '↓', 975]]) {
      const button = control(sym, t(label, { name: p.name }), () => move(index, index + delta), 'icon-btn')
      button.disabled = !state.profiles[index + delta]
      reorder.append(button)
    }
    footer.append(reorder)
    card.append(footer)
    return card
  }

  function remove(operation, item) {
    if (window.confirm(t(1048, { name: item.name }))) void perform(operation, { id: item.id })
  }

  function render(next, force = false) {
    document.querySelector('.contour-proxy')?.setAttribute('data-phase', next.phase || 'off')
    state = next
    const key = JSON.stringify([next, document.documentElement.lang, saving])
    if (key === signature && !force) return
    signature = key
    status.replaceChildren()
    body.replaceChildren()
    heading.replaceChildren()
    if (next.unavailable) {
      heading.append(section('Xray', null, el('p', 'proxy-caption', t(1001))))
      return
    }
    const { profiles, subscriptions, version, previous, latest, phase, settings } = next
    const busy = saving || next.busy
    const active = profiles.find(p => p.id === next.active)
    const primary = profiles.find(p => p.id === next.desired)
    const current = active || primary
    const phaseNow = busy && (phase === 'connecting' || saving === 'connect') ? 'connecting' : phase
    const isConnected = Boolean(next.desired || phase === 'online' || phase === 'connecting')

    // 1. Xray-core & Status card (matching mobile layout)
    const statusInfo = box('proxy-status-info', title(t(names[phaseNow])))
    if (current) {
      statusInfo.append(el('span', 'proxy-current-name', current.name))
      const stats = next.problem && current.failed ? when(current.checked) : info(current)
      if (stats) statusInfo.append(caption(stats))
    }
    const statusControls = box('proxy-status-controls')
    if (isConnected) {
      statusControls.append(action(1005, () => perform('disconnect'), 'danger'))
    } else if (profiles.length) {
      statusControls.append(action(1004, () => perform('connect', { id: profiles[0].id }), true))
    }
    statusControls.append(control('↻', t(1061), () => void refresh(), 'icon-btn'))
    const main = box('proxy-status-top', dot(phaseNow), statusInfo, statusControls)

    const coreNodes = [main]
    if (next.problem) {
      const detail = problemText(next.problemKind)
      coreNodes.push(el('p', 'plugin-error', next.problem + ' · ' + (detail || t(TerminalI18n.errorId(next.problem)))))
    }
    if (phase === 'failed') coreNodes.push(el('p', 'proxy-warn', t(settings.block ? 1049 : 1050)))
    if (busy) coreNodes.push(caption(t(saving === 'install' ? 1051 : 1052)))
    coreNodes.push(el('div', 'proxy-divider'))

    const versionRow = box('proxy-version-row', el('span', 'proxy-version-cur', version || t(1053)))
    if (latest && latest !== version) {
      versionRow.append(el('span', 'proxy-version-new', '→ ' + latest))
    }
    coreNodes.push(versionRow)

    if (!version) {
      coreNodes.push(caption(t(1055)))
      if (!busy) {
        const select = field(box('proxy-init-type'), 1011, initialType, [['socks','SOCKS5'], ['http','HTTP'], ['xray','Xray']])
        select.onchange = () => { initialType = select.value }
        coreNodes.push(select.parentElement)
      }
      coreNodes.push(box('proxy-actions-row', action(1054, () => perform('install'), true)))
    } else {
      const actionsRow = box('proxy-actions-row', action(1056, () => perform('checkVersion')))
      if (latest && latest !== version) actionsRow.append(action(1057, () => perform('install'), true))
      if (previous) actionsRow.append(control(t(1058) + ' (' + previous + ')', t(1058), () => perform('rollback'), 'action'))
      actionsRow.append(action(1033, policyEditor))
      coreNodes.push(actionsRow)
    }
    status.append(section('Xray-core', null, ...coreNodes))

    if (version) {
      // 2. Profiles card
      const addProfBtn = control('+ ' + t(1002), t(1002), () => profileEditor(), 'action primary')
      const emptyProfText = document.documentElement.lang === 'ru' ? 'Профили не добавлены' : 'No profiles yet'
      const profContent = profiles.length ? profiles.map(profileCard) : [caption(emptyProfText)]
      body.append(section(t(1059), addProfBtn, ...profContent))

      // 3. Subscriptions card
      const addSubBtn = control('+ ' + t(1030), t(1030), subscriptionEditor, 'action')
      const subCards = subscriptions.map(sub => {
        const meta = box('proxy-sub-info', title(sub.name), caption(t(1062, { time: when(sub.next) })))
        if (sub.failed) meta.append(el('span', 'plugin-error', t(1637)))
        const subActions = box(
          'proxy-card-actions',
          control('↻', t(1061), () => perform('refresh', { id: sub.id }), 'icon-btn'),
          control('×', t(1069), () => remove('unsubscribe', sub), 'icon-btn danger'),
        )
        return box('proxy-card', box('proxy-sub-row', meta, subActions))
      })
      body.append(section(t(1060), addSubBtn, ...subCards))
    }

    // 4. Logs card
    if (next.logs.length) {
      const log = el('details', 'proxy-logs')
      log.open = logOpen
      log.ontoggle = () => { if (log.isConnected) logOpen = log.open }
      log.append(el('summary', '', `${t(1068)} (${next.logs.length})`))
      const list = el('div', 'proxy-log-list')
      for (const item of next.logs) {
        list.append(el('p', 'proxy-log-line', [when(item.at), t(events[item.kind] || 1009), item.name,
          item.code].filter(Boolean).join(' · ')))
      }
      log.append(list)
      body.append(section(t(1068), null, log))
    }
    body.inert = !!busy
    editor.inert = !!saving
  }

  let logOpen = false, initialType = 'socks', generation = 0
  async function perform(action, fields, fromEditor = false) {
    if (!state || saving && action !== 'disconnect') return
    saving = action
    alert.textContent = editorError.textContent = ''
    render(state, true)
    const revision = ++generation
    const scope = editorRevision
    try {
      const result = await request(action, fields)
      if (revision !== generation) return
      if (result.profiles) state = result
      if (fromEditor) {
        if (scope !== editorRevision) return
        closeEditor()
      }
      if (action === 'install' && !state.profiles.length) profileEditor()
      return result
    } catch (e) {
      if (revision === generation) (fromEditor && scope === editorRevision ? editorError : alert).textContent = errorText(e)
    } finally {
      if (revision === generation) {
        saving = null
        if (state) render(state, true)
        void refresh()
      }
    }
  }

  async function refresh() {
    clearTimeout(timer)
    if (root.hidden || !root.closest('dialog[open]')) return
    const attempt = ++refreshRevision
    const revision = generation
    try {
      const result = await request('status')
      if (revision === generation && attempt === refreshRevision) {
        if (!state) alert.textContent = ''
        render(result)
      }
    } catch (e) {
      if (revision !== generation || attempt !== refreshRevision) return
      state = signature = null
      heading.replaceChildren()
      body.replaceChildren()
      status.replaceChildren(row(dot('failed'), title(t(1009))))
      alert.textContent = errorText(e)
      editor.inert = true
    } finally {
      if (attempt === refreshRevision) {
        clearTimeout(timer)
        timer = setTimeout(refresh, 3000)
      }
    }
  }

  return { open: refresh, clear: closeEditor }
}
