import { Fault } from './fault.mjs'

const repoPattern = /^[\w.-]+\/[\w.-]+$/
const cacheLimit = 256
const maxConcurrent = 3

function validRepo(value) {
  if (typeof value !== 'string' || value.length > 160 || !repoPattern.test(value) || value.includes('..')) {
    throw new Fault('UTR-609', 'Cannot read this GitHub repository.', 400)
  }
  return value
}

function validInt(value, max = Number.MAX_SAFE_INTEGER) {
  const num = Number(value)
  if (!Number.isSafeInteger(num) || num < 1 || num > max) {
    throw new Fault('UTR-609', 'Cannot read this GitHub repository.', 400)
  }
  return num
}

function labelList(labels) {
  return Array.isArray(labels)
    ? labels.filter(item => item?.name).map(item => ({ name: String(item.name), color: typeof item.color === 'string' ? item.color : '' }))
    : []
}

function mapIssue(item) {
  return {
    id: item.id,
    number: item.number,
    title: item.title || '',
    status: item.state === 'closed' ? 'closed' : 'open',
    author: item.user?.login || '',
    labels: labelList(item.labels),
    commentsCount: item.comments ?? 0,
    createdAt: item.created_at || '',
    updatedAt: item.updated_at || '',
    url: item.html_url || '',
  }
}

function mapPull(item) {
  const status = item.merged_at ? 'merged' : item.state === 'closed' ? 'closed' : item.draft ? 'draft' : 'open'
  return {
    id: item.id,
    number: item.number,
    title: item.title || '',
    status,
    draft: Boolean(item.draft),
    author: item.user?.login || '',
    labels: labelList(item.labels),
    headRef: item.head?.ref || '',
    baseRef: item.base?.ref || '',
    createdAt: item.created_at || '',
    updatedAt: item.updated_at || '',
    mergedAt: item.merged_at || '',
    url: item.html_url || '',
  }
}

function actionStatus(status, conclusion) {
  if (['queued', 'waiting', 'pending', 'requested'].includes(status)) return 'queued'
  if (status && status !== 'completed') return 'in_progress'
  if (conclusion === 'success') return 'success'
  if (['failure', 'timed_out', 'action_required', 'startup_failure'].includes(conclusion)) return 'failure'
  if (['cancelled', 'skipped'].includes(conclusion)) return 'cancelled'
  return 'other'
}

function mapAction(item) {
  return {
    id: item.id,
    number: item.run_number || 0,
    name: item.name || item.display_title || '',
    title: item.display_title || item.name || '',
    status: actionStatus(item.status, item.conclusion),
    rawStatus: item.status || '',
    conclusion: item.conclusion || '',
    branch: item.head_branch || '',
    event: item.event || '',
    actor: item.actor?.login || '',
    sha: typeof item.head_sha === 'string' ? item.head_sha.slice(0, 7) : '',
    createdAt: item.created_at || '',
    updatedAt: item.updated_at || '',
    url: item.html_url || '',
  }
}

function mapComment(item) {
  return {
    id: item.id,
    author: item.user?.login || '',
    body: (item.body || '').slice(0, 32000),
    createdAt: item.created_at || '',
    updatedAt: item.updated_at || '',
    url: item.html_url || '',
  }
}

export class GitHubProjects {
  #cache = new Map()
  #token
  #resume = 0
  #remaining = null
  #active = 0
  #queue = []

  constructor(github, request = fetch) {
    this.github = github
    this.request = request
  }

  async #tokenOrFail() {
    const token = await this.github.token()
    if (this.#token !== token) {
      this.#cache.clear()
      this.#token = token
      this.#resume = 0
      this.#remaining = null
    }
    if (!token) throw new Fault('UTR-607', 'Connect GitHub in Integrations first.', 409)
    return token
  }

  async #withLimit(fn) {
    if (this.#active >= maxConcurrent) {
      await new Promise(resolve => this.#queue.push(resolve))
    }
    this.#active += 1
    try {
      return await fn()
    } finally {
      this.#active -= 1
      const next = this.#queue.shift()
      if (next) next()
    }
  }

  async #fetchJson(url, token, { refresh = false, ttl = 30_000 } = {}) {
    const ensureCurrent = () => {
      if (this.#token !== token) throw new Fault('UTR-607', 'GitHub account changed.', 409)
    }
    ensureCurrent()
    const cached = this.#cache.get(url)
    if (cached?.pending) return cached.pending
    if (!refresh && cached && cached.until > Date.now()) return cached
    if (this.#resume > Date.now()) throw new Fault('UTR-608', 'GitHub request limit reached.', 429)

    const pending = this.#withLimit(async () => {
      ensureCurrent()
      if (this.#resume > Date.now()) throw new Fault('UTR-608', 'GitHub request limit reached.', 429)
      const headers = {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      }
      if (cached?.etag) headers['If-None-Match'] = cached.etag
      const response = await this.request(url, { headers, redirect: 'error', signal: AbortSignal.timeout(20_000) })
      ensureCurrent()
      const rem = response.headers.get('x-ratelimit-remaining')
      if (rem !== null && /^\d+$/.test(rem)) this.#remaining = Number(rem)
      const until = Date.now() + ttl
      if (response.status === 304 && cached?.data !== undefined) {
        return { ...cached, until }
      }
      if (response.status === 429 || (response.status === 403 && rem === '0')) {
        this.#resume = Math.max(
          Date.now() + (Number(response.headers.get('retry-after')) || 60) * 1000,
          Number(response.headers.get('x-ratelimit-reset')) * 1000 || 0,
        )
        throw new Fault('UTR-608', 'GitHub request limit reached.', 429)
      }
      if (response.status === 401) throw new Fault('UTR-607', 'Connect GitHub in Integrations first.', 409)
      if (!response.ok) throw new Fault('UTR-609', 'Cannot read this GitHub repository.', 502)
      const data = await response.json()
      return {
        data,
        etag: response.headers.get('etag'),
        more: /rel="next"/.test(response.headers.get('link') || ''),
        until,
      }
    })

    this.#cache.set(url, { ...(cached || {}), pending })
    try {
      const result = await pending
      ensureCurrent()
      if (this.#cache.get(url)?.pending === pending) {
        this.#cache.set(url, result)
        if (this.#cache.size > cacheLimit) this.#cache.delete(this.#cache.keys().next().value)
      }
      return result
    } catch (error) {
      if (this.#cache.get(url)?.pending === pending) {
        if (cached?.data !== undefined) this.#cache.set(url, { ...cached, until: 0, pending: undefined })
        else this.#cache.delete(url)
      }
      if (error instanceof Fault) throw error
      throw new Fault('UTR-610', 'GitHub did not respond. Retrying later.', 503)
    }
  }

  #rateMeta() {
    return {
      remaining: this.#remaining,
      limitedUntil: this.#resume > Date.now() ? this.#resume : 0,
    }
  }

  async repos({ archived = false, shared = false, refresh = false } = {}) {
    const token = await this.#tokenOrFail()
    const user = await this.#fetchJson('https://api.github.com/user', token, { refresh, ttl: 60_000 })
    const login = typeof user.data?.login === 'string' ? user.data.login : ''
    const affiliation = shared ? 'owner,collaborator,organization_member' : 'owner'
    const items = new Map()
    for (let page = 1; ; page++) {
      const url = `https://api.github.com/user/repos?affiliation=${affiliation}&sort=updated&direction=desc&per_page=100&page=${page}`
      const res = await this.#fetchJson(url, token, { refresh, ttl: 45_000 })
      if (!Array.isArray(res.data)) throw new Fault('UTR-609', 'Cannot read this GitHub repository.', 502)
      const before = items.size
      for (const repo of res.data) {
        if (repo?.full_name && !items.has(repo.full_name)) items.set(repo.full_name, repo)
      }
      if (!res.more) break
      if (items.size === before) throw new Fault('UTR-609', 'GitHub returned a repeated page.', 502)
    }
    const repos = []
    for (const repo of items.values()) {
      if (!archived && repo.archived) continue
      repos.push({
        fullName: repo.full_name,
        name: repo.name || repo.full_name.split('/').at(-1),
        owner: repo.owner?.login || repo.full_name.split('/')[0],
        private: Boolean(repo.private),
        archived: Boolean(repo.archived),
        fork: Boolean(repo.fork),
        description: repo.description || '',
        url: repo.html_url || '',
        updatedAt: repo.pushed_at || repo.updated_at || '',
        defaultBranch: repo.default_branch || '',
        openIssuesCount: repo.open_issues_count ?? 0,
      })
    }
    return { login, repos, rateLimit: this.#rateMeta() }
  }

  async overview(repoName, { state = 'open', refresh = false } = {}) {
    const repo = validRepo(repoName)
    const token = await this.#tokenOrFail()
    const filterState = state === 'all' ? 'all' : 'open'
    const base = `https://api.github.com/repos/${repo}`
    const query = `state=${filterState}&sort=updated&direction=desc&per_page=30`
    const read = path => this.#fetchJson(base + path, token, { refresh, ttl: 45_000 })
    const issues = async () => {
      const rows = new Map()
      const seen = new Set()
      for (let page = 1; rows.size < 30; page++) {
        const res = await read('/issues?' + query + (page > 1 ? '&page=' + page : ''))
        if (!Array.isArray(res.data)) throw new Fault('UTR-609', 'Cannot read this GitHub repository.', 502)
        const before = seen.size
        for (const item of res.data) {
          seen.add(item.number)
          if (!item.pull_request) rows.set(item.number, item)
        }
        if (!res.more) break
        if (seen.size === before) throw new Fault('UTR-609', 'GitHub returned a repeated page.', 502)
      }
      return [...rows.values()].slice(0, 30)
    }
    const actions = async () => {
      try {
        const { data } = await read('/actions/runs?per_page=5')
        if (!Array.isArray(data?.workflow_runs)) return { actions: [], actionsError: 'UTR-609' }
        return { actions: data.workflow_runs.slice(0, 5).map(mapAction) }
      } catch (error) {
        if (!['UTR-609', 'UTR-610'].includes(error.code)) throw error
        return { actions: [], actionsError: error.code }
      }
    }
    const [rawIssues, pullsRes, actionResult] = await Promise.all([issues(), read('/pulls?' + query), actions()])
    const rawPulls = pullsRes.data
    if (!Array.isArray(rawPulls)) throw new Fault('UTR-609', 'Cannot read this GitHub repository.', 502)
    return {
      repo,
      state: filterState,
      issues: rawIssues.map(mapIssue),
      pulls: rawPulls.map(mapPull),
      ...actionResult,
      rateLimit: this.#rateMeta(),
    }
  }

  async items(repoName, kind, { page = 1, refresh = false } = {}) {
    const repo = validRepo(repoName)
    const pageNum = validInt(page, 50)
    if (!['issues', 'pulls', 'actions'].includes(kind)) {
      throw new Fault('UTR-609', 'Cannot read this GitHub repository.', 400)
    }
    const token = await this.#tokenOrFail()
    if (kind === 'actions') {
      const res = await this.#fetchJson(`https://api.github.com/repos/${repo}/actions/runs?per_page=50&page=${pageNum}`, token, { refresh, ttl: 30_000 })
      const runs = res.data?.workflow_runs
      if (!Array.isArray(runs)) throw new Fault('UTR-609', 'Cannot read this GitHub repository.', 502)
      return { repo, kind, items: runs.map(mapAction), page: pageNum, hasMore: Boolean(res.more), rateLimit: this.#rateMeta() }
    }
    const url = `https://api.github.com/repos/${repo}/${kind}?state=all&sort=updated&direction=desc&per_page=50&page=${pageNum}`
    const res = await this.#fetchJson(url, token, { refresh, ttl: 30_000 })
    const raw = Array.isArray(res.data) ? res.data : []
    const mapped = kind === 'issues' ? raw.filter(item => !item.pull_request).map(mapIssue) : raw.map(mapPull)
    return { repo, kind, items: mapped, page: pageNum, hasMore: Boolean(res.more), rateLimit: this.#rateMeta() }
  }

  async detail(repoName, kind, id) {
    const repo = validRepo(repoName)
    const num = validInt(id)
    if (!['issue', 'pull', 'action'].includes(kind)) {
      throw new Fault('UTR-609', 'Cannot read this GitHub repository.', 400)
    }
    const token = await this.#tokenOrFail()
    if (kind === 'action') {
      const [runRes, jobsRes] = await Promise.all([
        this.#fetchJson(`https://api.github.com/repos/${repo}/actions/runs/${num}`, token, { ttl: 15_000 }),
        this.#fetchJson(`https://api.github.com/repos/${repo}/actions/runs/${num}/jobs?per_page=50`, token, { ttl: 15_000 }).catch(() => ({ data: { jobs: [] } })),
      ])
      const run = mapAction(runRes.data || {})
      const jobs = Array.isArray(jobsRes.data?.jobs) ? jobsRes.data.jobs.map(job => ({
        id: job.id,
        name: job.name || '',
        status: actionStatus(job.status, job.conclusion),
        rawStatus: job.status || '',
        conclusion: job.conclusion || '',
        startedAt: job.started_at || '',
        completedAt: job.completed_at || '',
        url: job.html_url || '',
        steps: Array.isArray(job.steps) ? job.steps.map(step => ({
          name: step.name || '',
          status: actionStatus(step.status, step.conclusion),
          conclusion: step.conclusion || '',
          number: step.number || 0,
        })) : [],
      })) : []
      return { kind, repo, item: { ...run, jobs } }
    }
    const resource = kind === 'issue' ? 'issues' : 'pulls'
    const [itemRes, commentsRes] = await Promise.all([
      this.#fetchJson(`https://api.github.com/repos/${repo}/${resource}/${num}`, token, { ttl: 15_000 }),
      this.#fetchJson(`https://api.github.com/repos/${repo}/issues/${num}/comments?per_page=30`, token, { ttl: 15_000 }).catch(() => ({ data: [] })),
    ])
    const base = kind === 'issue' ? mapIssue(itemRes.data || {}) : mapPull(itemRes.data || {})
    const extra = kind === 'pull' ? {
      additions: itemRes.data?.additions ?? 0,
      deletions: itemRes.data?.deletions ?? 0,
      changedFiles: itemRes.data?.changed_files ?? 0,
      commits: itemRes.data?.commits ?? 0,
    } : {}
    const comments = Array.isArray(commentsRes.data) ? commentsRes.data.map(mapComment) : []
    return {
      kind,
      repo,
      item: {
        ...base,
        ...extra,
        body: (itemRes.data?.body || '').slice(0, 64000),
        comments,
      },
    }
  }

  async api(payload = {}) {
    const action = payload.action
    if (action === 'repos') return this.repos(payload)
    if (action === 'overview') return this.overview(payload.repo, payload)
    if (action === 'items') return this.items(payload.repo, payload.kind, payload)
    if (action === 'detail') return this.detail(payload.repo, payload.kind, payload.id)
    throw new Fault('UTR-609', 'Cannot read this GitHub repository.', 400)
  }
}
