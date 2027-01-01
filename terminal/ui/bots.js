'use strict'

window.UtaruBots = function ({
  api,
  t,
  report,
  errorText,
  element: el,
  control,
  activityDot,
  pluginUi,
  state,
  quota,
  refresh,
  render,
  activate,
}) {
  const view = document.getElementById('bot-view')
  const call = (action, id, fields) => api('/bots', { action, id, ...fields })
  const name = (key) => (typeof key === 'number' ? t(key) : key)
  const when = (date) => (date ? new Date(date).toLocaleString(document.documentElement.lang) : '—')
  const box = (cls, ...nodes) => {
    const node = el('div', cls)
    node.append(...nodes)
    return node
  }
  const action = (label, fn, cls = 'action', symbol) =>
    control(
      symbol ?? name(label),
      name(label),
      async (e) => {
        const button = e.currentTarget
        if (button.disabled) return
        button.disabled = true
        try {
          await fn(e)
        } catch (error) {
          const area = button.closest('dialog')?.querySelector('.bot-error')
          if (area) area.textContent = errorText(error)
          else report(error)
        } finally {
          button.disabled = false
        }
      },
      cls,
    )
  const icon = (label, symbol, fn) => action(label, fn, 'icon-btn', symbol)
  const DEFAULT_BOT_AVATAR = '🤖'
  function normalizeBotAvatar(value) {
    if (typeof value === 'string') {
      const clean = value.trim()
      if (clean && !/^\d+$/.test(clean)) return clean
    }
    return DEFAULT_BOT_AVATAR
  }
  function avatar(value) {
    const frame = el('span', 'bot-avatar emoji-avatar', normalizeBotAvatar(value))
    frame.setAttribute('aria-hidden', 'true')
    return frame
  }
  function dialog(title) {
    const dlg = el('dialog', 'bot-dialog');dlg.dataset.kind=String(title)
    const body = box('bot-fields')
    const footer = el('footer')
    const alert = el('div', 'bot-error')
    alert.setAttribute('role', 'alert')
    const heading = el('h2', '', name(title))
    dlg.setAttribute('aria-label', name(title))
    dlg.append(
      box(
        'bot-line bot-heading',
        heading,
        icon(918, '×', () => dlg.close()),
      ),
      body,
      alert,
      footer,
    )
    dlg.onclose = () => dlg.remove()
    document.body.append(dlg)
    return { dlg, body, footer, alert }
  }
  function input(value = '', type = 'text', placeholder = '') {
    const node = type === 'textarea' ? el('textarea') : el('input')
    if (type !== 'textarea') node.type = type
    node.value = value ?? ''
    node.placeholder = placeholder
    return node
  }
  function select(options, value) {
    const node = el('select')
    for (const [key, label] of options) node.add(new Option(name(label), key))
    if (value != null) node.value = String(value)
    return node
  }
  function field(label, node) {
    const wrap = el('label', 'bot-field', name(label))
    wrap.append(node)
    return wrap
  }
  function check(label, checked, onChange) {
    const node = input('', 'checkbox')
    node.checked = Boolean(checked)
    node.onchange = () => onChange(node.checked)
    const wrap = el('label', 'bot-check')
    wrap.append(node, el('span', '', name(label)))
    return wrap
  }
  function choices(keys, initial, options) {
    const set = new Set(initial)
    for (const [value, label] of options)
      keys.append(check(label, set.has(value), (yes) => (yes ? set.add(value) : set.delete(value))))
    if (!options.length) keys.append(el('p', '', t(844)))
    return () => [...set].filter((v) => options.some((o) => o[0] === v))
  }
  const h = (count) => t(836, { count })
  const days = (count) => t(837, { count })
  function copy(text) {
    return action(853, async (e) => {
      const target = e.currentTarget
      await navigator.clipboard.writeText(text)
      target.textContent = t(854)
      setTimeout(() => {
        target.textContent = t(853)
      }, 1300)
    })
  }
  function status(value) {
    if (!value) return '—'
    if (value.startsWith('UTR-')) return errorText({ code: value.split(':')[0] }) || value
    if (value.startsWith('found ')) return t(900) + ' · ' + value.slice(6)
    return (
      t(
        {
          queued: 901,
          sent: 901,
          waiting: 902,
          running: 903,
          succeeded: 848,
          failed: 849,
          expired: 904,
          cancelled: 905,
          unchanged: 898,
          baseline: 899,
        }[value],
      ) || value
    )
  }

  let dragged, taskId, tabsBar, taskProject
  const drafts = new Map()
  const remembered = new Map()
  const cards = window.UtaruChatFiles(t)
  async function move(id,before) {
    if (!id || id === before) return
    await call('order',id,{before})
    await refresh()
  }
  function sidebar() {
    const bots = state().bots || []
    if (!bots.length) return null
    const vertical = state().preferences?.botLayout !== 'horizontal'
    const root = box('bot-sidebar')
    const list = box(vertical ? 'bot-column' : 'bot-grid')
    list.hidden = localStorage.getItem('utaru.collapseBots') === 'true'
    const toggle = control('', t(1107), () => {
      list.hidden = !list.hidden
      localStorage.setItem('utaru.collapseBots', String(list.hidden))
      label()
    }, 'bot-toggle')
    const label = () => {
      toggle.textContent = t(1107) + '  ·  ' + bots.length
      toggle.setAttribute('aria-expanded', String(!list.hidden))
    }
    label()
    const addBotBtn = control('', t(804), () => void settings().catch(report), 'icon-btn bot-add-btn')
    addBotBtn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M18 13h-5v5c0 .55-.45 1-1 1s-1-.45-1-1v-5H6c-.55 0-1-.45-1-1s.45-1 1-1h5V6c0-.55.45-1 1-1s1 .45 1 1v5h5c.55 0 1 .45 1 1s-.45 1-1 1z"/></svg>'
    root.append(box('bot-line bot-header-row', toggle, addBotBtn))
    for (const [i,bot] of bots.entries()) {
      const entry = row(bot)
      const target = entry.querySelector('.chat-row-btn')
      entry.draggable = true
      entry.ondragstart = e => {
        dragged = bot.id
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain',bot.title)
      }
      entry.ondragend = () => { dragged = null }
      entry.ondragover = e => {
        if (!dragged) return
        e.preventDefault()
        entry.classList.add('bot-drop')
      }
      entry.ondragleave = () => entry.classList.remove('bot-drop')
      entry.ondrop = e => {
        if (!dragged) return
        e.preventDefault()
        const from = bots.findIndex(item => item.id === dragged)
        void move(dragged,from < i ? bots[i+1]?.id : bot.id).catch(report)
        dragged = null
        entry.classList.remove('bot-drop')
      }
      target.onkeydown = e => {
        if (!e.altKey || !['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)) return
        e.preventDefault()
        const back = ['ArrowUp','ArrowLeft'].includes(e.key)
        if (back && !i) return
        void move(bot.id,bots[back ? i-1 : i+2]?.id).catch(report)
      }
      list.append(entry)
    }
    root.append(list)
    return root
  }

  let active,
    activeBot,
    timer,
    loading,
    last,
    feed,
    draft,
    history,
    older = [],
    more
  function close(all = false, silent = false) {
    if (all) document.querySelectorAll('.bot-dialog').forEach((d) => d.close())
    if (!active) return
    active = activeBot = last = loading = taskId = null
    clearInterval(timer)
    view.replaceChildren()
    view.hidden = true
    document.getElementById('empty').hidden = false
    if (!silent) render()
  }
  function sync() {
    if (active && !state().bots?.some((b) => b.id === active)) close(false, true)
    if (active) document.getElementById('empty').hidden = true
  }
  function header() {
    if (!active) return null
    const listed = state().bots?.find((b) => b.id === active)
    const bot = listed ? { ...(activeBot || {}), ...listed, name: listed.title } : activeBot
    if (!bot) return null
    const id = active
    const title = bot.name || bot.title || ''
    return {
      avatar: avatar(bot.avatar),
      name: title,
      openMenu: () => menu({ ...bot, id, title }),
      openTasks: () => tasks(id),
    }
  }
  function row(bot) {
    const line = box('chat-row bot-row')
    line.classList.toggle('active', active === bot.id)
    const btn = control('', bot.title, () => open(bot.id), 'chat-row-btn')
    const dots = el('span', 'chat-row-indicators')
    if (bot.approval || bot.status || bot.unread) {
      dots.append(
        activityDot(
          bot.approval ? 'waiting' : bot.status === 'running' ? 'working' : bot.status ? 'waiting' : 'unread',
        ),
      )
    }
    if (dots.childElementCount) btn.append(dots)
    btn.append(avatar(bot.avatar), el('span', 'chat-row-title', bot.title))
    if (bot.paused) btn.append(el('span', 'bot-muted', 'Ⅱ'))
    btn.oncontextmenu = (e) => {
      e.preventDefault()
      menu(bot,line.querySelector('.icon-btn'))
    }
    line.append(
      btn,
      icon(920, '⋯', e => menu(bot,e.currentTarget)),
    )
    return line
  }
  function menu(bot,anchor=document.querySelector('#active-session-bot-actions .icon-btn')) {
    if(anchor?.isConnected && UtaruLayout.toggleBotMenu?.(anchor))return
    const { dlg, body } = dialog(bot.title)
    const id = bot.id
    const item = (label, fn, danger = false) =>
      action(
        label,
        async () => {
          dlg.close()
          await fn()
        },
        'action' + (danger ? ' danger' : ''),
      )
    body.append(
      item(805, () => settings(null, id)),
      item(806, () => tasks(id)),
      item(813, () => tasks(id, true)),
      item(807, () => queue(id)),
      item(bot.paused ? 812 : 811, async () => {
        await call('pause', id)
        await refresh()
      }),
      item(808, () => duplicate(bot)),
      item(809, async () => {
        if (confirm(t(858))) {
          await call('clear', id)
          if (id === active) open(id)
        }
      }, true),
      item(
        810,
        async () => {
          if (confirm(t(859))) {
            await call('delete', id)
            if (id === active) close()
            await refresh()
          }
        },
        true,
      ),
    )
    dlg.classList.add('bot-compact')
    dlg.setAttribute('aria-label',bot.title)
    dlg.querySelector('.bot-heading')?.remove()
    const order = state().bots || []
    const at = order.findIndex(entry => entry.id === id)
    if (at > 0) body.append(item(1154,() => move(id,order[at-1].id)))
    if (at >= 0 && at < order.length-1) body.append(item(1155,() => move(id,order[at+2]?.id)))
    if(anchor?.isConnected)UtaruLayout.openBotMenu(dlg,anchor)
    else dlg.showModal()
  }

  function open(id, selected = remembered.get(id)) {
    if (activate() === false) return
    active = id
    const listed = state().bots?.find((b) => b.id === id)
    activeBot = listed ? { ...listed, name: listed.title } : null
    taskId = selected
    last = null
    older = []
    history = []
    more = true
    feed = box('bot-feed')
    feed.motion = window.UtaruTranscriptScroll(feed)
    draft = input(drafts.get(taskId)?.text || '', 'textarea', t(1146))
    draft.oninput = () => {
      if (!taskId) return
      if (draft.value) drafts.set(taskId, { text: draft.value })
      else drafts.delete(taskId)
    }
    draft.setAttribute('aria-label', t(912))
    const send = action(
      913,
      async () => {
        const message = draft.value
        if (!message.trim()) return
        const target = taskId
        if (!target) return
        const sent = drafts.get(target)
        await call('send', id, { message,taskId:target })
        const unchanged = drafts.get(target) === sent
        if (unchanged) drafts.delete(target)
        if (active !== id || target !== taskId) return
        if (unchanged && draft.value === message) {draft.value = '';draft.style.height='46px'}
        await load()
        feed.motion.bottom()
        void refresh()
      },
      'action primary',
      '↑',
    )
    draft.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault()
        send.click()
      }
    }
    tabsBar = box('bot-task-tabs')
    tabsBar.setAttribute('aria-label',t(1157))
    view.replaceChildren(tabsBar, feed, box('bot-composer', draft, send))
    view.lastElementChild.hidden = true
    UtaruLayout.botComposer?.(draft,send)
    view.hidden = false
    document.getElementById('empty').hidden = true
    render()
    void load()
    timer = setInterval(() => {
      if (!document.hidden) void load()
    }, 3000)
    if (innerWidth > 680) draft.focus()
  }
  function bubble(title, text, at, user, picture) {
    const head = box('bot-author', el('strong', '', title), el('time', '', when(at)))
    if (picture != null) head.prepend(avatar(picture))
    const body = el('div', 'web-message-body')
    if (user) body.textContent = text
    else {
      body.append(window.UtaruChatMarkup(text, copy, taskProject))
      cards.bindImages(body)
    }
    const message=box('bot-bubble' + (user ? ' bot-user' : ''), head, body)
    UtaruLayout.botMessage?.(message,head,body,user,at)
    return message
  }
  async function load() {
    const id = active
    if (!id || loading) return
    const key = (loading = {})
    try {
      const data = await call('read', id, { taskId })
      if (active !== id || loading !== key) return
      const { bot, jobs, requests, tabs, selected } = data
      taskProject = bot.project
      if (taskId !== selected?.id) {
        older = []
        history = []
        more = true
        taskId = selected?.id
        draft.value = drafts.get(taskId)?.text || ''
      }
      if (taskId) remembered.set(id,taskId)
      if ((older.length || !more) && jobs.length === 100 && history.length) {
        const first = jobs[0].cursor
        let page = jobs
        const gap = []
        // Cursors are shared across bots. Fetch earlier pages until one overlaps the loaded range.
        while (page.length === 100 && page[0].cursor > history.at(-1).cursor) {
          const before = page[0].cursor
          page = (await call('read', id, { taskId, before })).jobs
          if (active !== id || loading !== key) return
          if (!page.length || page[0].cursor >= before) break
          gap.unshift(...page)
        }
        const byCursor = new Map([...older, ...history, ...gap].map(job => [job.cursor, job]))
        older = [...byCursor.values()].filter(job => job.cursor < first).sort((a, b) => a.cursor - b.cursor)
      } else if (jobs.length < 100) {
        older = []
        more = true
      }
      const boundary = bot.memory < 0 ? 0 : Date.now() - 60000 * bot.memory
      const signature = JSON.stringify([
        tabs, taskId, bot.updated,
        bot.paused,
        bot.name,
        bot.avatar,
        bot.memory,
        jobs,
        requests,
        older.length,
        jobs.find((j) => j.created >= boundary)?.id,
        document.documentElement.lang,
      ])
      if (last === signature) return
      const switching = !last
      const nearEnd = switching || feed.motion.following || feed.scrollHeight - feed.clientHeight - feed.scrollTop < 80
      const y = feed.scrollTop
      last = signature
      const x = tabsBar.scrollLeft
      tabsBar.replaceChildren(...tabs.map(tab => {
        const label = (tab.archived ? t(1139) + ' · ' : '') +
          (tab.archived && tab.name === 'History' ? t(1141) : tab.name)
        const button = action(label,() => open(id,tab.id))
        button.title = [tab.project || t(1142),label].join(' · ')
        button.setAttribute('aria-pressed',String(tab.id === taskId))
        if (tab.unread) button.prepend(activityDot('unread'))
        if (tab.suspended) button.prepend('Ⅱ ')
        return button
      }),icon(860,'+',() => taskEditor(id,{},null,load)))
      UtaruLayout.botTabs?.(tabsBar,tabs,selected);tabsBar.scrollLeft = x
      const current = tabsBar.querySelector('[aria-pressed=true]')
      if (current && switching) current.scrollIntoView({block:'nearest',inline:'nearest'})
      const prevName = activeBot?.name
      const prevAvatar = activeBot?.avatar
      activeBot = { ...bot, title: bot.name }
      view.lastElementChild.hidden = !selected || !!selected.archived || !!selected.suspended || !selected.project
      if (prevName !== bot.name || prevAvatar !== bot.avatar) render()
      history = [...older, ...jobs]
      const nodes = []
      const currentTask = taskId
      if (selected?.suspended) {
        nodes.push(el('p','bot-muted',selected.project ? t(1143) : t(1142)))
        if (selected.project) nodes.push(action(812,async () => {
          await call('resumeTask',id,{taskId:currentTask})
          await load()
        }))
      }
      if (more && jobs.length === 100)
        nodes.push(
          action(914, async () => {
            const target = feed
            const { jobs: previous } = await call('read', id, { before: history[0].cursor, taskId:currentTask })
            if (id !== active || currentTask !== taskId || target !== feed) return
            const height = feed.scrollHeight
            older.unshift(...previous)
            more = previous.length === 100
            last = ''
            await load()
            if (target === feed) feed.scrollTop = feed.scrollHeight - height
          }),
        )
      if (bot.paused) nodes.push(el('p', 'bot-muted', t(947)))
      if (!history.length)
        nodes.push(box('bot-empty', avatar(bot.avatar), el('strong', '', bot.name), el('span', '', selected ? t(936) : t(1144))))
      let past = false
      for (const job of history) {
        if (past && job.created >= boundary) {
          nodes.push(el('div', 'bot-boundary', t(910)))
          past = false
        }
        if (job.created < boundary) past = true
        nodes.push(
          bubble(
            job.source === 'user' ? t(911) : job.source === 'webhook' ? t(822) : job.source,
            job.message,
            job.created,
            true,
          ),
        )
        const profile = state().profiles.find((p) => p.id === job.profile)
        if (job.attempt) nodes.push(el('span', 'bot-muted', t(927)))
        const title = [bot.name, profile?.label].filter(Boolean).join(' · ')
        if (job.response) nodes.push(bubble(title, job.response, job.finished, false, bot.avatar))
        if (job.error || !job.response) nodes.push(el('div', 'bot-muted', status(job.error || job.status)))
      }
      if (past && history.length) nodes.push(el('div', 'bot-boundary', t(910)))
      for (const req of requests) {
        const grant = async (decision) => {
          await call('permission', id, { requestId: req.id, decision })
          await load()
        }
        nodes.push(
          box(
            'bot-card',
            el('strong', '', req.title),
            el('pre', '', req.text),
            box(
              'bot-actions',
              action(915, () => grant('deny'), 'action danger'),
              action(916, () => grant('once')),
              action(917, () => grant('always')),
            ),
          ),
        )
      }
      feed.replaceChildren(...nodes)
      if (nearEnd || requests.length) feed.motion.bottom(!switching)
      else feed.scrollTop = y
    } catch (e) {
      if (id === active && loading === key) {
        report(e)
        if (e.code === 'UTR-600') close()
      }
    } finally {
      if (loading === key) loading = null
    }
  }

  async function duplicate(bot) {
    const { dlg, body, footer } = dialog(808)
    const title = input(bot.title),
      alias = input('')
    body.append(el('p', '', t(857)), field(823, title), field(824, alias))
    footer.append(
      action(
        808,
        async () => {
          await call('duplicate', bot.id, {
            config: { name: title.value, alias: alias.value },
          })
          dlg.close()
          await refresh()
        },
        'action primary',
      ),
    )
    dlg.showModal()
  }

  async function queue(id) {
    const { dlg, body } = dialog(807)
    const jobs = await call('jobs', id)
    if (!jobs.length) body.append(el('p', '', t(935)))
    for (const job of jobs) {
      const card = box(
        'bot-card',
        el('strong', '', status(job.status) + ' · ' + when(job.created)),
        el('p', '', job.message),
      )
      card.classList.add('bot-pending-job')
      if (job.status !== 'running')
        card.append(
          action(814, async () => {
            await call('cancel', id, { jobId: job.id })
            card.remove()
            await refresh()
          }, 'action danger'),
        )
      body.append(card)
    }
    dlg.showModal()
  }

  async function settings(project, id) {
    const [existing, skills, services] = await Promise.all([
      id ? call('settings', id) : null,
      api('/skills'),
      api('/integrations'),
    ])
    const bot = existing?.bot || {}
    project = undefined
    const { dlg, body, footer, alert } = dialog(id ? 805 : 804)
    const nav = box('bot-tabs')
    body.append(nav)
    const tabs = []
    function tab(label) {
      const area = box('bot-fields');area.dataset.tab=String(label)
      const button = action(label, () => show(area))
      tabs.push({ area, button })
      nav.append(button)
      body.append(area)
      return area
    }
    function show(current) {
      if (current === plugins) void pluginSettings.load()
      if (current === models) picker.load()
      for (const { area, button } of tabs) {
        area.hidden = current !== area
        button.setAttribute('aria-pressed', String(!area.hidden))
      }
    }
    const general = tab(816),
      models = tab(817),
      accounts = tab(818),
      pinned = tab(819),
      plugins = tab(960)
    const pluginSettings = pluginUi.panel(plugins, project, bot)
    const permissions = tab(820),
      alerts = tab(821)
    if (id) nav.append(action(806, () => tasks(id)))
    let picture = normalizeBotAvatar(bot.avatar)
    const avatarRow = box('emoji-field-row')
    const avatarPreview = el('span', 'emoji-pick-preview')
    const avatarBtnLabel = el('span', '', document.documentElement.lang === 'ru' ? 'Выбрать эмодзи' : 'Choose emoji')
    const pickAvatarBtn = el('button', 'emoji-pick-btn')
    pickAvatarBtn.type = 'button'
    const syncAvatarPreview = () => {
      avatarPreview.replaceChildren(avatar(picture))
    }
    syncAvatarPreview()
    pickAvatarBtn.append(avatarPreview, avatarBtnLabel)
    pickAvatarBtn.onclick = () => {
      window.UtaruEmojiPicker?.open({
        current: picture,
        lang: document.documentElement.lang,
        onSelect: (emoji) => {
          picture = normalizeBotAvatar(emoji)
          syncAvatarPreview()
        },
      })
    }
    const clearAvatarBtn = control('×', t(27), () => {
      picture = DEFAULT_BOT_AVATAR
      syncAvatarPreview()
    }, 'icon-btn danger')
    avatarRow.append(pickAvatarBtn, clearAvatarBtn)
    const avatarField = box('bot-field', el('span', '', t(919)), avatarRow)
    const title = input(bot.name || ''),
      alias = input(bot.alias || '', 'text', 'release-monitor')
    title.maxLength = 120
    alias.maxLength = 64
    alias.title = t(945)
    title.oninput = () => {
      if (!id && !alias.dataset.changed)
        alias.value = title.value
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9._-]+/g, '-')
          .replace(/^[^a-z0-9]+/, '')
          .slice(0, 64)
    }
    alias.oninput = () => {
      alias.dataset.changed = '1'
    }
    const instructions = input(bot.instructions || '', 'textarea')
    instructions.maxLength = 32000
    const memory = select(
      [
        [0, 833],
        [15, t(835, { count: 15 })],
        [30, t(835, { count: 30 })],
        ...[1, 3, 6, 12, 24].map((n) => [n * 60, h(n)]),
        [-1, 834],
      ],
      bot.memory ?? 60,
    )
    const retention = select(
      [
        ['1d', days(1)],
        ['7d', days(7)],
        ...[1, 3, 6, 12].map((count) => [count + 'm', t(838, { count })]),
        ['forever', 834],
      ],
      bot.retention || '6m',
    )
    const ttl = select(
      [
        [1, h(1)],
        [6, h(6)],
        [24, h(24)],
        [72, days(3)],
        [168, days(7)],
        [0, 834],
      ],
      bot.ttl ?? 0,
    )
    const policy = select(
      [
        ['wait', 830],
        ['parallel', 831],
        ['worktree', 832],
      ],
      bot.policy,
    )
    const note = el('p', '', t(941))
    policy.onchange = () => {
      note.hidden = policy.value !== 'worktree'
    }
    policy.onchange()
    general.append(
      avatarField,
      box('bot-pair', field(823, title), field(824, alias)),
      field(825, instructions),
      box('bot-pair', field(826, memory), field(827, retention), field(828, ttl), field(829, policy)),
      note,
    )
    const picker = modelPickers(models, bot)
    const weekly = input(bot.weekly ?? 5, 'number'),
      five = input(bot.five ?? 15, 'number')
    for (const n of [weekly, five]) {
      n.min = 0
      n.max = 100
    }
    accounts.append(box('bot-pair', field(841, weekly), field(842, five)))
    const backups = choices(
      accounts,
      bot.accounts,
      state()
        .profiles.filter((p) => !p.deleting)
        .map((p) => {
          const usage = quota(p.id)
          return [
            p.id,
            [p.label, p.provider, ...(usage?.windows || []).map((w) => w.label + ' ' + w.remaining + '%')].join(' · '),
          ]
        }),
    )
    const paths = choices(
      pinned,
      bot.skills,
      skills.map((s) => [s.path, s.name]),
    )
    let writable = bot.writable !== false
    let privateFiles = bot.privateFiles === true
    let webSearch = bot.webSearch !== false
    permissions.append(
      check(951, writable, (value) => {
        writable = value
        if (!writable && policy.value === 'worktree') {
          policy.value = 'wait'
          policy.onchange()
        }
        policy.options[2].disabled = !value
      }),
      check(1303, privateFiles, (value) => { privateFiles = value }),
      check(1410, webSearch, (value) => { webSearch = value }),
    )
    policy.options[2].disabled = !writable
    const grants = []
    for (const [label, options] of [
      [846, [['github', 'GitHub']]],
      ...(services.hass?.connected ? [[1814, services.hass.tools.map(item => [item.key, window.hassLabel(t, item.key)])]] : []),
      ['MCP', services.mcp.map((x) => ['mcp:' + x.name, x.name])],
      ['SSH', services.ssh.map((x) => ['ssh:' + x.name, x.name])],
      [847, services.secrets.map((x) => ['secret:' + x.name, x.name])],
    ]) {
      permissions.append(el('strong', '', name(label)))
      grants.push(choices(permissions, bot.grants, options))
    }
    const notices = choices(alerts, bot.alerts || ['completed', 'failed', 'approval', 'quota'], [
      ['completed', 848],
      ['failed', 849],
      ['approval', 850],
      ['quota', 851],
    ])
    show(general)
    footer.append(
      action(814, () => dlg.close()),
      action(
        id ? 815 : 804,
        async () => {
          if (!title.value.trim() || (alias.value && !/^[a-z0-9][a-z0-9_.-]{0,63}$/i.test(alias.value))) {
            show(general)
            alert.textContent = t(932) + ' ' + t(945)
            return
          }
          const config = {
            name: title.value,
            alias: alias.value,
            avatar: picture,
            instructions: instructions.value,
            memory: +memory.value,
            retention: retention.value,
            ttl: +ttl.value,
            policy: policy.value,
            ...picker.values,
            weekly: +weekly.value,
            five: +five.value,
            accounts: backups(),
            skills: paths(),
            plugins: pluginSettings.choices,
            grants: grants.flatMap((g) => g()),
            alerts: notices(),
            writable,
            privateFiles,
            webSearch,
          }
          const saved = await call(id ? 'save' : 'create', id, { project, config })
          dlg.close()
          await refresh()
          if (!id) open(saved.id)
          else if (active === id) void load()
        },
        'action primary',
      ),
    )
    dlg.showModal()
  }

  const effortLabels = { none: 400, minimal: 401, low: 402, medium: 403, high: 404, xhigh: 405, max: 406, ultra: 407, persistent: 1675 }

  function modelPickers(container, settings, bot, project) {
    const values = {}
    const cache = new Map()
    const formatModel = (item) => window.UtaruModelLabel(item?.label || item?.id || '')
    const formatEffort = (id) => (Object.hasOwn(effortLabels, id) ? t(effortLabels[id]) : id)
    const pickers = ['codex', 'antigravity', 'grok'].map(provider => {
      const title = provider === 'grok' ? 'Grok' : provider === 'codex' ? 'Codex' : 'Antigravity'
      const key = provider + 'Effort'
      values[provider] = settings[provider]
      values[key] = settings[key]
      const modelSelect = el('select')
      const effortSelect = el('select')
      modelSelect.setAttribute('aria-label', title + ' · ' + t(308))
      effortSelect.setAttribute('aria-label', title + ' · ' + t(309))
      const status = el('small', 'bot-muted')
      status.setAttribute('role', 'status')
      const retry = action(1061, () => load(true))
      container.append(
        box('bot-pair', field(title, modelSelect), field(309, effortSelect)),
        box('bot-line bot-model-status', status, retry),
      )

      let models = []
      let failed = []
      let hasAccounts = false
      function current() {
        const model = values[provider] ?? bot?.[provider] ?? ''
        const effort = values[key] ?? bot?.[key] ?? ''
        const variant = provider === 'antigravity' && /-(low|medium|high|xhigh|max)$/.exec(model)
        return variant ? { model: model.slice(0, variant.index), effort: effort || variant[1] } : { model, effort }
      }
      function renderPicker(busy = false) {
        const { model, effort } = current()
        const selected = models.find(item => item.id === model)
        const inherit = Boolean(bot && values[provider] === undefined && values[key] === undefined)
        const modelOptions = [['', t(839)]]
        if (bot) modelOptions.unshift(['@bot', t(1131)])
        if (!inherit && model && !selected) modelOptions.push([model, window.UtaruModelLabel(model)])
        for (const item of window.UtaruSortModels(models)) modelOptions.push([item.id, formatModel(item)])
        modelSelect.replaceChildren(...modelOptions.map(([id, label]) => new Option(label, id)))
        modelSelect.value = inherit ? '@bot' : model
        modelSelect.disabled = busy

        const defaultModel = inherit || !model
        const levels = defaultModel ? [] : selected?.efforts || []
        const effortOptions = [['', t(inherit ? 1131 : 1163)]]
        if (!defaultModel && effort && !levels.includes(effort)) effortOptions.push([effort, formatEffort(effort)])
        for (const item of window.UtaruSortEfforts(levels.map(id => ({ id })))) {
          effortOptions.push([item.id, formatEffort(item.id)])
        }
        effortSelect.replaceChildren(...effortOptions.map(([id, label]) => new Option(label, id)))
        effortSelect.value = defaultModel ? '' : effort
        effortSelect.disabled = busy || defaultModel || (!levels.length && !effort)

        const mismatch = model && (!selected || (effort && !selected.efforts.includes(effort)))
        status.textContent = busy ? t(1169) : failed.length ? t(1170, { accounts: failed.join(', ') }) :
          !models.length ? t(1171) : mismatch ? t(1172) : ''
        retry.hidden = busy || !hasAccounts || !status.textContent
        status.parentElement.hidden = !status.textContent
      }
      modelSelect.onchange = () => {
        const id = modelSelect.value
        values[provider] = id === '@bot' ? undefined : id
        values[key] = id === '@bot' ? undefined : ''
        renderPicker()
      }
      effortSelect.onchange = () => {
        if (modelSelect.value === '@bot' || !modelSelect.value) return
        values[provider] = current().model
        values[key] = effortSelect.value
        renderPicker()
      }

      renderPicker()
      let generation = 0
      async function load(refresh) {
        const request = ++generation
        const stateNow = state()
        const owner = stateNow.projects.find(p => p.name === project?.value)?.profile
        const accounts = stateNow.profiles.filter(p => p.provider === provider && !p.deleting &&
          (!project || !project.value || p.id === owner || bot.accounts?.includes(p.id)))
        renderPicker(true)
        const results = await Promise.allSettled(accounts.map(p => {
          if (refresh || !cache.has(p.id)) cache.set(p.id, call('models', null, { profile: p.id }))
          return cache.get(p.id)
        }))
        if (generation !== request) return
        const available = new Map()
        failed = []
        hasAccounts = accounts.length > 0
        results.forEach((result, index) => {
          if (result.status === 'rejected') {
            failed.push(`${accounts[index].label} (${result.reason?.code || 'UTR-117'})`)
            cache.delete(accounts[index].id)
            return
          }
          for (const item of result.value) {
            const previous = available.get(item.id)
            available.set(item.id, { ...item, efforts: [...new Set([...(previous?.efforts || []), ...item.efforts])] })
          }
        })
        models = [...available.values()]
        renderPicker(false)
      }
      return load
    })
    return { values, load: () => pickers.forEach(load => void load(false)) }
  }


  async function taskEditor(id, task, zone, updated) {
    const [info,all] = await Promise.all([call('settings',id),api('/policy')])
    zone ||= info.timezone
    const bot = info.bot
    const project = select([['',1138],...state().projects.map(p => [p.name,p.name])],task.project || '')
    const overrides = task.overrides || {}
    const advanced = el('details','bot-card')
    const custom = box('bot-fields')
    advanced.append(el('summary','',t(1130)),custom)
    const picker = modelPickers(custom, overrides, bot, project)
    advanced.ontoggle = project.onchange = () => {
      if (advanced.open) picker.load()
    }
    const instructions = input(overrides.instructions,'textarea')
    custom.append(field(1133,instructions),el('p','bot-muted',t(1150)))
    const sections = {}
    for (const [key,label] of [['skills',1134],['grants',1135],['plugins',1136]]) {
      const section = box('bot-fields')
      const original = overrides[key] ?? bot[key]
      const items = key === 'grants' ? all.catalog.tools.filter(t => bot.grants.includes(t.key)) : all.catalog[key]
      const options = items.map(item => [item.key, key === 'grants' ? window.hassLabel(t, item.key) : item.name])
      const get = choices(section,key === 'plugins' ? items.filter(p => original?.[p.key] !== false).map(p => p.key) : original,options)
      section.hidden = overrides[key] === undefined
      custom.append(check(label,!section.hidden,yes => { section.hidden = !yes }),section)
      if (key === 'grants') section.prepend(el('span','bot-muted',t(1166)))
      sections[key] = () => section.hidden ? undefined : key === 'plugins'
        ? Object.fromEntries(items.map(p => [p.key,get().includes(p.key)])) : get()
    }
    const { dlg, body, footer, alert } = dialog(task.id ? 861 : 860)
    const title = input(task.name)
    const trigger = select(
      [
        ['interval', 863],
        ['schedule', 864],
        ['once', 865],
        ['delay', 866],
        ['webhook',1145],
      ],
      task.trigger,
    )
    const service = select(
      [
        ['none', 873],
        ['github', 'GitHub'],
      ],
      task.service,
    )
    const kind = select(
      [
        ['releases', 'Releases'],
        ['issues', 'Issues'],
        ['pulls', 'Pull Requests'],
      ],
      task.kind,
    )
    const every = input(task.every || 30, 'number')
    every.min = 1
    const units = select([
      [1, 867],
      [60, 868],
      [1440, 869],
    ])
    const time = input(task.time || '10:00', 'time')
    const date = input(task.date, 'date')
    const repeat = box('bot-pair', field(937, every), field(938, units))
    const weekly = box('bot-actions')
    const weekdays = choices(
      weekly,
      task.days || [1, 2, 3, 4, 5],
      [1, 2, 3, 4, 5, 6, 0].map((day) => [
        day,
        new Date(2026, 1, 1 + day).toLocaleDateString(document.documentElement.lang, { weekday: 'short' }),
      ]),
    )
    const once = field(871, date)
    const clock = field(t(870) + ' · ' + zone, time)
    const both = box('bot-pair', once, clock)
    const source = box('bot-fields', field(874, kind))
    let enabled = task.enabled !== false
    body.append(
      field(823, title),field(856,project),
      check(907, enabled, (v) => {
        enabled = v
      }),
      field(862, trigger),
      repeat,
      both,
      weekly,
      field(872, service),
      source,
    )
    const repositories = box('bot-fields')
    function addRepo(repo = {}) {
      const row = box('bot-repo')
      const name = input(repo.name, 'text', 'owner/repository')
      const comment = input(repo.comment, 'text', t(876))
      name.setAttribute('aria-label', t(875))
      comment.setAttribute('aria-label', t(876))
      row.append(
        name,
        comment,
        action(933, () => row.remove(), 'icon-btn danger', '×'),
      )
      repositories.append(row)
    }
    for (const repo of task.repos || [{}]) addRepo(repo)
    const values = { ...task }
    const options = box('bot-fields')
    source.append(
      el('strong', '', t(875)),
      repositories,
      action(877, () => addRepo()),
      options,
    )
    const message = input(task.message, 'textarea', t(892))
    const variables = box('bot-actions')
    const hook = box('bot-fields')
    let webhook = !!task.webhook
    const enableHook = check(852,webhook,yes => { webhook = yes; layout() })
    function showHook() {
      hook.replaceChildren()
      if (!task.id) { hook.append(el('p','bot-muted',t(1137))); return }
      hook.append(el('p','bot-muted',t(948)))
      for (const [label,text] of [[924,location.origin + '/api/webhook'],[925,task.token],
          [926,JSON.stringify({task:task.id,message:t(929)},null,2)]]) {
        const value = input(text,label === 926 ? 'textarea' : label === 925 ? 'password' : 'text')
        value.readOnly = true
        hook.append(field(label,box('bot-line',value,copy(text))))
      }
      hook.append(action(855,async () => {
        if (confirm(t(923))) {
          task.token = (await call('rotate',id,{taskId:task.id})).token
          showHook()
          await updated()
        }
      }, 'action danger'))
    }
    showHook()
    body.append(field(892, message), variables,enableHook,hook,advanced)
    let events
    function sourceOptions() {
      options.replaceChildren()
      const release = kind.value === 'releases',
        issue = kind.value === 'issues'
      const actions = release
        ? [['published', '']]
        : [['opened', 881], ['closed', 882], issue ? ['reopened', 883] : ['merged', 884]]
      events = release
        ? () => ['published']
        : choices(options, task.kind === kind.value ? task.events : ['opened'], actions)
      for (const [key, label] of release
        ? [['prerelease', 878]]
        : issue
          ? [['omitBots', 885]]
          : [['omitDraft', 889]]) {
        options.append(
          check(label, values[key], (yes) => {
            values[key] = yes
          }),
        )
      }
      for (const [key, label] of release
        ? [
            ['filter', 879],
            ['ignore', 880],
          ]
        : issue
          ? [['labels', 886]]
          : [
              ['author', 887],
              ['branch', 888],
            ]) {
        const node = input(values[key])
        node.oninput = () => {
          values[key] = node.value
        }
        options.append(field(label, node))
      }
      options.append(
        check(890, values.combine, (v) => {
          values.combine = v
        }),
        check(891, values.latest, (v) => {
          values.latest = v
        }),
      )
      variables.replaceChildren()
      const fields = ['project']
      if (service.value === 'github')
        fields.push(
          'repository',
          'comment',
          'title',
          'description',
          'url',
          'author',
          'date',
          'action',
          ...(release ? ['version', 'previous_version'] : ['number']),
        )
      for (const variable of fields) {
        const text = '{{' + variable + '}}'
        variables.append(
          action(
            text,
            () => {
              message.setRangeText(text, message.selectionStart, message.selectionEnd, 'end')
              message.focus()
            },
            'action bot-variable',
          ),
        )
      }
    }
    function layout() {
      const only = trigger.value === 'webhook'
      service.parentElement.hidden = enableHook.hidden = only
      hook.hidden = !only && !webhook
      message.parentElement.hidden = variables.hidden = only
      source.hidden = only || service.value !== 'github'
      once.hidden = trigger.value !== 'once'
      weekly.hidden = trigger.value !== 'schedule'
      both.hidden = once.hidden && weekly.hidden
      repeat.hidden = only || !both.hidden
      test.hidden = source.hidden
    }
    const config = () => ({
      ...values,
      project:project.value, webhook,
      overrides:{ ...picker.values,
        instructions:instructions.value.trim(), skills:sections.skills(), plugins:sections.plugins(), grants:sections.grants() },
      name: title.value,
      enabled,
      trigger: trigger.value,
      service: service.value,
      time: time.value,
      date: date.value,
      days: weekdays(),
      every: Number(every.value) * Number(units.value),
      kind: kind.value,
      events: events(),
      message: message.value,
      repos: [...repositories.children].map((r) => ({
        name: r.children[0].value,
        comment: r.children[1].value,
      })),
    })
    const test = action(893, async () => {
      await call('test', id, { task: config() })
      alert.textContent = t(894)
    })
    footer.append(
      test,
      action(814, () => dlg.close()),
      action(
        815,
        async () => {
          if (!project.value) { alert.textContent = t(1138); return }
          if (task.id && task.project !== project.value && !confirm(t(1140))) return
          const saved = await call('task', id, { task: config(), taskId: task.id })
          if (active === id && (!task.id || taskId === task.id)) open(id,saved.taskId)
          dlg.close()
          await updated()
        },
        'action primary',
      ),
    )
    trigger.onchange = layout
    service.onchange = () => {
      layout()
      sourceOptions()
    }
    kind.onchange = sourceOptions
    layout()
    sourceOptions()
    dlg.showModal()
  }

  async function tasks(id, manual = false) {
    const { dlg, body, footer } = dialog(manual ? 813 : 806)
    let timezone
    const list = async () => {
      const data = await call('settings', id)
      timezone = data.timezone
      body.replaceChildren()
      if (!data.tasks.length) body.append(el('p', '', t(844)))
      for (const task of data.tasks) {
        const run = action(task.service === 'none' ? 813 : 922, async () => {
          await call('check', id, { taskId: task.id })
          await list()
          await refresh()
          if (manual) dlg.close()
        })
        run.hidden = !!task.archived || !!task.suspended || task.trigger === 'webhook'
        const card = box(
          'bot-card',
          el('strong', '', task.name + ' · ' + (task.project || t(1142))),
          el(
            'span',
            'bot-muted',
            [
              task.archived ? t(1139) : task.suspended ? t(1143) : task.enabled ? t(907) : t(930),
              name({ interval: 863, delay: 866, once: 865, schedule: 864, webhook:1145 }[task.trigger]),
              task.every ? t(835, { count: task.every }) : task.time,
              task.kind,
              task.repos?.map((r) => r.name).join(', '),
            ]
              .filter(Boolean)
              .join(' · '),
          ),
        )
        card.dataset.state=task.archived?'archived':task.suspended?'suspended':task.enabled?'enabled':'paused'
        const toggle = action(task.enabled ? 811 : 812, async () => {
          await call('task', id, { taskId: task.id, task: { ...task, enabled: !task.enabled } })
          await list()
        })
        const log = action(895, async () => {
          const journal = dialog(task.name + ' · ' + t(895));journal.dlg.classList.add('task-log')
          async function chunk(before) {
            const rows = await call('log', id, { taskId: task.id, before })
            for (const row of rows)
              journal.body.append(box('bot-line', el('time', '', when(row.at)), el('span', '', status(row.result))))
            if (!rows.length && !before) journal.body.append(el('p', '', t(936)))
            journal.footer.replaceChildren()
            if (rows.length === 500) journal.footer.append(action(914, () => chunk(rows.at(-1).cursor)))
          }
          await chunk()
          journal.dlg.showModal()
        })
        card.append(
          el('small', '', t(896) + ' · ' + when(task.checked) + ' · ' + status(task.result)),
          el('small', '', t(897) + ' · ' + when(task.next)),
          box('bot-actions', run),
        )
        if (!manual && !task.archived) {
          if (task.suspended && task.project) card.lastChild.append(action(812,async () => {
            await call('resumeTask',id,{taskId:task.id})
            await list()
          }))
          else if (task.project) card.lastChild.append(toggle)
          card.lastChild.append(action(921, () => taskEditor(id, task, timezone, list)))
        }
        if (!manual)
          card.lastChild.append(
            log,
            action(
              908,
              async () => {
                if (!confirm(t(task.archived ? 1149 : 1148))) return
                await call('removeTask', id, { taskId: task.id })
                await list()
              },
              'action danger',
            ),
          )
        UtaruLayout.taskCard?.(card,task);body.append(card)
      }
    }
    await list()
    if (!manual) footer.append(action(860, () => taskEditor(id, {}, timezone, list), 'action primary', '＋ ' + t(860)))
    dlg.showModal()
  }
  return { sidebar, create: () => settings(), header, open, close, sync, dragging:() => !!dragged }
}
