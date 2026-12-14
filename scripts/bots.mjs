import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { Fault } from './fault.mjs'
import { pluginOverrides } from './plugins.mjs'
import { idempotency } from './webhook.mjs'
import { modelPattern } from './webhook-models.mjs'
import { GitHubMonitor, nextRun, renderTask, taskConfig } from './bot-tasks.mjs'
import { runBot, cleanBotSession } from './bot-runner.mjs'
import { serverTimezone } from './schedule-time.mjs'

const min = 60000
const digest = (value) => createHash('sha256').update(value).digest()
const token = () => 'bot_' + randomBytes(32).toString('base64url')
const missing = () => {
  throw new Fault('UTR-600', 'Bot or task not found.', 404)
}
const invalid = () => {
  throw new Fault('UTR-601', 'Check the bot name, webhook ID and settings.')
}
const busy = () => {
  throw new Fault('UTR-602', 'Wait for the bot to finish its work.', 409)
}
const denied = () => {
  throw new Fault('UTR-041', 'Invalid or missing webhook token.', 401)
}
const list = (value = []) => {
  if (!Array.isArray(value) || value.some((x) => typeof x !== 'string' || !x || x.length > 1024)) invalid()
  return [...new Set(value)]
}
function choice(value, options) {
  if (value === undefined) return options[0]
  if (!options.includes(value)) invalid()
  return value
}
function percent(n) {
  if (!Number.isInteger(n) || n < 0 || n > 100) invalid()
  return n
}
export function botConfig(input) {
  const name = input.name?.trim(),
    alias = input.alias?.trim()
  if (!name || name.length > 120 || /\p{Cc}/u.test(name) || !/^[a-z0-9][a-z0-9_.-]{0,63}$/i.test(alias || ''))
    invalid()
  const config = {
    name,
    alias,
    avatar: choice(
      input.avatar,
      Array.from({ length: 10 }, (_, i) => i),
    ),
    instructions: String(input.instructions || '').slice(0, 32000),
    memory: choice(input.memory, [60, 0, 15, 30, 180, 360, 720, 1440, -1]),
    retention: choice(input.retention, ['6m', '1d', '7d', '1m', '3m', '12m', 'forever']),
    ttl: choice(input.ttl, [0, 1, 6, 24, 72, 168]),
    policy: choice(input.policy, ['wait', 'parallel', 'worktree']),
    weekly: percent(input.weekly ?? 5),
    five: percent(input.five ?? 15),
    accounts: list(input.accounts),
    skills: list(input.skills),
    plugins: pluginOverrides(input.plugins),
    grants: list(input.grants),
    webhook: input.webhook !== false,
    writable: input.writable !== false,
    alerts: list(input.alerts ?? ['completed', 'failed', 'approval', 'quota']),
  }
  for (const provider of ['codex', 'antigravity']) {
    const model = input[provider] || ''
    if (model && (typeof model !== 'string' || !modelPattern.test(model))) invalid()
    config[provider] = model
  }
  if (!config.writable && config.policy === 'worktree') invalid()
  return config
}

export function quotaScore(config, usage) {
  if (!usage || usage.unavailable || usage.signedIn === false) return null
  const get = (label) => usage.windows?.find((w) => w.label === label)?.remaining
  const week = get('1w'),
    five = get('5h')
  if (!Number.isFinite(week) || week <= 0 || week < config.weekly) return null
  if (five !== undefined && (!Number.isFinite(five) || five <= 0 || five < config.five)) return null
  return week * 101 + (five ?? 0)
}

export function cutoff(retention, now) {
  if (retention === 'forever') return 0
  if (retention.endsWith('d')) return now - parseInt(retention) * 86400000
  const d = new Date(now),
    day = d.getUTCDate()
  d.setUTCMonth(d.getUTCMonth() - parseInt(retention), 1)
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
  d.setUTCDate(Math.min(last, day))
  return d.getTime()
}

function unpack(row) {
  if (!row) missing()
  const { config, ...info } = row
  return { ...JSON.parse(config), ...info }
}

export class Bots {
  active = new Map()
  checking = new Set()
  approvals = new Map()
  retry = new Map()
  controller = new AbortController()

  constructor({ state, sandbox, sessions, usage, notifications, github, runner = runBot, monitor }) {
    Object.assign(this, { state, sandbox, sessions, usage, notifications, runner })
    this.monitor = monitor || new GitHubMonitor(github)
    const db = (this.db = state.db)
    db.exec(`
      CREATE TABLE IF NOT EXISTS bots (
        id TEXT PRIMARY KEY, project TEXT NOT NULL, alias TEXT NOT NULL COLLATE NOCASE,
        token TEXT NOT NULL, paused INTEGER DEFAULT 0, updated INTEGER, unread INTEGER DEFAULT 0,
        config TEXT NOT NULL, UNIQUE(project,alias)
      );
      CREATE TABLE IF NOT EXISTS bot_jobs (
        id TEXT PRIMARY KEY, bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
        created INTEGER, source TEXT, message TEXT, event TEXT, status TEXT, started INTEGER,
        finished INTEGER, response TEXT, error TEXT, profile TEXT, attempt TEXT, expires INTEGER,
        retry_key TEXT, UNIQUE(bot,retry_key)
      );
      CREATE INDEX IF NOT EXISTS bot_history ON bot_jobs(bot,created);
      CREATE INDEX IF NOT EXISTS bot_pending ON bot_jobs(status,created);
      CREATE TABLE IF NOT EXISTS bot_tasks (
        id TEXT PRIMARY KEY, bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
        config TEXT, next INTEGER, checked INTEGER, checkpoint TEXT, result TEXT
      );
      CREATE INDEX IF NOT EXISTS tasks_by_bot ON bot_tasks(bot);
      CREATE TABLE IF NOT EXISTS bot_log (
        task TEXT REFERENCES bot_tasks(id) ON DELETE CASCADE, at INTEGER, result TEXT
      );
      CREATE INDEX IF NOT EXISTS task_log ON bot_log(task,at);
    `)
    state.bots = this
  }

  start() {
    for (const row of this.db.prepare("SELECT * FROM bot_jobs WHERE status='running'").all()) {
      const bot = this.get(row.bot)
      cleanBotSession(this, row, bot.project, bot.writable)
      this.finish(bot, row, null, 'UTR-611: Interrupted. Check existing changes before retrying.')
    }
    this.timer = setInterval(() => this.tick(), 5000)
    this.timer.unref()
    this.tick()
  }

  close() {
    clearInterval(this.timer)
    this.controller.abort()
    for (const item of this.approvals.values()) item.respond('deny')
  }

  get(id) {
    return unpack(this.db.prepare('SELECT * FROM bots WHERE id=?').get(id || ''))
  }

  summaries() {
    return this.db
      .prepare(
        `SELECT id, project, paused, unread, updated, json_extract(config,'$.name') AS title,
      json_extract(config,'$.avatar') AS avatar,
      (SELECT status FROM bot_jobs WHERE bot=bots.id AND finished IS NULL ORDER BY created LIMIT 1) AS status
      FROM bots ORDER BY updated DESC`,
      )
      .all()
      .map((row) => ({ ...row, approval: [...this.approvals.values()].some((a) => a.bot === row.id) }))
  }

  running(project) {
    return this.active.get(project)
  }
  tasks(id) {
    return this.db
      .prepare('SELECT id, config, next, checked, result FROM bot_tasks WHERE bot=? ORDER BY rowid')
      .all(id)
      .map(unpack)
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  save(project, input, id = randomUUID(), original = null) {
    this.state.project(project)
    this.state.ensureAvailable(project)
    const config = botConfig(input)
    if (this.db.prepare('SELECT 1 FROM bots WHERE project=? AND alias=? AND id<>?').get(project, config.alias, id)) {
      throw new Fault('UTR-603', 'This webhook ID is already in use in this project.', 409)
    }
    if (original) {
      this.db.prepare('UPDATE bots SET config=?,alias=? WHERE id=?').run(JSON.stringify(config), config.alias, id)
    } else {
      this.db
        .prepare('INSERT INTO bots(id,project,alias,token,updated,config) VALUES(?,?,?,?,?,?)')
        .run(id, project, config.alias, token(), Date.now(), JSON.stringify(config))
    }
    return id
  }

  enqueue(bot, message, source, event = null, key = null) {
    if (typeof message !== 'string' || !message.trim() || message.includes('\0') || message.length > 200000) {
      throw new Fault('UTR-604', 'Enter a non-empty bot message under 200,000 characters.')
    }
    const data = event == null ? null : JSON.stringify(event)
    if (key) {
      const existing = this.db.prepare('SELECT * FROM bot_jobs WHERE bot=? AND retry_key=?').get(bot.id, key)
      if (existing) {
        if (existing.message !== message || data !== existing.event)
          throw new Fault('UTR-050', 'Idempotency-Key already has a different request.', 409)
        return { jobId: existing.id, status: existing.status, duplicate: true }
      }
    }
    const now = Date.now(),
      jobId = randomUUID()
    this.db
      .prepare(
        `INSERT INTO bot_jobs(id,bot,created,source,message,event,status,expires,retry_key)
      VALUES(?,?,?,?,?,?,'queued',?,?)`,
      )
      .run(jobId, bot.id, now, source, message, data, bot.ttl ? now + bot.ttl * 3600000 : null, key)
    this.db.prepare('UPDATE bots SET updated=? WHERE id=?').run(now, bot.id)
    queueMicrotask(() => this.tick())
    return { jobId, status: 'queued' }
  }

  webhook(headers, body, jobId) {
    const supplied = headers.authorization?.replace(/^Bearer\s+/i, '').trim() || headers['x-webhook-token']?.trim()
    if (!supplied) denied()
    const row = jobId
      ? this.db.prepare('SELECT bots.* FROM bots JOIN bot_jobs j ON j.bot=bots.id WHERE j.id=?').get(jobId)
      : this.db
          .prepare('SELECT * FROM bots WHERE project=? AND alias=?')
          .get(String(body.project || ''), String(body.bot || ''))
    if (!row || !timingSafeEqual(digest(row.token), digest(supplied))) denied()
    const bot = unpack(row)
    if (!bot.webhook) denied()
    if (jobId) {
      const job = this.db.prepare('SELECT status,profile,response,error FROM bot_jobs WHERE id=?').get(jobId)
      return { status: 200, body: { ok: true, jobId, ...job } }
    }
    const result = this.enqueue(bot, body.message, 'webhook', body.event, idempotency(headers, body.idempotencyKey))
    return {
      status: result.duplicate ? 200 : 202,
      body: { ok: true, ...result, statusUrl: '/api/webhook/jobs/' + result.jobId },
    }
  }

  async api({ action, id, project, config, message, task, taskId, requestId, decision, before, jobId }) {
    if (action === 'create') return { id: this.save(project, config) }
    const bot = this.get(id)
    this.state.ensureAvailable(bot.project)
    if (action === 'read' || action === 'settings') {
      if (action === 'settings') return { bot, tasks: this.tasks(id), timezone: serverTimezone() }
      this.db.prepare('UPDATE bots SET unread=0 WHERE id=?').run(id)
      const rows = this.db
        .prepare(
          `SELECT rowid AS cursor,id,created,finished,message,response,error,status,profile,source,attempt
        FROM bot_jobs WHERE bot=? AND rowid<? ORDER BY rowid DESC LIMIT 100`,
        )
        .all(id, before || Number.MAX_SAFE_INTEGER)
      const requests = [...this.approvals.values()].filter((r) => r.bot === id).map(({ respond, ...r }) => r)
      const { name, avatar, updated, paused, memory } = bot
      return { bot: { id, name, project: bot.project, avatar, updated, paused, memory }, jobs: rows.reverse(), requests }
    }
    if (action === 'send') return this.enqueue(bot, message, 'user')
    if (action === 'jobs')
      return this.db
        .prepare(
          'SELECT id,message,created,status,expires FROM bot_jobs WHERE bot=? AND finished IS NULL ORDER BY rowid',
        )
        .all(id)
    if (action === 'cancel') {
      this.db
        .prepare(
          "UPDATE bot_jobs SET status='cancelled',finished=? WHERE bot=? AND id=? AND status IN ('queued','waiting')",
        )
        .run(Date.now(), id, jobId)
      return {}
    }
    if (action === 'permission') {
      const item = this.approvals.get(requestId)
      if (!item || item.bot !== id) missing()
      item.respond(choice(decision, ['deny', 'once', 'always']))
      return {}
    }
    if (action === 'pause') {
      this.db.prepare('UPDATE bots SET paused=1-paused WHERE id=?').run(id)
      this.retry.delete(id)
      if (bot.paused)
        this.db
          .prepare(
            `UPDATE bot_tasks SET next=? WHERE bot=? AND next IS NOT NULL AND
        json_extract(config,'$.service')='github' AND json_extract(config,'$.enabled')=1 AND
        json_extract(config,'$.trigger') IN ('interval','schedule')`,
          )
          .run(Date.now(), id)
      return {}
    }
    if (action === 'rotate') {
      this.db.prepare('UPDATE bots SET token=? WHERE id=?').run(token(), id)
      return { token: this.get(id).token }
    }
    if (action === 'duplicate')
      return this.transaction(() => {
        const copy = this.save(project, { ...bot, ...config, grants: [], webhook: false })
        this.db.prepare('UPDATE bots SET paused=1 WHERE id=?').run(copy)
        for (const t of this.tasks(id)) this.addTask(copy, { ...t, enabled: false, latest: false })
        return { id: copy }
      })
    if (action === 'log')
      return this.db
        .prepare(
          `SELECT l.rowid AS cursor,l.at,l.result FROM bot_log l JOIN bot_tasks t ON l.task=t.id
      WHERE t.bot=? AND t.id=? AND l.rowid<? ORDER BY l.rowid DESC LIMIT 500`,
        )
        .all(id, taskId, before || Number.MAX_SAFE_INTEGER)
    if (action === 'test') {
      const checked = taskConfig(task)
      if (checked.service === 'github') await this.monitor.poll(checked)
      return {}
    }
    if (action === 'check') return this.check(taskId, id, true)
    if (action === 'task' || action === 'removeTask') {
      if (taskId && this.checking.has(taskId)) busy()
      const current = taskId && this.db.prepare('SELECT * FROM bot_tasks WHERE id=? AND bot=?').get(taskId, id)
      if (taskId && !current) missing()
      if (action === 'removeTask') this.db.prepare('DELETE FROM bot_tasks WHERE id=? AND bot=?').run(taskId, id)
      else {
        const settings = taskConfig(task)
        const key = this.addTask(id, settings, current)
        if (!bot.paused && settings.enabled && settings.service === 'github') {
          void this.check(key, id, false, true).catch(() => console.warn('UTR-612', key))
        }
      }
      return {}
    }
    if (this.active.get(bot.project)?.bot === id || this.tasks(id).some((t) => this.checking.has(t.id))) busy()
    if (action === 'save') {
      this.save(bot.project, config, id, bot)
      this.retry.delete(id)
    } else if (action === 'clear') this.db.prepare('DELETE FROM bot_jobs WHERE bot=? AND finished IS NOT NULL').run(id)
    else if (action === 'delete') this.db.prepare('DELETE FROM bots WHERE id=?').run(id)
    else missing()
    return {}
  }

  addTask(bot, config, current) {
    const id = current?.id || randomUUID()
    const old = current && unpack(current)
    const reuse = old?.service === 'github' && old.kind === config.kind
    const next = config.enabled ? nextRun(config, Date.now()) : null
    const clean = { ...config }
    for (const key of ['id', 'next', 'checked', 'result']) delete clean[key]
    this.db
      .prepare(
        `INSERT INTO bot_tasks(id,bot,config,next,checkpoint) VALUES(?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET config=excluded.config,next=excluded.next,checkpoint=excluded.checkpoint`,
      )
      .run(id, bot, JSON.stringify(clean), next, reuse ? current.checkpoint : null)
    return id
  }

  async check(taskId, id, manual = false, initial = false) {
    if (this.checking.has(taskId)) busy()
    const row = this.db.prepare('SELECT * FROM bot_tasks WHERE id=? AND bot=?').get(taskId, id)
    const task = unpack(row),
      now = Date.now()
    this.checking.add(taskId)
    try {
      const once = ['once', 'delay'].includes(task.trigger)
      let events = [],
        checkpoint = null,
        result = 'sent',
        failure
      if (task.service === 'github') {
        try {
          const prior = JSON.parse(row.checkpoint || '{}')
          const data = await this.monitor.poll(task, prior)
          checkpoint = JSON.stringify(data.checkpoint)
          events = data.events
          result = events.length ? 'found ' + events.length : row.checkpoint ? 'unchanged' : 'baseline'
        } catch (error) {
          failure = error
          result = error.code || 'UTR-610'
        }
      }
      if (!this.db.prepare('SELECT 1 FROM bot_tasks WHERE id=?').get(taskId)) return {}
      const bot = this.get(id)
      if (bot.paused && !manual) return {}
      this.transaction(() => {
        if (task.service === 'none') this.enqueue(bot, renderTask(task, bot.project, []), task.name)
        else if (events.length) {
          let batch = [],
            size = 0
          const send = () =>
            this.enqueue(bot, renderTask(task, bot.project, batch), task.name, {
              template: task.message,
              project: bot.project,
              events: batch,
            })
          for (const event of events) {
            const length = Math.max(JSON.stringify(event).length, renderTask(task, bot.project, [event]).length) + 2
            if (batch.length && (!task.combine || size + length > 100000)) {
              send()
              batch = []
              size = 0
            }
            batch.push(event)
            size += length
          }
          send()
        }
        let next = row.next
        if (!manual && !initial) next = failure ? now + 5 * min : once ? null : nextRun(task, now)
        if (failure && initial) next = Math.min(row.next, now + 5 * min)
        this.db
          .prepare('UPDATE bot_tasks SET next=?,checked=?,result=?,checkpoint=coalesce(?,checkpoint) WHERE id=?')
          .run(next, now, result, checkpoint, taskId)
        if (!manual && !initial && once && !failure) {
          this.db
            .prepare(`UPDATE bot_tasks SET config=json_set(config,'$.enabled',json('false')) WHERE id=?`)
            .run(taskId)
        }
        this.db.prepare('INSERT INTO bot_log VALUES(?,?,?)').run(taskId, now, result)
      })
      if (failure && manual) throw failure
      return { result }
    } finally {
      this.checking.delete(taskId)
    }
  }

  maintain(now) {
    this.db
      .prepare(`UPDATE bot_jobs SET status='expired',finished=? WHERE status IN ('queued','waiting') AND expires<=?`)
      .run(now, now)
    if (this.cleanupAt > now) return
    this.cleanupAt = now + 60 * min
    for (const row of this.db.prepare('SELECT id,config FROM bots').all()) {
      const before = cutoff(unpack(row).retention, now)
      if (!before) continue
      this.db.prepare('DELETE FROM bot_jobs WHERE bot=? AND finished<?').run(row.id, before)
      this.db
        .prepare('DELETE FROM bot_log WHERE task IN (SELECT id FROM bot_tasks WHERE bot=?) AND at<?')
        .run(row.id, before)
    }
  }

  tick() {
    if (this.controller.signal.aborted) return
    try {
      const now = Date.now()
      this.maintain(now)
      const due = this.db
        .prepare(
          `SELECT t.id,t.bot FROM bot_tasks t JOIN bots b ON t.bot=b.id
        WHERE b.paused=0 AND t.next<=? ORDER BY t.next`,
        )
        .all(now)
      for (const t of due) {
        if (this.checking.size >= 3) break
        if (!this.checking.has(t.id))
          void this.check(t.id, t.bot).catch(() => {
            this.db
              .prepare('UPDATE bot_tasks SET next=?,result=? WHERE id=?')
              .run(Date.now() + 5 * min, 'UTR-612', t.id)
            console.warn('UTR-612', t.id)
          })
      }
      if (this.dispatching) return
      this.dispatching = true
      void this.dispatch()
        .catch(() => console.warn('UTR-613'))
        .finally(() => {
          this.dispatching = false
        })
    } catch {
      console.warn('UTR-613')
    }
  }

  blocked(bot) {
    if (this.active.has(bot.project) || this.state.remote?.forProject(bot.project)) return true
    if (
      this.db.prepare("SELECT 1 FROM webhook_jobs WHERE project=? AND status IN ('running','queued')").get(bot.project)
    )
      return true
    return (
      bot.policy === 'wait' &&
      this.sessions.list().some((s) => s.project === bot.project && (s.mode === 'shell' || this.sessions.isBusy(s)))
    )
  }

  async select(bot, excluded) {
    const primary = this.state.binding(bot.project)
    if (!primary) return null
    const profiles = this.state
      .profiles()
      .filter(
        (p) =>
          !p.deleting &&
          !excluded.has(p.id) &&
          !this.sessions.updating?.has(p.provider) &&
          (p.id === primary || bot.accounts.includes(p.id)),
      )
    profiles.sort((a, b) => Number(b.id === primary) - Number(a.id === primary))
    let selected,
      best = -1
    for (const profile of profiles) {
      const data = await this.usage.read(profile, { checkingSignIn: true }).catch(() => null)
      const score = quotaScore(bot, data)
      if (score === null) continue
      if (profile.id === primary) return profile
      if (score > best) {
        best = score
        selected = profile
      }
    }
    return selected
  }

  async dispatch() {
    const jobs = this.db
      .prepare(
        `SELECT j.* FROM bot_jobs j JOIN bots b ON b.id=j.bot
      WHERE j.status IN ('queued','waiting') AND b.paused=0 ORDER BY j.rowid`,
      )
      .all()
    const seen = new Set()
    for (const job of jobs) {
      if (seen.has(job.bot) || this.retry.get(job.bot) > Date.now()) continue
      seen.add(job.bot)
      const row = this.db.prepare('SELECT * FROM bots WHERE id=?').get(job.bot)
      if (!row) continue
      const bot = unpack(row)
      if (this.blocked(bot)) continue
      const owner = this.state.binding(bot.project)
      const attempts = JSON.parse(job.attempt || '[]')
      const exclude = new Set(attempts.filter((a) => a.until > Date.now()).map((a) => a.profile))
      const profile = await this.select(bot, exclude)
      await this.state.serial(() => {
        const fresh = this.db.prepare('SELECT * FROM bots WHERE id=?').get(bot.id)
        if (
          this.controller.signal.aborted ||
          !fresh ||
          fresh.paused ||
          fresh.project !== bot.project ||
          (profile && this.sessions.updating?.has(profile.provider)) ||
          fresh.config !== row.config ||
          this.state.binding(bot.project) !== owner ||
          this.blocked(bot)
        )
          return
        if (
          !this.db
            .prepare(
              "SELECT 1 FROM bot_jobs WHERE id=? AND status IN ('queued','waiting') AND (expires IS NULL OR expires>?)",
            )
            .get(job.id, Date.now())
        )
          return
        if (!profile) {
          this.db.prepare("UPDATE bot_jobs SET status='waiting' WHERE id=?").run(job.id)
          if (job.status !== 'waiting') this.notify(bot, job, 'quota')
          this.retry.set(bot.id, Date.now() + min)
          return
        }
        this.state.project(bot.project)
        this.state.ensureAvailable(bot.project)
        this.state.profile(profile.id)
        job.started = Date.now()
        job.profile = profile.id
        this.db
          .prepare("UPDATE bot_jobs SET status='running',started=?,profile=? WHERE id=?")
          .run(job.started, profile.id, job.id)
        this.active.set(bot.project, { ...job, policy: bot.policy, owner })
        this.state.onStatusChanged?.()
        void this.run(bot, job, profile, attempts)
          .finally(() => {
            this.active.delete(bot.project)
            this.state.onStatusChanged?.()
            setImmediate(() => this.tick())
          })
          .catch(() => console.warn('UTR-613'))
      })
    }
  }

  context(bot, job) {
    if (bot.memory === 0) return []
    const after = bot.memory < 0 ? 0 : Date.now() - bot.memory * min
    const history = []
    for (const row of this.db
      .prepare(
        `SELECT created,finished,message,response FROM bot_jobs
      WHERE bot=? AND status='succeeded' AND finished>=? AND id<>? ORDER BY finished,rowid`,
      )
      .all(bot.id, after, job.id)) {
      if (row.created >= after) history.push({ role: 'user', text: row.message })
      if (row.response) history.push({ role: 'assistant', text: row.response })
    }
    return history
  }

  async run(bot, job, profile, attempts) {
    let result
    try {
      result = await this.runner(this, bot, job, profile, this.controller.signal)
    } catch (error) {
      result = {
        error:
          error instanceof Fault
            ? error.code + ': ' + error.message
            : 'UTR-614: Could not start isolated bot session.',
      }
    }
    if (
      result.error &&
      /usage[_ -]?limit[_ -]?exceeded|(?:weekly|usage|model|account|5[- ]?hour) limit (?:reached|exceeded|exhausted)|quota[_ -](?:exhausted|exceeded)|hit your usage limit|insufficient_quota|resource_exhausted/i.test(
        result.error,
      )
    ) {
      attempts.push({ profile: profile.id, at: Date.now(), until: Date.now() + 5 * min })
      this.db.prepare("UPDATE bot_jobs SET attempt=?,status='queued' WHERE id=?").run(JSON.stringify(attempts), job.id)
      return
    }
    if (!this.controller.signal.aborted) this.finish(bot, job, result.response, result.error)
  }

  finish(bot, job, response, error) {
    const now = Date.now()
    this.db
      .prepare('UPDATE bot_jobs SET status=?,response=?,error=?,finished=? WHERE id=?')
      .run(error ? 'failed' : 'succeeded', response ?? null, error ?? null, now, job.id)
    this.db.prepare('UPDATE bots SET unread=1,updated=? WHERE id=?').run(now, bot.id)
    this.notify(bot, job, error ? 'failed' : 'completed', response || error)
  }

  notify(bot, job, event, text) {
    if (!bot.alerts.includes(event)) return
    void this.notifications
      ?.notify({
        event: event === 'quota' ? 'failed' : event,
        botQuota: event === 'quota',
        chat: bot.id,
        project: bot.project,
        accountLabel: bot.name,
        profile: job.profile,
        text,
      })
      .catch(() => {})
  }

  authorize(request) {
    const job = [...this.active.values()].find((j) => j.id === request.chat.slice(4))
    if (!job) return false
    const bot = this.get(job.bot)
    const type = request.kind.split(':')[1]
    const key = type === 'github' ? 'github' : type + ':' + request.title.split(' · ').slice(1).join(' · ')
    if (bot.grants.includes(key)) return true
    const id = randomUUID()
    this.notify(bot, job, 'approval', request.title)
    return new Promise((resolve) => {
      const respond = (decision) => {
        if (!this.approvals.delete(id)) return
        clearTimeout(timer)
        if (decision === 'always') {
          const current = this.get(bot.id)
          current.grants = [...new Set([...current.grants, key])]
          this.save(bot.project, current, bot.id, bot)
        }
        resolve(decision !== 'deny')
      }
      const timer = setTimeout(() => respond('deny'), 20 * min)
      this.approvals.set(id, { id, bot: bot.id, title: request.title, text: request.text, respond })
    })
  }
}
