import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import WebSocket from 'ws'
import { z } from 'zod'
import { Fault } from './fault.mjs'

const permissions = {
  states: 'View entity states',
  dashboards: 'View dashboards',
  edit: 'View, edit and restore dashboards',
  automations: 'Run and control automations, scripts and scenes',
  devices: 'Control devices',
  restart: 'Restart Home Assistant',
}
export const hassTools = Object.entries(permissions).map(([id, name]) => ({ key: 'hass:' + id, name }))
const invalid = () => new Fault('UTR-702', 'Check the Home Assistant address, token or command.')
const failed = () => new Fault('UTR-703', 'Could not reach Home Assistant. Check the server address and connection.', 502)
const rejected = () => new Fault('UTR-704', 'Home Assistant rejected the connection or command. Check permissions.', 403)
const conflict = () => new Fault('UTR-705', 'The dashboard or connection changed. Read it again before retrying.', 409)
const storage = () => new Fault('UTR-706', 'Could not save or read private Home Assistant data.', 500)
const denied = () => new Fault('UTR-647', 'Access denied by project or task policy.', 403)
const uncertain = () => new Fault('UTR-707', 'Home Assistant did not confirm the action. Check its result before retrying.', 502)
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const maxConfig = 1024 * 1024
const entity = z.string().regex(/^[a-z][a-z0-9_]*\.[a-z0-9_]+$/).max(255)
const path = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,127}$/)
const revision = z.string().regex(/^[a-f0-9]{64}$/)
const dashboard = z.looseObject({
  views: z.array(z.looseObject({})).optional(),
  strategy: z.looseObject({ type: z.string() }).optional(),
}).refine(value => Array.isArray(value.views) || Boolean(value.strategy))
const operations = {
  states: ['states', { entity: entity.optional() }],
  dashboards: ['dashboards', {}],
  dashboard: ['dashboards', { path }],
  backups: ['edit', { path }],
  save: ['edit', { path, revision, config: dashboard }],
  restore: ['edit', { path, revision, backup: z.uuid() }],
  automations: ['automations', {}],
  automation: ['automations', { entity, service: z.string() }],
  device: ['devices', { entity, service: z.string(), data: z.record(z.string(), z.unknown()).optional() }],
  restart: ['restart', {}],
}
const automationServices = {
  automation: ['turn_on','turn_off','toggle','trigger'],
  script: ['turn_on','turn_off','toggle'],
  scene: ['turn_on'],
}
const power = ['turn_on','turn_off','toggle']
const deviceServices = {
  light: power, switch: power, fan: [...power,'set_percentage'], humidifier: power, input_boolean: power,
  cover: ['open_cover','close_cover','stop_cover','set_cover_position'],
  climate: ['turn_on','turn_off','set_temperature','set_hvac_mode'],
  media_player: [...power,'media_play','media_pause','media_stop','media_next_track','media_previous_track','volume_set','volume_mute'],
  vacuum: ['start','pause','stop','return_to_base'], lock: ['lock','unlock'],
  valve: ['open_valve','close_valve','stop_valve'], button: ['press'], input_button: ['press'],
  number: ['set_value'], input_number: ['set_value'], select: ['select_option'], input_select: ['select_option'],
}
const percent = z.int().min(0).max(100)
const byte = z.int().min(0).max(255)
const dataFields = {
  'light.turn_on': { brightness: byte.optional(), brightness_pct: percent.optional(), rgb_color: z.tuple([byte,byte,byte]).optional(),
    color_temp_kelvin: z.int().positive().optional(), transition: z.number().min(0).max(3600).optional() },
  'fan.set_percentage': { percentage: percent },
  'cover.set_cover_position': { position: percent },
  'climate.set_temperature': { temperature: z.number().min(-100).max(300) },
  'climate.set_hvac_mode': { hvac_mode: z.enum(['off','heat','cool','heat_cool','auto','dry','fan_only']) },
  'media_player.volume_set': { volume_level: z.number().min(0).max(1) },
  'media_player.volume_mute': { is_volume_muted: z.boolean() },
  'number.set_value': { value: z.number() }, 'input_number.set_value': { value: z.number() },
  'select.select_option': { option: z.string().max(255) }, 'input_select.select_option': { option: z.string().max(255) },
}

function command(input, permitted) {
  const { action } = input ?? {}
  if (typeof action !== 'string' || !Object.hasOwn(operations, action)) throw invalid()
  const [category, fields] = operations[action]
  const scope = category === 'dashboards' && !permitted('hass:dashboards') && permitted('hass:edit') ? 'edit' : category
  const parsed = z.strictObject({ action: z.literal(action), ...fields }).safeParse(input)
  if (!parsed.success) throw invalid()
  const args = parsed.data
  const domain = args.entity?.split('.')[0]
  let service
  if (action === 'device' || action === 'automation') {
    const allowed = action === 'device' ? deviceServices : automationServices
    if (!Object.hasOwn(allowed, domain) || !allowed[domain].includes(args.service) || args.entity.endsWith('.all')) throw invalid()
    const schema = dataFields[domain + '.' + args.service] ?? {}
    const data = z.strictObject(schema).safeParse(args.data ?? {})
    if (!data.success) throw invalid()
    if (domain === 'automation' && args.service === 'trigger') data.data.skip_condition = false
    service = { domain, service: args.service, target: { entity_id: args.entity }, service_data: data.data }
  } else if (action === 'restart') {
    service = { domain: 'homeassistant', service: 'restart' }
  }
  const details = [action, args.path, args.entity, args.service, args.backup, args.data && JSON.stringify(args.data)].filter(Boolean)
  const request = { kind: 'vault:hass', title: 'Home Assistant · ' + scope, text: details.join(' '),
    signature: scope + ':' + details.slice(0, 4).join(' ') }
  return { args, service, request, key: 'hass:' + scope }
}

function settings(input) {
  const result = z.strictObject({ url: z.string().trim().max(2048), token: z.string().trim().min(8).max(8192).regex(/^[\x21-\x7e]+$/) }).safeParse(input)
  if (!result.success) throw invalid()
  const { url, token } = result.data
  let address
  try { address = new URL(url) } catch { throw invalid() }
  if (!['http:', 'https:'].includes(address.protocol) || address.username || address.password ||
      /[?#\\\s]/.test(url) || !/^https?:\/\//i.test(url) || address.href.includes(token)) throw invalid()
  return { url: address.href.replace(/\/+$/, ''), token }
}

// One authenticated connection per operation. A dropped mutation is never automatically replayed.
function exchange(connection, active, work, sockets) {
  return new Promise((resolve, reject) => {
    const url = connection.url.replace(/^http/, 'ws') + '/api/websocket'
    const ws = new WebSocket(url, { followRedirects: false, perMessageDeflate: false, maxPayload: 16 * 1024 * 1024, handshakeTimeout: 8000 })
    sockets.add(ws)
    let state = 'hello', pending, sequence = 0, writing = false
    const timer = setTimeout(lost, 18000)
    function finish(error, value) {
      if (!sockets.delete(ws)) return
      clearTimeout(timer)
      if (pending) pending.reject(error || failed())
      if (ws.readyState !== WebSocket.CLOSED) ws.terminate()
      if (error) reject(error instanceof Fault ? error : failed())
      else resolve(value)
    }
    function lost() { finish(writing ? uncertain() : failed()) }
    function send(type, fields = {}, write = false) {
      if (!active()) throw denied()
      if (ws.readyState !== WebSocket.OPEN || pending) throw failed()
      const id = ++sequence
      return new Promise((resolve, reject) => {
        pending = { id, resolve, reject }
        writing = write
        ws.send(JSON.stringify({ id, type, ...fields }))
      })
    }
    ws.on('error', lost)
    ws.on('close', lost)
    ws.on('message', (raw, binary) => {
      if (!sockets.has(ws)) return
      try {
        if (binary) throw failed()
        const msg = JSON.parse(raw.toString())
        if (!active()) throw denied()
        if (state === 'hello' && msg.type === 'auth_required') {
          state = 'auth'
          ws.send(JSON.stringify({ type: 'auth', access_token: connection.token }))
        } else if (state === 'auth' && msg.type === 'auth_ok') {
          state = 'ready'
          void Promise.resolve(work(send)).then(value => finish(null, value), finish)
        } else if (state === 'ready' && pending && msg.type === 'result' && msg.id === pending.id) {
          const waiter = pending
          pending = null
          writing = false
          if (msg.success === true) waiter.resolve(msg.result)
          else waiter.reject(rejected())
        } else if (msg.type === 'auth_invalid') throw rejected()
        else lost()
      } catch (error) { finish(error) }
    })
  })
}

function readPrivate(file, fallback) {
  try {
    const st = lstatSync(file)
    if (!st.isFile() || st.nlink !== 1 || st.size > 12 * maxConfig) throw storage()
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return fallback
    throw storage()
  }
}

function persist(file, value) {
  const temp = file + '.' + randomUUID()
  try {
    writeFileSync(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600, flush: true })
    renameSync(temp, file)
  } catch {
    try { unlinkSync(temp) } catch {}
    throw storage()
  }
}

function redact(value, token) {
  const secrets = [token, encodeURIComponent(token), Buffer.from(token).toString('base64')]
  const clean = JSON.stringify(value, (key, v) => {
    if (/^(?:access_token|refresh_token|token|password|api_key|authorization|client_secret)$/i.test(key)) return '[redacted]'
    if (typeof v === 'string') return v.replace(/([?&](?:token|authSig|access_token)=)[^&\s]+/gi, '$1[redacted]')
    return v
  })
  if (!clean || Buffer.byteLength(clean) > 1600 * 1024) throw new Fault('UTR-708', 'Response too large. Request one entity or a smaller dashboard.')
  let output = clean
  for (const secret of secrets) output = output.replaceAll(JSON.stringify(secret).slice(1,-1), '[redacted]')
  return JSON.parse(output)
}

export class SharedHass {
  #connection
  #busy = false
  #sockets = new Set()
  #writes = new Set()
  #closed = false

  constructor(data) {
    this.dir = join(data, 'hass')
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    if (!lstatSync(this.dir).isDirectory()) throw storage()
    chmodSync(this.dir, 0o700)
    this.file = join(this.dir, 'connection.json')
    try {
      const current = readPrivate(this.file, null)
      this.#connection = current && settings(current)
    } catch { this.#connection = null }
  }

  status() {
    return this.#connection ? { connected: true, url: this.#connection.url, tools: hassTools } : { connected: false }
  }

  async connect(input, revoke) {
    if (this.#busy || this.#closed) throw conflict()
    this.#busy = true
    try {
      const next = settings(input)
      await exchange(next, () => !this.#closed, send => send('get_config'), this.#sockets)
      if (this.#closed) throw conflict()
      if (next.url !== this.#connection?.url || next.token !== this.#connection?.token) {
        revoke()
        persist(this.file, next)
        this.#connection = next
      }
    } finally { this.#busy = false }
  }

  async test() {
    const current = this.#connection
    if (!current) throw invalid()
    await exchange(current, () => !this.#closed && current === this.#connection, send => send('get_config'), this.#sockets)
    return { ok: true }
  }

  disconnect(revoke) {
    if (this.#busy) throw conflict()
    try { unlinkSync(this.file) } catch (error) { if (error.code !== 'ENOENT') throw storage() }
    this.#connection = null
    for (const ws of this.#sockets) ws.terminate()
    revoke()
  }

  async run(input, authorize, permitted) {
    const { args, service, request, key } = command(input, permitted)
    const current = this.#connection
    if (!current || this.#closed) throw denied()
    const active = () => !this.#closed && current === this.#connection && permitted(key)
    if (!await authorize(request) || !active()) throw denied()
    const work = async send => {
      if (service) {
        await send('call_service', service, true)
        return { ok: true }
      }
      if (args.action === 'states' || args.action === 'automations') {
        const all = await send('get_states')
        if (!Array.isArray(all)) throw failed()
        return all.filter(row => typeof row?.entity_id === 'string' &&
          (args.action === 'automations' ? Object.hasOwn(automationServices, row.entity_id.split('.')[0]) :
            !args.entity || row.entity_id === args.entity))
          .map(({ entity_id, state, attributes, last_changed, last_updated }) => args.entity
            ? { entity_id, state, attributes, last_changed, last_updated }
            : { entity_id, state, name: attributes?.friendly_name, last_changed })
      }
      if (args.action === 'dashboards') {
        const rows = await send('lovelace/dashboards/list')
        if (!Array.isArray(rows)) throw failed()
        return rows.map(({ url_path, title, mode }) => ({ path: url_path, title, mode }))
      }
      const target = { url_path: args.path === 'lovelace' ? null : args.path }
      const config = await send('lovelace/config', target)
      if (!dashboard.safeParse(config).success) throw rejected()
      const version = hash(config)
      if (args.action === 'dashboard') return { path: args.path, revision: version, config }
      const file = join(this.dir, hash([current.url, args.path]) + '.json')
      const previous = readPrivate(file, [])
      if (!Array.isArray(previous)) throw storage()
      if (args.action === 'backups') return previous.map(({ id, at }) => ({ id, at }))
      if (args.revision !== version) throw conflict()
      const next = args.action === 'save' ? args.config : previous.find(item => item.id === args.backup)?.config
      if (!dashboard.safeParse(next).success || JSON.stringify(next).includes('[redacted]')) throw invalid()
      if (hash(next) === version) return { ok: true, revision: version, unchanged: true }
      if ([next, config].some(c => Buffer.byteLength(JSON.stringify(c)) > maxConfig)) throw invalid()
      // A failed backup must prevent sending the change to Home Assistant.
      const copy = { id: randomUUID(), at: new Date().toISOString(), config }
      if (!active()) throw denied()
      persist(file, [copy, ...previous.slice(0, 9)])
      await send('lovelace/config/save', { ...target, config: next }, true)
      return { ok: true, revision: hash(next), backup: copy.id }
    }
    // Hold the lock from the initial read through the server confirmation.
    const write = args.action === 'save' || args.action === 'restore'
    if (write && this.#writes.has(args.path)) throw conflict()
    if (write) this.#writes.add(args.path)
    try {
      const result = await exchange(current, active, work, this.#sockets)
      if (!active()) throw denied()
      return redact(result, current.token)
    } finally {
      if (write) this.#writes.delete(args.path)
    }
  }

  close() {
    this.#closed = true
    for (const socket of this.#sockets) socket.terminate()
  }
}
