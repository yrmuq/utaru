import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { withPluginRules } from './plugins.mjs'
import { UUID } from './paths.mjs'

const script = '/opt/utaru/scripts'
const supervisor = fileURLToPath(new URL('./headless.py', import.meta.url))
export const botCancelled = Symbol('bot cancelled')
const defaultAntigravityAllow = [
  'read_file(/skills)',
  'read_file(/opt/utaru/scripts/agent-skills)',
]

export function commandFor(provider, { message, conversation, mode, model, effort, webSearch, allowMcp, allowCommands, sideQuestion }) {
  if (provider === 'grok') {
    // -p without an argument reads stdin. Keep prompts out of the process list.
    const args = ['--output-format', 'json']
    if (conversation) args.push('--resume', conversation)
    if (model) args.push('--model', model)
    if (effort) args.push('--effort', effort)
    if (webSearch === false) args.push('--disable-web-search')
    if (mode === 'turbo') args.push('--always-approve')
    else {
      if (mode) args.push('--permission-mode', mode === 'accept-edits' ? 'acceptEdits' : mode === 'read-only' ? 'plan' : mode)
      // Translate only validated per-request rules. Utaru still enforces the project and Vault grants.
      for (const rule of allowMcp ?? []) {
        const match = /^mcp\(([\w.-]+)\/([\w.*-]+)\)$/.exec(rule)
        if (match) args.push('--allow', 'MCPTool(' + match[1] + '__' + match[2] + ')')
        else if (rule === 'mcp(*)') args.push('--allow', 'MCPTool(*)')
      }
      for (const rule of allowCommands ?? []) {
        const match = /^command\(([\w./@+ :=-]+)\)$/.exec(rule)
        if (match) args.push('--allow', 'Bash(' + match[1] + ':*)')
      }
    }
    args.push('-p')
    return { args, input: message }
  }
  if (provider === 'antigravity') {
    const args = ['--output-format', 'stream-json']
    const slash = message.trimStart().startsWith('/')
    if (slash) args.push('--prompt=' + message)
    else args.push('--input-format', 'stream-json')
    if (conversation) args.push('--conversation', conversation)
    const deny = webSearch === false ? ['search_web', 'read_url_content'] : []
    if (mode === 'turbo') {
      args.push('--dangerously-skip-permissions')
      if (deny.length) {
        args.push('--settings', JSON.stringify({ permissions: { deny } }))
      }
    } else {
      if (mode) args.push('--mode', mode)
      const allow = [
        ...defaultAntigravityAllow,
        ...(Array.isArray(allowMcp) ? allowMcp : []),
        ...(Array.isArray(allowCommands) ? allowCommands : []),
      ]
      args.push('--settings', JSON.stringify({
        enableTerminalSandbox: false,
        permissions: { allow, ...(deny.length ? { deny } : {}) },
      }))
    }
    if (model) args.push('--model', model)
    if (effort) args.push('--effort', effort)
    // Plain prompts go through stdin. Antigravity's print mode also supports slash commands.
    const input = slash ? '' : JSON.stringify({ event: 'user', message: { content: message } }) + '\n'
    return { args, input }
  }

  const args = conversation ? ['exec', 'resume'] : ['exec']
  if (sideQuestion && !conversation) args.push('--ephemeral')
  // Utaru applies the requested filesystem policy before launching the CLI.
  args.push('--json', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox')
  if (model) args.push('--model', model)
  if (effort) args.push('--effort', effort)
  if (webSearch === false) args.push('--web-search', 'disabled')
  if (conversation) args.push(conversation)
  return { args, input: message }
}

export function readOnlyMode(mode) {
  return ['plan', 'read-only'].includes(mode)
}

export function parseCodexExecEvent(event) {
  if (!event || typeof event !== 'object') return null
  if (event.type === 'message_phase' && typeof event.phase === 'string') {
    return { kind: 'phase', phase: event.phase }
  }
  if (event.type === 'warning') {
    const message = event.message || event.warning?.message || ''
    return message ? { kind: 'warning', message } : null
  }
  if (event.type === 'item.started' || event.type === 'item.updated' || event.type === 'item.completed') {
    const item = event.item
    if (!item || typeof item !== 'object') return null
    if (item.type === 'agent_message' && typeof item.text === 'string') {
      return { kind: 'message', completed: event.type === 'item.completed', phase: item.phase || null, text: item.text }
    }
    if (['command_execution', 'mcp_tool_call', 'file_change', 'web_search'].includes(item.type)) {
      const progress = typeof item.progress === 'string' && item.progress.trim() ? item.progress.trim() : null
      return {
        kind: 'tool',
        completed: event.type === 'item.completed',
        tool: item.type,
        title: item.command || item.tool || item.query || '',
        status: item.status || null,
        ...(progress ? { progress } : {}),
      }
    }
    if (item.type === 'collab_agent_tool_call' || item.type === 'subagent') {
      return { kind: 'subagent', completed: event.type === 'item.completed', title: item.tool || item.name || item.role || 'subagent', status: item.status || null }
    }
    if (item.type === 'hook') {
      return { kind: 'hook', completed: event.type === 'item.completed', name: item.name || item.event || 'hook', status: item.status || null }
    }
  }
  return null
}

export async function runHeadless(sandbox, profile, options, { onConversation, onEvent, signal, timeout }) {
  signal.throwIfAborted()
  const { args, input } = commandFor(profile.provider, options)
  const command = ['/usr/bin/bash', script + '/session.sh', profile.provider, 'headless', '', '', ...args]
  const start = Date.now()
  const timeoutSignal = AbortSignal.timeout(timeout)
  const cancellation = AbortSignal.any([signal, timeoutSignal])
  const child = withPluginRules(sandbox, options, settings => {
    const launch = sandbox.terminalArguments(profile, settings, command)
    const child = spawn('/usr/bin/python3', ['-B', supervisor, '/usr/bin/setpriv', ...launch],
      { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: '/usr/bin:/bin' } })
    sandbox.shared?.builds?.care?.watch(launch, child)
    return child
  }, profile)
  let stderr = ''
  let error = null
  let response = null
  let finalAnswer = null
  let structuredOutput = null
  let durationSeconds = null
  let numTurns = null
  let usage = null
  let agyStatus = null
  const warnings = []
  const toolCalls = []
  const subagents = []
  let startedConversation = options.conversation

  let forceStop
  function stop() {
    if (profile.provider === 'antigravity' && cancellation.reason === botCancelled && !forceStop) {
      child.kill('SIGINT')
      forceStop = setTimeout(() => child.kill(), 1000)
    } else child.kill()
  }
  cancellation.addEventListener('abort', stop, { once: true })
  if (cancellation.aborted) stop()
  child.stdin.on('error', () => {})
  child.stdin.end(cancellation.aborted ? '' : (options.schema ?? '') + '\n' + input)
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-16_384) })

  const outcome = new Promise(resolve => {
    child.once('error', failure => { error = failure.message })
    child.once('close', resolve)
  })
  let grokOutput = ''
  const stream = createInterface({ input: child.stdout, crlfDelay: Infinity })
  try {
    for await (const line of stream) {
      if (profile.provider === 'grok') {
        grokOutput += line + '\n'
        if (grokOutput.length > 16 * 1024 * 1024) throw new Error('UTR-701: Grok output too large.')
        continue
      }
      let event
      try { event = JSON.parse(line) } catch { continue }
      if (!event || typeof event !== 'object') continue

      const conversation = event.thread_id || event.conversation_id ||
        event.init?.conversation_id || event.result?.conversation_id
      if (!cancellation.aborted && typeof conversation === 'string' && UUID.test(conversation) && conversation !== startedConversation) {
        startedConversation = conversation
        onConversation(conversation)
      }
      if (profile.provider === 'antigravity') {
        if (event.event !== 'result' || typeof event.result?.status !== 'string') continue
        const result = event.result
        agyStatus = result.status.trim().toUpperCase()
        response = agyStatus === 'SUCCESS' && typeof result.response === 'string' ? result.response : null
        structuredOutput = agyStatus === 'SUCCESS' ? result.structured_output ?? null : null
        durationSeconds = result.duration_seconds ?? null
        numTurns = result.num_turns ?? null
        usage = result.usage ?? null
        if (agyStatus !== 'SUCCESS' || result.error) {
          const message = typeof result.error === 'string' ? result.error : result.error?.message
          if (agyStatus) error = typeof message === 'string' && message ? message : agyStatus
        }
      } else {
        const parsed = parseCodexExecEvent(event)
        if (parsed) {
          onEvent?.(parsed)
          if (parsed.kind === 'message' && parsed.completed) {
            response = parsed.text
            if (parsed.phase === 'final_answer') finalAnswer = parsed.text
          } else if (parsed.kind === 'warning') {
            warnings.push(parsed.message)
          } else if (parsed.kind === 'tool' && parsed.completed) {
            toolCalls.push({ tool: parsed.tool, title: parsed.title, status: parsed.status })
          } else if (parsed.kind === 'subagent' && parsed.completed) {
            subagents.push({ title: parsed.title, status: parsed.status })
          }
        }
        if (event.type === 'turn.completed') {
          numTurns = (numTurns ?? 0) + 1
          usage = event.usage ?? usage
        } else if (event.type === 'turn.failed' || event.type === 'error') {
          error = event.error?.message || event.message || 'Codex reported a turn error.'
        }
      }
    }
  } catch (failure) {
    error = failure.message
    stop()
  }

  const code = await outcome
  clearTimeout(forceStop)
  cancellation.removeEventListener('abort', stop)
  if (timeoutSignal.aborted && cancellation.reason === timeoutSignal.reason) error = 'CLI timed out after ' + timeout + 'ms.'
  else if (signal.aborted) error = 'Utaru stopped before the job completed.'
  else if (code !== 0) error = error || stderr.trim() || 'CLI exited with code ' + code + '.'
  if (profile.provider === 'antigravity') {
    if (!agyStatus && !error) error = 'UTR-700: Antigravity exited without a final result.'
    if (error) {
      response = null
      structuredOutput = null
      if (!(durationSeconds > 0)) durationSeconds = (Date.now() - start) / 1000
    }
  }
  if (profile.provider === 'grok') {
    durationSeconds = (Date.now() - start) / 1000
    let result
    try { result = JSON.parse(grokOutput) } catch { /* Treat missing or truncated output as failure. */ }
    if (!cancellation.aborted && (result?.is_error || result?.type === 'error')) {
      error = result.message || result.errors?.[0] || 'UTR-701: Grok failed to complete the turn.'
    }
    const sessionId = typeof result?.sessionId === 'string' && UUID.test(result.sessionId) ? result.sessionId : null
    const needsSession = options.chat && options.chat !== 'new'
    const answered = options.schema ? result?.structuredOutput != null : typeof result?.text === 'string' && result.text.trim()
    if (!error && (result?.stopReason !== 'end_turn' || !answered ||
        (needsSession && !sessionId) || (sessionId && startedConversation && sessionId !== startedConversation))) {
      error = 'UTR-701: Grok exited without a complete result.'
    }
    if (!error) {
      if (sessionId && startedConversation !== sessionId) onConversation(sessionId)
      response = typeof result.text === 'string' ? result.text : null
      structuredOutput = result.structuredOutput ?? null
      usage = result.usage ?? null
      numTurns = result.num_turns ?? 1
    }
  }
  if (profile.provider === 'codex') {
    if (finalAnswer !== null) response = finalAnswer
    durationSeconds = (Date.now() - start) / 1000
    if (options.schema && response !== null) {
      try { structuredOutput = JSON.parse(response) } catch {}
    }
  }
  return {
    response, structuredOutput, durationSeconds, numTurns, usage, error,
    ...(['CANCELED', 'CANCELLED', 'INTERRUPTED'].includes(agyStatus) ? { cancelled: true } : {}),
    ...(warnings.length ? { warnings } : {}),
    ...(toolCalls.length ? { toolCalls } : {}),
    ...(subagents.length ? { subagents } : {}),
  }
}
