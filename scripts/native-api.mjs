import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { WebSocketServer } from 'ws'
import { clientIp, isHttpsRequest, NATIVE_TTL_MS } from './auth.mjs'
import { Fault } from './fault.mjs'
import { UUID } from './paths.mjs'
import { serverTimezone } from './schedule-time.mjs'
import { chatControl, openApi, resolveOperation, validate } from './api-contract.mjs'

const version = readFileSync(new URL('../VERSION', import.meta.url), 'utf8').trim()
const contract = openApi()
const missing = () => new Fault('UTR-005', 'This page or asset could not be found.', 404)
const denied = () => new Fault('UTR-006', 'Sign in to Utaru.', 401)
const invalid = () => new Fault('UTR-676', 'The request does not match the Utaru API contract.')
function busy() {
  const error = new Fault('UTR-677', 'Too many requests or open connections. Try again shortly.', 429)
  error.retryAfter = 1
  return error
}

function transport(request) {
  if (!isHttpsRequest(request)) throw new Fault('UTR-675', 'Connect to the native API over HTTPS or WSS.', 403)
  const { headers, headersDistinct } = request
  if (headers.cookie !== undefined || headers.origin !== undefined || headers['x-webhook-token'] !== undefined ||
      headersDistinct?.authorization?.length > 1 || headersDistinct?.host?.length > 1) {
    throw new Fault('UTR-007', 'This request came from another website.', 403)
  }
  if (headers.authorization !== undefined && !/^Bearer utn_[\w-]{43}$/.test(headers.authorization)) throw denied()
}

// Invalidation messages never contain data, authorization codes or credentials.
export class Changes {
  #epoch = randomUUID()
  #sequence = 0
  #modified = new Map()
  #listeners = new Set()

  get cursor() { return this.#epoch + '.' + this.#sequence }

  read(since) {
    const [epoch, serial, ...extra] = (since ?? '').split('.')
    const reset = epoch !== this.#epoch || extra.length > 0 || !/^\d+$/.test(serial) || Number(serial) > this.#sequence
    const domains = reset ? [] : [...this.#modified].filter(([,n]) => n > Number(serial)).map(([key]) => key)
    return { cursor: this.cursor, reset, domains }
  }

  attach(client) {
    this.#listeners.add(client)
    client.once('close', () => this.#listeners.delete(client))
    client.send(JSON.stringify({ type: 'ready', cursor: this.cursor }))
  }

  change(domain) {
    this.#modified.set(domain, ++this.#sequence)
    const packet = JSON.stringify({ type: 'changed', cursor: this.cursor, domains: [domain] })
    for (const client of this.#listeners) {
      if (client.readyState !== 1) continue
      if (client.bufferedAmount > 1024 * 1024) client.close(1013)
      else client.send(packet)
    }
  }
}

const readActions = {
  plugins: ['list','preview'], packages: ['list','open','export','github','unpack','trash'],
  bots: ['models','settings','jobs','log','read'], proxy: ['status','inspect'],
  'profiles/orchestrator': ['read'], 'profiles/conversations': ['list','clean-preview'],
}
const readPosts = new Set(['projects/diff','chat/history','github/projects',
  'notifications/test','voice/transcribe','chat/btw','integrations/ssh/test','integrations/mcp/test'])
export function mutation(path, payload) {
  if (!path.startsWith('/api/')) return null
  const key = path.slice(5)
  if (readPosts.has(key) || (Object.hasOwn(readActions, key) && readActions[key].includes(payload?.action))) return null
  if (key === 'security/log' && !['read','clear'].includes(payload?.action)) return null
  return key.split('/')[0]
}

export class NativeApi {
  changes = new Changes()
  sockets = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false })
  #rates = new Map()
  #activeAuth = 0
  #activeAnon = 0
  static #maxRates = 4096
  static #maxKeysPerDevice = 10_000

  constructor(auth) {
    this.auth = auth
    auth.db.exec(`CREATE TABLE IF NOT EXISTS native_requests (
      device TEXT NOT NULL, key TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(device,key)
    );
    CREATE INDEX IF NOT EXISTS native_requests_age ON native_requests(at)`)
    this.prune()
  }

  prune() {
    try {
      this.auth.db.prepare('DELETE FROM native_requests WHERE at <= ?').run(Date.now() - 86400000)
      this.auth.db.prepare("DELETE FROM auth_devices WHERE id GLOB 'v1_*' AND last_seen_at <= ?").run(Date.now() - NATIVE_TTL_MS)
    } catch (error) {
      if (error.code !== 'ERR_SQLITE_ERROR') throw error
      console.warn('UTR-692: Could not remove expired device and request records. Retrying later.')
    }
    for (const [id, rate] of this.#rates) if (!rate.active && rate.until <= Date.now()) this.#rates.delete(id)
  }

  #limit(context, response, request) {
    const anonymous = !context
    const id = anonymous ? 'ip:' + clientIp(request) : context.device.id
    const now = Date.now()
    if (!this.#rates.has(id) && this.#rates.size >= NativeApi.#maxRates) {
      for (const [key, entry] of this.#rates) {
        if (!entry.active && entry.until <= now) this.#rates.delete(key)
        if (this.#rates.size < NativeApi.#maxRates) break
      }
      if (!this.#rates.has(id) && this.#rates.size >= NativeApi.#maxRates) throw busy()
    }
    const rate = this.#rates.get(id) ?? { active: 0, count: 0, until: 0 }
    if (now >= rate.until) Object.assign(rate, { count: 0, until: now + 1000 })
    const maxCount = anonymous ? 20 : 60
    const maxActive = anonymous ? 8 : 16
    const maxGlobal = anonymous ? 32 : 64
    const activeGlobal = anonymous ? this.#activeAnon : this.#activeAuth
    if (++rate.count > maxCount || rate.active >= maxActive || activeGlobal >= maxGlobal) throw busy()
    this.#rates.set(id, rate)
    if (!response) return
    rate.active++
    if (anonymous) this.#activeAnon++
    else this.#activeAuth++
    response.once('close', () => {
      rate.active--
      if (anonymous) this.#activeAnon--
      else this.#activeAuth--
    })
  }

  enter(request, response, url) {
    response.setHeader('X-Utaru-API', '1')
    response.setHeader('X-Request-Id', randomUUID())
    transport(request)
    const rawPathname = request.url.split('?')[0]
    if (!request.url.startsWith('/api/v1/') || /%2f|%5c|\\|[\x00-\x1f]/i.test(rawPathname) ||
        /%2f|%5c|\\|[\x00-\x1f]/i.test(url.pathname)) throw missing()
    let decodedRaw
    try { decodedRaw = decodeURIComponent(rawPathname) } catch { throw missing() }
    const { method, headers } = request
    if (method === 'POST' && !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(headers['content-type'] ?? '')) {
      throw new Fault('UTR-002', 'This operation requires a JSON request.', 415)
    }
    const path = decodeURIComponent(url.pathname.slice(8))
    if (decodedRaw.slice(8) !== path) throw missing()
    if (path.split('/').some(s => !s || s === '.' || s === '..' || /[\x00-\x1f\\]/.test(s))) throw missing()
    const route = resolveOperation(method, path, url.searchParams)
    const context = this.auth.authenticate(request, true)
    if (!context && (!route.op.public || headers.authorization)) throw denied()
    this.#limit(context, response, request)
    if (context) response.setHeader('X-Utaru-Cursor', this.changes.cursor)
    return { ...route, context }
  }

  parse(request, payload) {
    const { op, context } = request.native
    if (context && !this.auth.authenticate(request, true)) throw denied()
    const data = validate(op.input, payload)
    if (op.path === 'sessions/start' || op.path === 'profiles/login') {
      data.view = 'utaru'
      if (data.mode === 'resume') data.preview ??= true
    }
    const key = request.headers['idempotency-key']
    if (key !== undefined) {
      if (!context || !UUID.test(key)) throw invalid()
      const device = context.device.id
      const normalized = key.toLowerCase()
      const now = Date.now()
      // Reserve before side effects. An ambiguous timeout must never resend an agent prompt.
      const result = this.auth.db.prepare('INSERT OR IGNORE INTO native_requests(device,key,at) VALUES (?,?,?)')
        .run(device, normalized, now)
      if (!result.changes) throw new Fault('UTR-678', 'Request ID already used. Refresh the affected state before retrying.', 409)
      const count = this.auth.db.prepare('SELECT count(*) AS count FROM native_requests WHERE device = ?').get(device).count
      if (count > NativeApi.#maxKeysPerDevice) {
        this.auth.db.prepare(`DELETE FROM native_requests WHERE device = ? AND key IN (
          SELECT key FROM native_requests WHERE device = ? ORDER BY at ASC LIMIT ?
        )`).run(device, device, count - NativeApi.#maxKeysPerDevice)
      }
    }
    return data
  }

  read({ op, query }, webChats) {
    switch (op.path) {
      case 'info': return { apiVersion: 1, version, timezone: serverTimezone(), serverTime: Date.now(),
        events: '/ws/v1/events', chat: '/ws/v1/chat/{id}', contract: '/api/v1/openapi.json' }
      case 'openapi.json': return contract
      case 'changes': return this.changes.read(query.since)
      case 'chat/snapshot': {
        const chat = webChats.get(query.id)
        if (!chat) throw new Fault('UTR-034', 'The terminal has already closed.', 404)
        return chat.snapshot()
      }
    }
  }

  upgrade(request, socket, head, { webChats, notifications, track, heartbeat }) {
    const requestId = randomUUID()
    try {
      transport(request)
      const context = this.auth.authenticate(request, true)
      if (!context) throw denied()
      this.#limit(context, null, request)
      if (request.headers['sec-websocket-protocol']) throw invalid()
      const events = request.url === '/ws/v1/events'
      const id = /^\/ws\/v1\/chat\/([a-f0-9-]+)$/i.exec(request.url)?.[1]
      const chat = id && UUID.test(id) && webChats.get(id)
      if (!events && !chat) throw missing()
      const clients = this.sockets.clients
      if (clients.size >= 128 || [...clients].filter(c => c.deviceId === context.device.id).length >= 16) throw busy()
      this.sockets.handleUpgrade(request, socket, head, client => {
        heartbeat(client)
        client.deviceId = context.device.id
        client.platform = context.device.platform
        const detach = track(context, () => client.close(4001, 'Session revoked'))
        let expiry
        const expire = () => {
          let row
          try { row = this.auth.db.prepare('SELECT last_seen_at FROM auth_devices WHERE id = ?').get(context.device.id) }
          catch { return client.close(1011, 'Session check unavailable') }
          if (!row) return client.close(4001, 'Session revoked')
          const left = row.last_seen_at + NATIVE_TTL_MS - Date.now()
          if (left <= 0) client.close(4001, 'Session expired')
          else expiry = setTimeout(expire, Math.min(left, 0x7fffffff)).unref()
        }
        client.once('close', () => { clearTimeout(expiry); detach() })
        client.on('error', () => client.terminate())
        expire()
        if (client.readyState !== 1) return
        let since = 0, count = 0
        client.on('message', (message, binary) => {
          if (Date.now() - since >= 1000) { count = 0; since = Date.now() }
          if (events || binary || ++count > 10) return client.close(1008)
          try {
            if (!chatControl.safeParse(JSON.parse(message)).success) client.close(1008)
          } catch { client.close(1008) }
        })
        if (events) {
          this.changes.attach(client)
          notifications.attachWs(client, { native: true })
        } else chat.attach(client)
      })
    } catch (error) {
      const status = error instanceof Fault ? error.status : error.code === 'ERR_SQLITE_ERROR' ? 503 : 400
      const extra = [
        `X-Utaru-API: 1`,
        `X-Request-Id: ${requestId}`,
        ...(status === 401 ? ['WWW-Authenticate: Bearer'] : []),
        ...(error?.retryAfter ? [`Retry-After: ${error.retryAfter}`] : []),
      ].join('\r\n')
      socket.end(`HTTP/1.1 ${status} Request rejected\r\n${extra}\r\nConnection: close\r\n\r\n`)
    }
  }
}
