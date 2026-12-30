import { JSONRPCMessageSchema, isJSONRPCRequest } from '@modelcontextprotocol/sdk/types.js'
import { Fault } from './fault.mjs'

const readOnly = new Set(['ping', 'server/discover', 'tools/list', 'prompts/list', 'resources/list', 'resources/templates/list'])
const beforeConnect = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'])
const unknownOutcome = new Fault('UTR-695', 'The MCP server may have completed this operation. It was not repeated. Check the result before retrying.', 502)
const unavailable = new Fault('UTR-696', 'The MCP server is reconnecting. This request is no longer queued.', 503)

function expiredSession(error) {
  if (![400, 404, -32000, -32001, -32600].includes(error?.code)) return false
  let text = String(error.message ?? '').replace(/^Streamable HTTP error: Error POSTing to endpoint: /, '').trim()
  if (text.startsWith('{')) {
    try {
      const body = JSON.parse(text)
      text = body.error?.message ?? body.error ?? body.message
    } catch { return false }
  }
  if (typeof text !== 'string') return false
  // Match only protocol errors. A tool might itself report a user's expired session.
  text = text.replace(/^(?:Bad Request|Not Found):\s*/i, '')
    .replace(/\b(?:MCP[- ])?session(?:[- ]?id)?(?: header)?\b/i, 'session')
  return /^server not initialized\.?$/i.test(text) ||
    /^session(?: is| has)? (?:expired|not found|unknown|invalid|missing|terminated|not initialized|not provided|required)\.?$/i.test(text) ||
    /^(?:expired|unknown|invalid|missing|invalid or missing|no valid) session(?: provided)?\.?$/i.test(text)
}

function neverConnected(error) {
  const cause = error?.cause ?? error
  if (cause?.errors?.length) return cause.errors.every(err => beforeConnect.has(err.code))
  return beforeConnect.has(cause?.code)
}

function transient(error) {
  if (error instanceof Fault || [401, 403].includes(error?.code)) return false
  if (error?.code === 404 && /Failed to open SSE stream/i.test(error.message)) return expiredSession(error)
  return neverConnected(error) || expiredSession(error) || [404, 408, 429, 500, 502, 503, 504].includes(error?.code) ||
    /sse stream disconnected|fetch failed|econnreset|socket|terminated|timed? out|transport closed/i.test(error?.message ?? '')
}

// Each chat keeps its local connection and approvals while the upstream session is replaced.
export function openRemoteSession(remote, socket, send, { authorize, allowed, detail }) {
  const pending = new Map()
  let current, initializing, retryTimer, initialize, notification
  let closed = false, inFlight = 0, attempt = 0, serial = 0

  function forget(request) {
    if (pending.get(request.message.id) !== request) return false
    clearTimeout(request.timer)
    pending.delete(request.message.id)
    return true
  }

  function fail(request, error) {
    if (!forget(request) || closed || socket.destroyed) return
    const text = error instanceof Fault ? error.code + ': ' + error.message
      : 'UTR-094: The shared MCP server could not complete the request. ' + detail(error)
    const code = error instanceof Fault && error.status === 403 ? -32001 : -32000
    send({ jsonrpc: '2.0', id: request.message.id, error: { code, message: text.trim() } })
  }

  function waitForConnection(request) {
    request.target = null
    // A long outage must not cause an old command to run after the agent has given up.
    request.timer ??= setTimeout(() => fail(request, unavailable), 15_000)
  }

  function discard(target) {
    target.onmessage = target.onclose = target.onerror = () => {}
    void target.close().catch(() => {})
  }

  function scheduleRecovery() {
    if (closed || socket.destroyed || current || initializing || retryTimer) return
    const delay = attempt === 0 ? 0 : Math.min(10_000, 250 * 2 ** Math.min(attempt - 1, 6))
    attempt++
    retryTimer = setTimeout(() => {
      retryTimer = null
      void recover()
    }, delay)
  }

  function disconnected(target, cause, failedRequest) {
    if (closed || current !== target) return
    current = null
    const refused = failedRequest && (neverConnected(cause) ||
      (target.sessionId && [400, 404].includes(cause?.code) && expiredSession(cause)))
    discard(target)
    if (!initialize) return socket.end()
    for (const request of pending.values()) {
      if (request.target !== target) continue
      // Only a rejection of this exact request proves that a tool did not run.
      if (!(refused && request === failedRequest) && !readOnly.has(request.message.method)) fail(request, unknownOutcome)
      else if (request.retried) fail(request, unavailable)
      else {
        request.retried = true
        waitForConnection(request)
      }
    }
    scheduleRecovery()
  }

  function bind(target) {
    target.onmessage = message => {
      if (closed || target !== current) return
      if (message.id !== undefined && !message.method) {
        const request = pending.get(message.id)
        if (!request || request.target !== target) return
        if (initialize && expiredSession(message.error)) {
          disconnected(target, message.error, request)
          return
        }
        forget(request)
        if (request.message.method === 'initialize' && !message.error) {
          initialize = request.message
          if (message.result?.protocolVersion) target.setProtocolVersion(message.result.protocolVersion)
        }
        attempt = 0
      }
      send(message)
    }
    target.onerror = error => {
      // The SDK also reports a failed POST here before rejecting its send promise.
      if (initialize && transient(error)) setImmediate(() => disconnected(target, error))
    }
    target.onclose = () => disconnected(target)
    current = target
  }

  function recoveryFailed(error) {
    if (transient(error) || error?.code === -32000) return scheduleRecovery()
    for (const request of pending.values()) {
      if (request.target === null) fail(request, error)
    }
  }

  async function recover() {
    if (closed || socket.destroyed) return
    let target
    try { target = remote.transport() } catch (error) { return recoveryFailed(error) }
    const id = '__utaru_reinit_' + ++serial
    const ready = Promise.withResolvers()
    const lost = Promise.withResolvers()
    initializing = { target, reject: lost.reject }
    const timer = setTimeout(() => lost.reject(new Error('MCP re-initialize timed out.')), 20_000)
    target.onclose = () => lost.reject(new Error('MCP transport closed.'))
    target.onerror = error => lost.reject(error)
    target.onmessage = message => {
      if (message.id !== id) return
      if (message.error) return ready.reject(Object.assign(new Error('MCP re-initialize failed.'), { code: message.error.code }))
      if (message.result?.protocolVersion) target.setProtocolVersion(message.result.protocolVersion)
      ready.resolve()
    }
    const connect = async () => {
      await target.start()
      if (initializing?.target !== target || closed) return
      await Promise.all([ready.promise, target.send({ ...initialize, id })])
      if (initializing?.target !== target || closed) return
      await target.send(notification ?? { jsonrpc: '2.0', method: 'notifications/initialized' })
    }
    try {
      await Promise.race([connect(), lost.promise])
      if (closed || socket.destroyed) return
      initializing = null
      bind(target)
      for (const request of pending.values()) {
        if (request.target === null) void dispatch(request).catch(error => fail(request, error))
      }
    } catch (error) {
      if (closed || socket.destroyed) return
      initializing = null
      discard(target)
      recoveryFailed(error)
    } finally {
      clearTimeout(timer)
    }
  }

  async function dispatch(request) {
    const { message } = request
    const isRequest = isJSONRPCRequest(message)
    if (closed || socket.destroyed || (isRequest && pending.get(message.id) !== request)) return
    if (!current) {
      if (isRequest) waitForConnection(request)
      scheduleRecovery()
      return
    }
    if (request.target === null && !allowed(message)) {
      fail(request, new Fault('UTR-647', 'Access denied by project or task policy.', 403))
      return
    }
    clearTimeout(request.timer)
    request.timer = null
    const target = request.target = current
    try {
      await target.send(message)
    } catch (error) {
      if (closed || target !== current) return
      if (initialize && transient(error)) disconnected(target, error, request)
      else if (isRequest) fail(request, error)
    }
  }

  function close() {
    if (closed) return
    closed = true
    remote.signal.removeEventListener('abort', removed)
    clearTimeout(retryTimer)
    for (const request of pending.values()) forget(request)
    if (initializing) {
      initializing.reject(new Error('Client closed.'))
      discard(initializing.target)
    }
    if (current) {
      const target = current
      current = null
      const finish = target.sessionId ? Promise.race([
        target.terminateSession().catch(() => {}),
        new Promise(resolve => setTimeout(resolve, 1000).unref()),
      ]) : Promise.resolve()
      void finish.then(() => discard(target))
    }
  }

  function removed() {
    close()
    socket.end()
  }

  remote.signal.addEventListener('abort', removed, { once: true })
  bind(remote.transport())
  void current.start().catch(removed)
  return {
    close,
    onLine(line) {
      if (closed || socket.destroyed) return
      let message
      try { message = JSONRPCMessageSchema.parse(JSON.parse(line)) } catch { socket.destroy(); return }
      if (message.method === 'notifications/initialized') notification = message
      if (message.method === 'notifications/cancelled') {
        const cancelled = pending.get(message.params?.requestId)
        if (!cancelled) return
        forget(cancelled)
        if (!cancelled.target) return
      }
      const request = { message }
      const isRequest = isJSONRPCRequest(message)
      if (isRequest) {
        if (pending.has(message.id) || pending.size >= 64) return socket.destroy()
        pending.set(message.id, request)
      }
      if (++inFlight > 64) return socket.destroy()
      void authorize(message).then(() => dispatch(request)).catch(error => {
        if (isRequest) fail(request, error)
      }).finally(() => { inFlight-- })
    },
  }
}
