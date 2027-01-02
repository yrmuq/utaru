import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { Fault } from './fault.mjs'
import { validEmoji } from './paths.mjs'
import { pluginOverrides } from './plugins.mjs'
import { idempotency } from './webhook.mjs'
import { initializeBots, taskToken } from './bot-schema.mjs'
import { modelOptions, resolveWebhookModel } from './webhook-models.mjs'
import { GitHubMonitor, botModels, nextRun, renderTask, taskConfig } from './bot-tasks.mjs'
import { runBot, cleanBotSession } from './bot-runner.mjs'
import { botCancelled } from './headless.mjs'
import { serverTimezone } from './schedule-time.mjs'

const min = 60000
const digest = (value) => createHash('sha256').update(value).digest()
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
const DEFAULT_BOT_AVATAR = '🤖'
function botAvatar(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_BOT_AVATAR
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 9) return DEFAULT_BOT_AVATAR
  if (typeof value !== 'string') invalid()
  const clean = value.trim()
  if (!clean || /^[0-9]$/.test(clean)) return DEFAULT_BOT_AVATAR
  if (!validEmoji(clean)) invalid()
  return clean
}
export function botConfig(input) {
  const name = input.name?.trim(),
    alias = input.alias?.trim() || randomUUID()
  if (!name || name.length > 120 || /\p{Cc}/u.test(name) || !/^[a-z0-9][a-z0-9_.-]{0,63}$/i.test(alias || ''))
    invalid()
  const config = {
    name,
    alias,
    avatar: botAvatar(input.avatar),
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
    ...botModels(input, invalid),
    writable: input.writable !== false,
    privateFiles: input.privateFiles === true,
    webSearch: input.webSearch !== false,
    alerts: list(input.alerts ?? ['completed', 'failed', 'approval', 'quota']),
  }
  if (!config.writable && config.policy === 'worktree') invalid()
  return config
}

export function quotaScore(config, usage) {
  if (!usage || usage.unavailable || usage.signedIn === false) return null
  const get = (label) => usage.windows?.find((w) => w.label === label)?.remaining
  const period = get('1w') ?? get('monthly'),
    five = get('5h')
  if (!Number.isFinite(period) || period <= 0 || period < config.weekly) return null
  if (five !== undefined && (!Number.isFinite(five) || five <= 0 || five < config.five)) return null
  return period * 101 + (five ?? 0)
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
  const saved = JSON.parse(config)
  // Older bots and task overrides stored one reasoning level for both providers.
  const settings = saved.overrides || saved
  if (settings.effort !== undefined) {
    settings.codexEffort ??= settings.effort
    settings.antigravityEffort ??= settings.effort
    delete settings.effort
  }
  if (!saved.overrides && 'avatar' in saved) {
    try { saved.avatar = botAvatar(saved.avatar) } catch { saved.avatar = DEFAULT_BOT_AVATAR }
  }
  return { ...saved, ...info }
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
    this.db = state.db
    initializeBots(state)
    state.bots = this
  }

  start() {
    for (const row of this.db.prepare("SELECT * FROM bot_jobs WHERE status='running'").all()) {
      const bot = this.effective(row.bot, row.task)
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
        `SELECT id, paused, EXISTS(SELECT 1 FROM bot_tasks WHERE bot=bots.id AND unread=1) AS unread, updated, json_extract(config,'$.name') AS title,
      json_extract(config,'$.avatar') AS avatar,
      (SELECT json_group_array(id) FROM bot_tasks WHERE bot=bots.id) AS tabs,
      (SELECT status FROM bot_jobs WHERE bot=bots.id AND finished IS NULL ORDER BY status=\x27running\x27 DESC,created LIMIT 1) AS status
      FROM bots ORDER BY position`,
      )
      .all()
      .map((row) => ({
        ...row,
        avatar: (() => { try { return botAvatar(row.avatar) } catch { return DEFAULT_BOT_AVATAR } })(),
        tabs: JSON.parse(row.tabs),
        approval: [...this.approvals.values()].some((a) => a.bot === row.id),
      }))
  }

  running(project) {
    return this.active.get(project)
  }
  tasks(id) {
    return this.db
      .prepare('SELECT id, project, config, next, checked, result, token, archived, suspended, unread FROM bot_tasks WHERE bot=? ORDER BY archived,rowid')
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

  save(input, id = randomUUID()) {
    const config = botConfig(input)
    this.db.prepare(`INSERT INTO bots(id,position,updated,config)
      VALUES(?,(SELECT coalesce(max(position)+1,0) FROM bots),?,?)
      ON CONFLICT(id) DO UPDATE SET config=excluded.config`).run(id, Date.now(), JSON.stringify(config))
    return id
  }

  task(id, taskId) {
    return unpack(this.db.prepare('SELECT * FROM bot_tasks WHERE id=? AND bot=?').get(taskId || '', id))
  }

  effective(id, taskId) {
    const task = this.task(id, taskId)
    const bot = this.get(id)
    const options = task.overrides || {}
    return { ...bot, ...options, task: taskId, taskName: task.name, project: task.project,
      instructions: [bot.instructions, options.instructions].filter(Boolean).join('\n\n'),
      privateFiles: bot.privateFiles === true,
      webSearch: bot.webSearch !== false,
      grants: bot.grants.filter(key => !options.grants || options.grants.includes(key)),
      restrictions: options.grants, suspended: task.suspended || task.archived || !task.project }
  }

  suspend(taskId) {
    this.db.prepare('UPDATE bot_tasks SET suspended=1 WHERE id=?').run(taskId)
  }

  detach(project) {
    this.db.prepare(`UPDATE bot_jobs SET status='cancelled',finished=? WHERE finished IS NULL AND
      task IN (SELECT id FROM bot_tasks WHERE project=?)`).run(Date.now(),project)
    this.db.prepare('UPDATE bot_tasks SET project=NULL,suspended=1 WHERE project=? AND archived=0').run(project)
  }

  enqueue(bot, message, source, event = null, key = null) {
    if (bot.suspended || !bot.task) throw new Fault('UTR-644', 'Resume the task and select a project first.', 409)
    this.state.ensureAvailable(bot.project)
    if (typeof message !== 'string' || !message.trim() || message.includes('\0') || message.length > 200000) {
      throw new Fault('UTR-604', 'Enter a non-empty bot message under 200,000 characters.')
    }
    const data = event == null ? null : JSON.stringify(event)
    if (key) {
      const existing = this.db.prepare('SELECT * FROM bot_jobs WHERE task=? AND retry_key=?').get(bot.task, key)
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
        `INSERT INTO bot_jobs(id,bot,task,created,source,message,event,status,expires,retry_key)
      VALUES(?,?,?,?,?,?,?,'queued',?,?)`,
      )
      .run(jobId, bot.id, bot.task, now, source, message, data, bot.ttl ? now + bot.ttl * 3600000 : null, key)
    this.db.prepare('UPDATE bots SET updated=? WHERE id=?').run(now, bot.id)
    queueMicrotask(() => this.tick())
    return { jobId, status: 'queued' }
  }

  webhook(headers, body, jobId) {
    const supplied = headers.authorization?.replace(/^Bearer\s+/i, '').trim() || headers['x-webhook-token']?.trim()
    if (!supplied) denied()
    const row = jobId
      ? this.db.prepare('SELECT t.* FROM bot_tasks t JOIN bot_jobs j ON j.task=t.id WHERE j.id=?').get(jobId)
      : this.db.prepare('SELECT * FROM bot_tasks WHERE token=?').get(supplied)
    if (!row || row.archived || !timingSafeEqual(digest(row.token), digest(supplied))) denied()
    const task = unpack(row)
    if (!task.webhook || (task.trigger === 'webhook' && !task.enabled)) denied()
    const bot = this.effective(task.bot, task.id)
    if (!jobId && (body.task ? body.task !== task.id :
        body.project !== task.project || String(body.bot).toLowerCase() !== bot.alias.toLowerCase())) denied()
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

  async api({ action, id, profile, project, config, message, task, taskId, requestId, decision, before, jobId, idempotencyKey }) {
    if (action === 'models') {
      const account = this.state.profile(profile)
      if (this.sessions.updating?.has(account.provider)) throw new Fault('UTR-061', 'This CLI is being updated.', 409)
      await this.sandbox.bus(account)
      return modelOptions(this.sandbox, account)
    }
    if (action === 'create') return { id: this.save(config) }
    const bot = this.get(id)
    if (action === 'order') {
      const ids = this.summaries().map(b => b.id).filter(key => key !== id)
      if (before && !ids.includes(before)) missing()
      ids.splice(before ? ids.indexOf(before) : ids.length, 0, id)
      this.transaction(() => ids.forEach((key,i) => this.db.prepare('UPDATE bots SET position=? WHERE id=?').run(i,key)))
      return {}
    }
    if (action === 'settings') return { bot, tasks: this.tasks(id), timezone: serverTimezone() }
    if (action === 'read') {
      const tabs = this.tasks(id).map(({ id, name, project, archived, suspended, unread }) =>
        ({ id, name, project, archived, suspended, unread }))
      const selected = tabs.find(t => t.id === taskId) || tabs[0]
      if (selected) {
        this.db.prepare('UPDATE bot_tasks SET unread=0 WHERE id=?').run(selected.id)
        selected.unread = 0
      }
      const rows = this.db.prepare(`SELECT rowid AS cursor,id,created,finished,message,response,error,status,profile,source,attempt
        FROM bot_jobs WHERE bot=? AND task=? AND rowid<? ORDER BY rowid DESC LIMIT 100`)
        .all(id, selected?.id || '', before || Number.MAX_SAFE_INTEGER)
      const requests = [...this.approvals.values()].filter(r => r.task === selected?.id)
        .map(({ id, title, text }) => ({ id, title, text }))
      const { name, avatar, updated, paused, memory } = bot
      return { bot: { id, name, project: selected?.project, avatar, updated, paused, memory },
        tabs, selected, jobs: rows.reverse(), requests }
    }
    if (action === 'send') return this.enqueue(this.effective(id,taskId), message, 'user', null, idempotency({}, idempotencyKey))
    if (action === 'jobs')
      return this.db
        .prepare(
          'SELECT id,message,created,status,expires FROM bot_jobs WHERE bot=? AND finished IS NULL ORDER BY rowid',
        )
        .all(id)
    if (action === 'cancel') {
      const active = [...this.active.values()].find(job => job.bot === id && job.id === jobId)
      if (active) {
        active.controller.abort(botCancelled)
      } else {
        this.db.prepare("UPDATE bot_jobs SET status='cancelled',finished=? WHERE bot=? AND id=? AND status IN ('queued','waiting')")
          .run(Date.now(), id, jobId)
      }
      this.state.onStatusChanged?.()
      this.state.onNativeChange?.('bots')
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
      for (const task of this.tasks(id)) this.retry.delete(task.id)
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
    if (action === 'rotate' || action === 'resumeTask') {
      const t = this.task(id,taskId)
      if (t.archived || !t.project) missing()
      if (action === 'rotate') {
        this.db.prepare('UPDATE bot_tasks SET token=? WHERE id=?').run(taskToken(),taskId)
        return { token: this.task(id,taskId).token }
      }
      this.db.prepare('UPDATE bot_tasks SET suspended=0 WHERE id=?').run(taskId)
      this.retry.delete(taskId)
      return {}
    }
    if (action === 'duplicate')
      return this.transaction(() => {
        const copy = this.save({ ...bot, ...config, grants: [], privateFiles: false })
        this.db.prepare('UPDATE bots SET paused=1 WHERE id=?').run(copy)
        for (const t of this.tasks(id).filter(t => !t.archived && t.project))
          this.addTask(copy, { ...t, enabled: false, webhook: false, latest: false })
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
      if (taskId && (this.checking.has(taskId) || [...this.active.values()].some(j => j.task === taskId))) busy()
      const current = taskId && this.db.prepare('SELECT * FROM bot_tasks WHERE id=? AND bot=?').get(taskId, id)
      if (taskId && !current) missing()
      if (action === 'removeTask') {
        if (!current) missing()
        this.archive(taskId, current.archived)
      } else {
        if (current?.archived) missing()
        const settings = taskConfig(task)
        this.state.project(task.project)
        this.state.ensureAvailable(task.project)
        const move = current && current.project !== task.project
        const key = this.transaction(() => {
          if (move) this.archive(taskId)
          return this.addTask(id, settings, move ? null : current)
        })
        if (!bot.paused && settings.enabled && settings.service === 'github') {
          void this.check(key, id, false, true).catch(() => console.warn('UTR-612', key))
        }
        return { taskId: key }
      }
      return {}
    }
    if ([...this.active.values()].some(j => j.bot === id) || this.tasks(id).some((t) => this.checking.has(t.id))) busy()
    if (action === 'save') {
      this.save(config, id)
      for (const task of this.tasks(id)) this.retry.delete(task.id)
    } else if (action === 'clear' || action === 'clearTask') {
      if (action === 'clearTask' && !taskId) missing()
      if (taskId != null) {
        if (!this.db.prepare('SELECT 1 FROM bot_tasks WHERE id=? AND bot=?').get(taskId, id)) missing()
        this.db.prepare('DELETE FROM bot_jobs WHERE bot=? AND task=? AND finished IS NOT NULL').run(id, taskId)
      } else this.db.prepare('DELETE FROM bot_jobs WHERE bot=? AND finished IS NOT NULL').run(id)
    }
    else if (action === 'delete') this.transaction(() => {
      for (const task of this.tasks(id)) this.archive(task.id,true)
      this.db.prepare('DELETE FROM bots WHERE id=?').run(id)
    })
    else missing()
    return {}
  }

  archive(taskId, remove = false) {
    this.retry.delete(taskId)
    this.db.prepare('DELETE FROM project_permissions WHERE kind=?').run('bot:' + taskId)
    if (remove) return this.db.prepare('DELETE FROM bot_tasks WHERE id=?').run(taskId)
    this.db.prepare("UPDATE bot_jobs SET status='cancelled',finished=? WHERE task=? AND finished IS NULL").run(Date.now(),taskId)
    this.db.prepare('UPDATE bot_tasks SET archived=1,next=NULL,token=? WHERE id=?').run(taskToken(),taskId)
  }

  addTask(bot, config, current) {
    const id = current?.id || randomUUID()
    const old = current && unpack(current)
    const filters = ['service', 'kind', 'labels', 'omitBots', 'omitDraft', 'branch', 'author', 'prerelease', 'filter', 'ignore', 'repos']
    const reuse = old?.service === 'github' && filters.every(key => JSON.stringify(old[key]) === JSON.stringify(config[key]))
    const next = config.enabled && config.trigger !== 'webhook' ? nextRun(config, Date.now()) : null
    const clean = { ...config }
    for (const key of ['id','project','token','archived','unread','suspended','next','checked','result']) delete clean[key]
    this.db
      .prepare(
        `INSERT INTO bot_tasks(id,bot,project,token,config,next,checkpoint) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET config=excluded.config,next=excluded.next,checkpoint=excluded.checkpoint`,
      )
      .run(id, bot, config.project, taskToken(), JSON.stringify(clean), next, reuse ? current.checkpoint : null)
    return id
  }

  async check(taskId, id, manual = false, initial = false) {
    if (this.checking.has(taskId)) busy()
    const row = this.db.prepare('SELECT * FROM bot_tasks WHERE id=? AND bot=?').get(taskId, id)
    const task = unpack(row),
      now = Date.now()
    if (task.archived || task.suspended || !task.project || task.trigger === 'webhook') return {}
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
      const bot = this.effective(id, taskId)
      if (bot.suspended || bot.project !== task.project) return {}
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
      this.db.prepare(`DELETE FROM bot_tasks WHERE bot=? AND archived=1
        AND NOT EXISTS(SELECT 1 FROM bot_jobs WHERE task=bot_tasks.id)
        AND NOT EXISTS(SELECT 1 FROM bot_log WHERE task=bot_tasks.id)`).run(row.id)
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
        WHERE b.paused=0 AND t.archived=0 AND t.suspended=0 AND t.next<=? ORDER BY t.next`,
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
          }).catch(() => console.warn('UTR-613'))
      }
      if (this.dispatching) {
        this.dispatchAgain = true
        return
      }
      this.dispatching = true
      void this.dispatch()
        .catch(() => console.warn('UTR-613'))
        .finally(() => {
          this.dispatching = false
          if (this.dispatchAgain) {
            this.dispatchAgain = false
            setImmediate(() => this.tick())
          }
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
    if (!primary) return {}
    const profiles = this.state.profiles()
    const owner = profiles.find(p => p.id === primary)
    if (!owner) return {}
    const backups = []
    let error
    let waiting = false
    const check = async profile => {
      const model = bot[profile.provider] || null
      const effort = bot[profile.provider + 'Effort'] || null
      try {
        await this.sessions.prepare(profile, 'headless')
        const selection = await resolveWebhookModel(this.sandbox, profile, { project: bot.project, model, effort })
        return { profile, selection }
      } catch (failure) {
        error ??= failure instanceof Fault ? failure : new Fault('UTR-614', 'Could not start isolated bot session.')
      }
    }
    const candidates = [owner, ...profiles.filter(p => p.id !== primary && bot.accounts.includes(p.id))]
    for (const profile of candidates) {
      if (profile.deleting || (bot[owner.provider] && !bot[profile.provider])) continue
      if (excluded.has(profile.id) || this.sessions.updating?.has(profile.provider)) {
        waiting = true
        continue
      }
      const data = await this.usage.read(profile, { checkingSignIn: true }).catch(() => null)
      const score = quotaScore(bot, data)
      if (score === null) {
        waiting = true
        continue
      }
      if (profile.id === primary) {
        const match = await check(profile)
        if (match) return match
      } else backups.push({ profile, score })
    }
    for (const { profile } of backups.sort((a, b) => b.score - a.score)) {
      const match = await check(profile)
      if (match) return match
    }
    return waiting ? {} : { error }
  }

  async dispatch() {
    const jobs = this.db
      .prepare(
        `SELECT j.* FROM bot_jobs j JOIN bots b ON b.id=j.bot JOIN bot_tasks t ON t.id=j.task
      WHERE t.suspended=0 AND t.archived=0 AND j.status IN ('queued','waiting') AND b.paused=0 ORDER BY j.rowid`,
      )
      .all()
    const seen = new Set()
    for (const job of jobs) {
      if (seen.has(job.task) || this.retry.get(job.task) > Date.now()) continue
      seen.add(job.task)
      const row = this.db.prepare('SELECT * FROM bots WHERE id=?').get(job.bot)
      if (!row) continue
      const bot = this.effective(job.bot, job.task)
      if (bot.suspended) continue
      if (this.blocked(bot)) continue
      const taskConfigAtStart = this.db.prepare('SELECT config FROM bot_tasks WHERE id=?').get(job.task).config
      const owner = this.state.binding(bot.project)
      const attempts = JSON.parse(job.attempt || '[]')
      const exclude = new Set(attempts.filter((a) => a.until > Date.now()).map((a) => a.profile))
      const { profile, selection, error } = await this.select(bot, exclude)
      await this.state.serial(() => {
        const fresh = this.db.prepare('SELECT * FROM bots WHERE id=?').get(bot.id)
        if (
          this.controller.signal.aborted ||
          !fresh ||
          fresh.paused ||
          !this.db.prepare('SELECT 1 FROM bot_tasks WHERE id=? AND archived=0 AND suspended=0 AND project=? AND config=?')
            .get(job.task,bot.project,taskConfigAtStart) ||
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
        if (error) {
          this.finish(bot, job, null, error.code + ': ' + error.message)
          this.state.onStatusChanged?.()
          this.state.onNativeChange?.('bots')
          return
        }
        if (!profile) {
          this.db.prepare("UPDATE bot_jobs SET status='waiting' WHERE id=?").run(job.id)
          if (job.status !== 'waiting') this.notify(bot, job, 'quota')
          this.retry.set(job.task, Date.now() + min)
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
        const controller = new AbortController()
        controller.signal.addEventListener('abort', () => {
          for (const approval of this.approvals.values()) if (approval.job === job.id) approval.respond('deny')
        }, { once: true })
        this.active.set(bot.project, {
          ...job, policy: bot.policy, owner, controller, project: bot.project, restrictions:bot.restrictions,
          title:bot.name + ' · ' + bot.taskName,
        })
        this.state.onStatusChanged?.()
        this.state.onNativeChange?.('bots')
        void this.run(bot, job, profile, attempts, controller, selection)
          .finally(() => {
            this.active.delete(bot.project)
            this.state.onStatusChanged?.()
            this.state.onNativeChange?.('bots')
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
      WHERE task=? AND status='succeeded' AND finished>=? AND id<>? ORDER BY finished,rowid`,
      )
      .all(bot.task, after, job.id)) {
      if (row.created >= after) history.push({ role: 'user', text: row.message })
      if (row.response) history.push({ role: 'assistant', text: row.response })
    }
    return history
  }

  async run(bot, job, profile, attempts, controller, selection) {
    let result
    try {
      result = await this.runner(this, bot, job, profile, AbortSignal.any([this.controller.signal,controller.signal]), selection)
    } catch (error) {
      result = {
        error:
          error instanceof Fault
            ? error.code + ': ' + error.message
            : 'UTR-614: Could not start isolated bot session.',
      }
    }
    if (controller.signal.reason === botCancelled || (!controller.signal.aborted && result.cancelled)) {
      this.db.prepare("UPDATE bot_jobs SET status='cancelled',finished=? WHERE id=? AND status='running'")
        .run(Date.now(), job.id)
      return
    }
    if (controller.signal.aborted) result = { error: 'UTR-645: Stopped by project security policy.' }
    if (this.controller.signal.aborted) return
    if (
      result.error &&
      /usage[_ -]?limit[_ -]?exceeded|(?:weekly|usage|model|account|5[- ]?hour) limit (?:reached|exceeded|exhausted)|quota[_ -](?:exhausted|exceeded)|hit your usage limit|insufficient_quota|resource_exhausted/i.test(
        result.error,
      )
    ) {
      const active = this.active.get(bot.project)
      if (active?.id === job.id && active.hassWrite) {
        this.finish(bot, job, null, 'UTR-712: Check the Home Assistant action before manually resuming unfinished work.')
        return
      }
      attempts.push({ profile: profile.id, at: Date.now(), until: Date.now() + 5 * min })
      this.db.prepare("UPDATE bot_jobs SET attempt=?,status='queued' WHERE id=?").run(JSON.stringify(attempts), job.id)
      return
    }
    this.finish(bot, job, result.response, result.error)
  }

  finish(bot, job, response, error) {
    this.state.sandbox?.shared?.publicFiles?.repair?.(bot.project)
    if (bot.privateFiles) this.state.sandbox?.shared?.privateFiles?.repair?.(bot.project)
    const now = Date.now()
    this.db
      .prepare('UPDATE bot_jobs SET status=?,response=?,error=?,finished=? WHERE id=?')
      .run(error ? 'failed' : 'succeeded', response ?? null, error ?? null, now, job.id)
    this.db.prepare('UPDATE bots SET updated=? WHERE id=?').run(now, bot.id)
    this.db.prepare('UPDATE bot_tasks SET unread=1 WHERE id=?').run(job.task)
    this.notify(bot, job, error ? 'failed' : 'completed', response || error)
  }

  notify(bot, job, event, text) {
    this.state.onNativeChange?.('bots')
    if (!bot.alerts.includes(event)) return
    void this.notifications
      ?.notify({
        event: event === 'quota' ? 'failed' : event,
        botQuota: event === 'quota',
        chat: job.task,
        botId: job.bot,
        taskId: job.task,
        project: bot.project,
        accountLabel: bot.name + ' · ' + bot.taskName,
        profile: job.profile,
        text,
      })
      .catch(() => {})
  }

  authorize(request) {
    const job = [...this.active.values()].find((j) => j.id === request.chat.slice(4))
    if (!job || job.controller.signal.aborted || this.controller.signal.aborted) return false
    const bot = this.effective(job.bot, job.task)
    const type = request.kind.split(':')[1]
    const key = type === 'github' ? 'github' : type + ':' + request.title.split(' · ').slice(1).join(' · ')
    if (bot.suspended || job.stopped || (bot.restrictions && !bot.restrictions.includes(key))) return false
    const grant = 'bot:' + job.task
    if (bot.grants.includes(key) || this.state.hasProjectPermission(bot.project, grant, key)) return true
    const id = randomUUID()
    this.notify(bot, job, 'approval', request.title)
    return new Promise((resolve) => {
      const respond = (decision) => {
        if (!this.approvals.delete(id)) return
        clearTimeout(timer)
        if (decision === 'always') {
          this.state.addProjectPermission(bot.project, grant, key, request.title)
        }
        resolve(decision !== 'deny')
      }
      const timer = setTimeout(() => respond('deny'), 20 * min)
      this.approvals.set(id, { id, bot: bot.id, task: job.task, job: job.id, key, title: request.title, text: request.text, respond })
    })
  }
}
