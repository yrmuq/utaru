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
  function avatar(n) {
    const img = el('img', 'bot-avatar')
    img.alt = ''
    img.src = '/avatars/bots/' + n + '.webp'
    return img
  }
  function dialog(title) {
    const dlg = el('dialog', 'bot-dialog')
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

  let active,
    timer,
    loading,
    last,
    feed,
    draft,
    history,
    older = [],
    more
  function close(all = false) {
    if (all) document.querySelectorAll('.bot-dialog').forEach((d) => d.close())
    if (!active) return
    active = last = loading = null
    clearInterval(timer)
    view.replaceChildren()
    view.hidden = true
    document.getElementById('empty').hidden = false
  }
  function sync() {
    if (active && !state().bots?.some((b) => b.id === active)) close()
    if (active) document.getElementById('empty').hidden = true
  }
  function row(bot) {
    const line = box('chat-row bot-row')
    line.classList.toggle('active', active === bot.id)
    const btn = control('', bot.title, () => open(bot.id), 'chat-row-btn')
    const dots = el('span', 'chat-row-indicators')
    if (bot.approval || bot.status || (bot.unread && active !== bot.id)) {
      dots.append(
        activityDot(
          bot.approval ? 'waiting' : bot.status === 'running' ? 'working' : bot.status ? 'waiting' : 'unread',
        ),
      )
    }
    btn.append(dots, avatar(bot.avatar), el('span', 'chat-row-title', bot.title))
    if (bot.paused) btn.append(el('span', 'bot-muted', 'Ⅱ'))
    btn.oncontextmenu = (e) => {
      e.preventDefault()
      menu(bot)
    }
    line.append(
      btn,
      icon(920, '⋯', () => menu(bot)),
    )
    return line
  }
  function menu(bot) {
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
      }),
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
    dlg.showModal()
  }

  function open(id) {
    activate()
    active = id
    last = null
    older = []
    more = true
    feed = box('bot-feed')
    draft = input('', 'textarea', t(912))
    draft.setAttribute('aria-label', t(912))
    const send = action(
      913,
      async () => {
        const message = draft.value
        if (!message.trim()) return
        await call('send', id, { message })
        if (active !== id) return
        if (draft.value === message) draft.value = ''
        await load()
        feed.scrollTop = feed.scrollHeight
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
    view.replaceChildren(box('bot-header'), feed, box('bot-composer', draft, send))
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
    else body.append(window.UtaruChatMarkup(text, copy))
    return box('bot-bubble' + (user ? ' bot-user' : ''), head, body)
  }
  async function load() {
    const id = active
    if (!id || loading) return
    const key = (loading = {})
    try {
      const data = await call('read', id)
      if (active !== id || loading !== key) return
      const { bot, jobs, requests } = data
      const boundary = bot.memory < 0 ? 0 : Date.now() - 60000 * bot.memory
      const signature = JSON.stringify([
        bot.updated,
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
      const nearEnd = !last || feed.scrollHeight - feed.clientHeight - feed.scrollTop < 80
      const y = feed.scrollTop
      last = signature
      view.firstElementChild.replaceChildren(
        avatar(bot.avatar),
        box(
          'bot-identity',
          el('strong', '', bot.name),
          el('span', 'bot-muted', bot.project + (bot.paused ? ' · ' + t(906) : '')),
        ),
        action(806, () => tasks(id)),
        icon(920, '⋯', () => menu({ ...bot, title: bot.name })),
      )
      history = [...older, ...jobs]
      const nodes = []
      if (more && jobs.length === 100)
        nodes.push(
          action(914, async () => {
            const { jobs: previous } = await call('read', id, { before: history[0].cursor })
            if (id !== active) return
            const height = feed.scrollHeight
            older.unshift(...previous)
            more = previous.length === 100
            last = ''
            await load()
            feed.scrollTop = feed.scrollHeight - height
          }),
        )
      if (bot.paused) nodes.push(el('p', 'bot-muted', t(947)))
      if (!history.length)
        nodes.push(box('bot-empty', avatar(bot.avatar), el('strong', '', bot.name), el('span', '', t(939))))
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
              action(915, () => grant('deny')),
              action(916, () => grant('once')),
              action(917, () => grant('always')),
            ),
          ),
        )
      }
      feed.replaceChildren(...nodes)
      feed.scrollTop = nearEnd || requests.length ? feed.scrollHeight : y
    } catch (e) {
      if (id === active) {
        report(e)
        if (e.code === 'UTR-600') close()
      }
    } finally {
      if (loading === key) loading = null
    }
  }

  async function duplicate(bot) {
    const { dlg, body, footer } = dialog(808)
    const project = select(
      state().projects.map((p) => [p.name, p.name]),
      bot.project,
    )
    const title = input(bot.title),
      alias = input('')
    body.append(el('p', '', t(857)), field(856, project), field(823, title), field(824, alias))
    footer.append(
      action(
        808,
        async () => {
          await call('duplicate', bot.id, {
            project: project.value,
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
      if (job.status !== 'running')
        card.append(
          action(814, async () => {
            await call('cancel', id, { jobId: job.id })
            card.remove()
            await refresh()
          }),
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
    project ||= bot.project
    const { dlg, body, footer, alert } = dialog(id ? 805 : 804)
    const nav = box('bot-tabs')
    body.append(nav)
    const tabs = []
    function tab(label) {
      const area = box('bot-fields')
      const button = action(label, () => show(area))
      tabs.push({ area, button })
      nav.append(button)
      body.append(area)
      return area
    }
    function show(current) {
      if (current === plugins) void pluginSettings.load()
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
      alerts = tab(821),
      hook = tab(822)
    if (id) nav.append(action(806, () => tasks(id)))
    const ids = Array.from({ length: 10 }, (_, i) => i)
    const portraits = box('bot-portraits')
    let picture = bot.avatar ?? ids.find((i) => !state().bots?.some((b) => b.avatar === i)) ?? 0
    function choose(i) {
      picture = i
      Array.from(portraits.children).forEach((btn, n) => btn.setAttribute('aria-pressed', String(n === i)))
    }
    for (const i of ids) {
      const btn = icon(t(919) + ' ' + (i + 1), '', () => choose(i))
      btn.append(avatar(i))
      portraits.append(btn)
    }
    choose(picture)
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
      portraits,
      box('bot-pair', field(823, title), field(824, alias)),
      field(825, instructions),
      box('bot-pair', field(826, memory), field(827, retention), field(828, ttl), field(829, policy)),
      note,
    )
    const codex = input(bot.codex, 'text', t(839)),
      agy = input(bot.antigravity, 'text', t(839))
    models.append(el('p', '', t(840)), field('Codex', codex), field('Antigravity', agy))
    const weekly = input(bot.weekly ?? 5, 'number'),
      five = input(bot.five ?? 15, 'number')
    for (const n of [weekly, five]) {
      n.min = 0
      n.max = 100
    }
    accounts.append(el('p', '', t(843)), box('bot-pair', field(841, weekly), field(842, five)))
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
    pinned.append(el('p', '', t(940)))
    const paths = choices(
      pinned,
      bot.skills,
      skills.map((s) => [s.path, s.name]),
    )
    let writable = bot.writable !== false
    permissions.append(
      el('p', '', t(845)),
      check(951, writable, (value) => {
        writable = value
        if (!writable && policy.value === 'worktree') {
          policy.value = 'wait'
          policy.onchange()
        }
        policy.options[2].disabled = !value
      }),
    )
    policy.options[2].disabled = !writable
    const grants = []
    for (const [label, options] of [
      [846, [['github', 'GitHub']]],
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
    let webhook = bot.webhook !== false
    const webhookFields = () => {
      hook.replaceChildren(
        check(852, webhook, (yes) => {
          webhook = yes
        }),
      )
      if (!id) {
        hook.append(el('p', '', t(928)))
        return
      }
      const url = location.origin + '/api/webhook'
      hook.append(el('p', '', t(948)))
      for (const [label, text] of [
        [924, url],
        [925, bot.token],
        [926, JSON.stringify({ project, bot: alias.value, message: t(929) }, null, 2)],
      ]) {
        const value = input(text, label === 926 ? 'textarea' : label === 925 ? 'password' : 'text')
        value.readOnly = true
        hook.append(field(label, box('bot-line', value, copy(text))))
      }
      hook.append(
        action(855, async () => {
          if (confirm(t(923))) {
            bot.token = (await call('rotate', id)).token
            webhookFields()
          }
        }),
      )
    }
    alias.addEventListener('change', webhookFields)
    webhookFields()
    show(general)
    footer.append(
      action(814, () => dlg.close()),
      action(
        id ? 815 : 804,
        async () => {
          if (!title.value.trim() || !/^[a-z0-9][a-z0-9_.-]{0,63}$/i.test(alias.value)) {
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
            codex: codex.value.trim(),
            antigravity: agy.value.trim(),
            weekly: +weekly.value,
            five: +five.value,
            accounts: backups(),
            skills: paths(),
            plugins: pluginSettings.choices,
            grants: grants.flatMap((g) => g()),
            alerts: notices(),
            webhook,
            writable,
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

  function taskEditor(id, task, zone, updated) {
    const { dlg, body, footer, alert } = dialog(task.id ? 861 : 860)
    const title = input(task.name)
    const trigger = select(
      [
        ['interval', 863],
        ['schedule', 864],
        ['once', 865],
        ['delay', 866],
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
      field(823, title),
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
        icon(933, '×', () => row.remove()),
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
    body.append(field(892, message), variables)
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
      source.hidden = service.value !== 'github'
      once.hidden = trigger.value !== 'once'
      weekly.hidden = trigger.value !== 'schedule'
      both.hidden = once.hidden && weekly.hidden
      repeat.hidden = !both.hidden
      test.hidden = source.hidden
    }
    const config = () => ({
      ...values,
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
          await call('task', id, { task: config(), taskId: task.id })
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
        const card = box(
          'bot-card',
          el('strong', '', task.name),
          el(
            'span',
            'bot-muted',
            [
              task.enabled ? t(907) : t(930),
              name({ interval: 863, delay: 866, once: 865, schedule: 864 }[task.trigger]),
              task.every ? t(835, { count: task.every }) : task.time,
              task.kind,
              task.repos?.map((r) => r.name).join(', '),
            ]
              .filter(Boolean)
              .join(' · '),
          ),
        )
        const toggle = action(task.enabled ? 811 : 812, async () => {
          await call('task', id, { taskId: task.id, task: { ...task, enabled: !task.enabled } })
          await list()
        })
        const log = action(895, async () => {
          const journal = dialog(task.name + ' · ' + t(895))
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
        if (!manual)
          card.lastChild.append(
            toggle,
            action(921, () => taskEditor(id, task, timezone, list)),
            log,
            action(
              908,
              async () => {
                if (!confirm(t(909))) return
                await call('removeTask', id, { taskId: task.id })
                await list()
              },
              'action danger',
            ),
          )
        body.append(card)
      }
    }
    await list()
    if (!manual) footer.append(action(860, () => taskEditor(id, {}, timezone, list), 'action primary', '＋ ' + t(860)))
    dlg.showModal()
  }
  return { row, open, close, sync, create: (project) => settings(project).catch(report) }
}
