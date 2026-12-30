'use strict'
;(() => {
  const D = UtaruLayout,
    icon = D.icon
  const decorate = D.decorateTree
  function archiveMarks(root) {
    for (const node of root.querySelectorAll('.project-archive>summary')) {
      if (!node.querySelector('svg')) node.insertAdjacentHTML('afterbegin', icon('right', 15))
    }
  }
  D.decorateTree = (root) => {
    decorate(root)
    archiveMarks(root)
  }
  archiveMarks(document)
  const labels = {
    'web-chat-add-list': 'web-chat-attach',
    'web-chat-model-list': 'web-chat-model',
    'web-chat-mode-list': 'web-chat-mode',
  }
  for (const [id, trigger] of Object.entries(labels)) {
    document.getElementById(id)?.setAttribute('aria-labelledby', trigger)
  }
  const edit = document.getElementById('web-chat-edit')
  const cancelEdit = edit.querySelector('footer button[type=button]')
  const exit = document.createElement('button')
  exit.id = 'web-chat-edit-close'
  exit.type = 'button'
  exit.className = 'icon-btn'
  exit.addEventListener('click', () => cancelEdit.click())
  edit.append(exit)
  function corner(d) {
    if (!d.open || d.classList.contains('bot-compact')) return
    const candidates = d.querySelectorAll(
      'button[id$="-close"],.security-close,.emoji-picker-close,header button,.photo-bar button,.bot-heading button,.gh-dialog-head button,.plugin-head button',
    )
    const close = [...candidates].find(
      (btn) =>
        btn.closest('dialog') === d &&
        !btn.matches('.danger') &&
        (btn.matches('button[id$="-close"],.security-close,.emoji-picker-close,.corner-close') ||
          btn.textContent.trim() === '×'),
    )
    if (!close || close.classList.contains('corner-close')) return
    close.classList.add('corner-close')
    if (!close.getAttribute('aria-label'))
      close.setAttribute(
        'aria-label',
        close.title || (window.terminalText(918)),
      )
    if (!close.querySelector('svg')) close.innerHTML = icon('x', 17)
  }
  for (const d of document.querySelectorAll('dialog[open]')) corner(d)
  document.addEventListener(
    'beforetoggle',
    (e) => {
      if (e.newState === 'open' && e.target.matches('dialog')) queueMicrotask(() => corner(e.target))
    },
    true,
  )
  const observer = new MutationObserver((records) => {
    for (const m of records) {
      if (m.type === 'attributes') {
        if (m.target.matches('dialog[open]')) corner(m.target)
        continue
      }
      for (const n of m.addedNodes) if (n.nodeType === 1 && n.matches('dialog[open]')) corner(n)
    }
  })
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] })
  // The rounded corner may lie just outside the browser's hit test.
  window.addEventListener(
    'click',
    (e) => {
      if (!e.isTrusted || e.detail === 0 || e.target.closest('.corner-close,:popover-open')) return
      const dialogs = [...document.querySelectorAll('dialog[open]')]
      const d = dialogs.filter((v) => v.matches(':modal')).at(-1) || dialogs.at(-1)
      if (!d || d.classList.contains('bot-compact')) return
      const close = [...d.querySelectorAll('.corner-close')].find(
        (x) => x.closest('dialog') === d && x.getClientRects().length,
      )
      if (!close || close.disabled) return
      const r = d.getBoundingClientRect(),
        c = close.getBoundingClientRect()
      if (e.clientX >= c.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= c.bottom) {
        e.stopImmediatePropagation()
        e.preventDefault()
        close.click()
      }
    },
    true,
  )
})()

;(() => {
  const D = UtaruLayout,
    icon = D.icon,
    one = (q) => document.querySelector(q),
    all = (r, q) => [...r.querySelectorAll(q)]
  const node = (tag, cls, text) => {
    const n = document.createElement(tag)
    n.className = cls
    if (text) n.textContent = text
    return n
  }
  const glyph = (key, size = 16) => {
    const n = node('span', 'small-symbol')
    n.setAttribute('aria-hidden', 'true')
    n.innerHTML = icon(key, size)
    return n
  }
  const mark = (b, k, size = 16) => {
    if (!b || b.querySelector('svg')) return
    b.prepend(glyph(k, size))
  }
  const textIcon = (b, k, size = 16) => {
    if (!b) return
    if (!b.getAttribute('aria-label')) b.setAttribute('aria-label', b.title || b.textContent)
    b.innerHTML = icon(k, size)
  }
  let openBot = null
  const closeBot = () => {
    if (!openBot) return
    const { menu, anchor } = openBot
    openBot = null
    anchor.setAttribute('aria-expanded', 'false')
    if (menu.open) menu.close()
  }
  D.toggleBotMenu = (anchor) => {
    const same = openBot?.anchor === anchor
    closeBot()
    return same
  }
  D.openBotMenu = (menu, anchor) => {
    closeBot()
    const kinds = [
      'settings',
      'layers',
      'bolt',
      'clock',
      'activity',
      'copy',
      'refresh',
      'trash',
      'arrowRight',
      'left',
    ]
    all(menu, '.bot-fields .action').forEach((el, j) => mark(el, kinds[j] || 'left'))
    anchor.setAttribute('aria-expanded', 'true')
    menu.show()
    const a = anchor.getBoundingClientRect(),
      r = menu.getBoundingClientRect(),
      scale = interfaceScale()
    const beside = a.right + 6 + r.width < innerWidth
    menu.dataset.from = beside ? 'left' : 'top'
    menu.style.left =
      Math.max(
        6,
        Math.min(innerWidth - r.width - 6, beside ? a.right + 6 : a.right - r.width),
      ) /
        scale +
      'px'
    menu.style.top = Math.max(6, Math.min(innerHeight - r.height - 6, a.bottom + 5)) / scale + 'px'
    openBot = { menu, anchor }
    menu.addEventListener(
      'close',
      () => {
        if (openBot?.menu === menu) closeBot()
      },
      { once: true },
    )
  }
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (openBot && !openBot.menu.contains(e.target) && !openBot.anchor.contains(e.target)) closeBot()
      if (document.querySelector('.chat-row-actions-tray:popover-open') && !e.target.closest('.chat-row-actions'))
        collapseChatRowActions()
    },
    true,
  )
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape') return
      const tray = one('.chat-row-actions-tray:popover-open')
      if (openBot) {
        const a = openBot.anchor
        closeBot()
        a.focus({ preventScroll: true })
      } else if (tray) {
        collapseChatRowActions()
        tray.parentElement.querySelector('.chat-row-actions-toggle').focus({ preventScroll: true })
      } else return
      e.preventDefault()
      e.stopImmediatePropagation()
    },
    true,
  )
  one('#sidebar-scroll').addEventListener('scroll', closeBot, { passive: true })
  window.addEventListener('resize', closeBot)
  D.botMessage = (m, head, body, user, at) => {
    const time = head.querySelector('time')
    const who = head.querySelector('strong')
    const avatar = head.querySelector('.bot-avatar')
    if (avatar) {
      const tile = node('span', 'bot-tile')
      tile.append(avatar)
      m.prepend(tile)
    }
    const meta = node('div', 'bot-meta')
    if (who.textContent !== (window.terminalText(911))) meta.append(who)
    if (at) {
      const date = new Date(at)
      time.title = time.textContent
      time.dateTime = date.toISOString()
      time.textContent = date.toLocaleTimeString(document.documentElement.lang, {
        hour: '2-digit',
        minute: '2-digit',
      })
      if (date.toDateString() !== new Date().toDateString())
        time.textContent =
          date.toLocaleDateString(document.documentElement.lang, { day: '2-digit', month: '2-digit' }) +
          ' · ' +
          time.textContent
      meta.append(time)
    }
    head.remove()
    m.append(meta)
  }
  D.botComposer = (input, send) => {
    textIcon(send, 'arrowUp', 19)
    const size = () => {
      input.style.height = 'auto'
      input.style.height = Math.min(152, Math.max(46, input.scrollHeight)) + 'px'
    }
    input.addEventListener('input', size)
    input.placeholder = window.terminalText(1720)
    requestAnimationFrame(size)
  }
  D.botTabs = (tabs, items, selected) => {
    textIcon(tabs.querySelector('.icon-btn'), 'plus', 17)
    const bar = one('#active-session-bot-actions')
    if (bar) textIcon(bar.querySelector('.icon-btn'), 'dots', 17)
    for (const b of tabs.querySelectorAll('button[aria-pressed]')) {
      if (b.textContent.startsWith('Ⅱ')) {
        b.dataset.paused = 'true'
      }
    }
  }
  D.securityRow = (row, event, open) => {
    row.dataset.level = event.stopped ? 'stop' : 'block'
    const head = row.querySelector('.bot-line')
    const info = row.querySelector(':scope>span')
    const tag = event.tool?.toLowerCase() || ''
    row.prepend(
      glyph(
        tag.includes('ssh')
          ? 'terminal'
          : tag.includes('github')
            ? 'github'
            : tag.includes('mcp')
              ? 'layers'
              : 'shield',
        17,
      ),
    )
    const time = head.querySelector('time')
    time.title = time.textContent
    time.dateTime = new Date(event.at).toISOString()
    info.className = 'log-path'
    info.textContent = info.textContent.replaceAll(' → ', '  /  ')
    open.append(glyph('arrowRight', 14))
  }
  D.taskCard = (card, t) => {
    const label = card.querySelector('strong')
    const title = node('div', 'task-heading')
    const info = node('span', 'task-project', t.project || '')
    const badge = node('span', 'task-badge')
    const desc = card.querySelector('.bot-muted')
    const parts = desc.textContent.split(' · ')
    badge.title = parts.shift()
    badge.textContent = t.suspended && !t.archived ? (window.terminalText(1721)) : badge.title
    desc.textContent = parts.join(' · ')
    label.before(title)
    if (t.project) label.textContent = t.name
    title.append(
      glyph(
        t.archived
          ? 'archive'
          : t.trigger === 'webhook'
            ? 'link'
            : t.trigger === 'schedule'
              ? 'calendar'
              : 'clock',
        17,
      ),
      label,
      info,
      badge,
    )
    for (const action of card.querySelectorAll('button')) {
      const name = action.textContent
      const key = /удал|delete|remove/i.test(name)
        ? 'trash'
        : /измен|edit/i.test(name)
          ? 'edit'
          : /журнал|истори|log/i.test(name)
            ? 'book'
            : /провер|запуст|run|check/i.test(name)
              ? 'bolt'
              : 'activity'
      mark(action, key, 14)
    }
  }
  let nextFieldId = 0
  function numberInput(el) {
    if (el.closest('.value-stepper')) return
    // Keep the label bound to its field when the minus button becomes its first child.
    const caption = el.closest('label')
    if (caption && !caption.htmlFor) {
      el.id ||= 'number-field-' + ++nextFieldId
      caption.htmlFor = el.id
    }
    const wrap = node('span', 'value-stepper')
    const label =
      el.closest('.settings-row,.bot-field')?.querySelector('.pref-native-label,span')?.textContent?.trim() ||
      el.getAttribute('aria-label') ||
      el.title ||
      ''
    el.before(wrap)
    const shorter = () => wrap.classList.toggle('long-number', el.value.length > 3)
    const change = (add) => {
      const btn = node('button', 'value-step')
      btn.type = 'button'
      btn.innerHTML = icon(add ? 'plus' : 'minus', 14)
      btn.title = (add ? t(1722) : t(1723)) + ' · ' + label
      btn.setAttribute('aria-label', btn.title)
      btn.addEventListener('click', (event) => {
        event.preventDefault()
        if (el.disabled || el.readOnly) return
        const old = el.value
        if (!old) el.value = el.defaultValue || el.min || '0'
        if (add) el.stepUp()
        else el.stepDown()
        if (el.value !== old) {
          shorter()
          el.dispatchEvent(new Event('input', { bubbles: true }))
          el.dispatchEvent(new Event('change', { bubbles: true }))
        }
      })
      return btn
    }
    wrap.append(change(false), el, change(true))
    if (label && !el.getAttribute('aria-label')) el.setAttribute('aria-label', label)
    el.addEventListener('input', shorter)
    el.addEventListener('change', shorter)
    shorter()
  }
  function refine(d) {
    if (!d.open) return
    const bot = d.matches('.bot-dialog') && !d.matches('.bot-compact,.security-journal')
    if (bot || d.id === 'settings-dialog')
      for (const el of d.querySelectorAll(
        '.settings-row input[type=number],.bot-field input[type=number],.bot-pair input[type=number]',
      ))
        numberInput(el)
    if (d.matches('.security-journal')) {
      mark(d.querySelector('.bot-heading h2'), 'shield', 18)
      for (const b of d.querySelectorAll('footer button'))
        mark(
          b,
          b.classList.contains('danger') ? 'trash' : /Прочитать|mark/i.test(b.textContent) ? 'check' : 'clock',
          15,
        )
    }
    if (!bot) return
    const kind = d.dataset.kind
    const head = d.querySelector('.bot-heading h2')
    mark(
      head,
      {
        804: 'bot',
        805: 'bot',
        806: 'layers',
        813: 'bolt',
        860: 'calendar',
        861: 'calendar',
        807: 'clock',
        808: 'copy',
      }[kind] || 'book',
      18,
    )
    const nav = d.querySelector('.bot-tabs')
    if (nav) {
      const keys = ['sliders', 'spark', 'users', 'layers', 'box', 'shield', 'bell', 'calendar']
      all(nav, 'button').forEach((b, j) => mark(b, keys[j] || 'settings'))
    }
  }
  const pending = new Set()
  let frame
  const queue = (d) => {
    if (!d || !d.open) return
    pending.add(d)
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0
        const work = [...pending]
        pending.clear()
        for (const dialog of work) refine(dialog)
      })
  }
  new MutationObserver((records) => {
    for (const m of records) {
      if (m.target.nodeType === 1) queue(m.target.closest('dialog[open]'))
      if (m.target === document.body)
        for (const e of m.addedNodes) if (e.nodeType === 1 && e.matches('dialog[open]')) queue(e)
    }
  }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'], childList: true })
  document.addEventListener(
    'toggle',
    (e) => {
      if (e.target.matches('dialog[open]')) queue(e.target)
    },
    true,
  )
})()
