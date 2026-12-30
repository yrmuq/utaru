'use strict'

window.UtaruGitHubProjects = function ({
  api,
  t,
  errorText,
  element: el,
  control,
  renderApp,
  openVault,
  onSelect,
}) {
  const sidebarEl = document.getElementById('projects-sidebar')
  const viewEl = document.getElementById('projects-view')
  const filterBtn = document.getElementById('github-repo-filter')
  const filterArchived = document.getElementById('github-filter-archived')
  const filterShared = document.getElementById('github-filter-shared')

  let isActive = false
  let selectedRepo = null // null = "All projects", string = "owner/repo"
  let showArchived = false
  let showShared = false
  let overviewAllStatuses = false
  let login = ''
  let repos = []
  let reposLoaded = false
  let reposLoading = false
  let reposError = null
  let reposGen = 0
  let overviewGen = 0
  const checkedAt = new Map()
  let repoGen = 0

  const overviewCache = new Map() // key `${repo}:${state}` -> { status: 'loading'|'ready'|'error', data, error }
  const openSections = new Set() // `${repo}:${kind}`
  const repoColumns = new Map() // repo -> { issues: colState, pulls: colState, actions: colState }

  const statusOrder = {
    issues: { open: 0, closed: 1 },
    pulls: { open: 0, draft: 1, merged: 2, closed: 3 },
    actions: { in_progress: 0, queued: 1, failure: 2, success: 3, cancelled: 4, other: 5 },
  }

  const statusTextId = {
    open: 1190,
    closed: 1191,
    merged: 1192,
    draft: 1193,
    success: 1194,
    failure: 1195,
    in_progress: 1196,
    cancelled: 1197,
    queued: 1198,
  }

  const call = (action, fields = {}) => api('/github/projects', { action, ...fields })
  const box = (cls, ...nodes) => {
    const node = el('div', cls)
    node.append(...nodes)
    return node
  }
  const when = value => (value ? new Date(value).toLocaleString(document.documentElement.lang || undefined, {
    dateStyle: 'short', timeStyle: 'short',
  }) : '')
  const statusLabel = status => (statusTextId[status] ? t(statusTextId[status]) : status || '—')
  const statusBadge = status => {
    const badge = el('span', `gh-badge gh-status-${status || 'other'}`, statusLabel(status))
    return badge
  }
  const statusDot = status => el('span', `gh-dot gh-status-${status || 'other'}`)

  async function readProject(action, fields, current) {
    let partial
    try {
      const data = await call(action, fields)
      if (!data.actionsError || !current()) return data
      partial = data
    } catch (error) {
      if (!current() || (error.code && !['UTR-609', 'UTR-610'].includes(error.code))) throw error
    }
    await new Promise(resolve => setTimeout(resolve, 600))
    if (!current()) return partial
    try {
      return await call(action, partial ? { ...fields, refresh: false } : fields)
    } catch (error) {
      if (partial && (!error.code || ['UTR-609', 'UTR-610'].includes(error.code))) return partial
      throw error
    }
  }

  function checkError(error, key) {
    const message = t(1420, { error: errorText(error) })
    const last = checkedAt.get(key)
    return last ? message + ' ' + t(1419, { time: when(last) }) : message
  }

  function copyButton(text) {
    const btn = control(t(853), t(853), async e => {
      const target = e.currentTarget
      await navigator.clipboard.writeText(text)
      target.textContent = t(854)
      setTimeout(() => { target.textContent = t(853) }, 1300)
    }, 'action')
    return btn
  }

  function syncFilterButton() {
    if (filterArchived) filterArchived.checked = showArchived
    if (filterShared) filterShared.checked = showShared
    filterBtn?.setAttribute('aria-pressed', String(showArchived || showShared))
  }

  function makeColumnState() {
    return {
      items: [],
      page: 0,
      hasMore: false,
      loadingGen: null,
      loaded: false,
      error: null,
      statusFilter: 'all',
      sortBy: 'date',
    }
  }

  function getRepoColumns(repo) {
    if (!repoColumns.has(repo)) {
      repoColumns.set(repo, {
        issues: makeColumnState(),
        pulls: makeColumnState(),
        actions: makeColumnState(),
      })
    }
    return repoColumns.get(repo)
  }

  function overviewKey(repo) {
    return `${repo}:${overviewAllStatuses ? 'all' : 'open'}`
  }

  async function loadRepos(refresh = false) {
    const gen = ++reposGen
    overviewGen++
    reposLoading = true
    reposError = null
    if (refresh) {
      overviewCache.clear()
      repoColumns.clear()
    }
    renderSidebar()
    renderWorkspace()
    try {
      const res = await readProject('repos', { archived: showArchived, shared: showShared, refresh }, () => gen === reposGen)
      if (gen !== reposGen) return
      login = res.login || ''
      repos = res.repos || []
      reposLoaded = true
      if (selectedRepo && !repos.some(r => r.fullName === selectedRepo)) {
        selectedRepo = null
      }
    } catch (error) {
      if (gen !== reposGen) return
      reposError = error
    } finally {
      if (gen === reposGen) {
        reposLoading = false
        renderSidebar()
        renderWorkspace()
        renderApp()
      }
    }
    if (!reposError && isActive) {
      if (selectedRepo) void loadSingleRepo(selectedRepo, refresh)
      else void startOverviewQueue(refresh)
    }
  }

  async function startOverviewQueue(refresh = false) {
    const gen = ++overviewGen
    const state = overviewAllStatuses ? 'all' : 'open'
    const targets = repos.map(r => r.fullName).filter(fullName => {
      const key = `${fullName}:${state}`
      const existing = overviewCache.get(key)
      return refresh || existing?.status !== 'ready' || existing.data.actionsError
    })
    for (const fullName of targets) {
      overviewCache.set(`${fullName}:${state}`, { status: 'loading' })
    }
    renderWorkspace()

    let index = 0
    let rateLimited = false
    const workers = Array.from({ length: Math.min(2, targets.length) }, async () => {
      while (index < targets.length && gen === overviewGen && isActive && !selectedRepo && !rateLimited) {
        const repoName = targets[index++]
        const key = `${repoName}:${state}`
        try {
          const data = await readProject('overview', { repo: repoName, state, refresh }, () => gen === overviewGen)
          if (gen !== overviewGen) return
          if (!data.actionsError) checkedAt.set(key, Date.now())
          overviewCache.set(key, { status: 'ready', data })
          renderOverviewCard(repoName)
          if (data.rateLimit?.remaining !== null && data.rateLimit?.remaining < 60) {
            await new Promise(resolve => setTimeout(resolve, 600))
          } else {
            await new Promise(resolve => setTimeout(resolve, 160))
          }
        } catch (error) {
          if (gen !== overviewGen) return
          overviewCache.set(key, { status: 'error', error })
          renderOverviewCard(repoName)
          if (error?.code === 'UTR-608' || error?.code === 'UTR-607') {
            rateLimited = true
            reposError = error
            renderWorkspace()
            return
          }
          await new Promise(resolve => setTimeout(resolve, 250))
        }
      }
    })
    await Promise.all(workers)
  }

  async function loadColumnPage(repo, kind, page = 1, refresh = false) {
    const cols = getRepoColumns(repo)
    const col = cols[kind]
    const gen = repoGen
    if (col.loadingGen === gen) return
    col.loadingGen = gen
    col.error = null
    if (page === 1) {
      col.loaded = false
      col.items = []
      col.hasMore = false
    }
    renderWorkspace()
    try {
      const res = await readProject('items', { repo, kind, page, refresh }, () => gen === repoGen)
      if (gen !== repoGen) return
      checkedAt.set(repo + ':' + kind, Date.now())
      const seen = new Set(col.items.map(item => item.id))
      for (const item of res.items || []) {
        if (!seen.has(item.id)) {
          seen.add(item.id)
          col.items.push(item)
        }
      }
      col.page = res.page || page
      col.hasMore = Boolean(res.hasMore)
      col.loaded = true
    } catch (error) {
      if (gen !== repoGen) return
      col.error = error
    } finally {
      if (col.loadingGen === gen) col.loadingGen = null
      if (gen === repoGen) renderWorkspace()
    }
  }

  function loadSingleRepo(repo, refresh = false) {
    repoGen += 1
    const cols = getRepoColumns(repo)
    const kinds = ['issues', 'pulls', 'actions']
    for (const kind of kinds) {
      if (refresh || !cols[kind].loaded) {
        void loadColumnPage(repo, kind, 1, refresh)
      }
    }
  }

  function renderSidebar() {
    if (!sidebarEl) return
    sidebarEl.replaceChildren()
    if (!isActive) return

    const allRow = box('chat-row gh-sidebar-row')
    allRow.classList.toggle('active', selectedRepo === null)
    const allBtn = control('', t(1179), () => selectRepo(null), 'chat-row-btn')
    allBtn.append(el('span', 'chat-row-title gh-all-label', t(1179)))
    allRow.append(allBtn)
    sidebarEl.append(allRow)

    if (reposLoading && !reposLoaded) {
      sidebarEl.append(el('div', 'sidebar-empty', t(1206)))
      return
    }
    if (reposError?.code === 'UTR-607') {
      const wrap = box('gh-sidebar-notice', el('p', '', t(1187)), control(t(1188), t(1188), openVault, 'action primary'))
      sidebarEl.append(wrap)
      return
    }
    if (!repos.length) {
      sidebarEl.append(el('div', 'sidebar-empty', reposError ? errorText(reposError) : t(1186)))
      return
    }

    for (const repo of repos) {
      const row = box('chat-row gh-sidebar-row')
      row.classList.toggle('active', selectedRepo === repo.fullName)
      const label = showShared && login && repo.owner.toLowerCase() !== login.toLowerCase()
        ? repo.fullName : repo.name
      const btn = control('', repo.fullName, () => selectRepo(repo.fullName), 'chat-row-btn')
      const titleNode = el('span', 'chat-row-title', label)
      titleNode.title = repo.fullName
      btn.append(titleNode)
      if (repo.archived) btn.append(el('span', 'chat-row-meta', t(1207)))
      else if (repo.private) btn.append(el('span', 'chat-row-meta', t(1208)))
      row.append(btn)
      sidebarEl.append(row)
    }
  }

  function countBadge(kind, items, ready, allItems = items) {
    const badge = el('span', 'gh-count', ready ? String(items.length) : '…')
    if (!ready) return badge
    if (kind === 'actions') {
      const latest = [...(allItems || [])].sort(
        (a, b) => Date.parse(b.createdAt || b.updatedAt || 0) - Date.parse(a.createdAt || a.updatedAt || 0),
      )[0]
      if (latest?.status === 'failure') badge.dataset.tone = 'danger'
    } else if ((kind === 'issues' || kind === 'pulls') && items.length > 0) {
      badge.dataset.tone = 'warn'
    }
    return badge
  }

  function buildOverviewCard(repo) {
    const card = el('article', 'gh-repo-card')
    card.dataset.repo = repo.fullName
    const head = box('gh-card-head')
    const titleBtn = control('', repo.fullName, () => selectRepo(repo.fullName), 'gh-repo-title')
    const displayName = showShared && login && repo.owner.toLowerCase() !== login.toLowerCase() ? repo.fullName : repo.name
    titleBtn.append(el('strong', '', displayName))
    titleBtn.title = repo.fullName
    head.append(titleBtn)
    if (repo.archived) head.append(el('span', 'gh-tag', t(1207)))
    else if (repo.private) head.append(el('span', 'gh-tag', t(1208)))
    card.append(head)

    const entry = overviewCache.get(overviewKey(repo.fullName))
    const state = entry?.status || 'loading'

    const sections = [
      ['issues', 'Issues', 'issue', entry?.data?.issues || []],
      ['pulls', 'Pull Requests', 'pull', entry?.data?.pulls || []],
      ['actions', 'Actions', 'action', entry?.data?.actions || []],
    ]

    for (const [kind, heading, detailKind, items] of sections) {
      const error = entry?.error || (kind === 'actions' && entry?.data?.actionsError && { code: entry.data.actionsError })
      const details = el('details', 'gh-section')
      const secKey = `${repo.fullName}:${kind}`
      details.open = openSections.has(secKey)
      details.addEventListener('toggle', () => {
        if (details.open) openSections.add(secKey)
        else openSections.delete(secKey)
      })
      const badge = error ? el('span', 'gh-count', '!') : countBadge(kind, items, state === 'ready')
      const summary = el('summary', 'gh-section-summary')
      summary.append(el('span', '', heading), badge)
      details.append(summary)

      const list = box('gh-section-list')
      if (state === 'loading') {
        list.append(el('div', 'gh-empty-inline', t(1206)))
      } else if (error) {
        list.append(el('div', 'gh-error-inline', checkError(error, overviewKey(repo.fullName))))
      } else if (!items.length) {
        list.append(el('div', 'gh-empty-inline', t(1205)))
      } else {
        for (const item of items) {
          const itemBtn = control('', item.title || item.name, () => void openPreview(repo.fullName, detailKind, item), 'gh-item-row')
          itemBtn.append(statusDot(item.status))
          const text = detailKind === 'action'
            ? (item.title || item.name)
            : `#${item.number} ${item.title}`
          const labelSpan = el('span', 'gh-item-text', text)
          labelSpan.title = text
          itemBtn.append(labelSpan)
          if (detailKind === 'action' && item.branch) {
            itemBtn.append(el('span', 'gh-item-meta', item.branch))
          } else if (detailKind !== 'action' && item.status !== 'open') {
            itemBtn.append(statusBadge(item.status))
          }
          list.append(itemBtn)
        }
      }
      details.append(list)
      card.append(details)
    }

    return card
  }

  function renderOverviewCard(fullName) {
    if (!isActive || selectedRepo !== null) return
    const existing = viewEl.querySelector(`.gh-repo-card[data-repo="${CSS.escape(fullName)}"]`)
    const repo = repos.find(r => r.fullName === fullName)
    if (!existing || !repo) return
    existing.replaceWith(buildOverviewCard(repo))
  }

  function filterAndSort(items, kind, col) {
    let list = col.statusFilter === 'all' ? [...items] : items.filter(item => item.status === col.statusFilter)
    if (col.sortBy === 'status') {
      const order = statusOrder[kind] || {}
      list.sort((a, b) => {
        const diff = (order[a.status] ?? 99) - (order[b.status] ?? 99)
        if (diff !== 0) return diff
        return Date.parse(b.updatedAt || b.createdAt || 0) - Date.parse(a.updatedAt || a.createdAt || 0)
      })
    } else {
      list.sort((a, b) => Date.parse(b.updatedAt || b.createdAt || 0) - Date.parse(a.updatedAt || a.createdAt || 0))
    }
    return list
  }

  function renderSingleRepoView(repoName) {
    const cols = getRepoColumns(repoName)
    const grid = box('gh-repo-columns')
    const specs = [
      ['issues', 'Issues', 'issue', [
        ['all', 1189], ['open', 1190], ['closed', 1191],
      ]],
      ['pulls', 'Pull Requests', 'pull', [
        ['all', 1189], ['open', 1190], ['draft', 1193], ['merged', 1192], ['closed', 1191],
      ]],
      ['actions', 'Actions', 'action', [
        ['all', 1189], ['in_progress', 1196], ['queued', 1198], ['success', 1194], ['failure', 1195], ['cancelled', 1197],
      ]],
    ]

    for (const [kind, heading, detailKind, filterOptions] of specs) {
      const col = cols[kind]
      const visible = filterAndSort(col.items, kind, col)
      const column = el('section', 'gh-column')

      const colHead = box('gh-column-head', el('strong', '', heading), countBadge(kind, visible, col.loaded, col.items))
      const filterSelect = el('select', 'gh-column-select')
      filterSelect.setAttribute('aria-label', `${heading} · ${t(1189)}`)
      for (const [val, labelId] of filterOptions) filterSelect.add(new Option(t(labelId), val))
      filterSelect.value = col.statusFilter
      filterSelect.onchange = () => {
        col.statusFilter = filterSelect.value
        renderWorkspace()
      }

      const sortSelect = el('select', 'gh-column-select')
      sortSelect.setAttribute('aria-label', `${heading} · ${t(1199)}`)
      sortSelect.add(new Option(t(1200), 'date'))
      sortSelect.add(new Option(t(1199), 'status'))
      sortSelect.value = col.sortBy
      sortSelect.onchange = () => {
        col.sortBy = sortSelect.value
        renderWorkspace()
      }

      const controls = box('gh-column-controls', filterSelect, sortSelect)
      const list = box('gh-column-list')

      if (col.error) {
        list.append(el('p', 'gh-error-inline', checkError(col.error, repoName + ':' + kind)))
      } else if (col.loadingGen === repoGen && !col.items.length) {
        list.append(el('p', 'gh-empty-inline', t(1206)))
      } else if (!visible.length) {
        list.append(el('p', 'gh-empty-inline', t(1205)))
      } else {
        for (const item of visible) {
          const card = control('', item.title || item.name, () => void openPreview(repoName, detailKind, item), 'gh-col-item')
          const top = box('gh-col-item-top', statusBadge(item.status))
          if (item.number) top.append(el('span', 'gh-item-meta', '#' + item.number))
          const timeText = when(item.updatedAt || item.createdAt)
          if (timeText) top.append(el('span', 'gh-item-time', timeText))
          card.append(top, el('div', 'gh-col-item-title', item.title || item.name))

          const subParts = []
          if (detailKind === 'action') {
            if (item.name && item.name !== item.title) subParts.push(item.name)
            if (item.branch) subParts.push(item.branch)
            if (item.actor) subParts.push(item.actor)
          } else {
            if (item.author) subParts.push(item.author)
            if (detailKind === 'pull' && item.headRef && item.baseRef) subParts.push(`${item.headRef} → ${item.baseRef}`)
          }
          if (subParts.length) card.append(el('div', 'gh-col-item-sub', subParts.join(' · ')))
          if (item.labels?.length) {
            const labels = box('gh-labels')
            for (const lbl of item.labels.slice(0, 4)) labels.append(el('span', 'gh-label-pill', lbl.name))
            card.append(labels)
          }
          list.append(card)
        }
      }

      if (col.hasMore) {
        const more = control(col.loadingGen === repoGen ? t(1206) : t(1201), t(1201), () => void loadColumnPage(repoName, kind, col.page + 1), 'action gh-load-more')
        more.disabled = col.loadingGen === repoGen
        list.append(more)
      }

      column.append(colHead, controls, list)
      grid.append(column)
    }

    viewEl.replaceChildren(grid)
  }

  function renderWorkspace() {
    if (!viewEl || !isActive) return
    if (reposError?.code === 'UTR-607') {
      viewEl.replaceChildren(
        box('gh-state-card',
          el('p', '', t(1187)),
          control(t(1188), t(1188), openVault, 'action primary'),
        ),
      )
      return
    }
    if (reposLoading && !reposLoaded) {
      viewEl.replaceChildren(box('gh-state-card', el('p', '', t(1206))))
      return
    }
    if (!repos.length) {
      viewEl.replaceChildren(
        box('gh-state-card',
          el('p', '', reposError ? errorText(reposError) : t(1186)),
          control(t(1061), t(1061), () => void loadRepos(true), 'action'),
        ),
      )
      return
    }
    if (selectedRepo) {
      renderSingleRepoView(selectedRepo)
      return
    }
    const nodes = []
    if (reposError) {
      nodes.push(el('div', 'gh-banner-error', errorText(reposError)))
    }
    const grid = box('gh-overview-grid', ...repos.map(buildOverviewCard))
    nodes.push(grid)
    viewEl.replaceChildren(...nodes)
  }

  async function openPreview(repoName, kind, summaryItem) {
    const dlg = el('dialog', 'bot-dialog gh-preview-dialog')
    const titleText = summaryItem.number
      ? `#${summaryItem.number} ${summaryItem.title || summaryItem.name || ''}`
      : (summaryItem.title || summaryItem.name || repoName)
    dlg.setAttribute('aria-label', titleText)
    const heading = box(
      'bot-line bot-heading',
      box('gh-preview-title', statusBadge(summaryItem.status), el('h2', '', titleText)),
      control('×', t(918), () => dlg.close(), 'icon-btn'),
    )
    const body = box('bot-fields gh-preview-body', el('p', 'bot-muted', t(1206)))
    const footer = el('footer')
    if (summaryItem.url && summaryItem.url.startsWith('https://github.com/')) {
      const link = el('a', 'action primary', t(1185) + ' ↗')
      link.href = summaryItem.url
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      footer.append(link)
    }
    footer.append(control(t(918), t(918), () => dlg.close(), 'action'))
    dlg.append(heading, body, footer)
    dlg.onclose = () => dlg.remove()
    document.body.append(dlg)
    dlg.showModal()

    const id = kind === 'action' ? summaryItem.id : summaryItem.number
    try {
      const { item } = await call('detail', { repo: repoName, kind, id })
      if (!dlg.open) return
      const nodes = []
      const metaParts = [repoName]
      if (kind === 'action') {
        if (item.name) metaParts.push(item.name)
        if (item.branch) metaParts.push(item.branch)
        if (item.sha) metaParts.push(item.sha)
        if (item.event) metaParts.push(item.event)
        if (item.actor) metaParts.push(item.actor)
      } else {
        if (item.author) metaParts.push(item.author)
        if (kind === 'pull' && item.headRef && item.baseRef) metaParts.push(`${item.headRef} → ${item.baseRef}`)
        if (kind === 'pull' && (item.changedFiles || item.additions || item.deletions)) {
          metaParts.push(`+${item.additions} / -${item.deletions} (${item.changedFiles})`)
        }
      }
      if (item.createdAt) metaParts.push(when(item.createdAt))
      nodes.push(el('div', 'gh-preview-meta', metaParts.join(' · ')))

      if (item.labels?.length) {
        const labels = box('gh-labels')
        for (const lbl of item.labels) labels.append(el('span', 'gh-label-pill', lbl.name))
        nodes.push(labels)
      }

      if (kind === 'action') {
        nodes.push(el('strong', '', `${t(1203)} (${item.jobs?.length || 0})`))
        if (!item.jobs?.length) {
          nodes.push(el('p', 'bot-muted', t(1205)))
        } else {
          for (const job of item.jobs) {
            const jobCard = el('details', 'bot-card gh-job-card')
            jobCard.open = job.status === 'failure' || job.status === 'in_progress'
            const jobSum = el('summary', 'gh-job-summary')
            jobSum.append(statusDot(job.status), el('strong', '', job.name), statusBadge(job.status))
            jobCard.append(jobSum)
            if (job.steps?.length) {
              const steps = box('gh-steps')
              for (const step of job.steps) {
                steps.append(box('gh-step', statusDot(step.status), el('span', '', step.name)))
              }
              jobCard.append(steps)
            }
            nodes.push(jobCard)
          }
        }
      } else {
        const markdown = box('bot-card gh-markdown-card')
        const mdBody = el('div', 'web-message-body')
        if (item.body?.trim()) mdBody.append(window.UtaruChatMarkup(item.body, copyButton))
        else mdBody.append(el('p', 'bot-muted', t(1204)))
        markdown.append(mdBody)
        nodes.push(markdown)

        if (item.comments?.length) {
          nodes.push(el('strong', '', `${t(1202)} (${item.comments.length})`))
          for (const comment of item.comments) {
            const cBody = el('div', 'web-message-body')
            cBody.append(window.UtaruChatMarkup(comment.body || '', copyButton))
            nodes.push(box(
              'bot-card gh-comment-card',
              box('bot-line', el('strong', '', comment.author), el('time', 'bot-muted', when(comment.createdAt))),
              cBody,
            ))
          }
        }
      }
      body.replaceChildren(...nodes)
    } catch (error) {
      if (dlg.open) body.replaceChildren(el('p', 'bot-error', errorText(error)))
    }
  }

  function selectRepo(repoFullName) {
    selectedRepo = repoFullName
    overviewGen += 1
    renderSidebar()
    renderWorkspace()
    renderApp()
    onSelect?.()
    if (selectedRepo) void loadSingleRepo(selectedRepo, false)
    else void startOverviewQueue(false)
  }

  function refreshCurrent() {
    if (!isActive) return
    if (!reposLoaded || reposError) {
      void loadRepos(true)
    } else if (selectedRepo) {
      void loadSingleRepo(selectedRepo, true)
    } else {
      void loadRepos(true)
    }
  }

  function enter() {
    if (isActive) return
    isActive = true
    syncFilterButton()
    if (sidebarEl) sidebarEl.hidden = false
    if (viewEl) viewEl.hidden = false
    renderSidebar()
    renderWorkspace()
    if (!reposLoaded || reposError) {
      void loadRepos(false)
    } else if (selectedRepo) {
      void loadSingleRepo(selectedRepo, false)
    } else {
      void startOverviewQueue(false)
    }
  }

  function leave() {
    if (!isActive) return
    isActive = false
    overviewGen += 1
    repoGen += 1
    if (reposLoading) {
      reposGen++
      reposLoading = reposLoaded = false
    }
    if (sidebarEl) sidebarEl.hidden = true
    if (viewEl) viewEl.hidden = true
  }

  function header() {
    if (!isActive) return null
    const actions = []
    if (!selectedRepo) {
      const statusBtn = control(
        overviewAllStatuses ? t(1189) : t(1184),
        t(1183),
        () => {
          overviewAllStatuses = !overviewAllStatuses
          overviewGen += 1
          renderApp()
          renderWorkspace()
          void startOverviewQueue(false)
        },
        'action' + (overviewAllStatuses ? ' primary' : ''),
      )
      statusBtn.setAttribute('aria-pressed', String(overviewAllStatuses))
      actions.push(statusBtn)
    }
    actions.push(control('↻', t(1061), refreshCurrent, 'icon-btn'))
    return {
      title: selectedRepo || t(1179),
      actions,
    }
  }

  function rerender() {
    if (!isActive) return
    renderSidebar()
    renderWorkspace()
  }

  if (filterArchived) {
    filterArchived.onchange = () => {
      showArchived = filterArchived.checked
      syncFilterButton()
      if (isActive) void loadRepos(false)
    }
  }
  if (filterShared) {
    filterShared.onchange = () => {
      showShared = filterShared.checked
      syncFilterButton()
      if (isActive) void loadRepos(false)
    }
  }

  return {
    active: () => isActive,
    enter,
    leave,
    header,
    rerender,
  }
}
