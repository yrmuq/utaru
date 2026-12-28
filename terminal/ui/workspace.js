'use strict'
;(() => {
  const D = window.UtaruLayout,
    i = D.icon,
    $ = (s) => document.querySelector(s)
  $('#sidebar-toggle-btn').innerHTML = i('panel', 20)
  $('.contour-proxy').onclick = () => openSettingsDialog('proxy')
  $('#chat-filter').innerHTML = i('filter', 17)
  $('#security-log svg').outerHTML = i('shield', 17)
  $('#github-repo-filter').innerHTML = i('filter', 17)
  $('#sidebar-mode-menu').addEventListener('click', (event) => {
    if (
      event.target.closest('#sidebar-mode-chats,#sidebar-mode-projects') &&
      $('#sidebar').classList.contains('collapsed')
    )
      $('#sidebar-toggle-btn').click()
  })

  $('#sidebar-title').insertAdjacentHTML('beforeend', i('down', 15))
  $('#chat-search-toggle').innerHTML = i('search', 17)
  $('#new-account').innerHTML = i('plus', 19)
  $('#open-settings').innerHTML = i('settings', 19)
  const icons = {
    'edit-list': 'edit',
    'delete-list': 'trash',
    'edit-account': 'edit',
    'account-storage': 'database',
    'logout-account': 'logout',
    'delete-account': 'trash',
    'project-settings': 'settings',
    'delete-project': 'trash',
    'sidebar-mode-chats': 'chats',
    'sidebar-mode-projects': 'folder',
    'security-log': 'shield',
    'chat-filter': 'filter',
    'add-account-item': 'user',
    'add-project-item': 'folder',
    'add-list-item': 'layers',
    'add-bot-item': 'bot',
  }
  for (const name of ['account', 'project', 'list', 'sidebar-mode', 'add']) {
    const menu = byId(name + '-menu')
    menu.addEventListener('beforetoggle', (ev) => {
      if (ev.newState !== 'open') return
      for (const entry of menu.querySelectorAll('button')) {
        const icon = icons[entry.id] || (entry.id.startsWith('move-') ? entry.id.split('-').at(-1) : '')
        if (!icon) continue
        entry.querySelector('svg')?.remove()
        entry.insertAdjacentHTML('afterbegin', i(icon, 17))
      }
    })
  }
  D.decorateTree = (root) => {
    const all = (selector, fn) => root.querySelectorAll(selector).forEach(fn)
    all(
      '.account-identity .badge[data-provider]',
      (node) => (node.innerHTML = i(node.dataset.provider === 'antigravity' ? 'spark' : 'codex', 18)),
    )
    all(
      '.account-more,.project-more,.chat-row-actions-toggle,.bot-row>.icon-btn',
      (node) => (node.innerHTML = i('dots', 16)),
    )
    all('.account:not(.account-list)>.account-header,.project-row', (row) => {
      const label = row.querySelector('.account-identity,.project-name')
      const menu = row.querySelector('.account-more,.project-more')
      row.addEventListener('click', (event) => {
        if (!event.target.closest('button,a')) label?.click()
      })
      if (menu)
        row.addEventListener('contextmenu', (event) => {
          if (drag || accountDrag || listDrag || event.target.closest('.account-add-project,.project-add-chat'))
            return
          event.preventDefault()
          if (menu.getAttribute('aria-expanded') !== 'true') menu.click()
        })
    })
    all('.project-name[data-project]', (node) => node.insertAdjacentHTML('afterbegin', i('folder', 16)))
    all('.account-add-project,.project-add-chat', (node) => {
      node.innerHTML = i('plus', 16)
      if (node.classList.contains('account-add-project')) {
        const more = node.parentElement.querySelector('.account-more')
        if (more) more.before(node)
      }
    })
    all('.project-children .chat-row-indicators:empty', (node) => (node.innerHTML = i('chat', 14)))
    all('.bot-toggle', (btn) => {
      const paint = () => {
        btn.innerHTML = '<span class="bot-mark">' + i('bot', 17) + '</span>'
        btn.append(
          element('strong', '', t(1107)),
          element('small', '', String(root.querySelectorAll('.bot-row').length)),
        )
      }
      paint()
      btn.addEventListener('click', paint)
      const more = btn.parentNode.querySelector('.bot-add-btn')
      more.innerHTML = i('plus', 17)
      more.title = t(804)
      more.setAttribute('aria-label', t(804))
      more.setAttribute('aria-haspopup', 'dialog')
    })
  }
  const footer = $('#sidebar-footer')
  footer.tabIndex = 0
  footer.setAttribute('data-title', '1701')
  footer.addEventListener('click', (e) => {
    if (!e.target.closest('button,a')) openSettingsDialog('updates')
  })
  footer.addEventListener('keydown', (e) => {
    if (e.target === footer && ['Enter', ' '].includes(e.key)) {
      e.preventDefault()
      footer.click()
    }
  })
})()
;(() => {
  const D = window.UtaruLayout,
    i = D.icon
  function line(label, icon, action, cls = 'tree-action') {
    const btn = control('', label, action, cls)
    btn.innerHTML = i(icon, 17)
    btn.append(element('span', 'row-caption', label))
    return btn
  }
  const add = byId('add-menu')
  function targetProject() {
    const name = activeSession()?.project
    return snapshot.projects.find((p) => p.name === name && p.profile) || snapshot.projects.find((p) => p.profile)
  }
  const create = line(t(32), 'chat', () => {
    const p = targetProject()
    add.hidePopover()
    if (p) void start({ profile: p.profile, project: p.name, mode: 'new' })
  })
  create.id = 'tree-new-chat'
  const restore = line(t(1715), 'archive', () => {
    add.hidePopover()
    void openRecoveryDialog({ rescan: true })
  })
  restore.id = 'tree-recover-chat'
  add.prepend(create, byId('add-project-item'))
  add.append(restore)
  for (const name of ['account', 'project', 'add']) {
    const menu = byId(name + '-menu')
    menu.addEventListener('beforetoggle', (ev) => {
      if (ev.newState !== 'open') return
      menu.setAttribute(
        'aria-label',
        name === 'account'
          ? profile(selectedAccount)?.label
          : name === 'project'
            ? selectedProject
            : t(1173),
      )
      if (name === 'add') {
        create.disabled = !targetProject()
        create.title = t(32)
        create.setAttribute('aria-label',create.title)
        create.querySelector('span').textContent = t(32)
        restore.title = t(1715)
        restore.setAttribute('aria-label', restore.title)
        restore.querySelector('span').textContent = t(1715)
      }
    })
  }
})()
;(() => {
  const el = (id) => document.getElementById('web-chat-' + id)
  const icon = UtaruLayout.icon
  const input = el('input'),
    panel = el('input-panel')
  input.addEventListener('pointerdown', () => panel.classList.add('has-focus'))
  input.addEventListener('input', () => panel.classList.add('has-focus'))
  input.addEventListener('blur', () => panel.classList.remove('has-focus'))
  el('attach').innerHTML = icon('plus', 19)
  const clock = el('schedule'),
    badge = el('schedule-badge')
  clock.querySelector('svg').outerHTML =
    '<svg class="schedule-ring" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="12" cy="12" r="10.1"/></svg>'
  UtaruLayout.clockLabel = () => {
    const missed = Number(clock.dataset.missed) || 0,
      pending = Number(clock.dataset.pending) || 0
    const name = t(715)
    const note = missed ? ' · ' + (t(1716)) + ' ' + missed : ''
    clock.title = name + ' · ' + (pending + missed) + note
    clock.setAttribute('aria-label', clock.title)
    const count = pending + missed
    if (!count) clock.dataset.state = 'empty'
    badge.hidden = !count
    badge.textContent = count ? String(count) : ''
    if (!clock.querySelector('.schedule-clock')) {
      const svg = document.createElement('span')
      svg.className = 'schedule-clock'
      svg.setAttribute('aria-hidden', 'true')
      svg.innerHTML = icon('clock', 21)
      clock.append(svg)
    }
  }
  el('skills-trigger').insertAdjacentHTML('afterbegin', icon('spark', 19))
  const add = el('add-file')
  const syncFile = () => {
    if (!add.querySelector('svg')) add.insertAdjacentHTML('afterbegin', icon('clip', 19))
  }
  syncFile()
  new MutationObserver(syncFile).observe(add, { childList: true })
  const syncLanguage = () => UtaruLayout.clockLabel()
  new MutationObserver(syncLanguage).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['lang'],
  })
  syncLanguage()
})()

;(() => {
  const D = UtaruLayout
  D.decorateReply = (result, footer, accountId, sentAt) => {
    const body = result.querySelector('.web-message-body')
    if (!body) return
    const marker = element('span', 'reply-emoji')
    marker.setAttribute('aria-hidden', 'true')
    marker.dataset.profile = accountId || activeSession()?.profile || ''
    marker.textContent = profile(marker.dataset.profile)?.avatar || '👤'
    const frame = element('span', 'reply-square')
    frame.append(marker)
    body.before(frame)
    if (sentAt) {
      const stamp = element(
        'time',
        'reply-stamp',
        new Date(sentAt).toLocaleTimeString(document.documentElement.lang, { hour: '2-digit', minute: '2-digit' }),
      )
      footer.append(stamp)
    }
    const icon = footer.querySelector('.web-message-copy .copy-icon')
    if (icon) icon.innerHTML = D.icon('copy', 16)
  }
  const closeTray = () => {
    if (document.querySelector('.chat-row-actions-tray:popover-open')) collapseChatRowActions()
  }
  document.querySelector('#sidebar-scroll').addEventListener('scroll', closeTray, { passive: true })
  window.addEventListener('resize', closeTray)
})()
;(() => {
  const D = UtaruLayout,
    by = (s) => document.querySelector(s)
  const dialog = by('#schedule-dialog')
  const i = D.icon
  const node = (name, cls) => Object.assign(document.createElement(name), { className: cls })
  const head = by('.schedule-dialog-header')
  const mark = node('span', 'schedule-mark')
  mark.innerHTML = i('clock', 21)
  head.prepend(mark)
  by('#schedule-attach').innerHTML = i('plus', 19)
  by('#schedule-dialog-close').innerHTML = i('x', 17)
  by('#schedule-cancel-edit').innerHTML = i('x', 16)
  const tabs = by('.schedule-kind-tabs'),
    line = node('div', 'schedule-topline')
  tabs.before(line)
  line.append(tabs, by('#schedule-time-fields'), by('#schedule-timer-fields'))
  const section = node('div', 'schedule-subtitle')
  const title = node('span', ''),
    amount = node('span', 'schedule-count')
  section.append(title, amount)
  const list = by('#schedule-list')
  list.before(section)
  const refresh = () => {
    title.textContent = t(1717)
    amount.textContent = String(list.children.length)
    section.hidden = list.children.length === 0
  }
  new MutationObserver(refresh).observe(list, { childList: true })
  new MutationObserver(refresh).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
  refresh()

  const refreshAvatars = () => {
    for (const e of document.querySelectorAll('#web-chat-items .reply-emoji')) {
      const glyph = profile(e.dataset.profile)?.avatar || '👤'
      if (e.textContent !== glyph) e.textContent = glyph
    }
  }
  new MutationObserver(refreshAvatars).observe(by('#usage-strip'), { childList: true })
})()
;(() => {
  const D = UtaruLayout,
    by = (s) => document.querySelector(s),
    i = D.icon
  const note = document.createElement('div')
  note.id = 'quota-note'
  note.popover = 'manual'
  note.role = 'status'
  document.body.append(note)
  let noteId = '',
    expiry
  const place = () => {
    if (!note.matches(':popover-open')) return
    const card = [...by('#usage-strip').querySelectorAll('[data-usage-account]')].find(
      (e) => e.dataset.usageAccount === noteId,
    )
    if (!card) return note.hidePopover()
    const b = card.getBoundingClientRect(),
      box = by('#usage-strip').getBoundingClientRect()
    if (b.right <= box.left || b.left >= box.right) return note.hidePopover()
    const w = note.getBoundingClientRect().width
    note.style.left = Math.max(6, Math.min(innerWidth - w - 6, b.left + (b.width - w) / 2)) + 'px'
    note.style.top = b.bottom + 7 + 'px'
  }
  D.usageNotice = (id) => {
    noteId = id
    clearTimeout(expiry)
    note.replaceChildren()
    note.insertAdjacentHTML('beforeend', i('checkCircle', 16))
    note.append(t(1718))
    if (!note.matches(':popover-open')) note.showPopover()
    place()
    expiry = setTimeout(() => note.hidePopover(), 2200)
  }
  by('#usage-strip').addEventListener('scroll', place, { passive: true })
  window.addEventListener('resize', place)
  new ResizeObserver(place).observe(by('#topbar'))
  document.addEventListener(
    'pointerdown',
    () => {
      if (note.matches(':popover-open')) note.hidePopover()
    },
    true,
  )
})()
