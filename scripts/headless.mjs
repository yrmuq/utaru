import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { withPluginRules } from './plugins.mjs'
import { UUID } from './paths.mjs'

const script = '/opt/utaru/scripts'
const defaultAntigravityAllow = [
  'read_file(/skills)',
  'read_file(/opt/utaru/scripts/agent-skills)',
]

export function commandFor(provider, { message, conversation, mode, model, effort, webSearch, allowMcp, allowCommands }) {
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
  const { args, input } = commandFor(profile.provider, options)
  const command = ['/usr/bin/bash', script + '/session.sh', profile.provider, 'headless', '', '', ...args]
  const start = Date.now()
  const child = withPluginRules(sandbox, options, settings => {
    const launch = sandbox.terminalArguments(profile, settings, command)
    const child = spawn('/usr/bin/python3', [script + '/headless.py', '/usr/bin/setpriv', ...launch],
      { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: '/usr/bin:/bin' } })
    sandbox.shared?.builds?.care?.watch(launch, child)
    return child
  })
  let stderr = ''
  let error = null
  let response = null
  let finalAnswer = null
  let structuredOutput = null
  let durationSeconds = null
  let numTurns = null
  let usage = null
  const warnings = []
  const toolCalls = []
  const subagents = []
  let startedConversation = options.conversation

  const timeoutSignal = AbortSignal.timeout(timeout)
  const cancellation = AbortSignal.any([signal, timeoutSignal])
  function stop() { child.kill() }
  cancellation.addEventListener('abort', stop, { once: true })
  if (cancellation.aborted) stop()
  child.stdin.on('error', () => {})
  child.stdin.end((options.schema ?? '') + '\n' + input)
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-16_384) })

  const outcome = new Promise(resolve => {
    child.once('error', failure => { error = failure.message })
    child.once('close', resolve)
  })
  const stream = createInterface({ input: child.stdout, crlfDelay: Infinity })
  try {
    for await (const line of stream) {
      let event
      try { event = JSON.parse(line) } catch { continue }
      if (!event || typeof event !== 'object') continue

      const conversation = event.thread_id || event.conversation_id ||
        event.init?.conversation_id || event.result?.conversation_id
      if (typeof conversation === 'string' && UUID.test(conversation) && conversation !== startedConversation) {
        startedConversation = conversation
        onConversation(conversation)
      }
      if (profile.provider === 'antigravity') {
        if (event.event !== 'result' || !event.result) continue
        const result = event.result
        response = typeof result.response === 'string' ? result.response : null
        structuredOutput = result.structured_output ?? null
        durationSeconds = result.duration_seconds ?? null
        numTurns = result.num_turns ?? null
        usage = result.usage ?? null
        if (result.status && result.status !== 'SUCCESS') error = result.error || result.status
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
  cancellation.removeEventListener('abort', stop)
  if (timeoutSignal.aborted) error = 'CLI timed out after ' + timeout + 'ms.'
  else if (signal.aborted) error = 'Utaru stopped before the job completed.'
  else if (code !== 0) error = error || stderr.trim() || 'CLI exited with code ' + code + '.'
  if (profile.provider === 'codex') {
    if (finalAnswer !== null) response = finalAnswer
    durationSeconds = (Date.now() - start) / 1000
    if (options.schema && response !== null) {
      try { structuredOutput = JSON.parse(response) } catch {}
    }
  }
  return {
    response, structuredOutput, durationSeconds, numTurns, usage, error,
    ...(warnings.length ? { warnings } : {}),
    ...(toolCalls.length ? { toolCalls } : {}),
    ...(subagents.length ? { subagents } : {}),
  }
}
