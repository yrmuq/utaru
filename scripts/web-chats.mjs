import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { Fault } from './fault.mjs'
import { validUploadName } from './uploads.mjs'
import { vaultKey } from './project-policy.mjs'
import { UUID } from './paths.mjs'
import { AntigravityChat, CodexChat, GrokChat, userPresentation } from './chat-providers.mjs'

const idleTimeout = 60 * 60_000
const maxIdleSessions = 3
const chatOptions = ['model', 'effort', 'mode']
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const audioTypes = new Set(['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/mp4', 'audio/x-m4a', 'audio/webm', 'audio/flac', 'audio/aac'])
const videoTypes = new Set(['video/mp4', 'video/webm', 'video/quicktime'])
const messageDigest = text => createHash('sha256').update((text ?? '').trim()).digest('hex')
export const promptLimit = 64 * 1024 * 1024

export function promptInput(payload, attachments) {
  const { text = '', files = [] } = payload
  if (typeof text !== 'string' || text.length > 200_000 || !Array.isArray(files) || files.length > 8 ||
      (!text.trim() && !files.length)) throw new Fault('UTR-245', 'Enter a message or attach a supported file.')
  return files.map(file => {
    const invalid = () => new Fault('UTR-245', 'Enter a message or attach a supported file.')
    if (!validUploadName(file?.name) || file.name.length > 240) throw invalid()
    const { name, mime, data, kind, text } = file
    if (typeof text === 'string' && attachments?.text && text.length <= 200_000) return { name, text, bytes: Buffer.from(text) }
    if (typeof data !== 'string' || data.length > 44_000_000 || data.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw invalid()
    const bytes = Buffer.from(data, 'base64')
    if (attachments?.audio && (kind === 'audio' || audioTypes.has(mime)) && audioTypes.has(mime) && bytes.length > 0 && bytes.length <= 32_000_000) {
      return { name, kind: 'audio', mime: mime === 'audio/mp3' ? 'audio/mpeg' : mime, data, bytes }
    }
    if (attachments?.video && (kind === 'video' || videoTypes.has(mime)) && videoTypes.has(mime) && bytes.length > 0 && bytes.length <= 32_000_000) {
      return { name, kind: 'video', mime, data, bytes }
    }
    if (attachments?.pdf && mime === 'application/pdf' && /\.pdf$/i.test(name) && bytes.length > 0 && bytes.length <= 32_000_000) {
      return { name, kind: 'pdf', mime: 'application/pdf', data, bytes }
    }
    if (kind === 'file' && attachments?.text && bytes.length && bytes.length <= 32_000_000 &&
        /\.(?:zip|tar|gz|bz2|7z|xz|rar|pdf|docx?|xlsx?|pptx?|odt|ods|odp|rtf|epub)$/i.test(name)) return { name, bytes }
    if (kind === 'text' && attachments?.text && bytes.length <= 200_000) return { name, text: new TextDecoder().decode(bytes), bytes }
    if (attachments?.image && imageTypes.has(mime) && bytes.length > 0 && bytes.length <= 16_000_000) return { name, mime, data, bytes }
    throw invalid()
  }).map((file, i) => {
    const range = files[i].range
    if (range === undefined || range === '') return file
    if (typeof range !== 'string' || range.length > 120 || /[\p{Cc}]/u.test(range) ||
        !(/\.(?:pdf|xlsx?|ods|csv|tsv|docx?|odt|pptx?|odp)$/i.test(file.name) || ['audio', 'video'].includes(file.kind))) {
      throw new Fault('UTR-660', 'Invalid attachment range.')
    }
    return { ...file, range: range.trim() }
  })
}

const providerChat = { codex: CodexChat, antigravity: AntigravityChat, grok: GrokChat }

class WebChat {
  #items = new Map()
  #preview = []
  #older = []
  #openError
  #changes = new Map()
  #approvals = new Map()
  #settings = {}
  #nextSettings = {}
  #applyingSettings
  #viewers = new Set()
  #clients = new Set()
  #timer
  #meta = true
  #history = false
  #closed = false
  #taskStartedAt
  #taskFinishedAt
  #taskId
  #lastAgent
  #limitFailure
  #finalAgent
  #userCount = 0
  #previousPrompt
  #needsTitle
  #turnEdited = false
  #cancelled = false
  #soundSeq = 0
  #queue = []
  // Only an editor that paused dispatch may resume it. A later stop replaces its ID with true.
  #queuePaused = false
  #dispatching = null
  #starting = false
  #sending = null
  #urgent = null
  #steps = []
  #phase = null
  #silent = false
  #failure = false
  #agents = new Map()
  #autoReview = []
  #editing = false
  #turnActivityAt = 0
  #healthAt = 0
  #cancelTimer
  #watchdogTimer
  #healthChecking = false
  #recovering = null
  #cancelTimeoutMs
  #healthCheckIntervalMs
  #turnStallTimeoutMs
  #endedResolve

  constructor(sandbox, state, profile, options) {
    this.info = { id: options.id || randomUUID(), view: 'utaru', profile: profile.id, project: options.project, writable: options.writable,
      mode: options.mode, chat: options.chat, status: 'idle' }
    this.#needsTitle = options.mode === 'new' && !options.chat
    this.authToken = randomUUID()
    this.chatSocket = options.chatSocket || null
    this.state = state
    this.sandbox = sandbox
    this.profile = profile
    this.provider = profile.provider
    this.cwd = join(sandbox.shared.projects, options.project)
    this.uploads = sandbox.shared.uploads
    this.skillIndex = sandbox.shared.skillIndex
    this.lastActivity = Date.now()
    if (options.preview && options.chat) {
      this.info.connecting = true
      this.#preview = state.readPreview?.(this.info) ?? []
      this.#settings.attachments = { image: true, audio: true, video: true, pdf: true, text: true }
    }
    this.#cancelTimeoutMs = options.cancelTimeoutMs ?? 5_000
    this.#healthCheckIntervalMs = options.healthCheckIntervalMs ?? 45_000
    this.#turnStallTimeoutMs = options.turnStallTimeoutMs ?? 15 * 60_000
    this.ended = new Promise(resolve => { this.#endedResolve = resolve })
    const Agent = providerChat[profile.provider]
    this.agent = new Agent(sandbox, profile, this)
    this.watchRpc(this.agent.rpc)
  }

  watchRpc(rpc) {
    if (!rpc?.closed) return
    void rpc.closed.then(() => {
      if (this.agent.rpc === rpc && !this.agent.restarting) this.#endedResolve?.()
    })
  }

  providerAlive() { this.#healthAt = Date.now() }

  touch() {
    const now = Date.now()
    this.lastActivity = now
    if (this.#silent) {
      this.#silent = false
      this.#publish()
    }
    this.#turnActivityAt = now
  }

  get inUse() { return this.#clients.size > 0 }
  get editing() { return this.#editing }
  get viewing() { return [...this.#viewers].some(client => client.readyState === 1) }
  get activeWork() {
    return !this.loaded || this.#editing || Boolean(this.switching || this.setting || this.#recovering ||
      this.#starting || this.#sending || this.#dispatching || this.#urgent || this.info.status !== 'idle' ||
      (this.#queue.length && !this.#queuePaused))
  }
  get busy() { return this.activeWork || Boolean(this.#queue.length) }
  get idle() { return !this.#closed && !this.inUse && !this.activeWork && !this.#approvals.size }

  id() { return randomUUID() }

  saveSettings(patch) {
    if (!this.info.chat || !patch || !Object.keys(patch).length) return
    if (this.state.saveChatSettings) {
      this.state.saveChatSettings(this.info, patch)
      return
    }
    if (patch.mode) this.state.saveChatMode?.(this.info, patch.mode)
  }

  hasProjectPermission(rule) {
    return Boolean(this.info.project && rule && this.state.hasProjectPermission?.(this.info.project, rule.kind, rule.signature))
  }

  saveProjectPermission(rule) {
    if (!this.info.project || !rule) return
    this.state.addProjectPermission?.(this.info.project, rule.kind, rule.signature, rule.title)
  }

  isFreeMode() {
    const mode = this.#displaySettings().mode?.current
    return mode === 'never' || mode === 'turbo'
  }

  authorizeVault({ kind, signature, allSignature, title, text }) {
    if (this.#closed) return Promise.resolve(false)
    if (this.isFreeMode()) return Promise.resolve(true)
    if (kind && allSignature && this.hasProjectPermission({ kind, signature: allSignature })) return Promise.resolve(true)
    if (kind && signature && this.hasProjectPermission({ kind, signature })) return Promise.resolve(true)
    const requestId = `vault:${randomUUID()}`
    return new Promise(resolve => {
      let settled = false
      const finish = decision => {
        if (settled) return
        settled = true
        if (decision === 'always' && kind && signature) {
          this.saveProjectPermission({ kind, signature, title })
        } else if (decision === 'allow_all' && kind && allSignature) {
          this.saveProjectPermission({ kind, signature: allSignature, title })
        }
        resolve(decision === 'allow' || decision === 'always' || decision === 'allow_all')
      }
      const options = [
        { id: 'allow', label: 'allow', kind: 'allow_once' },
        { id: 'always', label: 'always allow', kind: 'allow_always' },
        ...(allSignature ? [{ id: 'allow_all', label: 'allow all', kind: 'allow_all' }] : []),
        { id: 'deny', label: 'deny', kind: 'reject_once' },
      ]
      this.approve(requestId, {
        tone: 'vault', key: vaultKey({ kind, title }),
        title,
        ...(text ? { text } : {}),
        options,
      }, finish, () => finish('deny'), () => finish('deny'))
    })
  }

  securityStop() {
    this.error('UTR-645: Stopped by project security policy.')
    void this.act('cancel', {}).catch(() => this.close())
  }

  policyChanged(removed, changed) {
    for (const [id, approval] of this.#approvals) {
      if (approval.public.tone === 'vault' && removed.includes(approval.public.key)) {
        approval.cancel()
        this.resolved(id)
      }
    }
    if (changed) this.refreshPolicy = true
    this.refreshIfIdle()
  }

  refreshIfIdle() {
    if (!this.refreshPolicy || this.#editing || this.#closed || !this.loaded || this.#recovering || this.info.status !== 'idle' || this.setting) return
    this.refreshPolicy = false
    this.#publish()
    this.#recovering = (async () => {
      this.agent.restarting = true
      await this.agent.close()
      if (this.#closed) return
      const Agent = providerChat[this.provider]
      this.agent = new Agent(this.sandbox,this.profile,this)
      this.watchRpc(this.agent.rpc)
      this.#items.clear()
      this.#changes.clear()
      this.#userCount = 0
      this.#history = true
      await this.load()
      this.#publish()
    })().catch(() => this.close()).finally(() => {
      this.#recovering = null
      this.#publish()
      this.refreshIfIdle()
      this.#drainQueue()
    })
  }

  identify(chat) {
    if (typeof chat !== 'string' || !UUID.test(chat)) throw new Fault('UTR-240', 'The CLI did not return a chat ID.', 502)
    if (this.info.chat && this.info.chat !== chat) throw new Fault('UTR-244', 'This CLI cannot load the saved chat in Utaru.', 409)
    if (!this.info.chat) this.sandbox.invalidateHistory?.(this.info.profile)
    this.info.chat = chat
    const pending = {}
    for (const kind of chatOptions) {
      const value = this.#nextSettings[kind] ?? this.#applyingSettings?.[kind]
      if (value) pending[kind] = value
    }
    this.saveSettings(pending)
    this.#publish()
  }

  options(patch) {
    Object.assign(this.#settings, patch)
    this.#publish()
  }

  #displaySettings() {
    const pending = { ...this.#applyingSettings }
    if (this.#nextSettings.model) delete pending.effort
    Object.assign(pending, this.#nextSettings)
    if (!Object.keys(pending).length) return this.#settings
    return { ...this.#settings, ...this.agent.nextOptions(pending) }
  }

  item(id, patch) {
    if (!id) return
    const previous = this.#items.get(id)
    const next = { ...previous, id }
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) next[key] = typeof value === 'string' && value.length > 250_000 ? value.slice(-250_000) : value
    }
    if (this.info.status !== 'idle') {
      next.turnId ??= this.#taskId
      if (next.turnId === this.#taskId && next.role === 'tool' && next.kind === 'edit') {
        this.#turnEdited = true
      }
      if (next.turnId === this.#taskId && next.role === 'user') {
        next.sentAt ??= this.#taskStartedAt
        if (!previous) {
          this.#userCount++
          this.#previousPrompt = next
          this.#rememberPrompt()
        }
      } else if (next.turnId === this.#taskId && next.role === 'agent' && next.text?.trim()) {
        this.#lastAgent = id
        if (next.phase === 'final_answer') this.#finalAgent = id
      }
    }
    this.#items.set(id, next)
    this.#changes.set(id, next)
    if (this.info.status !== 'idle') this.touch()
    this.#publish(false)
  }

  append(id, role, delta, extra) {
    if (typeof delta !== 'string' || !delta) return
    const prev = this.#items.get(id)
    this.item(id, { ...(prev?.acpMessageId ? { acpMessageId: prev.acpMessageId } : {}), role, text: (prev?.text ?? '') + delta, ...extra })
  }

  prepend(items) {
    this.#items = new Map([...items.filter(item => item.id).map(item => [item.id, item]), ...this.#items])
    this.#history = true
    this.#publish()
  }

  #clearWatchdog() {
    clearInterval(this.#watchdogTimer)
    this.#watchdogTimer = undefined
  }

  #armWatchdog() {
    if (this.#closed || this.#watchdogTimer || this.info.status !== 'working') return
    const checkPeriod = Math.min(15_000, Math.max(25, Math.floor(Math.min(this.#healthCheckIntervalMs, this.#turnStallTimeoutMs) / 2)))
    this.#watchdogTimer = setInterval(() => {
      if (this.#closed || this.info.status !== 'working') return
      const now = Date.now()
      const silentMs = now - this.#turnActivityAt
      const unresponsiveMs = now - Math.max(this.#turnActivityAt, this.#healthAt)
      if (unresponsiveMs >= this.#turnStallTimeoutMs) {
        this.#clearWatchdog()
        this.error('The provider stopped responding.')
        this.#finishAndRecover(false)
        return
      }
      if (!this.#silent && silentMs >= this.#healthCheckIntervalMs) {
        this.#silent = true
        this.#publish()
      }
      if (typeof this.agent.checkTurnHealth === 'function' && unresponsiveMs >= this.#healthCheckIntervalMs && !this.#healthChecking) {
        this.#healthChecking = true
        void Promise.resolve().then(() => this.agent.checkTurnHealth()).catch(() => {}).finally(() => {
          this.#healthChecking = false
        })
      }
    }, checkPeriod)
    this.#watchdogTimer.unref()
  }

  setSteps(list) {
    if (!Array.isArray(list)) return
    this.#steps = list
      .filter(step => step && typeof step.title === 'string' && step.title.trim())
      .slice(0, 24)
      .map(step => ({
        title: step.title.trim(),
        status: ['pending', 'in_progress', 'done', 'skipped', 'failed'].includes(step.status) ? step.status : 'pending',
      }))
    this.#publish(true)
  }

  setPhase(kind, title = '') {
    const cleanKind = ['sending', 'thinking', 'tool', 'mcp', 'responding', 'command', 'retry', 'agents'].includes(kind) ? kind : null
    if (!cleanKind) {
      if (this.#phase) {
        this.#phase = null
        this.#publish(true)
      }
      return
    }
    const cleanTitle = typeof title === 'string' ? title.trim().slice(0, 120) : ''
    if (this.#phase?.kind === cleanKind && this.#phase?.title === cleanTitle) return
    this.#phase = { kind: cleanKind, title: cleanTitle, startedAt: Date.now() }
    this.#publish(true)
  }

  childStatus(event) {
    if (this.provider !== 'antigravity' || !this.info.chat || event?.parent !== this.info.chat ||
        !UUID.test(event.id) || !['working', 'completed', 'stopped', 'failed'].includes(event.status)) return
    this.trackAgent(event.id, { status: event.status })
  }

  hasAgent(id) { return this.#agents.has(id) }

  trackAgent(id, update) {
    if (typeof id !== 'string' || !id || id.length > 200 || id === this.info.chat) return
    const previous = this.#agents.get(id)
    const agent = { id, status: 'idle', ...previous }
    for (const key of ['title', 'role', 'task', 'result']) {
      const value = update[key]
      if (typeof value === 'string' && value.trim()) agent[key] = value.trim().slice(0, key === 'result' ? 2000 : 360)
    }
    if (update.status) agent.status = update.status
    if (['working', 'waiting'].includes(agent.status)) {
      if (!previous?.startedAt || previous.finishedAt) agent.startedAt = Date.now()
      delete agent.finishedAt
    } else if (agent.startedAt) agent.finishedAt ??= Date.now()
    this.#agents.set(id, agent)
    if (this.#agents.size > 64) this.#agents.delete(this.#agents.keys().next().value)
    this.#publish()
  }

  get activeOperation() {
    if (['command', 'tool', 'mcp', 'agents'].includes(this.#phase?.kind)) return this.#phase
    if (this.#phase?.kind === 'thinking' && [...this.#agents.values()].some(agent => agent.status === 'working')) {
      return { kind: 'agents', startedAt: this.#phase.startedAt }
    }
    return null
  }

  #displayPhase() {
    if (this.info.connecting) return { kind: 'connecting' }
    if (this.#recovering) return { kind: 'recovering' }
    if (this.#cancelled) return { kind: 'stopping' }
    if (this.info.status === 'waiting') return { kind: 'waiting' }
    if (this.#limitFailure) return { kind: 'quota', title: this.#limitFailure.label }
    if (this.#failure) return { kind: 'error' }
    if (this.info.status === 'idle') return null
    const operation = this.activeOperation
    if (operation) return operation
    if (this.#silent && this.#phase?.kind !== 'retry') return { kind: 'silent', startedAt: this.#turnActivityAt }
    return this.#phase
  }

  recordAutoReview(entry) {
    if (!entry || typeof entry !== 'object') return
    this.#autoReview.push({
      title: String(entry.title || '').slice(0, 160),
      decision: String(entry.decision || ''),
      reason: String(entry.reason || '').slice(0, 240),
      at: Date.now(),
    })
    if (this.#autoReview.length > 40) this.#autoReview.shift()
    this.#publish(true)
  }

  statusSummary() {
    return {
      info: this.info,
      settings: this.#displaySettings(),
      steps: this.#steps,
      phase: this.#displayPhase(), agents: [...this.#agents.values()],
      autoReview: this.#autoReview.slice(-20),
    }
  }

  recentTranscriptSummary(limit = 4) {
    const rows = []
    for (const item of this.#items.values()) {
      if ((item.role === 'user' || item.role === 'agent') && item.text?.trim()) {
        rows.push(`${item.role === 'user' ? 'User' : 'Assistant'}: ${item.text.trim().slice(0, 600)}`)
      }
    }
    return rows.slice(-limit).join('\n\n')
  }

  #applyScheduledSettings({ mode, model, effort } = {}) {
    const display = this.#displaySettings()
    const patch = {}
    if (mode && typeof mode === 'string' && display.mode?.values?.some(option => option.id === mode)) {
      this.#nextSettings.mode = mode
      patch.mode = mode
    }
    const targetModel = model && typeof model === 'string'
      ? display.model?.values?.find(option => option.id === model)
      : null
    if (targetModel) {
      this.#nextSettings.model = model
      patch.model = model
      const allowedEfforts = Array.isArray(targetModel.efforts) ? targetModel.efforts : null
      if (effort && typeof effort === 'string' && (!allowedEfforts || allowedEfforts.includes(effort))) {
        this.#nextSettings.effort = effort
        patch.effort = effort
      } else {
        delete this.#nextSettings.effort
        patch.effort = null
      }
    }
    if (Object.keys(patch).length) this.saveSettings(patch)
  }

  #replaceQueue(next, scheduledId) {
    if (this.#closed) throw new Fault('UTR-034', 'The terminal has already closed.', 404)
    if (next.length > 20) throw new Fault('UTR-249', 'Wait for the current chat action to finish.', 409)
    this.state.saveQueue?.(this.info, this.#sending ? [this.#sending, ...next] : next, scheduledId)
    this.#queue = next
    if (!next.length) this.#queuePaused = false
    this.#publish()
  }

  #queuedPrompt(raw, payload) {
    const files = (raw.files ?? []).map(
      ({ name, kind, mime, data, text, range }) => typeof text === 'string'
        ? { name, text, range } : { name, kind, mime: typeof mime === 'string' ? mime : undefined, data, range })
    return { id: this.id(), action: 'prompt', text: raw.text ?? '', files, skills: payload.skills ?? [] }
  }

  #canSteer(item) {
    return item.action === 'prompt' && !item.scheduled && this.info.status !== 'idle' && this.agent.turn &&
      typeof this.agent.steer === 'function' && !this.refreshPolicy && !this.agent.compacting &&
      !this.#cancelled && !this.setting && !this.#recovering
  }

  #drainQueue() {
    if (!this.loaded || this.#closed || this.#starting || this.#sending || this.#dispatching || this.#recovering || this.setting || this.#editing || this.info.status !== 'idle') return
    const next = this.#urgent || (!this.#queuePaused && this.#queue[0])
    if (next) void this.#dispatch(next, false).catch(error => {
      if (!this.#closed) this.error(error.message, error.rpcData)
    })
  }

  async #dispatch(item, steer) {
    this.#dispatching = item
    this.#urgent = null
    this.#publish()
    try {
      const prepared = item.action === 'prompt'
        ? await this.#preparePrompt({ ...item, skills: item.skills.map(skill => skill.path) })
        : { payload: item, files: [] }
      if (this.#closed || this.#cancelled) throw new Fault('UTR-249', 'Wait for the current chat action to finish.', 409)
      if (steer && this.#canSteer(item)) {
        this.#upload(prepared.files)
        await this.agent.steer(prepared.payload.text, prepared.files, prepared.payload.skills)
        this.#replaceQueue(this.#queue.filter(row => row !== item))
      } else {
        if (this.info.status !== 'idle' || this.#recovering) throw new Fault('UTR-249', 'Wait for the current chat action to finish.', 409)
        this.#applyScheduledSettings(item)
        await this.#startTurn(item, prepared.payload, prepared.files)
      }
    } catch (error) {
      this.#queuePaused = true
      throw error
    } finally {
      this.#dispatching = null
      this.#publish()
      this.#drainQueue()
    }
  }

  async #queueAction(action, payload) {
    if (this.#starting || this.#dispatching || this.#urgent || this.#cancelled) throw new Fault('UTR-249', 'Wait for the current chat action to finish.', 409)
    if (action === 'resume-queue') {
      if (payload.itemId && this.#queuePaused !== payload.itemId) return
      this.#queuePaused = false
      this.#publish()
      return this.#drainQueue()
    }
    const item = this.#queue.find(row => row.id === payload.itemId)
    const stale = () => new Fault('UTR-659', 'This queued message changed or was already sent.', 409)
    if (!item) throw stale()
    if (action === 'cancel-queued') return this.#replaceQueue(this.#queue.filter(row => row !== item))
    if (action === 'get-queued' && item.action === 'prompt') {
      const resume = !this.#queuePaused
      if (resume) this.#queuePaused = item.id
      this.#publish()
      return { text: item.text, files: item.files, skills: item.skills, resume }
    }
    if (action === 'edit-queued' && item.action === 'prompt') {
      const prepared = await this.#preparePrompt(payload)
      if (!this.#queue.includes(item) || this.#dispatching || this.#urgent) throw stale()
      const replacement = { ...item, ...this.#queuedPrompt(payload, prepared.payload) }
      this.#replaceQueue(this.#queue.map(row => row === item ? replacement : row))
      if (this.#queuePaused === item.id) this.#queuePaused = payload.resume !== true
      return this.#drainQueue()
    }
    if (action !== 'send-queued' || this.setting || this.#recovering) throw stale()
    if (this.info.status === 'idle' || this.#canSteer(item)) return this.#dispatch(item, this.info.status !== 'idle')
    if (payload.interrupt !== true || payload.turnId !== this.#taskId) throw stale()
    this.#urgent = item
    return this.act('cancel', {})
  }

  #finishAndRecover(completed) {
    const canRecover = !this.#closed && typeof this.agent.recoverAfterHang === 'function'
    let startRecovery
    if (canRecover && !this.#recovering) {
      this.#recovering = new Promise(resolve => { startRecovery = resolve })
        .then(() => this.agent.recoverAfterHang())
        .catch(() => false)
        .then(recovered => {
          if (recovered === false && !this.#closed) this.#endedResolve?.()
        })
        .finally(() => {
          this.#recovering = null
          this.#publish()
          this.#drainQueue()
        })
    }
    this.finish(completed)
    startRecovery?.()
  }

  working() {
    const now = Date.now()
    if (this.info.status === 'idle') {
      this.#failure = this.#silent = false
      this.#limitFailure = undefined
      this.#taskStartedAt = now
      this.#taskFinishedAt = undefined
      this.#taskId = this.id()
      this.#phase = { kind: 'thinking', title: '', startedAt: now }
      this.#lastAgent = this.#finalAgent = this.#previousPrompt = undefined
      this.#turnEdited = this.#cancelled = false
    }
    const prev = this.info.status
    this.info.status = [...this.#approvals.values()].some(entry => !entry.public.nonBlocking) ? 'waiting' : 'working'
    this.lastActivity = now
    this.#turnActivityAt = now
    this.#silent = false
    if (this.info.status === 'working') this.#armWatchdog()
    else this.#clearWatchdog()
    if (this.info.status !== prev) this.state.onStatusChanged?.()
    this.#publish()
  }

  finish(completed) {
    this.#settleSend(completed || this.#cancelled)
    clearTimeout(this.#cancelTimer)
    this.#cancelTimer = undefined
    this.#clearWatchdog()
    const active = this.info.status !== 'idle'
    this.info.status = 'idle'
    this.#phase = null
    if (active) {
      this.#failure = !completed && !this.#cancelled
      if (completed || this.#cancelled) this.#limitFailure = undefined
      for (const agent of this.#agents.values()) {
        if (['working', 'waiting'].includes(agent.status)) {
          agent.status = 'idle'
          agent.finishedAt = Date.now()
        }
      }
    }
    if (this.#steps.length && this.#steps.every(step => step.status === 'done' || step.status === 'skipped')) {
      this.#steps = []
    }
    for (const [id, entry] of this.#approvals) {
      if (!entry.public.nonBlocking || this.#cancelled || !completed) this.#approvals.delete(id)
    }
    this.lastActivity = Date.now()
    let finalText = ''
    if (active) {
      this.sandbox.shared?.builds?.care?.finish(this.info.id, this.profile.uid)
      this.#taskFinishedAt = this.lastActivity
      const durationMs = Math.max(0, this.#taskFinishedAt - this.#taskStartedAt)
      const last = this.#items.get(this.#lastAgent)
      const final = this.#finalAgent ?? (!last?.phase ? last?.id : undefined)
      finalText = (final ? this.#items.get(final)?.text : last?.text) || ''
      if (completed && final) this.item(final, { final: true, durationMs })
      this.item(this.#taskId, { role: 'boundary', turnId: this.#taskId, turnOutcome: completed ? 'completed' : 'failed' })
      this.#rememberPrompt(durationMs, completed)
      if (completed && !this.#cancelled && this.#turnEdited) this.#emitSound('done')
      else if (!completed && !this.#cancelled) this.#emitSound('error')
    }
    const wasCancelled = this.#cancelled
    this.#turnEdited = this.#cancelled = false
    if ((wasCancelled || !completed) && !this.#urgent && this.#queue.length) this.#queuePaused = true
    if (active && this.loaded && !this.#closed) this.#cacheHistory()
    if (active && completed) this.state.completeChat?.(this.info)
    if (active && !wasCancelled) {
      this.state.onChatNotification?.({
        event: completed ? 'completed' : 'failed',
        profile: this.info.profile,
        project: this.info.project,
        chat: this.info.chat,
        viewing: this.viewing,
        text: finalText,
        ...(!completed && this.#limitFailure && { exhausted: this.#limitFailure }),
      })
    } else if (active) {
      this.state.onStatusChanged?.()
    }
    this.refreshIfIdle()
    this.#publish()
    this.#drainQueue()
  }

  #emitSound(kind) {
    this.info.soundEvent = { seq: ++this.#soundSeq, kind }
  }

  #rememberPrompt(durationMs, completed) {
    if (this.provider === 'codex' || !this.info.chat || !this.#previousPrompt) return
    this.state.saveChatTiming?.(this.info, this.#userCount, messageDigest(this.#previousPrompt.text),
      this.#previousPrompt.sentAt, durationMs, completed)
  }

  restoreAntigravityHistory(nativeTimes) {
    const stored = this.state.chatTimings?.(this.info) ?? new Map()
    let turn = []
    const closeTurn = () => {
      if (!turn.length) return
      const first = turn[0]
      const digest = messageDigest(first.text)
      const saved = stored.get(this.#userCount)
      const native = nativeTimes[this.#userCount - 1]
      const timing = saved?.digest === digest ? saved : undefined
      first.sentAt ??= timing?.sentAt ?? (native?.digest === digest ? native.sentAt : undefined)
      const last = turn.findLast(item => item.role === 'agent' && item.text?.trim())
      if (last && (!timing || timing.completed === 1)) {
        last.final = true
        last.durationMs = timing?.durationMs ?? undefined
      }
      for (const item of turn) {
        item.turnId = first.id
        item.turnOutcome = timing && timing.completed !== 1 ? 'failed' : 'completed'
      }
    }
    for (const item of this.#items.values()) {
      if (item.role === 'user') {
        closeTurn()
        this.#userCount++
        turn = [item]
      } else if (turn.length) turn.push(item)
    }
    closeTurn()
  }

  error(message, details) {
    this.#failure = true
    this.#publish()
    const reason = [message, details].filter(Boolean).join(' ')
    if (/\busage[_ -]?limit[_ -]?exceeded\b|quota[_-](?:exhausted|exceeded)|(?:usage|weekly|5[- ]?hour|model|account) limit (?:reached|exceeded|exhausted)|(?:hit|reached|exceeded) (?:your |the )?(?:\w+ ){0,3}(?:usage limit|quota)|quota (?:has been )?(?:exceeded|exhausted)|insufficient_quota|(?:закончился|исчерпан) (?:\S+ )?лимит/i.test(reason)) {
      this.#limitFailure = { label: /week|недел/i.test(reason) ? '1w' : /5[- ]?(?:h|ч)|пятичас/i.test(reason) ? '5h' : null }
    }
    this.item(this.id(), { role: 'error', text: message || 'UTR-247' })
  }

  native(command) {
    this.item(this.id(), { role: 'native', title: command })
  }

  approve(id, details, respond, cancel, onDisconnect = null) {
    const key = String(id)
    const fresh = !this.#approvals.has(key)
    if (details.agentId && this.hasAgent(details.agentId)) this.trackAgent(details.agentId, { status: 'waiting' })
    this.#approvals.set(key, { public: { id: key, ...details }, respond, cancel, onDisconnect })
    if (fresh) {
      this.#emitSound('waiting')
      this.state.onChatNotification?.({
        event: 'approval',
        profile: this.info.profile,
        project: this.info.project,
        chat: this.info.chat,
        viewing: this.viewing,
      })
    }
    if (details.nonBlocking) this.#publish()
    else this.working()
  }

  resolved(id) {
    const agentId = this.#approvals.get(String(id))?.public.agentId
    if (!this.#approvals.delete(String(id))) return
    if (this.#agents.get(agentId)?.status === 'waiting') this.trackAgent(agentId, { status: 'working' })
    if (this.info.status === 'idle') this.#publish()
    else this.working()
  }

  answer({ request, answer }) {
    const approval = this.#approvals.get(request)
    if (!approval) throw new Fault('UTR-248', 'This confirmation is no longer available.', 409)
    const { options, questions, cancellable } = approval.public
    if (cancellable && answer === '__cancel__') {
      approval.respond('__cancel__')
      this.resolved(request)
      return
    }
    if (options && !options.some(option => option.id === answer)) throw new Fault('UTR-248', 'This confirmation is no longer available.', 409)
    if (questions && (!answer || typeof answer !== 'object' || questions.some(question => {
      const req = question.required !== false
      const val = answer[question.id]
      if (question.multi) {
        if (val === undefined) return req
        if (!Array.isArray(val) || val.length > 64) return true
        if (val.some(v => typeof v !== 'string' || v.length > 4096)) return true
        return req && !val.some(v => v.trim())
      }
      if (val === undefined || val === '') return req
      return typeof val !== 'string' || val.length > 4096 || (req && !val.trim())
    }))) {
      throw new Fault('UTR-248', 'This confirmation is no longer available.', 409)
    }
    approval.respond(answer)
    this.resolved(request)
  }

  #cacheHistory() {
    if (!this.info.chat || !this.state.savePreview) return
    // Keep only visible conversation text. Commands, thoughts, file contents and pending input stay out.
    const recent = []
    let remaining = 256 * 1024
    for (const item of [...this.#items.values()].reverse()) {
      if (item.role !== 'user' && !(item.role === 'agent' && item.final)) continue
      const { id, role, text, sentAt, durationMs, turnId, final } = item
      if (!text) continue
      const message = { id, role, text, sentAt, durationMs, turnId, final }
      remaining -= Buffer.byteLength(JSON.stringify(message)) + 1
      if (remaining < 0) break
      recent.push(message)
      if (recent.length === 24) break
    }
    this.state.savePreview(this.info, recent.reverse())
  }

  #publish(meta = true) {
    this.#meta ||= meta
    if (this.info.connecting && !meta) return
    if (this.#closed || this.#timer || !this.#clients.size) return
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      const full = this.#history
      const packet = this.#packet(full, this.#meta)
      this.#changes.clear()
      this.#history = this.#meta = false
      for (const client of this.#clients) this.#send(client, packet)
    }, 40)
    this.#timer.unref()
  }

  notifyScheduledChanged() {
    this.#publish(true)
  }

  #packet(full, meta = true) {
    return JSON.stringify(this.snapshot(full, meta))
  }

  snapshot(full = true, meta = true) {
    return { type: 'web-chat', full,
      items: this.info.connecting ? (full ? this.#preview : []) : [...(full ? this.#items : this.#changes).values()], ...(meta && {
        info: this.info, settings: this.info.connecting ? { attachments: this.#settings.attachments } : this.#displaySettings(), approvals: [...this.#approvals.values()].map(item => item.public),
        queuePaused: Boolean(this.#queuePaused), turnId: this.#taskId,
        queued: this.#queue.map(item => ({
          id: item.id, text: item.text?.slice(0, 500) || (item.name ? '/' + item.name : ''), editable: item.action === 'prompt',
          interrupt: this.info.status !== 'idle' && !this.#canSteer(item),
          locked: Boolean(this.#dispatching || this.#urgent || this.#cancelled || this.#recovering),
          files: [...(item.skills ?? []).map(skill => 'skill: ' + skill.name), ...(item.files ?? []).map(f => f.name)],
        })),
        scheduled: this.state.scheduledSummary?.(this.info) ?? { pending: 0, missed: 0 },
        steps: this.#steps,
        phase: this.#displayPhase(), agents: [...this.#agents.values()],
        taskElapsedMs: this.#taskStartedAt === undefined ? null :
          Math.max(0, (this.#taskFinishedAt ?? Date.now()) - this.#taskStartedAt),
      }) }
  }

  #send(client, packet) {
    if (client.readyState !== 1) return
    if (client.bufferedAmount > 4 * 1024 * 1024) client.close(1013)
    else client.send(packet)
  }

  attach(client) {
    this.#clients.add(client)
    this.#send(client, this.#packet(true))
    const detach = () => {
      if (this.#clients.delete(client)) this.lastActivity = Date.now()
      this.#viewers.delete(client)
    }
    client.on('close', detach)
    client.on('error', detach)
    client.on('message', (message, binary) => {
      if (client.readyState !== 1 || binary) return
      let parsed
      try { parsed = JSON.parse(message) } catch { return }
      if (!parsed || typeof parsed !== 'object') return
      if (parsed.ping === true) {
        this.#send(client, JSON.stringify({ type: 'pong', at: Date.now() }))
        return
      }
      if (parsed.sync === true) {
        this.#send(client, this.#packet(true))
        return
      }
      const { viewing } = parsed
      if (viewing === true) {
        this.#viewers.add(client)
        this.state.markChatRead(this.info)
        this.lastActivity = Date.now()
      } else if (viewing === false) this.#viewers.delete(client)
    })
  }

  async load() {
    const saved = this.info.chat
      ? (this.state.chatSettings?.(this.info) ?? (this.state.chatMode ? { mode: this.state.chatMode(this.info) } : null))
      : null
    if (!this.loaded && this.info.chat) {
      this.#queue = this.state.readQueue?.(this.info) ?? []
      this.#queuePaused = this.#queue.length > 0
    }
    await this.agent.open(this.info.chat, saved)
    if (this.#closed) throw new Fault('UTR-034', 'The terminal has already closed.', 404)
    this.#older = []
    if (this.provider !== 'codex') {
      const items = [...this.#items.values()]
      let turns = 0
      for (let i = items.length - 1; i > 0; --i) {
        if (items[i].role !== 'user' || ++turns < 25) continue
        this.#older = items.slice(0, i)
        this.#items = new Map(items.slice(i).map(item => [item.id, item]))
        this.#settings.history = 'older'
        break
      }
      if (!this.#older.length) delete this.#settings.history
    }
    if (this.info.mode === 'resume') this.#cacheHistory()
    this.loaded = true
    this.#preview = []
    delete this.info.connecting
    this.#changes.clear()
    this.#history = this.inUse
    this.#publish()
    this.refreshIfIdle()
    this.#drainQueue()
  }

  async #fork({ itemId } = {}) {
    if (this.busy || this.loadingHistory || this.#approvals.size) throw new Fault('UTR-249', 'Wait for the current chat action to finish.', 409)
    if (typeof this.agent.fork !== 'function') throw new Fault('UTR-241', 'This chat option is unavailable.')
    let boundary = null
    if (itemId) {
      const target = this.#items.get(itemId)
      boundary = this.provider === 'codex' ? target?.forkTurn : target?.acpMessageId
      if (!boundary) throw new Fault('UTR-338', 'This message can no longer be edited.', 409)
    }
    await this.#flushPendingSettings()
    const chat = await this.agent.fork(boundary)
    return { chat, profile: this.info.profile, project: this.info.project }
  }

  async #edit({ itemId, text, latest }) {
    if (this.busy || this.loadingHistory || this.#approvals.size) throw new Fault('UTR-249', 'Wait for the current chat action to finish.', 409)
    const target = this.#items.get(itemId)
    if (!target || target.role !== 'user' || latest !== [...this.#items.keys()].at(-1)) {
      throw new Fault('UTR-338', 'This message can no longer be edited.', 409)
    }
    if (!target.editTurn || !this.agent.revert) {
      if (this.provider === 'antigravity' && this.agent.canFork && typeof this.agent.fork === 'function') {
        promptInput({ text }, this.#settings.attachments)
        let prevBoundary = null
        for (const [id, entry] of this.#items.entries()) {
          if (id === itemId) break
          if ((entry.role === 'agent' || entry.role === 'thought') && entry.acpMessageId) {
            prevBoundary = entry.acpMessageId
          }
        }
        const forkedChat = prevBoundary ? await this.agent.fork(prevBoundary) : null
        return { forked: true, chat: forkedChat, profile: this.info.profile, project: this.info.project, text }
      }
      throw new Fault('UTR-338', 'This message can no longer be edited.', 409)
    }
    promptInput({ text }, this.#settings.attachments)
    this.#editing = true
    try {
      await this.#prepareTurn({ text })
      let cursor
      try {
        cursor = await this.agent.revert(target.editTurn)
      } catch (error) {
        if (error.code === -32601) {
          this.agent.paginated = false
          for (const item of this.#items.values()) delete item.editTurn
          this.#history = true
          this.#publish()
        }
        throw new Fault('UTR-337', 'Could not confirm the history change.', 502)
      }
      this.state.savePreview?.(this.info, [])
      this.#items.clear()
      this.#changes.clear()
      this.#history = true
      this.#taskStartedAt = this.#taskFinishedAt = undefined
      this.options({ history: cursor || null })
      if (cursor) {
        try { await this.agent.history(cursor) } catch { /* The history button retains the cursor for retry. */ }
      }
      // The old prompt is gone. Confirm that Codex accepted the replacement before dismissing the editor.
      if (this.#closed) throw new Fault('UTR-680', 'Could not confirm the replacement message.', 502)
      this.working()
      this.setPhase('sending')
      const accepted = await this.agent.prompt(text, []).catch(() => false)
      if (accepted) return
      if (!this.#closed && this.info.status !== 'idle') this.finish(false)
      throw new Fault('UTR-680', 'Could not confirm the replacement message.', 502)
    } finally {
      this.#editing = false
      this.refreshIfIdle()
      this.#drainQueue()
    }
  }

  async act(action, payload) {
    if (this.#closed) throw new Fault('UTR-034', 'The terminal has already closed.', 404)
    const canQueue = this.info.connecting && ['prompt', 'cancel-queued', 'get-queued', 'edit-queued', 'resume-queue', 'answer'].includes(action)
    if (!this.loaded && !canQueue) throw new Fault('UTR-249', 'Wait for the current chat action to finish.', 409)
    if (this.switching) throw new Fault('UTR-246', 'Wait for the chat to finish switching views.', 409)
    if (this.#editing) throw new Fault('UTR-249', 'Wait for the current chat action to finish.', 409)
    if (action === 'edit') return this.#edit(payload)
    if (action === 'fork') return this.#fork(payload)
    if (action === 'answer') return this.answer(payload)
    if (action.endsWith('-queued') || action === 'resume-queue') return this.#queueAction(action, payload)
    if (action === 'cancel') {
      if (this.#queue.length && !this.#urgent) this.#queuePaused = true
      if (this.info.status === 'idle') {
        this.#publish()
        return
      }
      this.#cancelled = true
      for (const approval of this.#approvals.values()) approval.cancel()
      this.#approvals.clear()
      this.working()
      clearTimeout(this.#cancelTimer)
      this.#cancelTimer = setTimeout(() => {
        this.#cancelTimer = undefined
        if (this.#closed || this.info.status === 'idle') return
        this.#finishAndRecover(false)
      }, this.#cancelTimeoutMs)
      this.#cancelTimer.unref()
      try {
        await this.agent.cancel()
      } catch {
        if (!this.#closed && this.info.status !== 'idle') {
          clearTimeout(this.#cancelTimer)
          this.#cancelTimer = undefined
          this.#finishAndRecover(false)
        }
      }
      return
    }
    if (action === 'history') {
      if (this.#older.length) {
        let turns = 0, index = this.#older.length
        while (index && turns < 25) if (this.#older[--index].role === 'user') turns++
        this.prepend(this.#older.splice(index))
        this.options({ history: this.#older.length ? 'older' : null })
        return
      }
      if (!this.#settings.history || !this.agent.history || this.loadingHistory) return
      this.loadingHistory = true
      try { await this.agent.history(this.#settings.history) } finally { this.loadingHistory = false }
      return
    }
    if (action === 'settings') {
      const { kind, value } = payload
      // Earlier Android clients can send a cached summary preference.
      if (this.provider === 'codex' && kind === 'summary') return
      if (!chatOptions.includes(kind) || !this.#displaySettings()[kind]?.values.some(option => option.id === value)) {
        throw new Fault('UTR-241', 'This chat option is unavailable.')
      }
      if (kind === 'model') delete this.#nextSettings.effort
      this.#nextSettings[kind] = value
      this.saveSettings(kind === 'model' ? { model: value, effort: null } : { [kind]: value })
      this.#publish()
      return
    }
    const raw = payload
    let files = []
    if (action === 'prompt') {
      const prepared = await this.#preparePrompt(payload)
      payload = prepared.payload
      files = prepared.files
    }
    if (action === 'command' && (!this.#settings.commands?.includes(payload.name) ||
        typeof payload.text !== 'string' || payload.text.length > 200_000)) throw new Fault('UTR-242', 'This command needs the native CLI.')
    const entry = action === 'prompt' ? this.#queuedPrompt(raw, payload) :
      { id: this.id(), action, name: payload.name, text: payload.text }
    if (this.#closed) throw new Fault('UTR-034', 'The terminal has already closed.', 404)
    if (!this.loaded) {
      this.#replaceQueue([...this.#queue, entry])
      return
    }
    if (!this.#starting && !this.#dispatching && !this.#queue.length && this.#canSteer(entry) && !raw.queue) {
      this.#upload(files)
      try {
        await this.agent.steer(payload.text ?? '', files, payload.skills)
        this.touch()
        return
      } catch (error) {
        if (this.agent.turn) throw error
      }
    }
    if (this.activeWork || this.#queue.length) {
      this.#replaceQueue([...this.#queue, entry])
      return
    }
    await this.#startTurn(entry, payload, files)
  }

  async #flushPendingSettings() {
    const displayedEffort = this.#displaySettings().effort?.current || ''
    const pending = this.#applyingSettings = this.#nextSettings
    const changedModel = Object.hasOwn(pending, 'model')
    const hadExplicitEffort = Object.hasOwn(pending, 'effort')
    this.#nextSettings = {}
    if (!Object.keys(pending).length) {
      this.#applyingSettings = undefined
      return
    }
    this.setting = true
    try {
      for (const kind of chatOptions) {
        if (!Object.hasOwn(pending, kind)) continue
        const value = pending[kind]
        try {
          if (kind === 'model') {
            if (value !== this.#settings.model?.current || (this.provider === 'codex' && !hadExplicitEffort)) {
              await this.agent.setting(kind, value)
            }
          } else if (kind === 'effort') {
            if (value !== this.#settings.effort?.current &&
                this.#settings.effort?.values?.some(option => option.id === value)) {
              await this.agent.setting(kind, value)
            }
          } else if (value !== this.#settings[kind]?.current) {
            await this.agent.setting(kind, value)
          }
        } finally { delete pending[kind] }
      }
      if (changedModel && !hadExplicitEffort && this.provider === 'antigravity' && !this.agent.variants &&
          displayedEffort && this.#settings.effort?.current !== displayedEffort &&
          this.#settings.effort?.values?.some(option => option.id === displayedEffort)) {
        await this.agent.setting('effort', displayedEffort)
      }
    } catch (error) {
      this.#nextSettings = { ...pending, ...this.#nextSettings }
      this.#publish()
      throw error
    } finally {
      this.#applyingSettings = undefined
      this.setting = false
    }
  }

  async #prepareTurn(payload) {
    if (this.state.bots?.running(this.info.project)?.policy === 'wait') {
      throw new Fault('UTR-602','Wait for the bot to finish its work.',409)
    }
    this.info.stopped = false
    if (payload.skills?.length && this.state.policy &&
        payload.skills.some(s => !this.state.policy.read(this.info.project).skills.includes(s.path)))
      throw new Fault('UTR-339', 'Choose available shared skills.')
    await this.#flushPendingSettings()
    if (this.#closed) throw new Fault('UTR-034', 'The terminal has already closed.', 404)
  }

  confirmPrompt() { this.#settleSend(true) }

  #settleSend(accepted) {
    const item = this.#sending
    if (!item || this.#closed) return
    this.#sending = null
    if (accepted) {
      if (this.#needsTitle && this.info.chat && item.action === 'prompt') {
        this.#needsTitle = false
        try { this.state.saveAutomaticTitle?.(this.info, item.text) }
        catch { console.warn('UTR-694: Could not save a short chat title.') }
      }
      try {
        this.state.saveQueue?.(this.info, this.#queue)
        return
      } catch (error) {
        console.error('UTR-258', error.message)
      }
    }
    // The durable copy is already at the front. Never replay an uncertain send automatically.
    this.#queue.unshift(item)
    this.#queuePaused = true
    this.#publish()
  }

  async #startTurn(entry, payload, files) {
    if (this.#starting || this.#sending) throw new Fault('UTR-249', 'Wait for the current chat action to finish.', 409)
    this.#starting = true
    try {
      await this.#prepareTurn(payload)
      if (this.info.status !== 'idle' || this.#recovering) throw new Fault('UTR-249', 'Wait for the current chat action to finish.', 409)
      this.#upload(files)
      const next = this.#queue.filter(row => row !== entry)
      this.state.saveQueue?.(this.info, [entry, ...next])
      this.#sending = entry
      this.#queue = next
      if (!next.length) this.#queuePaused = false
      this.working()
      this.setPhase(entry.action === 'command' ? 'command' : 'sending')
      const task = this.#taskId
      const start = () => entry.action === 'prompt' ? this.agent.prompt(payload.text ?? '', files, payload.skills) : this.agent.command(payload.name, payload.text)
      void Promise.resolve().then(start).then(accepted => {
        if (this.#closed || this.#sending !== entry) return
        if (accepted === false) this.finish(false)
        else this.#settleSend(true)
      }).catch(error => {
        if (this.#closed || this.#taskId !== task) return
        this.error(error.message, error.rpcData)
        this.finish(false)
      })
    } finally {
      this.#starting = false
      this.#drainQueue()
    }
  }

  disconnected() {
    const coordinated = this.#closed
    this.#closed = true
    clearTimeout(this.#timer)
    clearTimeout(this.#cancelTimer)
    this.#cancelTimer = undefined
    this.#clearWatchdog()
    for (const approval of this.#approvals.values()) approval.onDisconnect?.()
    this.#approvals.clear()
    this.#items.clear()
    this.#changes.clear()
    this.#agents.clear()
    this.#older = []
    this.#preview = []
    this.#steps = []
    for (const client of this.#clients) {
      this.#send(client, JSON.stringify({ type: 'web-chat-closed', coordinated, error: this.#openError }))
      client.close(1000)
    }
  }

  async #preparePrompt(payload) {
    if (payload.skills !== undefined) {
      const text = payload.text === undefined ? '' : payload.text
      if (!Array.isArray(payload.skills) || typeof text !== 'string') {
        throw new Fault('UTR-339', 'Choose available shared skills.')
      }
      if (payload.skills.length) {
        const catalog = new Map((await this.skillIndex.list()).map(skill => [skill.path, skill]))
        const skills = [...new Set(payload.skills)].map(path => catalog.get(path))
        const allowed = this.state.policy?.read(this.info.project).skills
        if (skills.some(skill => !skill || (allowed && !allowed.includes(skill.path)))) throw new Fault('UTR-339', 'Choose available shared skills.')
        if (this.#closed || this.#editing || this.switching) throw new Fault('UTR-249', 'Wait for the current chat action to finish.', 409)
        const mentions = skills.map(skill => this.provider === 'codex' ? '$' + skill.name :
          'Use skill ' + JSON.stringify(skill.name) + ' from ' + JSON.stringify(skill.path))
        payload = { ...payload, skills, text: [...mentions, text].filter(Boolean).join('\n') }
      }
    }
    const files = promptInput(payload, this.#settings.attachments)
    return { payload, files }
  }

  #upload(files) {
    if (!files.length || !this.uploads || files[0].path) return
    const paths = this.uploads.save(this.info.project, files)
    files.forEach((file, index) => { file.path = paths[index]; delete file.bytes })
  }

  async enqueueScheduled({ text, mode, model, effort, files: attachments = [], skills = [] }, scheduledId, signal) {
    if (this.#closed) throw new Fault('UTR-034', 'The terminal has already closed.', 404)
    if (!this.loaded) throw new Fault('UTR-249', 'Wait for the current chat action to finish.', 409)
    const cleanText = typeof text === 'string' && text.trim() ? text.replace(/^(?:\r?\n)+/, '').trimEnd() : ''
    const raw = { text: cleanText, files: attachments, skills }
    const { payload } = await this.#preparePrompt(raw)
    signal?.throwIfAborted()
    const item = { ...this.#queuedPrompt(raw, payload), scheduled: true, mode, model, effort }
    this.#replaceQueue([...this.#queue, item], scheduledId)
    this.#drainQueue()
  }

  close(openError) {
    if (!this.#closed) this.#openError = openError
    this.#closed = true
    clearTimeout(this.#cancelTimer)
    this.#cancelTimer = undefined
    this.#clearWatchdog()
    return Promise.resolve(this.agent.close()).finally(() => this.#endedResolve?.())
  }
}

export class WebChats {
  #sessions = new Map()

  constructor(sandbox, state, options = {}) {
    this.sandbox = sandbox
    this.state = state
    this.idleTimeout = options.idleTimeout ?? idleTimeout
    this.maxIdleSessions = options.maxIdleSessions ?? maxIdleSessions
  }

  list() { return [...this.#sessions.values()].map(chat => chat.info) }
  get(id) { return this.#sessions.get(id) }
  findByChat(profile, project, chat) {
    return [...this.#sessions.values()].find(session =>
      session.info.profile === profile && session.info.project === project && session.info.chat === chat) ?? null
  }

  async start(profile, options) {
    const id = randomUUID()
    const chatSocket = await this.sandbox.shared?.openChatSocket?.(id) ?? null
    // Another tab may have reserved the same conversation while the broker socket was opening.
    const existing = options.chat && this.findByChat(profile.id, options.project, options.chat)
    if (existing) {
      this.sandbox.shared?.closeChatSocket?.(id)
      return options.preview ? existing.info : existing.ready
    }
    let chat
    try {
      chat = new WebChat(this.sandbox, this.state, profile, { ...options, id, chatSocket })
    } catch (error) {
      this.sandbox.shared?.closeChatSocket?.(id)
      throw error
    }
    this.#sessions.set(chat.info.id, chat)
    this.#evictOverflow(chat.info.id)
    chat.ended.then(() => {
      chat.disconnected()
      this.sandbox.invalidateHistory?.(profile.id)
      this.sandbox.shared?.closeChatSocket?.(chat.info.id)
      this.#sessions.delete(chat.info.id)
    })
    chat.ready = chat.load().then(() => chat.info).catch(async error => {
      await chat.close(error instanceof Fault ? error.code : 'UTR-247')
      if (error instanceof Fault) throw error
      const code = String(error.code ?? error.name)
      const detail = [profile.provider, error.rpcMethod,
        /^[\w-]{1,32}$/.test(code) ? code : undefined].filter(Boolean).join(' · ')
      console.warn('UTR-247', detail)
      const fault = new Fault('UTR-247', 'The provider could not open this chat in Utaru.', 502)
      fault.detail = detail
      throw fault
    })
    if (chat.info.connecting) {
      // The WebSocket publishes the final history or the startup error to the requesting tab.
      void chat.ready.catch(() => {})
      return chat.info
    }
    return chat.ready
  }

  #evictOverflow(excludeId = null) {
    if (!Number.isFinite(this.maxIdleSessions) || this.maxIdleSessions < 0) return
    const idle = [...this.#sessions.values()]
      .filter(chat => chat.info.id !== excludeId && chat.idle)
      .sort((a, b) => a.lastActivity - b.lastActivity)
    const excess = idle.length - this.maxIdleSessions
    for (let i = 0; i < excess; i++) void idle[i].close()
  }

  reap(now = Date.now()) {
    for (const chat of this.#sessions.values()) {
      if (chat.idle && now - chat.lastActivity >= this.idleTimeout) void chat.close()
    }
    this.#evictOverflow()
  }

  close() {
    for (const chat of this.#sessions.values()) void chat.close()
  }
}
