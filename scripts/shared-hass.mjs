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
const tooLarge = () => new Fault('UTR-708', 'Response too large. Request one entity, use --prefix for smaller groups or request a smaller dashboard.')
const notFound = () => new Fault('UTR-710', 'Home Assistant could not find the entity, dashboard or command.', 404)
const badParameters = () => new Fault('UTR-711', 'Home Assistant rejected the command parameters.')
function commandError(code, write) {
  if (['not_found', 'service_not_found', 'entity_not_found', 'unknown_command', 'not_supported'].includes(code)) return notFound()
  if (['invalid_format', 'service_validation_error', 'invalid_parameters'].includes(code)) return badParameters()
  if (code === 'timeout') return write ? uncertain() : failed()
  return rejected()
}
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const maxConfig = 1024 * 1024
const entity = z.string().regex(/^[a-z][a-z0-9_]*\.[a-z0-9_]+$/).max(255)
const prefix = z.string().regex(/^[a-z][a-z0-9_]*(?:\.[a-z0-9_]*)?$/).max(255).optional()
const path = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,127}$/)
const revision = z.string().regex(/^[a-f0-9]{64}$/)
const dashboard = z.looseObject({
  views: z.array(z.looseObject({})).optional(),
  strategy: z.looseObject({ type: z.string() }).optional(),
}).refine(value => Array.isArray(value.views) || Boolean(value.strategy))
const operations = {
  states: ['states', { entity: entity.optional(), prefix }],
  dashboards: ['dashboards', {}],
  dashboard: ['dashboards', { path }],
  backups: ['edit', { path }],
  backup: ['edit', { path, backup: z.uuid() }],
  save: ['edit', { path, revision, config: dashboard }],
  restore: ['edit', { path, revision, backup: z.uuid() }],
  automations: ['automations', { prefix }],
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
  if (args.prefix && (args.entity || (action === 'automations' && !Object.hasOwn(automationServices, args.prefix.split('.')[0])))) throw invalid()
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
  const details = [action, args.path, args.entity, args.prefix && args.prefix + '*', args.service, args.backup, args.data && JSON.stringify(args.data)].filter(Boolean)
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

// Each exchange is authenticated independently. Never replay a dropped mutation.
function exchange(connection, active, work, sockets, onWrite) {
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
    function lost(error) {
      finish(writing ? uncertain() : error?.code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH' ? tooLarge() : failed())
    }
    function send(type, fields = {}, write = false) {
      if (!active()) throw denied()
      if (ws.readyState !== WebSocket.OPEN || pending) throw failed()
      const id = ++sequence
      return new Promise((resolve, reject) => {
        pending = { id, resolve, reject, subscription: type === 'subscribe_entities' }
        if (write) onWrite?.()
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
        if (!active()) throw writing ? uncertain() : denied()
        if (state === 'hello' && msg.type === 'auth_required') {
          state = 'auth'
          ws.send(JSON.stringify({ type: 'auth', access_token: connection.token }))
        } else if (state === 'auth' && msg.type === 'auth_ok') {
          state = 'ready'
          void Promise.resolve(work(send)).then(value => finish(null, value), finish)
        } else if (state === 'ready' && pending?.subscription && msg.id === pending.id && msg.type === 'event') {
          if (!pending.acknowledged || !msg.event?.a) throw failed()
          state = 'complete'
          pending.resolve(msg.event.a)
          pending = null
        } else if (state === 'ready' && pending && msg.type === 'result' && msg.id === pending.id) {
          if (msg.success === true && pending.subscription) {
            pending.acknowledged = true
            return
          }
          const waiter = pending
          pending = null
          const write = writing
          writing = false
          if (msg.success === true) waiter.resolve(msg.result)
          else waiter.reject(commandError(msg.error?.code, write))
        } else if (msg.type === 'auth_invalid') throw rejected()
        else if (state !== 'complete') lost()
      } catch (error) { finish(writing ? uncertain() : error) }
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
    const data = JSON.stringify(value)
    if (Buffer.byteLength(data) > 12 * maxConfig) throw storage()
    writeFileSync(temp, data, { flag: 'wx', mode: 0o600, flush: true })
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
  if (!clean || Buffer.byteLength(clean) > 1600 * 1024) throw tooLarge()
  let output = clean
  for (const secret of secrets) output = output.replaceAll(JSON.stringify(secret).slice(1,-1), '[redacted]')
  return JSON.parse(output)
}

// Only exact placeholders at the same path and revision can reuse a server-side value.
function unmask(next, visible, current, depth = 0) {
  if (depth > 80) throw invalid()
  if (typeof next === 'string' && next.includes('[redacted]')) {
    if (next !== visible || current === undefined) throw invalid()
    return current
  }
  if (typeof visible === 'string' && visible.includes('[redacted]')) throw invalid()
  if (!next || typeof next !== 'object') return next
  const field = key => unmask(next[key], Object.hasOwn(visible ?? {}, key) ? visible[key] : undefined,
    Object.hasOwn(current ?? {}, key) ? current[key] : undefined, depth + 1)
  return Array.isArray(next) ? next.map((_, i) => field(i)) : Object.fromEntries(Object.keys(next).map(k => [k, field(k)]))
}

function changeSummary(before, after) {
  const counts = { added: 0, removed: 0, changed: 0 }
  const paths = []
  const fields = new Set(['title','views','cards','sections','badges','theme','strategy','type','entities','entity','path','icon','layout'])
  function compare(a, b, path, depth) {
    if (a === b) return
    if (depth < 64 && a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const suffix = Array.isArray(a) ? '[' + key + ']' : '.' + (fields.has(key) ? key : '*')
        compare(Object.hasOwn(a,key) ? a[key] : undefined, Object.hasOwn(b,key) ? b[key] : undefined, path + suffix, depth + 1)
      }
      return
    }
    const change = a === undefined ? 'added' : b === undefined ? 'removed' : 'changed'
    counts[change]++
    if (paths.length < 6) paths.push(change + ' ' + path.slice(0, 130))
  }
  compare(before, after, 'dashboard', 0)
  return ['Revision ' + hash(before).slice(0,12) + ' → ' + hash(after).slice(0,12),
    'Added ' + counts.added + ' · Removed ' + counts.removed + ' · Changed ' + counts.changed, ...paths].join('\n')
}

async function filteredStates(send, { entity, prefix, action }) {
  const filter = entity ? { entity_ids: [entity] } : { include: { entity_globs: [prefix + '*'] } }
  const rows = await send('subscribe_entities', filter)
  const timestamp = seconds => {
    const value = new Date(seconds * 1000)
    return Number.isFinite(seconds) && Number.isFinite(value.getTime()) ? value.toISOString() : undefined
  }
  return Object.entries(rows)
    .filter(([id]) => (entity ? id === entity : id.startsWith(prefix)) &&
      (action !== 'automations' || Object.hasOwn(automationServices, id.split('.')[0])))
    .map(([entity_id, row]) => ({
      entity_id, state: row.s, last_changed: timestamp(row.lc),
      ...(entity ? { attributes: row.a, last_updated: timestamp(row.lu ?? row.lc) } : { name: row.a?.friendly_name }),
    }))
}

function history(file) {
  const copies = readPrivate(file, [])
  if (!Array.isArray(copies) || copies.some(item => !item?.id || !item.at || !dashboard.safeParse(item.config).success)) throw storage()
  return copies
}

async function readDashboard(send, target) {
  const config = await send('lovelace/config', target)
  if (!dashboard.safeParse(config).success) throw rejected()
  return config
}

async function saveDashboard(send, target, file, config, next) {
  const previous = history(file)
  const revision = hash(config)
  if (hash(next) === revision) return { ok: true, revision, unchanged: true }
  // A retry of an unconfirmed save must not create another copy of the same revision.
  const reused = previous.find(item => item.pending && hash(item.config) === revision)
  const retained = previous.filter(item => item !== reused)
  const copy = { id: reused?.id ?? randomUUID(), at: reused?.at ?? new Date().toISOString(), config }
  persist(file, [{ ...copy, pending: true }, ...retained])
  try {
    await send('lovelace/config/save', { ...target, config: next }, true)
  } catch (error) {
    if (error.code !== 'UTR-707') persist(file, previous)
    throw error
  }
  try { persist(file, [copy, ...retained.slice(0, 9)]) } catch { throw uncertain() }
  return { ok: true, revision: hash(next), backup: copy.id }
}

export class SharedHass {
  #connection
  #inactiveId = randomUUID()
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
      if (current) {
        const { generation, legacyHistory, ...rest } = current
        const config = settings(rest)
        if (generation == null) {
          // Preserve URL-keyed backups only for the connection present at upgrade.
          this.#connection = { ...config, generation: randomUUID(), legacyHistory: true }
          persist(this.file, this.#connection)
        } else {
          this.#connection = { ...config, generation: z.uuid().parse(generation), legacyHistory: legacyHistory === true }
        }
      }
    } catch { this.#connection = null }
  }

  get generation() {
    return this.#connection?.generation ?? this.#inactiveId
  }

  status() {
    return this.#connection ? { connected: true, url: this.#connection.url, generation: this.generation, tools: hassTools } : { connected: false }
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
        next.generation = randomUUID()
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
    this.#inactiveId = randomUUID()
    for (const ws of this.#sockets) ws.terminate()
    revoke()
  }

  async run(input, authorize, permitted, onWrite) {
    const { args, service, request, key } = command(input, permitted)
    const current = this.#connection
    if (!current || this.#closed) throw denied()
    const active = () => !this.#closed && current === this.#connection && permitted(key)
    const target = { url_path: args.path === 'lovelace' ? null : args.path }
    const file = args.path && join(this.dir, hash([current.legacyHistory ? current.url : current.generation, args.path]) + '.json')
    const write = args.action === 'save' || args.action === 'restore'
    let next
    if (write && active()) {
      // Do not hold the socket open while waiting for human review.
      const before = await exchange(current, active, send => readDashboard(send, target), this.#sockets)
      if (!active()) throw denied()
      if (args.revision !== hash(before)) throw conflict()
      if (Buffer.byteLength(JSON.stringify(before)) > maxConfig) throw tooLarge()
      next = args.action === 'save' ? unmask(args.config, redact(before, current.token), before)
        : history(file).find(item => item.id === args.backup)?.config
      if (!dashboard.safeParse(next).success || Buffer.byteLength(JSON.stringify(next)) > maxConfig) throw invalid()
      request.text += '\n' + changeSummary(before, next)
    }
    if (!await authorize(request) || !active()) throw denied()
    if (write && !next) throw denied()
    const work = async send => {
      if (service) {
        await send('call_service', service, true)
        return { ok: true }
      }
      if (args.action === 'states' || args.action === 'automations') {
        if (args.entity || args.prefix) return filteredStates(send, args)
        const all = await send('get_states')
        if (!Array.isArray(all)) throw failed()
        return all.filter(row => typeof row?.entity_id === 'string' &&
          (args.action !== 'automations' || Object.hasOwn(automationServices, row.entity_id.split('.')[0])))
          .map(({ entity_id, state, attributes, last_changed }) => ({ entity_id, state, name: attributes?.friendly_name, last_changed }))
      }
      if (args.action === 'dashboards') {
        const rows = await send('lovelace/dashboards/list')
        if (!Array.isArray(rows)) throw failed()
        return rows.map(({ url_path, title, mode }) => ({ path: url_path, title, mode }))
      }
      if (args.action === 'backups' || args.action === 'backup') {
        await send('get_config')
        const copies = history(file)
        if (args.action === 'backups') return copies.map(({ id, at, pending }) => ({ id, at, pending }))
        const copy = copies.find(item => item.id === args.backup)
        if (!copy) throw notFound()
        return { path: args.path, id: copy.id, at: copy.at, config: copy.config }
      }
      const config = await readDashboard(send, target)
      const version = hash(config)
      if (args.action === 'dashboard') return { path: args.path, revision: version, config }
      if (args.revision !== version) throw conflict()
      if (!active()) throw denied()
      return saveDashboard(send, target, file, config, next)
    }
    if (write && this.#writes.has(args.path)) throw conflict()
    if (write) this.#writes.add(args.path)
    let sent = false
    try {
      const result = await exchange(current, active, work, this.#sockets, () => {
        onWrite?.()
        sent = true
      })
      if (!active()) throw sent ? uncertain() : denied()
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
