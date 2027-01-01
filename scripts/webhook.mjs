import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { Fault } from './fault.mjs'
import { readOnlyMode, runHeadless } from './headless.mjs'
import { UUID, validProject } from './paths.mjs'
import { modelPattern, resolveWebhookModel, supportsReasoning } from './webhook-models.mjs'

const aliasPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const mcpServerPattern = /^[A-Za-z0-9._-]+$/
const mcpToolPattern = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._*-]+$/
const commandPrefixPattern = /^[A-Za-z0-9._/@+-]+(?:\s+[A-Za-z0-9._/@:+=-]+)*$/
const readOnlyCommandRules = [
  'command(ls)',
  'command(pwd)',
  'command(stat)',
  'command(which)',
  'command(wc)',
  'command(git status)',
  'command(git diff)',
  'command(git log)',
]
const modes = {
  grok: new Set(['default', 'plan', 'read-only', 'accept-edits', 'auto', 'turbo']),
  antigravity: new Set(['plan', 'accept-edits', 'auto', 'turbo']),
  codex: new Set(['plan', 'read-only', 'accept-edits', 'workspace-write', 'auto', 'danger-full-access']),
}
const retention = 200

function digest(value) {
  return createHash('sha256').update(value).digest()
}

export function idempotency(headers, value) {
  const header = headers['idempotency-key']
  if ((header != null && typeof header !== 'string') || (value != null && typeof value !== 'string')) {
    throw new Fault('UTR-042', 'Invalid Idempotency-Key.')
  }
  const key = header?.trim() || value?.trim() || null
  if (header?.trim() && value?.trim() && header.trim() !== value.trim()) {
    throw new Fault('UTR-042', 'Conflicting Idempotency-Key header and body values.')
  }
  if (key && (key.length > 128 || /\p{Cc}/u.test(key))) throw new Fault('UTR-042', 'Invalid Idempotency-Key.')
  return key
}

function optional(value, fallback = null) {
  return value == null || value === '' ? fallback : value
}

function callbackUrl(raw) {
  if (raw === null) return null
  try {
    const url = new URL(raw)
    if (typeof raw === 'string' && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) {
      return url.href
    }
  } catch {}
  throw new Fault('UTR-046', 'Invalid callbackUrl. Use an HTTP or HTTPS URL.')
}

function parseAllowMcp(raw) {
  if (raw === undefined || raw === null || raw === false || raw === '') return null
  if (raw === true) return ['mcp(*)']
  const list = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw : null
  if (!list || !list.length || list.length > 64) {
    throw new Fault('UTR-053', 'Invalid allowMcp value. Use true, "*", a server name, or a non-empty array of server or server/tool entries.')
  }
  const rules = new Set()
  for (const item of list) {
    if (typeof item !== 'string') {
      throw new Fault('UTR-053', 'Invalid allowMcp value. Use true, "*", a server name, or a non-empty array of server or server/tool entries.')
    }
    const trimmed = item.trim()
    if (!trimmed || trimmed.length > 128) {
      throw new Fault('UTR-053', 'Invalid allowMcp value. Use true, "*", a server name, or a non-empty array of server or server/tool entries.')
    }
    const inner = (/^mcp\((.+)\)$/.exec(trimmed)?.[1] ?? trimmed).trim()
    if (inner === '*') rules.add('mcp(*)')
    else if (mcpServerPattern.test(inner)) rules.add(`mcp(${inner}/*)`)
    else if (mcpToolPattern.test(inner)) rules.add(`mcp(${inner})`)
    else {
      throw new Fault('UTR-053', 'Invalid allowMcp value. Use true, "*", a server name, or a non-empty array of server or server/tool entries.')
    }
  }
  return rules.has('mcp(*)') ? ['mcp(*)'] : [...rules]
}

function parseAllowCommands(raw) {
  if (raw === undefined || raw === null || raw === false || raw === '') return null
  const list = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw : null
  const invalid = () => new Fault('UTR-053', 'Invalid allowCommands value. Use "read-only", a command prefix, or a non-empty array of command prefixes.')
  if (!list || !list.length || list.length > 64) throw invalid()
  const rules = new Set()
  for (const item of list) {
    if (typeof item !== 'string') throw invalid()
    const trimmed = item.trim()
    if (!trimmed || trimmed.length > 128) throw invalid()
    if (trimmed === 'read-only') {
      for (const rule of readOnlyCommandRules) rules.add(rule)
      continue
    }
    const inner = (/^command\((.+)\)$/.exec(trimmed)?.[1] ?? trimmed).trim().replace(/\s+/g, ' ')
    if (!inner || !commandPrefixPattern.test(inner)) throw invalid()
    rules.add(`command(${inner})`)
  }
  return [...rules]
}

function resolveAliasField(body, camel, snake, parser) {
  const hasCamel = Object.hasOwn(body, camel)
  const hasSnake = Object.hasOwn(body, snake)
  const camelValue = hasCamel ? parser(body[camel]) : null
  const snakeValue = hasSnake ? parser(body[snake]) : null
  if (hasCamel && hasSnake && JSON.stringify(camelValue) !== JSON.stringify(snakeValue)) {
    throw new Fault('UTR-053', `Conflicting ${camel} and ${snake} values.`)
  }
  return hasCamel ? camelValue : snakeValue
}

function readOptions(body, defaults) {
  const { project, message, jsonSchema } = body
  if (!validProject(project)) throw new Fault('UTR-013', 'Enter a valid project folder name.')
  if (typeof message !== 'string' || !message.trim() || message.includes('\0')) {
    throw new Fault('UTR-044', 'Request field "message" must be a non-empty string.')
  }
  if (body.chat != null && typeof body.chat !== 'string') throw new Fault('UTR-045', 'Invalid chat identifier.')
  const target = body.chat?.trim()
  const chat = !target || target.toLowerCase() === 'new' ? 'new' : UUID.test(target) ? target.toLowerCase() : target
  if (chat !== 'new' && !UUID.test(chat) && !aliasPattern.test(chat)) {
    throw new Fault('UTR-045', 'Invalid chat identifier.')
  }
  if (jsonSchema != null && (typeof jsonSchema !== 'object' || Array.isArray(jsonSchema))) {
    throw new Fault('UTR-047', 'Invalid jsonSchema. Use a JSON object.')
  }
  const mode = optional(body.mode)
  const model = optional(body.model, defaults.model)
  const effort = optional(body.reasoning, defaults.reasoning)
  if (model !== null) {
    const candidates = Array.isArray(model) ? model : [model]
    if (!candidates.length || !candidates.every(value => typeof value === 'string' && modelPattern.test(value))) {
      throw new Fault('UTR-048', 'Provide a model identifier or a non-empty array of model identifiers.')
    }
  }
  if (Object.hasOwn(body, 'effort')) throw new Fault('UTR-052', 'Use the reasoning field for the reasoning level.')
  const allowMcp = resolveAliasField(body, 'allowMcp', 'allow_mcp', parseAllowMcp)
  const allowCommands = resolveAliasField(body, 'allowCommands', 'allow_commands', parseAllowCommands)
  return {
    project, message, chat, mode, model, effort, allowMcp, allowCommands,
    schema: jsonSchema == null ? null : JSON.stringify(jsonSchema),
    callback: callbackUrl(optional(body.callbackUrl, defaults.callback)),
  }
}

async function deliver(url, job, signal) {
  let failure
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const result = await fetch(url, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(job),
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      })
      await result.body?.cancel()
      if (result.ok) return null
      failure = 'HTTP ' + result.status
      if (result.status < 500 && result.status !== 429) break
    } catch (error) {
      failure = error.message
      if (signal.aborted) break
    }
    if (attempt === 0) {
      try { await sleep(1000, null, { signal }) } catch { break }
    }
  }
  return failure
}

export class Webhook {
  #queues = new Map()
  #controller = new AbortController()

  constructor(state, sandbox, sessions, { token, model, reasoning, callback, timeout, runner = runHeadless } = {}) {
    this.state = state
    this.sandbox = sandbox
    this.sessions = sessions
    this.token = token ? digest(token.trim()) : null
    this.defaults = { model: model || null, reasoning: reasoning || null, callback: callback || null }
    this.timeout = Number.isSafeInteger(Number(timeout)) && Number(timeout) > 0 && Number(timeout) <= 0x7fffffff
      ? Number(timeout) : 1_800_000
    this.runner = runner
    this.db = state.db
    this.db.prepare(`UPDATE webhook_jobs SET status = 'failed',
      result = json_set(result, '$.status', 'failed', '$.finishedAt', ?, '$.error',
        'UTR-049: Utaru restarted before the job completed.') WHERE status IN ('queued', 'running')`)
      .run(new Date().toISOString())
    this.db.exec(`UPDATE webhook_jobs SET result = json_set(result, '$.callbackStatus', 'failed',
      '$.callbackError', 'Utaru restarted before delivery completed.')
      WHERE json_extract(result, '$.callbackStatus') = 'pending'`)
  }

  authorize(headers) {
    if (!this.token) throw new Fault('UTR-040', 'Webhook is disabled until UTARU_WEBHOOK_TOKEN is set.', 503)
    const authorization = headers.authorization
    const supplied = /^bearer\s+/i.test(authorization || '')
      ? authorization.replace(/^bearer\s+/i, '').trim() : headers['x-webhook-token']?.trim()
    if (!supplied || !timingSafeEqual(digest(supplied), this.token)) {
      throw new Fault('UTR-041', 'Invalid or missing webhook token.', 401)
    }
  }

  get(id) {
    const found = this.db.prepare('SELECT result FROM webhook_jobs WHERE id = ?').get(id)
    if (!found) throw new Fault('UTR-043', 'Webhook job was not found.', 404)
    return JSON.parse(found.result)
  }

  async #profile(project, chat) {
    const assigned = this.state.binding(project)
    if (UUID.test(chat)) {
      const profiles = this.state.profiles().filter(profile => !profile.deleting)
      const results = await Promise.allSettled(profiles.map(profile => this.sandbox.metadata(profile, 'list')))
      const matches = profiles.filter((_, index) => results[index].value?.some(row => row.project === project && row.id === chat))
      const owner = matches.find(profile => profile.id === assigned) ?? (matches.length === 1 ? matches[0] : null)
      if (owner) return owner
      if (matches.length) throw new Fault('UTR-039', 'More than one account has this chat.', 409)
      if (results.some(result => result.status === 'rejected')) throw new Fault('UTR-018', 'Account history could not be loaded.', 503)
      throw new Fault('UTR-039', 'This chat does not belong to the selected project.', 404)
    }
    if (!assigned) throw new Fault('UTR-038', 'Assign the project to an account to start a webhook job.', 409)
    return this.state.profile(assigned)
  }

  async accept(headers, body) {
    const options = readOptions(body, this.defaults)
    const key = idempotency(headers, body.idempotencyKey)
    const hash = key ? digest(JSON.stringify(options)).toString('hex') : null
    return this.state.serial(async () => {
      const existing = key && this.db.prepare('SELECT request_hash, result FROM webhook_jobs WHERE idempotency_key = ?').get(key)
      if (existing) {
        if (existing.request_hash !== hash) throw new Fault('UTR-050', 'Idempotency-Key already has a different request.', 409)
        return { status: 200, body: this.#acknowledgment(JSON.parse(existing.result), true) }
      }

      const { project, chat, mode, effort, callback } = options
      this.state.project(project)
      this.state.ensureAvailable(project)
      if (this.state.bots?.running(project)) throw new Fault('UTR-602', 'Wait for the bot to finish its work.', 409)
      const profile = await this.#profile(project, chat)
      if (mode !== null && !modes[profile.provider].has(mode)) throw new Fault('UTR-051', 'Invalid mode for the project’s CLI.')
      if (effort !== null && !supportsReasoning(profile.provider, effort)) {
        throw new Fault('UTR-052', 'Invalid reasoning level for the project’s CLI.')
      }
      const job = {
        jobId: randomUUID(), status: 'queued', project, chat, mode, model: null, reasoning: effort,
        profile: profile.id, provider: profile.provider,
        conversationId: UUID.test(chat) ? chat : null,
        response: null, structuredOutput: null, error: null, durationSeconds: null,
        numTurns: null, usage: null, callbackStatus: callback ? 'pending' : null,
        callbackError: null, createdAt: new Date().toISOString(), startedAt: null, finishedAt: null,
      }
      this.db.prepare(`INSERT INTO webhook_jobs VALUES (?, ?, ?, ?, ?, ?)`)
        .run(job.jobId, project, job.status, key, hash, JSON.stringify(job))
      this.db.prepare(`DELETE FROM webhook_jobs WHERE id IN (
        SELECT id FROM webhook_jobs WHERE status IN ('succeeded', 'failed')
        AND json_extract(result, '$.callbackStatus') IS NOT 'pending' ORDER BY rowid DESC LIMIT -1 OFFSET ?
      )`).run(retention)

      const previous = this.#queues.get(project) ?? Promise.resolve()
      const next = previous.then(() => this.#run(job, profile, options)).catch(error => {
        console.error('UTR-049', job.jobId, error.message)
      }).finally(() => {
        if (this.#queues.get(project) === next) this.#queues.delete(project)
      })
      this.#queues.set(project, next)
      return { status: 202, body: this.#acknowledgment(job) }
    })
  }

  #acknowledgment({ jobId, status, project, chat }, deduplicated = false) {
    const body = { ok: true, jobId, status, project, chat, statusUrl: '/api/webhook/jobs/' + jobId }
    if (deduplicated) body.deduplicated = true
    return body
  }

  #save(job) {
    this.db.prepare('UPDATE webhook_jobs SET status = ?, result = ? WHERE id = ?')
      .run(job.status, JSON.stringify(job), job.jobId)
  }

  async #run(job, profile, options) {
    const controller = new AbortController()
    const signal = AbortSignal.any([this.#controller.signal,controller.signal])
    const info = { id:job.jobId, profile:profile.id, project:job.project, title:job.chat }
    let scope
    const useAlias = job.chat !== 'new' && !job.conversationId
    const conversation = useAlias
      ? this.db.prepare('SELECT conversation FROM webhook_chats WHERE profile = ? AND project = ? AND alias = ?')
        .get(profile.id, job.project, job.chat)?.conversation ?? null
      : job.conversationId
    job.conversationId = conversation
    job.status = 'running'
    job.startedAt = new Date().toISOString()
    this.#save(job)
    try {
      signal.throwIfAborted()
      await this.sessions.prepare(profile, 'headless')
      signal.throwIfAborted()
      const selection = await resolveWebhookModel(this.sandbox, profile, options)
      signal.throwIfAborted()
      if (selection.model !== null) {
        job.model = selection.model
        job.reasoning = selection.reasoning
        this.#save(job)
      }
      const writable = !readOnlyMode(job.mode) && this.state.binding(job.project) === profile.id
      info.chat = conversation
      scope = this.state.policy?.scope(info, () => controller.abort())
      const onConversation = id => {
        info.chat = id
        job.conversationId = id
        if (useAlias && !conversation) {
          this.db.prepare('INSERT OR IGNORE INTO webhook_chats VALUES (?, ?, ?, ?)')
            .run(profile.id, job.project, job.chat, id)
        }
        this.#save(job)
      }
      Object.assign(job, await this.runner(this.sandbox, profile, {
        ...options, ...scope, model: selection.model, effort: selection.effort, writable, conversation,
      }, { signal, timeout: this.timeout, onConversation }))
      if (job.error) job.error = 'UTR-049: ' + job.error
    } catch (error) {
      job.error = `${error instanceof Fault ? error.code : 'UTR-049'}: ${error.message}`
    }
    scope?.release()
    if (controller.signal.aborted) job.error = 'UTR-645: Stopped by project security policy.'
    job.status = job.error ? 'failed' : 'succeeded'
    job.finishedAt = new Date().toISOString()
    this.db.exec('BEGIN')
    try {
      this.#save(job)
      if (job.status === 'succeeded') this.state.completeChat({ profile: profile.id, project: job.project, chat: job.conversationId })
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    if (options.callback) {
      job.callbackError = await deliver(options.callback, job, this.#controller.signal)
      job.callbackStatus = job.callbackError ? 'failed' : 'sent'
      this.#save(job)
    }
  }

  close() {
    this.#controller.abort(new Error('Utaru stopped before the job completed.'))
  }
}
