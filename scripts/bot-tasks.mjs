import { modelPattern, supportsReasoning } from './webhook-models.mjs'
import { pluginOverrides } from './plugins.mjs'
import { Fault } from './fault.mjs'
import { serverTimezone, zonedWallTimeToUtcMs } from './schedule-time.mjs'

const minute = 60_000
const actions = {
  releases: ['published'],
  issues: ['opened', 'closed', 'reopened'],
  pulls: ['opened', 'closed', 'merged'],
}
const invalid = () => {
  throw new Fault('UTR-606', 'Check the task schedule, source and message.')
}
const short = (s, max = 120) => (typeof s === 'string' && s.trim() && s.length <= max ? s.trim() : invalid())

export function botModels(input, invalid, partial = false) {
  const settings = {}
  for (const provider of ['codex', 'antigravity', 'grok']) {
    const model = input[provider] ?? ''
    if (typeof model !== 'string' || (model && !modelPattern.test(model))) invalid()
    const key = provider + 'Effort'
    const effort = input[key] ?? input.effort
    if (effort !== undefined && effort !== '' && !supportsReasoning(provider, effort)) invalid()
    const explicitDefault = input[provider] === '' && input[key] !== undefined
    if (!partial || model || explicitDefault) settings[provider] = model
    if (!partial || effort || input[key] !== undefined) settings[key] = effort ?? ''
  }
  return settings
}

export function taskConfig(input, now = Date.now()) {
  const { trigger, service, kind, days, every, time, date, events, repos } = input
  const task = {
    name: short(input.name),
    message: trigger === 'webhook' && !input.message ? '' : short(input.message, 32000),
    project: input.project,
    webhook: trigger === 'webhook' || input.webhook === true,
    trigger,
    service,
    enabled: input.enabled !== false,
    combine: Boolean(input.combine),
    latest: Boolean(input.latest),
  }
  const opts = input.overrides || {}
  task.overrides = botModels(opts, invalid, true)
  if (opts.instructions) task.overrides.instructions = short(opts.instructions,32000)
  for (const key of ['skills','grants']) {
    if (opts[key] === undefined) continue
    if (!Array.isArray(opts[key])) invalid()
    task.overrides[key] = [...new Set(opts[key].map(item => short(item,1024)))]
  }
  if (opts.plugins) task.overrides.plugins = pluginOverrides(opts.plugins)
  if (trigger === 'webhook') return { ...task, service: 'none' }
  if (['interval', 'delay'].includes(trigger)) {
    if (!Number.isInteger(every) || every < 1 || every > 525600) invalid()
    task.every = every
  } else if (['schedule', 'once'].includes(trigger)) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) invalid()
    task.time = time
    if (trigger === 'schedule') {
      if (!Array.isArray(days) || !days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) invalid()
      task.days = [...new Set(days)]
    } else {
      if (
        !/^\d{4}-\d\d-\d\d$/.test(date) ||
        !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date
      )
        invalid()
      task.date = date
      if (nextRun(task, now) <= now) invalid()
    }
  } else invalid()
  if (service === 'none') return task
  if (
    service !== 'github' ||
    !Object.hasOwn(actions, kind) ||
    !Array.isArray(events) ||
    !events.length ||
    events.some((e) => !actions[kind].includes(e)) ||
    !Array.isArray(repos) ||
    !repos.length ||
    repos.length > 100
  )
    invalid()
  task.kind = kind
  task.events = [...new Set(events)]
  const names = new Set()
  task.repos = repos.map((r) => {
    const name = short(r.name, 160)
    if (!/^[\w-]+\/[\w.-]+$/.test(name) || /\/\.{1,2}$/.test(name) || names.has(name.toLowerCase())) invalid()
    names.add(name.toLowerCase())
    return { name, comment: r.comment?.trim() ? short(r.comment, 2000) : '' }
  })
  for (const key of ['prerelease', 'omitBots', 'omitDraft']) task[key] = Boolean(input[key])
  for (const key of ['filter', 'ignore', 'labels', 'author', 'branch'])
    task[key] = input[key] ? short(input[key], 512) : ''
  return task
}

export function nextRun(task, now, zone = serverTimezone()) {
  if (task.every) return now + task.every * minute
  const [h, m] = task.time.split(':').map(Number)
  if (task.date) {
    const [y, month, day] = task.date.split('-').map(Number)
    return zonedWallTimeToUtcMs(y, month, day, h, m, zone)
  }
  const parts = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(now))
    .split('-')
    .map(Number)
  for (let i = 0; i <= 14; i++) {
    const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + i))
    if (!task.days.includes(d.getUTCDay())) continue
    try {
      const at = zonedWallTimeToUtcMs(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), h, m, zone)
      if (at > now) return at
    } catch (error) {
      if (!['UTR-685', 'UTR-686'].includes(error.code)) throw error
      // Skip a missing or ambiguous occurrence without disabling the recurring task.
    }
  }
  invalid()
}

const split = (s) =>
  (s || '')
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean)
function matches(task, item) {
  if (task.kind === 'releases')
    return (
      !item.draft &&
      (!item.prerelease || task.prerelease) &&
      (!task.filter || (item.tag_name + ' ' + item.name).toLowerCase().includes(task.filter.toLowerCase())) &&
      !split(task.ignore).includes(item.tag_name?.toLowerCase())
    )
  if (task.kind === 'issues')
    return (
      !item.pull_request &&
      !(item.user?.type === 'Bot' && task.omitBots) &&
      split(task.labels).every((l) => item.labels?.some((x) => x.name?.toLowerCase() === l))
    )
  return (
    !(task.omitDraft && item.draft) &&
    (!task.branch || item.base?.ref === task.branch) &&
    (!task.author || item.user?.login?.toLowerCase() === task.author.toLowerCase())
  )
}

function eventFor(task, repo, item, previous, priorVersion) {
  const release = task.kind === 'releases'
  const action = release
    ? 'published'
    : item.merged_at
      ? 'merged'
      : item.state === 'closed'
        ? 'closed'
        : previous?.state === 'closed'
          ? 'reopened'
          : 'opened'
  return {
    repository: repo.name,
    comment: repo.comment,
    type: task.kind,
    action,
    title: item.name || item.title || '',
    description: (item.body || '').slice(0, 12000),
    url: item.html_url,
    author: item.user?.login || '',
    version: item.tag_name || '',
    previous_version: priorVersion || '',
    number: item.number || '',
    date: item.published_at || item.merged_at || item.closed_at || (previous ? item.updated_at : item.created_at),
  }
}

export function changes(task, repo, items, prior) {
  const known = { ...prior?.known }
  const current = items
    .filter((item) => matches(task, item))
    .sort((a, b) => Date.parse(a.published_at || a.created_at) - Date.parse(b.published_at || b.created_at))
  const events = []
  let version = prior?.version
  for (const item of current) {
    const old = known[item.id]
    const state = item.merged_at ? 'merged' : item.state || 'published'
    if (old?.state === state) continue
    const event = eventFor(task, repo, item, old, version)
    known[item.id] = { state }
    if (item.tag_name) version = item.tag_name
    if (task.events.includes(event.action)) events.push(event)
  }
  return { checkpoint: { known, version }, events: prior ? events : task.latest ? events.slice(-1) : [] }
}

export function renderTask(task, project, events) {
  const render = (event) =>
    task.message.replace(/\{\{(\w+)\}\}/g, (key, field) => {
      if (field === 'project') return project
      return Object.hasOwn(event, field) ? String(event[field]) : key
    })
  return events.length ? events.map(render).join('\n\n') : render({})
}

// Reuse responses only for the same authenticated session. Never cache the access token on disk.
export class GitHubMonitor {
  #cache = new Map()
  #token
  #resume = 0
  constructor(github, request = fetch) {
    this.github = github
    this.request = request
  }

  async #page(url, token) {
    const cached = this.#cache.get(url)
    if (cached?.pending || cached?.until > Date.now()) return cached.pending || cached
    if (this.#resume > Date.now()) throw new Fault('UTR-608', 'GitHub request limit reached.', 429)
    const pending = (async () => {
      const headers = { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' }
      if (cached?.etag) headers['If-None-Match'] = cached.etag
      const response = await this.request(url, { headers, redirect: 'error', signal: AbortSignal.timeout(20000) })
      const until = Date.now() + 15000
      if (response.status === 304 && cached) return { ...cached, until }
      if (
        response.status === 429 ||
        (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')
      ) {
        this.#resume = Math.max(
          Date.now() + (Number(response.headers.get('retry-after')) || 60) * 1000,
          Number(response.headers.get('x-ratelimit-reset')) * 1000 || 0,
        )
        throw new Fault('UTR-608', 'GitHub request limit reached.', 429)
      }
      if (!response.ok) throw new Fault('UTR-609', 'Cannot read this GitHub repository.', 502)
      const payload = await response.json()
      if (!Array.isArray(payload)) throw new Fault('UTR-609', 'Cannot read this GitHub repository.', 502)
      const rows = payload.map((item) => ({
        id: item.id,
        title: item.title,
        name: item.name,
        body: item.body?.slice(0, 12000),
        tag_name: item.tag_name,
        draft: item.draft,
        prerelease: item.prerelease,
        number: item.number,
        state: item.state,
        html_url: item.html_url,
        pull_request: Boolean(item.pull_request),
        created_at: item.created_at,
        updated_at: item.updated_at,
        published_at: item.published_at,
        closed_at: item.closed_at,
        merged_at: item.merged_at,
        user: { login: item.user?.login, type: item.user?.type },
        base: { ref: item.base?.ref },
        labels: item.labels?.map((l) => ({ name: l.name })),
      }))
      return {
        rows,
        etag: response.headers.get('etag'),
        more: /rel="next"/.test(response.headers.get('link') || ''),
        until,
      }
    })()
    this.#cache.set(url, { pending })
    try {
      const page = await pending
      if (this.#token === token) this.#cache.set(url, page)
      if (this.#cache.size > 64) this.#cache.delete(this.#cache.keys().next().value)
      return page
    } catch (error) {
      this.#cache.delete(url)
      if (error instanceof Fault) throw error
      throw new Fault('UTR-610', 'GitHub did not respond. Retrying later.', 503)
    }
  }

  async poll(task, prior = {}) {
    const token = await this.github.token()
    if (this.#token !== token) {
      this.#cache.clear()
      this.#token = token
      this.#resume = 0
    }
    if (!token) throw new Fault('UTR-607', 'Connect GitHub in Integrations first.', 409)
    const checkpoint = {},
      events = []
    for (const repo of task.repos) {
      const key = repo.name.toLowerCase()
      const rows = []
      const query = task.kind === 'releases' ? '' : 'state=all&sort=updated&direction=desc&'
      const base = `https://api.github.com/repos/${repo.name}/${task.kind}?${query}per_page=100&page=`
      for (let i = 1; ; i++) {
        const page = await this.#page(base + i, token)
        rows.push(...page.rows)
        if (!page.more) break
        if (task.kind !== 'releases' && prior[key]?.watermark && page.rows.at(-1)?.updated_at < prior[key].watermark)
          break
      }
      const result = changes(task, repo, rows, prior[key])
      checkpoint[key] = { ...result.checkpoint, watermark: rows[0]?.updated_at || prior[key]?.watermark }
      events.push(...result.events)
    }
    return { checkpoint, events }
  }
}
