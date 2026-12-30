'use strict'
;(() => {
  const el = (id) => document.getElementById(id),
    root = document.documentElement,
    icon = UtaruLayout.icon
  const dialog = el('settings-dialog'),
    body = el('settings-dialog-body'),
    main = el('settings-panel-main'),
    mainTab = el('settings-tab-main')
  const appearance = document.createElement('section'),
    appearanceTab = mainTab.cloneNode(true)
  appearance.id = 'settings-panel-appearance'
  appearance.className = 'settings-panel'
  appearance.hidden = true
  appearance.setAttribute('role', 'tabpanel')
  appearanceTab.id = 'settings-tab-appearance'
  appearanceTab.dataset.tab = 'appearance'
  appearanceTab.setAttribute('aria-selected', 'false')
  appearanceTab.setAttribute('aria-controls', appearance.id)
  appearance.setAttribute('aria-labelledby', appearanceTab.id)
  main.after(appearance)
  mainTab.after(appearanceTab)
  for (const [key, name] of Object.entries({
    main: 'sliders',
    appearance: 'palette',
    proxy: 'globe',
    skills: 'layers',
    plugins: 'box',
    vault: 'database',
    security: 'shield',
    notifications: 'bell',
    data: 'archive',
    updates: 'refresh',
    about: 'info',
    dev: 'code',
  })) {
    const tab = el('settings-tab-' + key)
    tab.querySelector('svg').outerHTML = icon(name, 17)
  }
  mainTab.querySelector('span').dataset.text = '816'
  appearanceTab.querySelector('span').dataset.text = '1702'
  el('settings-dialog-close').innerHTML = icon('x', 20)

  const title = document.createElement('h3')
  title.className = 'pref-title'
  body.prepend(title)
  const menu = document.createElement('div')
  menu.popover = 'auto'
  menu.className = 'pref-choices'
  dialog.append(menu)
  const theme = el('theme').closest('.settings-fieldset')
  const visuals = document.createElement('div')
  visuals.className = 'settings-fieldset'
  for (const key of ['font', 'font-size', 'chat-density-preference', 'bot-layout'])
    visuals.append(el(key).closest('.settings-row'))
  appearance.append(theme, visuals)
  const actions = []
  for (const key of ['prefVoice', 'prefWrap', 'prefMotion', 'prefCompact', 'prefProvider', 'prefProxy']) {
    const value = localStorage.getItem('utaru.' + key)
    if (value === 'on' || value === 'off') root.dataset[key] = value
  }
  function preference(key, on) {
    root.dataset[key] = on ? 'on' : 'off'
    localStorage.setItem('utaru.' + key, root.dataset[key])
  }
  function sync() {
    for (const f of actions) f()
  }
  function page(parent) {
    const node = document.createElement('div')
    node.className = 'pref-page'
    parent.prepend(node)
    return node
  }
  const general = page(main),
    style = page(appearance)
  function group(node, labelId) {
    const h = document.createElement('h4'),
      box = document.createElement('div')
    h.className = 'pref-section'
    box.className = 'pref-group'
    node.append(h, box)
    actions.push(() => {
      h.textContent = t(labelId)
    })
    return box
  }
  function row(group, name, labelId, run) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'pref-entry'
    if (name) b.innerHTML = '<span class="pref-symbol">' + icon(name, 18) + '</span>'
    const label = document.createElement('b')
    b.append(label)
    actions.push(() => (label.textContent = t(labelId)))
    b.onclick = async () => {
      await run(b)
      sync()
    }
    group.append(b)
    return b
  }
  function toggle(group, name, labelId, read, set) {
    const button = row(group, name, labelId, () => set(!read()))
    button.insertAdjacentHTML('beforeend', '<span class="pref-switch"></span>')
    button.setAttribute('role', 'switch')
    actions.push(() => button.setAttribute('aria-checked', String(read())))
  }
  function show(anchor) {
    if (!menu.matches(':popover-open')) menu.showPopover()
    positionPopover(menu, anchor)
  }
  function pick(group, name, labelId, get, values, set) {
    const button = row(group, name, labelId, (b) => {
      menu.replaceChildren()
      for (const [key, label] of values()) {
        const item = document.createElement('button')
        item.type = 'button'
        item.className = 'pref-choice'
        item.textContent = label
        item.setAttribute('aria-pressed', String(key === get()))
        item.onclick = async () => {
          menu.hidePopover()
          await set(key)
          sync()
        }
        menu.append(item)
      }
      show(b.lastElementChild)
    })
    button.setAttribute('aria-haspopup', 'true')
    button.insertAdjacentHTML(
      'beforeend',
      '<span class="pref-option"><span></span>' + icon('down', 15) + '</span>',
    )
    actions.push(
      () =>
        (button.querySelector('.pref-option span').textContent =
          values().find(([v]) => v === get())?.[1] ?? get()),
    )
  }
  function link(group, name, labelId, run) {
    const button = row(group, name, labelId, run)
    button.insertAdjacentHTML('beforeend', icon('right', 16))
  }
  const chats = group(general, 1178)
  const moveRow = (group, id) => {
    const node = el(id).closest('.settings-row')
    group.append(node)
    return node
  }
  toggle(
    chats,
    'users',
    1705,
    () => showAllChats,
    () => el('chat-filter').click(),
  )
  toggle(
    chats,
    'refresh',
    1706,
    () => localStorage.getItem('utaru.promptRecovery') !== 'off',
    (value) => {
      localStorage.setItem('utaru.promptRecovery', value ? 'on' : 'off')
    },
  )
  moveRow(chats, 'subagent-days')
  const system = group(general, 1712)
  for (const id of ['language', 'interface-scale', 'terminal-width']) moveRow(system, id)
  const storage = group(general, 1713)
  moveRow(storage, 'build-days')
  moveRow(storage, 'cache-days')
  const lifecycle = document.createElement('p')
  lifecycle.className = 'storage-hint'
  lifecycle.dataset.text = '1802'
  lifecycle.textContent = t(1802)
  storage.append(lifecycle)
  const voice = group(general, 1714)
  toggle(
    voice,
    'mic',
    1255,
    () => root.dataset.prefVoice !== 'off',
    (value) => {
      preference('prefVoice', value)
      webChat.syncVoice()
    },
  )
  pick(
    voice,
    'globe',
    1707,
    () => voiceConfig.language ?? '',
    () => [
      ['ru', t(393)],
      ['en', t(392)],
      ['', t(1221)],
    ],
    (language) => saveVoiceConfig({ language }),
  )
  voice.append(el('voice-settings-section'))
  const accounts = group(general, 1219)
  link(accounts, 'chart', 1708, (b) => {
    menu.replaceChildren()
    for (const item of el('usage-strip').querySelectorAll('.usage-card')) {
      const copy = item.cloneNode(true)
      copy.removeAttribute('aria-keyshortcuts')
      copy.onclick = (e) => {
        menu.hidePopover()
        dialog.close()
        const more = e.target.closest('.usage-issue')
        ;(more ? item.querySelector('.usage-issue') : item.querySelector('.usage-reload') || item).click()
      }
      menu.append(copy)
    }
    show(b.lastElementChild)
  })
  link(accounts, 'archive', 50, () => openRecoveryDialog())
  const themeOptions = group(style, 3)
  toggle(
    themeOptions,
    'moon',
    1405,
    () => root.dataset.theme === 'dark',
    (on) => selectUtaruTheme(on ? rememberedUtaruDarkTheme : rememberedUtaruLightTheme),
  )
  for (const id of ['theme', 'theme-light', 'theme-dark']) moveRow(themeOptions, id)
  const fonts = group(style, 420)
  moveRow(fonts, 'font-size')
  moveRow(fonts, 'font')
  toggle(
    themeOptions,
    'layers',
    1709,
    () => root.dataset.prefCompact === 'on',
    (value) => preference('prefCompact', value),
  )
  toggle(
    themeOptions,
    'activity',
    1710,
    () => root.dataset.prefMotion === 'off',
    (value) => preference('prefMotion', !value),
  )
  toggle(
    themeOptions,
    'layers',
    1741,
    () => root.dataset.prefProvider === 'on',
    (value) => preference('prefProvider', value),
  )
  toggle(
    themeOptions,
    'globe',
    1773,
    () => root.dataset.prefProxy === 'on',
    (value) => preference('prefProxy', value),
  )
  const chatOptions = group(style, 1178)
  toggle(
    chatOptions,
    'file',
    1711,
    () => root.dataset.prefWrap !== 'off',
    (value) => preference('prefWrap', value),
  )
  for (const id of ['chat-density-preference', 'bot-layout']) moveRow(chatOptions, id)
  theme.remove()
  visuals.remove()
  const sample = document.createElement('div')
  sample.className = 'pref-sample'
  style.append(sample)
  actions.push(() => {
    sample.replaceChildren(element('b','',t(1703)), element('p','',t(1704)))
    sample.style.fontSize = Number(el('font-size').value) + 'px'
  })
  UtaruLayout.showSettingsPage = function (tab) {
    if (menu.matches(':popover-open')) menu.hidePopover()
    sync()
    title.textContent = el('settings-tab-' + tab)?.querySelector('span')?.textContent || ''
    body.scrollTop = 0
  }
  appearanceTab.onclick = () => selectSettingsTab('appearance')
  dialog.addEventListener('change', () => queueMicrotask(sync))
  dialog.addEventListener('close', () => {
    if (menu.matches(':popover-open')) menu.hidePopover()
  })
  const watch = new MutationObserver(() => {
    sync()
    if (dialog.open) {
      title.textContent = dialog.querySelector('.settings-tab[aria-selected=true] span')?.textContent || ''
    }
  })
  watch.observe(root, { attributes: true, attributeFilter: ['data-theme', 'lang'] })
  watch.observe(el('chat-filter'), { attributes: true, attributeFilter: ['aria-pressed'] })
})()
;(() => {
  const by = (s) => document.querySelector(s),
    i = UtaruLayout.icon
  const settings = by('#settings-dialog'),
    body = by('#settings-dialog-body')
  const iconMap = {
    'subagent-days': 'clock',
    'build-days': 'box',
    'cache-days': 'database',
    'terminal-width': 'expand',
    language: 'globe',
    'interface-scale': 'monitor',
    'voice-engine': 'mic',
    'voice-url': 'link',
    'voice-model': 'spark',
    'voice-language': 'globe',
    'voice-api-key': 'key',
    theme: 'palette',
    'theme-light': 'sun',
    'theme-dark': 'moon',
    'font-size': 'book',
    font: 'terminal',
    'chat-density-preference': 'sliders',
    'bot-layout': 'bot',
    'sidebar-show-add-buttons': 'plus',
    'chat-input-radius': 'chat',
    'chat-input-bottom-margin': 'down',
    'chat-input-top-gap': 'up',
    'chat-input-toolbar-gap': 'layers',
    'chat-input-side-gap': 'expand',
    'chat-user-width': 'expand',
    'chat-agent-width': 'expand',
    'chat-work-title-offset': 'book',
    'chat-work-code-offset': 'code',
    'chat-work-row-height': 'layers',
    'header-height': 'panel',
    'brand-logo-size': 'grid',
  }
  for (const role of ['user', 'agent']) {
    for (const [side, icon] of Object.entries({ top: 'up', bottom: 'down', left: 'left', right: 'right' })) {
      iconMap[`chat-${role}-padding-${side}`] = icon
    }
  }
  function symbol(key) {
    const n = document.createElement('span')
    n.className = 'pref-symbol'
    n.ariaHidden = 'true'
    n.innerHTML = i(key, 17)
    return n
  }
  function iconRow(row) {
    const label = row.querySelector(':scope>span:first-child')
    if (!label || row.querySelector(':scope>.pref-symbol') || !label.textContent.trim()) return
    const input = row.querySelector('input,select,button.appearance-trigger')
    const id = input?.id || ''
    const key =
      iconMap[id] ||
      (id.includes('sound')
        ? 'activity'
        : row.closest('#settings-panel-security')
          ? 'shield'
          : row.closest('#settings-panel-notifications')
            ? 'bell'
            : row.closest('#settings-panel-dev')
              ? 'sliders'
              : 'settings')
    row.prepend(symbol(key))
    label.classList.add('pref-native-label')
    row.classList.add('pref-native')
  }
  function buttonIcon(btn, key) {
    if (!btn || btn.querySelector('svg') || btn.dataset.glyph === key) return
    btn.dataset.glyph = key
    if (!btn.getAttribute('aria-label')) btn.setAttribute('aria-label', btn.title || btn.textContent)
    btn.innerHTML = i(key, 16)
  }
  function decorate() {
    for (const nav of settings.querySelectorAll('.settings-nav-item')) {
      const name = nav.querySelector('span:not(.security-badge)')?.textContent?.trim()
      if (name && name !== nav.title) nav.title = name
    }
    for (const row of body.querySelectorAll('.settings-row:not(.pref-native)')) iconRow(row)
    for (const btn of body.querySelectorAll('.icon-btn:not([data-glyph])')) {
      if (btn.closest('.appearance-menu,dialog:not(#settings-dialog)')) continue
      const key = {
        '✎': 'edit',
        '↻': 'refresh',
        '⟳': 'refresh',
        '×': btn.matches('.danger') ? 'trash' : 'x',
        '↑': 'up',
        '↓': 'down',
        '+': 'plus',
      }[btn.textContent.trim()]
      if (key) buttonIcon(btn, key)
    }
    for (const row of body.querySelectorAll(
      '.vault-section-header h3,.vault-section>h3,.policy-settings>h3,.proxy-section-title',
    )) {
      if (row.querySelector('svg')) continue
      const k = row.textContent.trim()
      const key = /ssh/i.test(k)
        ? 'terminal'
        : /mcp/i.test(k)
          ? 'layers'
          : /секрет|secret/i.test(k)
            ? 'key'
            : /прилож|apps/i.test(k)
              ? 'grid'
              : /журнал|log/i.test(k)
                ? 'book'
                : /подпис|subscription/i.test(k)
                  ? 'link'
                  : row.closest('#settings-panel-proxy')
                    ? 'globe'
                    : 'shield'
      row.insertAdjacentHTML('afterbegin', i(key, 16))
    }
    for (const link of body.querySelectorAll('#open-recovery,#connect-terminal')) {
      if (link.querySelector('.pref-symbol')) continue
      link.prepend(
        symbol(link.id === 'connect-terminal' ? 'terminal' : link.id === 'open-recovery' ? 'archive' : 'palette'),
      )
      link.insertAdjacentHTML('beforeend', i('right', 15))
    }
    for (const row of body.querySelectorAll('.plugin-card:not([data-look])')) {
      row.dataset.look = '1'
      const l = row.querySelector('.plugin-line')
      if (l)
        l.insertBefore(
          symbol(row.closest('#settings-panel-skills') ? 'spark' : 'box'),
          l.querySelector('strong') || l.firstChild,
        )
    }
  }
  decorate()
  let queued = false
  new MutationObserver(() => {
    if (queued || !settings.open) return
    queued = true
    requestAnimationFrame(() => {
      queued = false
      decorate()
    })
  }).observe(body, { childList: true, subtree: true })
  settings.addEventListener('toggle', () => {
    if (settings.open) decorate()
  })
})()
