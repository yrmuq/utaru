import { validUploadName } from './uploads.mjs'
import { CodexRPC } from './codex-rpc.mjs'
import { StdioRPC } from './stdio-rpc.mjs'
import { Fault } from './fault.mjs'
import { antigravityModelVariant } from './webhook-models.mjs'

const textContent = blocks => Array.isArray(blocks)
  ? blocks.map(block => block?.type === 'text' ? block.text : block?.name || '').filter(Boolean).join('\n') : ''
const rangeMarker = '\tRead only this range if supported (pages, sheet/cells or time): '
const uploadedPaths = files => files.filter(file => file.path).map(file =>
  JSON.stringify(file.name) + ' → ' + JSON.stringify(file.path) + (file.range ? rangeMarker + JSON.stringify(file.range) : '')
).join('\n')
function agentStatus(status) {
  switch (status) {
    case 'running': case 'pendingInit': case 'pending': case 'in_progress': return 'working'
    case 'waiting': case 'awaiting_approval': return 'waiting'
    case 'completed': case 'succeeded': return 'completed'
    case 'failed': case 'errored': case 'notFound': return 'failed'
    case 'interrupted': case 'shutdown': case 'cancelled': return 'stopped'
    default: return undefined
  }
}

const imageMimes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const mimeToExt = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }
const imageExt = /\.(?:png|jpe?g|webp|gif)$/i
const dataImageUrl = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i

function persistPublicImage(sandbox, project, mime, base64Data) {
  if (!sandbox?.shared?.publicFiles || !project || !base64Data || !imageMimes.has(mime)) return null
  try {
    const clean = base64Data.startsWith('data:') ? base64Data.slice(base64Data.indexOf(',') + 1) : base64Data
    const bytes = Buffer.from(clean, 'base64')
    if (!bytes.length) return null
    const saved = sandbox.shared.publicFiles.saveImage(project, bytes, mimeToExt[mime] || 'png')
    return saved ? { type: 'image', name: saved.name, url: saved.url } : null
  } catch {
    return null
  }
}

function uploadImageUrl(project, filePath) {
  if (typeof filePath !== 'string' || !project) return null
  const prefix = `/uploads/${project}/`
  if (!filePath.startsWith(prefix)) return null
  const name = filePath.slice(prefix.length)
  if (!name || name.includes('/') || !imageExt.test(name)) return null
  return `/api/uploads/${encodeURIComponent(project)}/${encodeURIComponent(name)}`
}

function localImage(project, path) {
  if (typeof path !== 'string' || !imageExt.test(path)) return null
  const upload = uploadImageUrl(project, path)
  if (upload) return upload
  if (path.startsWith('/shared/public/') || (project && path.startsWith(`/projects/${project}/`))) {
    if (!path.split('/').slice(1).every(validUploadName)) return null
    return path.split('/').map(encodeURIComponent).join('/')
  }
  return null
}

function images(project, blocks = []) {
  if (!Array.isArray(blocks)) return []
  return blocks.flatMap(block => {
    if (!['image', 'localImage', 'image_url', 'output_image', 'inputImage'].includes(block?.type)) return []
    const raw = block.url || block.imageUrl || block.image_url?.url || block.image_url ||
      (imageMimes.has(block.mimeType) && block.data ? `data:${block.mimeType};base64,${block.data}` : '')
    const local = localImage(project, block.path || raw)
    const url = local || (typeof raw === 'string' && dataImageUrl.test(raw) ? raw : null)
    return [{ type: 'image', ...(url && { url }), ...(local && { name: (block.path || raw).split('/').pop() }) }]
  })
}

function uploadedFile(project, manifest) {
  const [line, selection, extra] = manifest.split(rangeMarker)
  if (extra !== undefined) return null
  const sep = line.lastIndexOf('" → "')
  if (sep < 1 || !line.startsWith('"') || !line.endsWith('"')) return null
  try {
    const range = selection && JSON.parse(selection)
    if (selection !== undefined && (!range || typeof range !== 'string' || range.length > 120)) return null
    const name = JSON.parse(line.slice(0, sep + 1))
    const path = JSON.parse(line.slice(sep + 4))
    const prefix = `/uploads/${project}/`
    if (!validUploadName(name) || typeof path !== 'string' || !path.startsWith(prefix) ||
        !validUploadName(path.slice(prefix.length))) return null
    const url = uploadImageUrl(project, path)
    return url ? { type: 'image', name, url } : { type: 'file', name, ...(range && { range }), url: path.split('/').map(encodeURIComponent).join('/') }
  } catch { return null }
}

// Only collapse Utaru's generated prefix and trailing upload manifest. Keep provider input intact.
export function userPresentation(project, text, inline = [], native = []) {
  const skills = new Set(native.map(block => block.name).filter(Boolean))
  const lines = text.split(/\r?\n/)
  let start = 0
  for (const line of lines) {
    if (line.startsWith('$') && skills.has(line.slice(1))) { start++; continue }
    const match = /^Use skill ("(?:[^"\\]|\\.)*") from ("(?:[^"\\]|\\.)*")$/.exec(line)
    if (!match) break
    try {
      if (!/^\/skills\/.+\/SKILL\.md$/.test(JSON.parse(match[2]))) break
      skills.add(JSON.parse(match[1]))
      start++
    } catch { break }
  }
  let files = []
  let end = lines.length
  for (let i = start; i < lines.length; i++) {
    const file = uploadedFile(project, lines[i])
    if (!file) continue
    const group = [file]
    let j = i + 1
    while (j < lines.length) {
      const next = uploadedFile(project, lines[j])
      if (!next) break
      group.push(next)
      j++
    }
    while (j < lines.length && !lines[j].trim()) j++
    if (j < lines.length && !group.some(f => f.type === 'file' && lines[j] === f.name + ':') &&
        !lines.slice(j).every(line => !line || group.some(f => f.name === line))) continue
    files = group
    end = i
    break
  }
  const pending = new Set(files.filter(file => file.type === 'image').map(file => file.url))
  for (const image of inline) {
    if (pending.delete(image.url)) continue
    if (pending.size && (!image.url || image.url.startsWith('data:'))) pending.delete(pending.values().next().value)
    else files.push(image)
  }
  return { role: 'user', text: start || end < lines.length ? lines.slice(start, end).join('\n').trimEnd() : text,
    files, ...(skills.size && { skills: [...skills] }) }
}

const withDefault = (values, current) => ({ values, current: values.some(item => item.id === current) ? current : '' })
const valueOptions = options => (options ?? []).flatMap(option =>
  Array.isArray(option.options) ? valueOptions(option.options) :
    typeof option.value === 'string' ? [{ id: option.value, label: option.name || option.value }] : [])
const selector = (id, label = id) => ({ id, label })
const commandNames = commands => (commands ?? []).flatMap(command =>
  typeof command?.name === 'string' && /^[a-z0-9_-]+$/i.test(command.name) ? [command.name] : [])
const sessionPermissionChoices = [selector('accept', 'allow'), selector('acceptForSession', 'allow for session'),
  selector('decline', 'deny'), selector('cancel', 'cancel')]
const permissionChoices = sessionPermissionChoices.filter(option => option.id !== 'acceptForSession')
const codexApprovalModes = {
  ask: { label: 'Ask me', approvalPolicy: 'on-request', approvalsReviewer: 'user' },
  'auto-review': { label: 'Codex auto-review', approvalPolicy: 'on-request', approvalsReviewer: 'auto_review' },
  never: { label: 'No confirmations', approvalPolicy: 'never', approvalsReviewer: 'user' },
}
const codexModeOptions = Object.entries(codexApprovalModes).map(([id, options]) => selector(id, options.label))

function computeContextUsage(used, limit) {
  if (!Number.isFinite(used) || !Number.isFinite(limit) || used < 0 || limit <= 0) return null
  return { used: Math.round(used), limit: Math.round(limit), percent: Math.min(100, Math.round((used / limit) * 100)) }
}

function parseAgyUsageText(text) {
  if (typeof text !== 'string' || !text) return null
  const pct = /\bctx\s+(\d{1,3})%/i.exec(text) || /context(?:\s+window)?[^\n%]{0,40}?(\d{1,3})%/i.exec(text)
  if (!pct) return null
  const percent = Math.max(0, Math.min(100, Number(pct[1])))
  return { used: null, limit: null, percent }
}
const reportedWarning = item => (item?.warning === true || typeof item?.warning === 'string' && Boolean(item.warning.trim()) ||
  Array.isArray(item?.warnings) && item.warnings.length > 0) || undefined

function noSearchMatches(item) {
  if (item.exitCode !== 1 || typeof item.command !== 'string') return false
  const command = item.command.trimStart().replace(/^(?:[\w./-]+\/)?(?:bash|zsh|sh)\s+-[il]*c\s+["']?/, '').trimStart()
  return /^(?:[\w./-]+\/)?(?:rg|grep)(?=\s|$)/.test(command) && !/[|;&\n]/.test(command)
}

export class CodexChat {
  approvalMode = 'ask'
  reportedError = null
  idleGraceTimer = null

  constructor(sandbox, profile, context) {
    this.sandbox = sandbox
    this.context = context
    this.createRpc = (notify, respond) => new CodexRPC(sandbox, profile, {
      project: context.info.project, writable: context.info.writable, captureStderr: true, prepareChat: true, storageSession: context.info.id,
      authSocketDir: context.chatSocket?.dir, authSocketPath: context.chatSocket?.socketPath,
      experimental: true, // Include the decisions offered for each command approval.
    }, notify, respond)
    this.rpc = this.createRpc((method, params) => this.event(method, params), (method, params, id) => this.request(method, params, id))
  }

  async open(chat, saved) {
    await this.rpc.ready
    const savedSettings = typeof saved === 'string' ? { mode: saved } : (saved ?? {})
    let staleMode = false
    const defaultNewMode = !chat && !savedSettings.mode
    if (savedSettings.mode) {
      if (Object.hasOwn(codexApprovalModes, savedSettings.mode)) this.approvalMode = savedSettings.mode
      else staleMode = true
    } else if (defaultNewMode) {
      this.approvalMode = 'auto-review'
    }
    const params = { cwd: this.context.cwd }
    const result = await this.rpc.request(chat ? 'thread/resume' : 'thread/start',
      chat ? { ...params, threadId: chat, excludeTurns: true } : params, 45_000)
    if (!result?.thread?.id) throw new Fault('UTR-240', 'The CLI did not return a chat ID.', 502)
    this.thread = result.thread.id
    this.paginated = result.thread.historyMode === 'paginated'
    this.context.identify(this.thread)
    if (defaultNewMode) this.context.saveSettings?.({ mode: this.approvalMode })
    this.context.options({
      ...this.nextOptions({}),
      attachments: { image: true, audio: true, video: true, pdf: true, text: true },
      commands: ['compact', 'goal', 'persistent'],
      canFork: true,
    })
    const history = async () => {
      if (!chat) return
      try { await this.history() }
      catch (error) {
        if (error.code !== -32601) throw error
        const previous = await this.rpc.request('thread/read', { threadId: this.thread, includeTurns: true }, 45_000)
        const allTurns = previous?.thread?.turns ?? []
        if (allTurns.length > 25) {
          this.bufferedTurns = allTurns.slice(0, -25)
          this.context.prepend(this.transcript(allTurns.slice(-25)))
          this.context.options({ history: 'buffered' })
        } else {
          this.bufferedTurns = null
          this.context.prepend(this.transcript(allTurns))
        }
      }
    }
    await Promise.all([
      history(),
      this.models(result.model || result.thread.model, result.reasoningEffort || result.thread.reasoningEffort,
        { ...savedSettings, staleMode }),
    ])
  }

  async models(model, effort, saved = {}) {
    try {
      const models = []
      let cursor
      do {
        const page = await this.rpc.request('model/list', { limit: 100, ...(cursor && { cursor }) })
        models.push(...(page?.data ?? []))
        cursor = page?.nextCursor
      } while (cursor && models.length < 500)
      this.modelsById = new Map(models.filter(m => !m.hidden && m.model).map(m => [m.model, m]))
      const cliModel = model || models.find(m => m.isDefault)?.model
      const stale = {}
      if (saved.staleMode) stale.mode = null
      let activeModel = cliModel
      if (saved.model) {
        if (this.modelsById.has(saved.model)) activeModel = saved.model
        else {
          stale.model = null
          stale.effort = null
        }
      }
      const selectedModel = this.modelsById.get(activeModel)
      const supportedEfforts = selectedModel?.supportedReasoningEfforts ?? []
      let activeEffort = activeModel === cliModel ? effort : selectedModel?.defaultReasoningEffort
      if (stale.effort !== null && saved.effort) {
        if (supportedEfforts.some(row => row.reasoningEffort === saved.effort)) activeEffort = saved.effort
        else {
          stale.effort = null
          activeEffort = selectedModel?.defaultReasoningEffort
        }
      }
      this.model = activeModel
      this.effort = activeEffort
      if (Object.keys(stale).length) this.context.saveSettings?.(stale)
      this.updateOptions()
    } catch {
      this.context.options({ model: { current: model, values: [] }, effort: { current: effort, values: [] } })
    }
  }

  updateOptions() {
    this.context.options(this.nextOptions({}))
  }

  nextOptions(pending) {
    const mode = withDefault(codexModeOptions, pending.mode ?? this.approvalMode)
    if (!this.modelsById) return { mode }
    const modelId = pending.model ?? this.model
    const model = this.modelsById.get(modelId)
    const efforts = (model?.supportedReasoningEfforts ?? []).map(row => selector(row.reasoningEffort))
    const effort = (modelId === this.model && !pending.model)
      ? (this.effort || model?.defaultReasoningEffort)
      : model?.defaultReasoningEffort
    return {
      mode,
      model: withDefault(Array.from(this.modelsById.values(), item => ({
        ...selector(item.model, item.displayName),
        efforts: (item.supportedReasoningEfforts ?? []).map(row => row.reasoningEffort),
        ...(item.defaultReasoningEffort ? { defaultEffort: item.defaultReasoningEffort } : {}),
      })), modelId),
      effort: withDefault(efforts, pending.effort ?? effort),
    }
  }

  async setting(kind, value) {
    if (kind === 'model' && this.modelsById?.has(value)) {
      this.model = value
      this.effort = this.modelsById.get(value).defaultReasoningEffort
    } else if (kind === 'effort' && this.modelsById?.get(this.model)?.supportedReasoningEfforts?.some(row => row.reasoningEffort === value)) {
      this.effort = value
    } else if (kind === 'mode' && Object.hasOwn(codexApprovalModes, value)) {
      this.approvalMode = value
    } else throw new Fault('UTR-241', 'This chat option is unavailable.')
    this.updateOptions()
  }

  async fork(lastTurnId = null) {
    const { approvalPolicy, approvalsReviewer } = codexApprovalModes[this.approvalMode]
    // Codex holds the fork's writer lock even after unsubscribe. Release it before the new session resumes.
    const worker = this.createRpc()
    try {
      await worker.ready
      const result = await worker.request('thread/fork', {
        threadId: this.thread,
        cwd: this.context.cwd,
        ...(this.model && { model: this.model }),
        approvalPolicy,
        approvalsReviewer,
        ...(lastTurnId ? { lastTurnId } : {}),
      }, 45_000)
      const id = result?.thread?.id
      if (!id || id === this.thread) throw new Fault('UTR-240', 'The CLI did not return a chat ID.', 502)
      return id
    } finally {
      await worker.close()
    }
  }

  async revert(beforeTurnId) {
    const result = await this.rpc.request('thread/revert', { threadId: this.thread, beforeTurnId }, 45_000)
    if (result?.thread?.id !== this.thread) throw new Fault('UTR-337', 'Could not confirm the history change.', 502)
    return result.turnsBackwardsCursor
  }

  async history(cursor) {
    if (cursor === 'buffered' && Array.isArray(this.bufferedTurns) && this.bufferedTurns.length) {
      const chunk = this.bufferedTurns.splice(-25)
      this.context.prepend(this.transcript(chunk))
      this.context.options({ history: this.bufferedTurns.length ? 'buffered' : null })
      return
    }
    const result = await this.rpc.request('thread/turns/list', {
      threadId: this.thread, cursor, sortDirection: 'desc', limit: 25, itemsView: 'full',
    }, 45_000)
    this.context.prepend(this.transcript([...(result?.data ?? [])].reverse()))
    this.context.options({ history: result?.nextCursor || null })
  }

  transcript(turns) {
    return turns.flatMap(turn => {
      const source = turn.items ?? []
      const answers = source.filter(item => item.type === 'agentMessage' && item.text?.trim())
      const last = answers.at(-1)
      const final = answers.findLast(item => item.phase === 'final_answer') ?? (!last?.phase ? last : undefined)
      const duration = turn.durationMs ?? (turn.completedAt != null && turn.startedAt != null
        ? (turn.completedAt - turn.startedAt) * 1000 : undefined)
      let firstUser = true
      return source.flatMap(item => {
        if (item.type === 'collabAgentToolCall') this.agents(item, true)
        const rendered = this.item(item)
        if (!rendered) return []
        if (rendered.role === 'agent') rendered.forkTurn = turn.id
        if (rendered.role === 'user') {
          rendered.sentAt = item.startedAtMs ?? item.completedAtMs ?? (firstUser && turn.startedAt != null
            ? turn.startedAt * 1000 : undefined)
          if (this.paginated && firstUser && turn.id) rendered.editTurn = turn.id
          firstUser = false
        }
        if (item === final && (!turn.status || turn.status === 'completed')) {
          rendered.final = true
          rendered.durationMs = duration
        }
        return [{ ...rendered, id: item.id, turnId: turn.id, turnOutcome: turn.status }]
      })
    })
  }

  item(item) {
    if (!item?.id) return null
    if (item.type === 'userMessage') {
      const text = textContent(item.content?.filter(block => block.type !== 'skill'))
      return userPresentation(this.context.info.project, text, images(this.context.info.project, item.content),
        (item.content ?? []).filter(block => block.type === 'skill'))
    }
    if (item.type === 'agentMessage') {
      const blocks = Array.isArray(item.content) ? item.content : []
      const files = images(this.context.info.project, blocks)
      return { role: 'agent', text: item.text || textContent(blocks.filter(b => b.type === 'text')),
        phase: item.phase ?? undefined, ...(files.length && { files }) }
    }
    if ((item.type === 'imageGeneration' || item.type === 'imageGenerationAnimation' || item.type === 'image_generation_animation') &&
        typeof item.result === 'string' && item.result) {
      const isGif = item.type !== 'imageGeneration' || item.mimeType === 'image/gif' || item.format === 'gif' || item.result.startsWith('R0lGOD')
      const mime = isGif ? 'image/gif' : (imageMimes.has(item.mimeType) ? item.mimeType : 'image/png')
      const persisted = persistPublicImage(this.sandbox, this.context.info.project, mime, item.result)
      if (persisted) return { role: 'agent', files: [persisted] }
      const url = item.result.startsWith('data:') ? item.result : `data:${mime};base64,${item.result}`
      if (dataImageUrl.test(url)) return { role: 'agent', files: [{ type: 'image', url }] }
    }
    if (item.type === 'reasoning') {
      const summary = (item.summary ?? []).filter(part => part.trim()).join('\n\n')
      return { role: 'thought', text: summary || undefined }
    }
    if (item.type === 'plan') return { role: 'plan', text: item.text || '' }
    if (item.type === 'commandExecution') {
      const action = item.commandActions?.length === 1 ? item.commandActions[0].type : undefined
      const noMatches = noSearchMatches(item)
      return { role: 'tool', kind: ['read', 'search', 'listFiles'].includes(action) ? action : 'execute',
        title: item.command, text: item.aggregatedOutput, status: noMatches ? 'completed' : item.exitCode ? 'failed' : item.status,
        ...(noMatches || reportedWarning(item) ? { warning: true } : {}) }
    }
    if (item.type === 'fileChange') return { role: 'tool', kind: 'edit', title: (item.changes ?? []).map(change => change.path).join(', '),
      text: (item.changes ?? []).map(change => change.diff).join('\n'), status: item.status,
      ...(reportedWarning(item) ? { warning: true } : {}) }
    if (item.type === 'mcpToolCall') {
      const files = images(this.context.info.project, item.result?.content?.filter(block =>
        block.annotations?.audience?.includes('user') ?? true))
      const output = item.result?.content?.filter(block => block?.type === 'text' &&
        (block.annotations?.audience?.includes('user') ?? true))
      return { role: 'tool', kind: 'mcp', ...(files.length && { files }), title: [item.server, item.tool || item.type].filter(Boolean).join(' · '),
        status: item.error || item.result?.isError ? 'failed' : item.status, text: item.error?.message || textContent(output),
        ...(reportedWarning(item) || reportedWarning(item.result) ? { warning: true } : {}) }
    }
    if (['dynamicToolCall', 'webSearch', 'imageView', 'imageGeneration', 'collabAgentToolCall', 'contextCompaction'].includes(item.type)) {
      return { role: 'tool', kind: item.type, title: [item.server, item.tool || item.query || item.path].filter(Boolean).join(' · '),
        status: item.status, ...(reportedWarning(item) ? { warning: true } : {}) }
    }
    return null
  }

  agents(item, history = false) {
    const states = item.agentsStates ?? {}
    const ids = new Set([...(item.receiverThreadIds ?? []), ...Object.keys(states)])
    for (const id of ids) {
      const state = states[id]
      const status = agentStatus(state?.status)
      if (history && this.context.loaded && this.context.hasAgent?.(id)) continue
      this.context.trackAgent?.(id, {
        task: ['spawnAgent', 'followupTask'].includes(item.tool) ? item.prompt : undefined,
        title: state?.agentNickname, role: state?.agentRole, result: state?.message,
        status: history && status === 'working' ? 'idle' : status,
      })
    }
  }

  #clearIdleGrace() {
    clearTimeout(this.idleGraceTimer)
    this.idleGraceTimer = null
  }

  #reportError(message, details) {
    if (!message || message === this.reportedError) return
    this.reportedError = message
    this.context.error(message, details)
  }

  #finishTurn(completed, errorMessage, details) {
    this.#clearIdleGrace()
    this.turn = null
    this.cancelRequested = false
    this.compacting = false
    if (errorMessage || details) this.#reportError(errorMessage || String(details), details)
    this.context.finish(completed)
  }

  event(method, params) {
    if (method === 'thread/started' && this.thread && params?.thread?.parentThreadId === this.thread) {
      const child = params.thread
      this.context.trackAgent?.(child.id, { title: child.agentNickname, role: child.agentRole,
        status: child.status?.type === 'active' ? 'working' : 'idle' })
      return
    }
    if (!params || (params.threadId && this.thread && params.threadId !== this.thread)) {
      if (method === 'thread/status/changed' && this.context.hasAgent?.(params?.threadId)) {
        const status = params.status
        const waiting = status?.activeFlags?.some(flag => ['waitingOnApproval', 'waitingOnUserInput'].includes(flag))
        this.context.trackAgent(params.threadId, { status: waiting ? 'waiting' :
          status?.type === 'active' ? 'working' : status?.type === 'systemError' ? 'failed' : 'idle' })
      }
      return
    }
    this.context.touch?.()
    if (method === 'turn/started') {
      this.context.confirmPrompt?.()
      this.#clearIdleGrace()
      this.reportedError = null
      this.turn = params.turn?.id
      this.firstUserId = null
      this.context.working()
      this.context.setPhase?.('thinking')
      if (this.cancelRequested) void this.cancel().catch(error => this.context.error(error.message))
    } else if (method === 'turn/completed') {
      this.#finishTurn(params.turn?.status === 'completed', params.turn?.error?.message, params.turn?.error?.codexErrorInfo)
    } else if (method === 'thread/compacted' && this.compacting) {
      this.#finishTurn(true)
    } else if (method === 'error') {
      if (params.willRetry === true) this.context.setPhase?.('retry')
      if (params.willRetry === false) {
        this.#finishTurn(false, params.error?.message || params.message, params.error?.codexErrorInfo)
      }
    } else if (method === 'thread/status/changed') {
      const type = params.status?.type
      if (type === 'systemError') {
        this.#finishTurn(false, params.status?.message || params.error?.message)
      } else if (type === 'idle' && this.context.info.status !== 'idle') {
        if (!this.idleGraceTimer) {
          this.idleGraceTimer = setTimeout(() => {
            this.idleGraceTimer = null
            if (this.context.info.status === 'idle') return
            this.#finishTurn(!this.cancelRequested)
          }, 1500)
          this.idleGraceTimer.unref()
        }
      } else if (type === 'active') {
        this.#clearIdleGrace()
      }
    } else if (method === 'item/started' || method === 'item/completed') {
      if (params.item?.type === 'collabAgentToolCall') this.agents(params.item)
      const item = this.item(params.item)
      const turnId = params.turnId ?? this.turn
      if (item?.role === 'agent') item.forkTurn = turnId
      if (this.paginated && item?.role === 'user' && turnId) {
        this.firstUserId ??= params.item.id
        if (params.item.id === this.firstUserId) item.editTurn = turnId
      }
      if (method === 'item/started' && item?.role === 'tool') {
        this.context.setPhase?.(item.kind === 'execute' ? 'command' :
          item.kind === 'collabAgentToolCall' ? 'agents' : 'tool', item.title || item.kind || '')
      } else if (method === 'item/completed' && item?.role === 'tool') {
        this.context.setPhase?.('thinking')
      }
      if (item) this.context.item(params.item.id, item)
    } else if (method === 'item/agentMessage/delta') {
      this.context.setPhase?.('responding')
      this.context.append(params.itemId, 'agent', params.delta, { forkTurn: params.turnId ?? this.turn })
    } else if (method === 'item/reasoning/summaryTextDelta') {
      this.context.setPhase?.('thinking')
      this.context.append(params.itemId, 'thought', params.delta)
    } else if (method === 'item/reasoning/summaryPartAdded' && params.summaryIndex > 0) {
      this.context.append(params.itemId, 'thought', '\n\n')
    } else if (method === 'item/plan/delta') {
      this.context.append(params.itemId, 'plan', params.delta)
    } else if (method === 'item/commandExecution/outputDelta' || method === 'item/fileChange/outputDelta') {
      this.context.append(params.itemId, 'tool', params.delta)
    } else if (method === 'item/mcpToolCall/progress') {
      const message = typeof params.message === 'string' ? params.message.trim() : ''
      if (message) this.context.setPhase?.('mcp', message)
    } else if (method === 'turn/plan/updated') {
      const planSteps = (params.plan ?? []).map(entry => ({
        title: entry.step,
        status: entry.status === 'completed' ? 'done' : entry.status === 'inProgress' ? 'in_progress' : 'pending',
      }))
      this.context.setSteps?.(planSteps)
      this.context.item(params.turnId + ':plan', {
        role: 'plan', text: (params.plan ?? []).map(entry => (entry.status === 'completed' ? '✓ ' : '• ') + entry.step).join('\n'),
      })
    } else if (method === 'thread/tokenUsage/updated') {
      const used = params.tokenUsage?.last?.totalTokens ?? params.tokenUsage?.total?.totalTokens
      const limit = params.tokenUsage?.modelContextWindow
      const usage = computeContextUsage(used, limit)
      if (usage) this.context.options({ contextUsage: usage })
    } else if (method === 'thread/goal/updated') {
      const goal = params.goal ?? params
      const label = [goal?.status, goal?.objective].filter(Boolean).join(': ')
      if (label) this.context.item('goal:status', { role: 'plan', text: `Goal (${label})` })
    } else if (method === 'thread/goal/cleared') {
      this.context.item('goal:status', { role: 'plan', text: 'Goal cleared' })
    } else if (method === 'serverRequest/resolved') {
      this.context.resolved(params.requestId)
    }
  }

  request(method, params, id) {
    if (params?.threadId && params.threadId !== this.thread) {
      return this.rpc.reply(id, undefined, { code: -32602, message: 'Unexpected chat.' })
    }
    const fileChange = method === 'item/fileChange/requestApproval'
    if (method === 'item/commandExecution/requestApproval' || fileChange) {
      const supported = params.kind === 'humanCommand' ? permissionChoices : sessionPermissionChoices
      const options = Array.isArray(params.availableDecisions) ? supported.filter(option => params.availableDecisions.includes(option.id)) :
        fileChange || params.networkApprovalContext ? supported : permissionChoices
      const { networkApprovalContext, additionalPermissions, command, grantRoot, reason } = params
      this.context.approve(id, { title: networkApprovalContext?.host || command || grantRoot,
        text: [reason, additionalPermissions && JSON.stringify(additionalPermissions)].filter(Boolean).join('\n'), options },
        decision => this.rpc.reply(id, { decision }), () => this.rpc.reply(id, { decision: 'cancel' }))
    } else if (method === 'item/tool/requestUserInput' || method === 'tool/requestUserInput') {
      const questions = (params.questions ?? []).map(question => ({
        id: question.id, title: question.header, text: question.question, secret: question.isSecret,
        options: (question.options ?? []).map(option => ({ label: option.label, description: option.description })),
      }))
      this.context.approve(id, { questions, nonBlocking: params.isBlocking === false }, answers => this.rpc.reply(id, {
        answers: Object.fromEntries(questions.map(question => [question.id, { answers: [answers[question.id]] }])),
      }), () => this.rpc.reply(id, { answers: {} }))
    } else if (method === 'item/permissions/requestApproval') {
      this.context.approve(id, { text: params.reason, title: JSON.stringify(params.permissions), options: sessionPermissionChoices },
        choice => this.rpc.reply(id, {
          permissions: choice === 'accept' || choice === 'acceptForSession' ? params.permissions : {},
          scope: choice === 'acceptForSession' ? 'session' : 'turn',
        }),
        () => this.rpc.reply(id, { permissions: {}, scope: 'turn' }))
    } else {
      this.rpc.reply(id, undefined, { code: -32601, message: 'This interaction is available in the CLI.' })
      this.context.native(method)
    }
  }

  #buildInput(text, files, skills = []) {
    const input = []
    const plain = [text, uploadedPaths(files), ...files.filter(file => !file.range && file.text !== undefined).map(file => file.name + ':\n' + file.text)]
      .filter(Boolean).join('\n\n')
    if (plain) input.push({ type: 'text', text: plain, text_elements: [] })
    for (const file of files.filter(file => file.data && imageMimes.has(file.mime))) input.push({ type: 'image', url: `data:${file.mime};base64,${file.data}` })
    for (const file of files.filter(file => !file.range && file.data && file.kind === 'audio' && file.mime)) {
      input.push({ type: 'audio', url: `data:${file.mime};base64,${file.data}`, mimeType: file.mime })
    }
    for (const { name, path } of skills) input.push({ type: 'skill', name, path })
    return input
  }

  async steer(text, files, skills) {
    if (!this.turn) throw new Fault('UTR-249', 'Wait for the current chat action to finish.', 409)
    await this.rpc.request('turn/steer', {
      threadId: this.thread, expectedTurnId: this.turn, input: this.#buildInput(text, files, skills),
    }, 45_000)
  }

  async prompt(text, files, skills) {
    this.reportedError = null
    this.#clearIdleGrace()
    const input = this.#buildInput(text, files, skills)
    const { approvalPolicy, approvalsReviewer } = codexApprovalModes[this.approvalMode]
    const result = await this.rpc.request('turn/start', {
      threadId: this.thread, input, ...(this.model && { model: this.model }), ...(this.effort && { effort: this.effort }),
      summary: 'auto',
      approvalPolicy, approvalsReviewer,
    }, 45_000)
    const status = result?.turn?.status
    if (status && status !== 'inProgress') {
      this.#finishTurn(status === 'completed', result?.turn?.error?.message, result?.turn?.error?.codexErrorInfo)
      return status === 'completed'
    }
    this.turn ??= this.context.info.status !== 'idle' ? result?.turn?.id : null
    if (this.turn && this.cancelRequested) await this.cancel()
    return Boolean(result?.turn?.id)
  }

  async command(name, text = '') {
    if (name === 'compact') {
      this.turn = null
      this.reportedError = null
      this.#clearIdleGrace()
      this.compacting = true
      try { await this.rpc.request('thread/compact/start', { threadId: this.thread }) }
      catch (error) { this.compacting = false; throw error }
    } else if (name === 'goal') {
      const objective = String(text || '').trim()
      if (!objective) {
        const res = await this.rpc.request('thread/goal/get', { threadId: this.thread })
        const g = res?.goal ?? res
        const info = g?.objective ? `Goal (${g.status || 'active'}): ${g.objective}` : 'No active goal.'
        this.context.item(this.context.id(), { role: 'plan', text: info })
        this.context.finish(true)
      } else if (/^(?:clear|off|stop|cancel)$/i.test(objective)) {
        await this.rpc.request('thread/goal/clear', { threadId: this.thread })
        this.context.item(this.context.id(), { role: 'plan', text: 'Goal cleared.' })
        this.context.finish(true)
      } else {
        await this.rpc.request('thread/goal/set', { threadId: this.thread, objective, status: 'active', origin: 'user' })
        this.context.item(this.context.id(), { role: 'plan', text: `Goal (active): ${objective}` })
        this.context.finish(true)
      }
    } else if (name === 'persistent') {
      const current = await this.rpc.request('thread/goal/get', { threadId: this.thread }).catch(() => null)
      const g = current?.goal ?? current
      const nextStatus = g?.status === 'active' ? 'paused' : 'active'
      await this.rpc.request('thread/goal/set', {
        threadId: this.thread,
        ...(g?.objective ? { objective: g.objective } : {}),
        status: nextStatus,
        origin: 'user',
      })
      this.context.item(this.context.id(), { role: 'plan', text: `Persistent mode: ${nextStatus}` })
      this.context.finish(true)
    } else throw new Fault('UTR-242', 'This command needs the native CLI.')
  }

  async cancel() {
    this.#clearIdleGrace()
    this.cancelRequested = !this.turn
    if (!this.turn) return
    try {
      await this.rpc.request('turn/interrupt', { threadId: this.thread, turnId: this.turn })
    } catch (error) {
      if (this.context.info.status !== 'idle') this.#finishTurn(false)
      else throw error
    }
  }

  async checkTurnHealth() {
    if (!this.thread || this.compacting || this.context.info.status !== 'working') return
    // A missed probe is not a failed turn. The watchdog handles sustained silence.
    const { turn, thread } = this
    const state = await this.rpc.request('thread/read', { threadId: thread, includeTurns: true }, 15_000)
    if (this.context.info.status !== 'working' || this.turn !== turn || this.thread !== thread || this.compacting) return
    const turns = state?.thread?.turns ?? []
    const current = turn ? turns.find(item => item.id === turn) : turns.at(-1)
    if (current?.status && current.status !== 'inProgress') {
      this.#finishTurn(current.status === 'completed', current.error?.message, current.error?.codexErrorInfo)
      return
    }
    const threadStatus = state?.thread?.status?.type
    if (threadStatus === 'idle' || threadStatus === 'systemError') {
      this.#finishTurn(threadStatus === 'idle' && !this.cancelRequested, state?.thread?.status?.message)
      return
    }
    if (current?.status === 'inProgress' || threadStatus === 'active') this.context.providerAlive?.()
  }

  close() {
    this.#clearIdleGrace()
    return this.rpc.close()
  }
}

const multiSubcommandClis = new Set([
  'git', 'npm', 'pnpm', 'yarn', 'docker', 'gh', 'kubectl', 'cargo',
  'pip', 'pip3', 'go', 'apt', 'apt-get', 'systemctl', 'uv', 'poetry',
])

export function antigravityPermissionRule(toolCall, meta) {
  const rawKind = (toolCall?.kind || meta?.kind || '').trim().toLowerCase()
  const title = (toolCall?.title || meta?.title || '').trim().replace(/\s+/g, ' ')
  const kind = rawKind || (title ? 'tool' : 'unknown')
  let signature = kind
  if (kind === 'execute' && title) {
    const stripped = title.replace(/^(?:[\w./-]+\/)?(?:bash|zsh|sh)\s+-[il]*c\s+["']?/, '').trim()
    const tokens = stripped.split(/\s+/).filter(Boolean)
    const exe = (tokens[0] || '').replace(/^['"]|['"]$/g, '').split('/').at(-1)?.toLowerCase()
    if (exe) {
      const sub = tokens[1] && /^[a-z0-9][a-z0-9:_-]*$/i.test(tokens[1]) && multiSubcommandClis.has(exe) ? tokens[1].toLowerCase() : ''
      const script = sub === 'run' && exe === 'npm' && tokens[2] && /^[a-z0-9][a-z0-9:_-]*$/i.test(tokens[2]) ? tokens[2].toLowerCase() : ''
      signature = [exe, sub, script].filter(Boolean).join(' ')
    }
  } else if (kind === 'fetch' && title) {
    try {
      const match = /https?:\/\/[^\s)<>'"]+/i.exec(title)
      signature = match ? new URL(match[0]).hostname.toLowerCase() : title.slice(0, 120)
    } catch {
      signature = title.slice(0, 120)
    }
  } else if (['edit', 'write', 'delete', 'move', 'read', 'search', 'listfiles'].includes(kind)) {
    signature = kind
  } else if (title) {
    signature = title.replace(/\s*\([^)]*\)\s*$/, '').split(':')[0].trim().slice(0, 120) || kind
  }
  return { kind, signature, title: title || kind }
}

class AcpChat {
  constructor(sandbox, profile, context) {
    this.sandbox = sandbox
    this.profile = profile
    this.context = context
    this.grok = profile.provider === 'grok'
    this.turbo = false
    this.toolCalls = new Map()
    this.replayMessages = new Map()
    this.promptSeq = 0
    this.canLoadSession = false
    this.suppressReplay = false
    this.restarting = false
    this.promptTimes = chat => sandbox.metadata?.(profile, 'chat-times', { id: chat }).catch(() => []) ?? []
    this.rpc = this.#spawnRpc()
  }

  #spawnRpc() {
    const args = this.grok ? ['--no-auto-update', 'agent', '--no-leader', 'stdio'] : ['acp']
    return new StdioRPC(this.sandbox.spawnCli(this.profile, args, {
      project: this.context.info.project, writable: this.context.info.writable, captureStderr: true, prepareChat: true, storageSession: this.context.info.id,
      authSocketDir: this.context.chatSocket?.dir, authSocketPath: this.context.chatSocket?.socketPath,
    }), { label: this.grok ? 'Grok ACP' : 'Antigravity ACP', jsonrpc: true, notify: (method, params) => this.event(method, params),
      respond: (method, params, id) => this.request(method, params, id) })
  }

  async #applySavedSettings(savedSettings, persistStale = false) {
    const stale = {}
    if (savedSettings.mode) {
      if (savedSettings.mode === 'turbo' && this.options?.mode?.values?.some(option => option.id === 'turbo')) {
        this.turbo = true
        await this.#ensureNonPlanMode()
        this.configure()
      } else if (this.options?.mode?.values?.some(option => option.id === savedSettings.mode)) {
        if (this.options.mode.current !== savedSettings.mode) {
          try { await this.setting('mode', savedSettings.mode) } catch { /* Fall back to the CLI's default mode. */ }
        }
      } else stale.mode = null
    }
    if (savedSettings.model) {
      if (this.options?.model?.values?.some(option => option.id === savedSettings.model)) {
        if (this.options.model.current !== savedSettings.model) {
          try { await this.setting('model', savedSettings.model) } catch { stale.model = null; stale.effort = null }
        }
      } else {
        stale.model = null
        stale.effort = null
      }
    }
    if (stale.effort !== null && savedSettings.effort) {
      if (this.options?.effort?.values?.some(option => option.id === savedSettings.effort)) {
        if (this.options.effort.current !== savedSettings.effort) {
          try { await this.setting('effort', savedSettings.effort) } catch { stale.effort = null }
        }
      } else stale.effort = null
    }
    if (persistStale && Object.keys(stale).length) this.context.saveSettings?.(stale)
  }

  acpHttpMcpConfig() {
    if ((!this.grok && !this.canHttpMcp) || !this.context.info?.project) return { mcpServers: [], eagerMcpServers: [] }
    const active = this.sandbox?.shared?.pluginIndex?.activePlugins?.(this.context.info.project) ?? []
    const mcpServers = []
    const eagerMcpServers = []
    for (const plugin of active) {
      if (!plugin.mcp || typeof plugin.mcp !== 'object') continue
      for (const [name, cfg] of Object.entries(plugin.mcp)) {
        const serverName = `utaru-plugin-${plugin.id}-${name}`
        if (this.grok && typeof cfg?.command === 'string') {
          const env = Object.entries(cfg.env ?? {}).filter(([, value]) => typeof value === 'string').map(([name, value]) => ({ name, value }))
          mcpServers.push({ name: serverName, command: cfg.command, args: (cfg.args ?? []).map(String), env })
          continue
        }
        if (!this.canHttpMcp || typeof cfg?.url !== 'string' || !/^https?:\/\//i.test(cfg.url) || cfg.command) continue
        const headers = cfg.headers && typeof cfg.headers === 'object'
          ? Object.entries(cfg.headers).filter(([k, v]) => typeof k === 'string' && typeof v === 'string').map(([k, v]) => ({ name: k, value: v }))
          : []
        mcpServers.push({ type: 'http', name: serverName, url: cfg.url, headers })
        if (!this.grok && cfg.eager === true) eagerMcpServers.push(serverName)
      }
    }
    return { mcpServers, eagerMcpServers }
  }

  async #initializeSession(chat) {
    const result = await this.rpc.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { mcpCapabilities: { http: true }, elicitation: { form: {} } },
      clientInfo: { name: 'utaru', title: 'Utaru', version: '1' },
    })
    if (result?.protocolVersion !== 1) throw new Fault('UTR-243', 'The installed CLI uses an unsupported chat protocol.', 502)
    if (this.grok && result.authMethods?.some(method => method.id === 'cached_token')) {
      await this.rpc.request('authenticate', { methodId: 'cached_token', _meta: { headless: true } })
    }
    const capabilities = result.agentCapabilities ?? {}
    this.canLoadSession = Boolean(capabilities.loadSession)
    this.canAudio = capabilities.promptCapabilities?.audio === true
    this.embedded = capabilities.promptCapabilities?.embeddedContext === true
    this.canHttpMcp = capabilities.mcpCapabilities?.http === true
    this.canFork = Boolean(capabilities.sessionCapabilities?.fork || capabilities.session_capabilities?.fork)
    this.canListSessions = Boolean(capabilities.sessionCapabilities?.list || capabilities.session_capabilities?.list)
    this.context.options({
      attachments: {
        image: capabilities.promptCapabilities?.image === true,
        // Files are also available at the project upload path without inline ACP support.
        audio: true,
        video: true,
        pdf: true,
        text: true,
      },
      canFork: this.canFork,
    })
    if (chat && !capabilities.loadSession) throw new Fault('UTR-244', 'This CLI cannot load the saved chat in Utaru.', 409)
    const { mcpServers, eagerMcpServers } = this.acpHttpMcpConfig()
    return {
      cwd: this.context.cwd,
      mcpServers,
      ...(this.grok && this.rpc.child.grokRules && { _meta: { rules: this.rpc.child.grokRules } }),
      ...(eagerMcpServers.length ? { _meta: { antigravity: { eagerMcpServers } } } : {}),
    }
  }

  async open(chat, saved) {
    const savedSettings = typeof saved === 'string' ? { mode: saved } : (saved ?? {})
    const base = await this.#initializeSession(chat)
    this.session = chat
    const times = chat && (this.grok ? [] : this.promptTimes(chat))
    this.replaying = Boolean(chat)
    this.replayMessages.clear()
    const opened = await this.rpc.request(chat ? 'session/load' : 'session/new',
      chat ? { ...base, sessionId: chat } : base, 45_000)
    this.session = opened?.sessionId || this.session
    if (!this.session) throw new Fault('UTR-240', 'The CLI did not return a chat ID.', 502)
    this.replaying = false
    this.replayMessages.clear()
    this.lastMessage = null
    this.context.identify(this.session)
    if (chat) this.context.restoreAntigravityHistory(await times)
    this.configure(opened)
    if (!chat && !savedSettings.mode && this.options?.mode?.values?.some(option => option.id === 'auto')) {
      if (this.options.mode.current !== 'auto') {
        try { await this.setting('mode', 'auto') } catch { /* Fall back to the CLI's default mode. */ }
      }
      if (this.options.mode.current === 'auto') this.context.saveSettings?.({ mode: 'auto' })
    }
    await this.#applySavedSettings(savedSettings, true)
  }

  configure(params) {
    if (Array.isArray(params?.configOptions)) this.config = params.configOptions
    if (params?.models) this.models = params.models
    if (params?.modes) this.modes = params.modes
    this.categories = new Map()
    const options = { model: withDefault([], ''), effort: withDefault([], ''), mode: withDefault([], '') }
    for (const option of this.config ?? []) {
      const kind = option.category === 'thought_level' || /^(effort|reasoning|thought_level|thinking)/i.test(option.id)
        ? 'effort' : option.category || option.id
      if (!Object.hasOwn(options, kind) || this.categories.has(kind) || option.type !== 'select') continue
      this.categories.set(kind, option.id)
      options[kind] = withDefault(valueOptions(option.options), option.currentValue)
    }
    if (!this.categories.has('model') && Array.isArray(this.models?.availableModels)) {
      options.model = withDefault(this.models.availableModels.map(row => selector(row.modelId, row.name)), this.models.currentModelId)
    }
    if (!this.categories.has('mode') && Array.isArray(this.modes?.availableModes)) {
      options.mode = withDefault(this.modes.availableModes.map(row => selector(row.id, row.name)), this.modes.currentModeId)
    }
    if (options.mode.values.length) {
      if (!options.mode.values.some(option => option.id === 'turbo')) {
        options.mode = { ...options.mode, values: [...options.mode.values, selector('turbo', 'Turbo')] }
      }
      if (this.turbo) options.mode = { ...options.mode, current: 'turbo' }
    }
    this.variants = null
    this.modelEfforts = new Map()
    if (!this.grok && Array.isArray(this.models?.availableModels)) {
      for (const row of this.models.availableModels) {
        if (typeof row?.modelId !== 'string') continue
        const { base, variant } = antigravityModelVariant(row.modelId)
        const list = this.modelEfforts.get(base) ?? []
        if (variant && !list.includes(variant)) list.push(variant)
        this.modelEfforts.set(base, list)
      }
    }
    if (!this.grok && !this.categories.has('effort') && options.model.values.length) {
      const byBase = new Map()
      for (const option of options.model.values) {
        const { base, variant } = antigravityModelVariant(option.id)
        const entries = byBase.get(base) ?? []
        entries.push({ ...option, variant })
        byBase.set(base, entries)
      }
      if ([...byBase.values()].some(entries => entries.some(entry => entry.variant))) {
        const selected = antigravityModelVariant(options.model.current)
        this.variants = byBase
        options.model = withDefault([...byBase].map(([base, entries]) => selector(base,
          entries[0].label.replace(/\s*\(?(?:low|medium|high|xhigh|max)\)?$/i, '').trim() || entries[0].label)), selected.base)
        options.effort = withDefault((byBase.get(selected.base) ?? []).filter(entry => entry.variant)
          .map(entry => selector(entry.variant)), selected.variant)
        for (const [base, entries] of byBase) {
          this.modelEfforts.set(base, entries.filter(entry => entry.variant).map(entry => entry.variant))
        }
      }
    } else if (options.model.current) {
      this.modelEfforts.set(options.model.current, options.effort.values.map(entry => entry.id))
    }
    if (this.modelEfforts.size && options.model.values.length) {
      options.model = {
        ...options.model,
        values: options.model.values.map(item => this.modelEfforts.has(item.id)
          ? { ...item, efforts: [...this.modelEfforts.get(item.id)] }
          : item),
      }
    }
    this.options = options
    this.context.options(options)
  }

  async #ensureNonPlanMode() {
    const configId = this.categories?.get('mode')
    const current = configId
      ? this.config?.find(option => option.id === configId)?.currentValue
      : this.modes?.currentModeId
    if (current !== 'plan') return
    const fallback = this.options?.mode?.values?.find(option => ['auto', 'default', 'ask'].includes(option.id))?.id
    if (!fallback) return
    try {
      if (configId) {
        const result = await this.rpc.request('session/set_config_option', { sessionId: this.session, configId, value: fallback })
        this.configure(result)
      } else {
        await this.rpc.request('session/set_mode', { sessionId: this.session, modeId: fallback })
        this.modes.currentModeId = fallback
      }
    } catch { /* Leave the current ACP mode as-is if the switch is rejected. */ }
  }

  async setting(kind, value) {
    if (!this.options?.[kind]?.values.some(option => option.id === value)) throw new Fault('UTR-241', 'This chat option is unavailable.')
    const sessionId = this.session
    if (kind === 'mode' && value === 'turbo') {
      await this.#ensureNonPlanMode()
      this.turbo = true
      this.configure()
      return
    }
    if (kind === 'mode') this.turbo = false
    if (this.variants && (kind === 'model' || kind === 'effort')) {
      value = this.variant(kind === 'model' ? value : this.options.model.current,
        kind === 'effort' ? value : undefined)?.id
      if (!value) throw new Fault('UTR-241', 'This chat option is unavailable.')
      kind = 'model'
    }
    const configId = this.categories.get(kind)
    if (configId) {
      const result = await this.rpc.request('session/set_config_option', { sessionId, configId, value })
      this.configure(result)
    } else if (kind === 'model') {
      await this.rpc.request('session/set_model', { sessionId, modelId: value })
      this.models.currentModelId = value
      this.configure()
    } else if (kind === 'mode') {
      await this.rpc.request('session/set_mode', { sessionId, modeId: value })
      this.modes.currentModeId = value
      this.configure()
    }
  }

  variant(model, effort) {
    const entries = this.variants?.get(model) ?? []
    if (effort) return entries.find(entry => entry.variant === effort) ?? entries[0]
    return entries[0]
  }

  async fork(messageId = null) {
    if (!this.canFork) throw new Fault('UTR-241', 'This chat option is unavailable.')
    const { mcpServers, eagerMcpServers } = this.acpHttpMcpConfig()
    const params = { sessionId: this.session, cwd: this.context.cwd, mcpServers }
    if (messageId || eagerMcpServers.length) {
      params._meta = {
        ...(messageId ? { jetbrains: { air: { fork: { messageId } } } } : {}),
        ...(eagerMcpServers.length ? { antigravity: { eagerMcpServers } } : {}),
      }
    }
    const result = await this.rpc.request('session/fork', params, 45_000)
    const id = result?.sessionId
    if (!id) throw new Fault('UTR-240', 'The CLI did not return a chat ID.', 502)
    return id
  }

  #preferredEffortFor(levels, desired) {
    if (!Array.isArray(levels) || !levels.length) return ''
    if (desired && levels.includes(desired)) return desired
    if (levels.includes('high')) return 'high'
    if (levels.includes('medium')) return 'medium'
    return levels[0]
  }

  nextOptions(pending) {
    const options = { ...this.options }
    for (const [kind, value] of Object.entries(pending)) {
      if (kind !== 'effort' && options[kind]?.values.some(option => option.id === value)) {
        options[kind] = { ...options[kind], current: value }
      }
    }
    if (pending.model) {
      const targetModel = options.model?.current
      if (this.variants) {
        const efforts = (this.variants.get(targetModel) ?? []).filter(entry => entry.variant).map(entry => selector(entry.variant))
        const desired = pending.effort ?? this.options.effort.current
        options.effort = withDefault(efforts, this.variant(targetModel, desired)?.variant)
      } else if (this.modelEfforts?.has(targetModel)) {
        const levels = this.modelEfforts.get(targetModel) ?? []
        const efforts = levels.map(level => selector(level))
        const desired = this.#preferredEffortFor(levels, pending.effort ?? this.options.effort?.current)
        options.effort = withDefault(efforts, desired)
      }
    } else if (pending.effort && options.effort?.values.some(option => option.id === pending.effort)) {
      options.effort = { ...options.effort, current: pending.effort }
    }
    return options
  }

  #replayEntry(id) {
    let entry = this.replayMessages.get(id)
    if (!entry) {
      entry = { text: '', images: [] }
      this.replayMessages.set(id, entry)
    }
    return entry
  }

  event(method, params) {
    if (method !== 'session/update' || !params?.update || (this.session && params.sessionId !== this.session)) return
    this.context.touch?.()
    const update = params.update
    const type = update.sessionUpdate
    if (!this.replaying && ['agent_message_chunk', 'agent_thought_chunk', 'tool_call'].includes(type)) this.context.confirmPrompt?.()
    const role = { user_message_chunk: 'user', agent_message_chunk: 'agent', agent_thought_chunk: 'thought' }[type]
    if (role) {
      if (this.suppressReplay) return
      if (!this.replaying && role === 'user') return
      const id = update.messageId ? `${role}:${update.messageId}` :
        this.lastMessage?.role === role ? this.lastMessage.id : this.context.id()
      if (role === 'user' && this.lastMessage?.id !== id) this.planId = undefined
      this.lastMessage = { id, role }
      if (update.content?.type === 'text') {
        if (role === 'user') {
          const entry = this.#replayEntry(id)
          entry.text += update.content.text || ''
          this.context.item(id, { ...userPresentation(this.context.info.project, entry.text, entry.images), ...(update.messageId && { acpMessageId: update.messageId }) })
        } else {
          if (!this.replaying) this.context.setPhase?.(role === 'thought' ? 'thinking' : 'responding')
          this.context.append(id, role, update.content.text, update.messageId ? { acpMessageId: update.messageId } : undefined)
          if (this.pendingUsageCommand && role === 'agent') {
            this.usageCommandBuffer = (this.usageCommandBuffer || '') + update.content.text
            const parsed = parseAgyUsageText(this.usageCommandBuffer)
            if (parsed) this.context.options({ contextUsage: parsed })
          }
        }
      } else if (update.content?.type === 'image') {
        const mime = typeof update.content.mimeType === 'string' ? update.content.mimeType.trim().toLowerCase() : ''
        const persisted = role === 'agent' && typeof update.content.data === 'string' && update.content.data.length > 0
          ? persistPublicImage(this.sandbox, this.context.info.project, mime, update.content.data)
          : null
        const url = !persisted && typeof update.content.data === 'string' && update.content.data.length > 0 && imageMimes.has(mime)
          ? `data:${mime};base64,${update.content.data}`
          : ''
        const image = persisted || (url && dataImageUrl.test(url) ? { type: 'image', url } : { type: 'image' })
        const entry = this.#replayEntry(id)
        entry.images.push(image)
        this.context.item(id, role === 'user' ? userPresentation(this.context.info.project, entry.text, entry.images)
          : { role, files: [...entry.images] })
      }
    } else if (type === 'tool_call' || type === 'tool_call_update') {
      if (this.suppressReplay) return
      if (type === 'tool_call') this.lastMessage = null
      const text = (update.content ?? []).map(item => item.type === 'diff'
        ? [item.path, item.oldText, item.newText].filter(Boolean).join('\n') : item.content?.text).filter(Boolean).join('\n')
      if (update.toolCallId) {
        const prev = this.toolCalls.get(update.toolCallId)
        const meta = update._meta?.antigravity
        const child = meta?.subagent ?? update.subagent
        const name = meta?.toolName ?? update.toolName ?? update.title ?? ''
        const delegate = child || /^(?:(?:spawn|run|call|delegate(?:_to)?)[ _-]?(?:sub)?agent|subagent|task)(?:\b|:)/i.test(name)
        const agentId = prev?.agentId ?? (delegate ? child?.id || meta?.subagentId || update.toolCallId : null)
        if (agentId) {
          const status = agentStatus(child?.status ?? update.status)
          this.context.trackAgent?.(agentId, {
            title: child?.name || update.rawInput?.name || update.title,
            role: child?.role || update.rawInput?.subagent_type,
            task: child?.task || update.rawInput?.prompt || update.rawInput?.description,
            result: child?.result || update.rawOutput?.result || (status === 'completed' ? text : ''),
            status: this.replaying && status === 'working' ? 'idle' : status,
          })
        }
        this.toolCalls.set(update.toolCallId, {
          agentId,
          kind: update.kind ?? prev?.kind,
          title: update.title ?? prev?.title,
        })
        if (this.toolCalls.size > 200) this.toolCalls.delete(this.toolCalls.keys().next().value)
        if (!this.replaying && ['pending', 'in_progress'].includes(update.status)) {
          this.context.setPhase?.(agentId ? 'agents' : (update.kind ?? prev?.kind) === 'execute' ? 'command' : 'tool',
            update.title ?? prev?.title ?? update.kind ?? '')
        } else if (!this.replaying && ['completed', 'failed'].includes(update.status)) {
          this.context.setPhase?.('thinking')
        }
        const autoReview = update.autoReview ?? update._meta?.antigravity?.autoReview
        if (autoReview && !this.replaying) {
          this.context.recordAutoReview?.({
            title: update.title ?? prev?.title ?? update.kind,
            decision: autoReview.decision ?? (autoReview.escalated ? 'escalated' : 'approved'),
            reason: autoReview.reason ?? autoReview.trigger ?? '',
          })
        }
        this.context.item(`tool:${update.toolCallId}`, { role: 'tool', kind: update.kind, title: update.title,
          ...(text && { text }), status: update.status, warning: reportedWarning(update),
          ...(autoReview ? { autoReview: { decision: autoReview.decision ?? (autoReview.escalated ? 'escalated' : 'approved'), reason: autoReview.reason ?? autoReview.trigger ?? '' } } : {}) })
      }
    } else if (type === 'plan') {
      if (this.suppressReplay) return
      const entries = (update.entries ?? []).map(row => ({
        title: row.content,
        status: row.status === 'completed' ? 'done' : row.status === 'in_progress' ? 'in_progress' : row.status === 'skipped' ? 'skipped' : row.status === 'failed' ? 'failed' : 'pending',
      }))
      this.context.setSteps?.(entries)
      this.planId ??= this.context.id()
      this.context.item(this.planId, { role: 'plan', text: (update.entries ?? [])
        .map(row => (row.status === 'completed' ? '✓ ' : '• ') + row.content).join('\n') })
    } else if (type === 'usage_update') {
      const used = update.used ?? update.usedTokens ?? update.contextUsed ?? update.usage?.inputTokens
      const limit = update.size ?? update.limit ?? update.contextWindow ?? update.usage?.contextWindow
      const usage = computeContextUsage(used, limit)
      if (usage) this.context.options({ contextUsage: usage })
    } else if (type === 'available_commands_update') {
      this.commands = commandNames(update.availableCommands)
      this.context.options({ commands: this.commands })
    } else if (type === 'config_option_update') {
      this.configure(update)
    } else if (type === 'current_mode_update' && this.modes) {
      this.modes.currentModeId = update.currentModeId
      this.configure()
    }
  }

  #parseElicitationQuestions(params) {
    const schema = params?.requestedSchema
    const props = schema && typeof schema.properties === 'object' && schema.properties ? schema.properties : {}
    const requiredSet = new Set(Array.isArray(schema?.required) ? schema.required : [])
    const entries = Object.entries(props)
    const questions = []
    const specs = new Map()
    const extractChoices = node => {
      if (!node || typeof node !== 'object') return []
      const variants = Array.isArray(node.oneOf) ? node.oneOf : Array.isArray(node.anyOf) ? node.anyOf : null
      if (variants) {
        return variants
          .filter(item => item && typeof item === 'object' && item.const !== undefined)
          .map(item => ({
            label: String(item.title || item.const),
            description: typeof item.description === 'string' ? item.description : '',
            value: String(item.const),
          }))
      }
      if (Array.isArray(node.enum)) {
        const names = Array.isArray(node.enumNames) ? node.enumNames : []
        return node.enum.map((val, idx) => ({
          label: names[idx] !== undefined ? String(names[idx]) : String(val),
          description: '',
          value: String(val),
        }))
      }
      return []
    }
    for (const [fieldId, prop] of entries) {
      if (!prop || typeof prop !== 'object') continue
      const type = prop.type
      const required = requiredSet.has(fieldId)
      const secret = prop.format === 'password'
      const title = typeof prop.title === 'string' && prop.title.trim() ? prop.title.trim() : fieldId
      const text = typeof prop.description === 'string' && prop.description.trim()
        ? prop.description.trim()
        : (entries.length === 1 && typeof params?.message === 'string' ? params.message.trim() : '')
      let options = []
      let multi = false
      let kind = 'string'
      let allowOther = true
      if (type === 'array') {
        options = extractChoices(prop.items)
        multi = true
        kind = 'array'
      } else if (type === 'boolean') {
        options = [
          { label: 'Yes', description: '', value: 'true' },
          { label: 'No', description: '', value: 'false' },
        ]
        kind = 'boolean'
        allowOther = false
      } else {
        options = extractChoices(prop)
        if (type === 'number' || type === 'integer') kind = type
      }
      questions.push({ id: fieldId, title, text, secret, multi, required, allowOther, options })
      specs.set(fieldId, { kind, multi, required })
    }
    return { questions, specs }
  }

  request(method, params, id) {
    if (method === 'elicitation/create') {
      if (params?.sessionId && params.sessionId !== this.session) {
        return this.rpc.reply(id, undefined, { code: -32601, message: 'Client method not supported.' })
      }
      if (params?.mode && params.mode !== 'form') {
        return this.rpc.reply(id, { action: 'decline' })
      }
      const { questions, specs } = this.#parseElicitationQuestions(params)
      if (!questions.length) {
        return this.context.approve(id, {
          title: params?.title || '',
          text: typeof params?.message === 'string' ? params.message : '',
          options: [
            { id: 'accept', label: 'allow', kind: 'allow_once' },
            { id: 'decline', label: 'deny', kind: 'reject_once' },
            { id: 'cancel', label: 'cancel', kind: 'cancel' },
          ],
        }, optionId => this.rpc.reply(id, { action: optionId }),
        () => this.rpc.reply(id, { action: 'cancel' }))
      }
      return this.context.approve(id, {
        title: params?.title || '',
        ...(questions.length > 1 && typeof params?.message === 'string' && params.message.trim() ? { text: params.message.trim() } : {}),
        questions,
        cancellable: true,
      }, answer => {
        if (answer === '__cancel__') return this.rpc.reply(id, { action: 'cancel' })
        const content = {}
        for (const [fieldId, spec] of specs) {
          const val = answer?.[fieldId]
          if (spec.multi) {
            const arr = Array.isArray(val) ? val.map(v => String(v)).filter(Boolean)
              : (typeof val === 'string' && val.trim() ? [val.trim()] : [])
            if (arr.length || spec.required) content[fieldId] = arr
          } else if (spec.kind === 'boolean') {
            if (val === 'true' || val === true) content[fieldId] = true
            else if (val === 'false' || val === false) content[fieldId] = false
          } else if (spec.kind === 'number' || spec.kind === 'integer') {
            const raw = String(val ?? '').trim()
            if (raw) {
              const num = Number(raw)
              content[fieldId] = Number.isFinite(num) ? (spec.kind === 'integer' ? Math.trunc(num) : num) : raw
            }
          } else {
            const raw = String(val ?? '')
            if (raw.trim() || spec.required) content[fieldId] = raw
          }
        }
        return this.rpc.reply(id, { action: 'accept', content })
      }, () => this.rpc.reply(id, { action: 'cancel' }))
    }
    if (method !== 'session/request_permission' || params?.sessionId !== this.session) {
      return this.rpc.reply(id, undefined, { code: -32601, message: 'Client method not supported.' })
    }
    this.context.confirmPrompt?.()
    const rawOptions = params.options ?? []
    const allowOnce = rawOptions.find(option => option.kind === 'allow_once')
    if (this.turbo && allowOnce) {
      return this.rpc.reply(id, { outcome: { outcome: 'selected', optionId: allowOnce.optionId } })
    }
    const meta = params.toolCall?.toolCallId ? this.toolCalls.get(params.toolCall.toolCallId) : null
    const rule = antigravityPermissionRule(params.toolCall, meta)
    if (allowOnce && this.context.hasProjectPermission?.(rule)) {
      return this.rpc.reply(id, { outcome: { outcome: 'selected', optionId: allowOnce.optionId } })
    }
    const alwaysOptionId = '__utaru_allow_always__'
    const options = []
    let hasAlways = false
    for (const option of rawOptions) {
      if (option.kind === 'allow_always') hasAlways = true
      options.push({ ...selector(option.optionId, option.name), kind: option.kind })
    }
    if (allowOnce && !hasAlways) {
      const onceIndex = options.findIndex(option => option.kind === 'allow_once')
      options.splice(onceIndex + 1, 0, { id: alwaysOptionId, label: 'Always allow', kind: 'allow_always' })
    }
    const autoReview = params.autoReview ?? params._meta?.antigravity?.autoReview
    if (autoReview) {
      this.context.recordAutoReview?.({
        title: params.toolCall?.title || meta?.title,
        decision: 'escalated',
        reason: autoReview.reason ?? autoReview.trigger ?? '',
      })
    }
    this.context.approve(id, {
      ...(meta?.agentId && { agentId: meta.agentId }),
      title: params.toolCall?.title || meta?.title,
      ...(autoReview?.reason || autoReview?.trigger ? { text: String(autoReview.reason || autoReview.trigger) } : {}),
      options,
    }, optionId => {
      if (allowOnce && (optionId === alwaysOptionId || rawOptions.find(option => option.optionId === optionId)?.kind === 'allow_always')) {
        this.context.saveProjectPermission?.(rule)
        return this.rpc.reply(id, { outcome: { outcome: 'selected', optionId: allowOnce.optionId } })
      }
      return this.rpc.reply(id, { outcome: { outcome: 'selected', optionId } })
    }, () => this.rpc.reply(id, { outcome: { outcome: 'cancelled' } }))
  }

  async prompt(text, files) {
    const seq = ++this.promptSeq
    this.lastMessage = null
    this.replayMessages.clear()
    this.planId = undefined
    const message = [text, uploadedPaths(files)].filter(Boolean).join('\n\n')
    const user = userPresentation(this.context.info.project, message)
    if (!user.files.length) user.files = files.map(file => file.data
      ? { type: 'image', name: file.name, url: `data:${file.mime};base64,${file.data}` } : file.name)
    this.context.item(this.context.id(), user)
    const prompt = message ? [{ type: 'text', text: message }] : []
    for (const file of files) {
      if (file.range && file.path) continue
      if (file.data && file.kind === 'audio' && this.canAudio) {
        prompt.push({ type: 'audio', data: file.data, mimeType: file.mime })
      } else if (file.data && (file.kind === 'video' || file.mime === 'application/pdf') && this.embedded) {
        prompt.push({ type: 'resource', resource: {
          uri: 'urn:utaru:attachment:' + encodeURIComponent(file.name), blob: file.data, mimeType: file.mime,
        } })
      } else if (file.data && imageMimes.has(file.mime)) {
        prompt.push({ type: 'image', data: file.data, mimeType: file.mime })
      } else if (file.text === undefined) continue
      else if (this.embedded) prompt.push({ type: 'resource', resource: {
        uri: 'urn:utaru:attachment:' + encodeURIComponent(file.name), text: file.text, mimeType: 'text/plain',
      } })
      else prompt.push({ type: 'text', text: file.name + ':\n' + file.text })
    }
    let result
    try {
      result = await this.rpc.request('session/prompt', { sessionId: this.session, prompt }, null)
    } catch (error) {
      this.pendingUsageCommand = false
      if (seq !== this.promptSeq) return
      throw error
    }
    this.pendingUsageCommand = false
    if (seq !== this.promptSeq) return
    const turnUsage = result?.usage ?? (this.grok ? result?._meta?.usage : result?._meta?.antigravity?.turnUsage)
    const grokModel = this.grok ? this.models?.availableModels?.find(row => row.modelId === this.models.currentModelId) : null
    const ctxUsage = computeContextUsage(
      turnUsage?.contextUsed ?? turnUsage?.inputTokens ?? turnUsage?.promptTokens,
      turnUsage?.contextWindow ?? turnUsage?.contextLimit ?? grokModel?._meta?.totalContextTokens,
    )
    if (ctxUsage) this.context.options({ contextUsage: ctxUsage })
    this.context.finish(!['cancelled', 'canceled', 'interrupted', 'refusal'].includes(result?.stopReason))
  }

  async command(name, text) {
    if (!this.commands?.includes(name)) throw new Fault('UTR-242', 'This command needs the native CLI.')
    this.pendingUsageCommand = name === 'usage' || name === 'context'
    this.usageCommandBuffer = ''
    await this.prompt('/' + name + (text ? ' ' + text : ''), [])
  }

  cancel() { this.rpc.notify('session/cancel', { sessionId: this.session }) }

  async checkTurnHealth() {
    // A responsive session list alone cannot prove that a silent prompt is making progress.
    if (!this.canListSessions || !this.session || !this.context.activeOperation || this.context.info.status !== 'working') return
    const { rpc, session, promptSeq } = this
    const result = await rpc.request('session/list', { cwd: this.context.cwd }, 15_000)
    if (rpc !== this.rpc || session !== this.session || promptSeq !== this.promptSeq ||
        this.context.info.status !== 'working' || !this.context.activeOperation) return
    if (result?.sessions?.some(item => item.sessionId === session)) this.context.providerAlive?.()
  }

  async recoverAfterHang() {
    this.promptSeq++
    if (!this.session || !this.canLoadSession) {
      await this.rpc.close().catch(() => {})
      return false
    }
    const previous = {
      mode: this.turbo ? 'turbo' : this.options?.mode?.current,
      model: this.options?.model?.current,
      effort: this.options?.effort?.current,
    }
    this.restarting = true
    const oldRpc = this.rpc
    try {
      await oldRpc.close().catch(() => {})
      this.rpc = this.#spawnRpc()
      const base = await this.#initializeSession(this.session)
      this.suppressReplay = true
      this.replaying = true
      const opened = await this.rpc.request('session/load', { ...base, sessionId: this.session }, 45_000)
      this.replaying = false
      this.suppressReplay = false
      this.lastMessage = null
      this.planId = undefined
      this.configure(opened)
      await this.#applySavedSettings(previous, false)
      this.restarting = false
      this.context.watchRpc?.(this.rpc)
      return true
    } catch {
      this.replaying = false
      this.suppressReplay = false
      this.restarting = false
      await this.rpc?.close?.().catch(() => {})
      return false
    }
  }

  close() {
    this.promptSeq++
    return this.rpc.close()
  }
}

export class AntigravityChat extends AcpChat {}
export class GrokChat extends AcpChat {}
