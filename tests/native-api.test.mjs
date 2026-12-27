import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import WebSocket from 'ws'
import { Auth, NATIVE_TTL_MS, generateTotpCode } from '../scripts/auth.mjs'
import { operations, openApi, resolveOperation, validate } from '../scripts/api-contract.mjs'
import { Changes, mutation, NativeApi } from '../scripts/native-api.mjs'

const credentials = { username: 'owner', password: 'unit-test-password', platform: 'linux', deviceName: 'Desk' }
function request(path, token, method = 'GET', headers = {}) {
  return { method, url: '/api/v1/' + path, socket: { encrypted: true, remoteAddress: '127.0.0.1' },
    headers: { ...(token && { authorization: 'Bearer ' + token }), 'content-type': 'application/json', ...headers } }
}
function enter(api, req, res = new EventEmitter()) {
  const headers = {}
  res.setHeader = (k, v) => { headers[k.toLowerCase()] = v }
  res.headers = headers
  req.native = api.enter(req, res, new URL(req.url, 'https://example.test'))
  return req.native
}
async function fixture(t, db = new DatabaseSync(':memory:')) {
  const auth = new Auth(db)
  const api = new NativeApi(auth)
  t.after(() => db.close())
  const setup = request('auth/setup', null, 'POST')
  enter(api, setup)
  const result = await auth.setup(api.parse(setup, credentials), setup, true)
  assert.equal(result.cookie, undefined)
  assert.equal(result.device.platform, 'linux')
  assert.ok(result.device.expiresAt > Date.now())
  return { api, auth, ...result.device }
}

test('v1 publishes the registered methods, input contracts and explicit public operations', () => {
  const spec = openApi()
  const ids = new Set()
  const publicNames = []
  for (const { method, path } of operations) {
    const operation = spec.paths['/' + path][method.toLowerCase()]
    assert.ok(operation.responses.default)
    if (method === 'POST') assert.ok(operation.requestBody.required)
    if (!operation.security?.length && operation.security) publicNames.push(path)
    ids.add(operation.operationId)
  }
  assert.equal(ids.size, operations.length)
  assert.deepEqual(publicNames, ['auth/status','auth/setup','auth/login'])
  for (const path of ['bots','integrations/ssh/add','policy','packages','security/log','proxy','notifications',
    'auth/password','projects/delete','cli/update','chat/answer','chat/command','schedule','sessions/start']) {
    assert.ok(spec.paths['/' + path].post)
  }
  const parse = (path, data) => validate(resolveOperation('POST', path, new URLSearchParams()).op.input, data)
  const post = { id: randomUUID(), text: 'hello', queue: true, skills: ['/skills/example/SKILL.md'], files: [{ name: 'note.txt', text: 'abc' }] }
  assert.deepEqual(parse('chat/prompt', post), post)
  const prompt = { ...post, draftUpdatedAt: 123, draftChat: 'new' }
  assert.deepEqual(parse('chat/prompt', prompt), prompt)
  const target = { id: randomUUID(), profile: randomUUID(), project: 'demo', chat: randomUUID() }
  const edit = { ...target, text: 'keep date', files: [], skills: [], kind: 'time', hour: 12, minute: 0, originalRunAt: Date.now() }
  assert.deepEqual(parse('schedule/update', edit), edit)
  assert.deepEqual(parse('schedule/delete', target), target)
  assert.throws(() => parse('schedule/delete', { id: target.id }), { code: 'UTR-676' })
  const clear = { action: 'clearTask', id: 'b', taskId: 't' }
  assert.deepEqual(parse('bots', clear), clear)
  const send = { ...clear, action: 'send', message: 'one', idempotencyKey: randomUUID() }
  assert.deepEqual(parse('bots', send), send)
  const tree = { action: 'save', kind: 'skills', id: 'notes', files: [{ path: 'example' }, { path: 'example/test', data: 'YWJj' }] }
  assert.deepEqual(parse('packages', tree), tree)
  for (const mode of ['shell', 'login']) assert.throws(() => parse('sessions/start', { mode }), { code: 'UTR-676' })
  for (const path of ['auth/device-session','webhook','chats/view','integrations/oauth/callback','state']) {
    assert.throws(() => parse(path, {}), { status: 404 })
  }
})

test('v1 accepts native credentials only on secure transport without browser authentication', async t => {
  const { api, auth, token } = await fixture(t)
  const legacy = await auth.login({ ...credentials, mode: 'device' }, request(''))
  assert.equal(auth.authenticate(request('state', token)), null)
  for (const value of [undefined, legacy.device.token, 'utn_' + 'a'.repeat(43)]) {
    assert.throws(() => enter(api, request('state', value)), { status: 401 })
  }
  for (const headers of [{ cookie: 'utaru_session=x' }, { origin: 'https://example.test' }, { 'x-webhook-token': 'x' }]) {
    assert.throws(() => enter(api, request('state', token, 'GET', headers)), { status: 403 })
  }
  const untrusted = request('info', token, 'GET', { 'x-forwarded-proto': 'https' })
  untrusted.socket = { remoteAddress: '203.0.113.1' }
  assert.throws(() => enter(api, untrusted), { code: 'UTR-675' })
  untrusted.socket.remoteAddress = '172.20.0.3'
  assert.equal(api.read(enter(api, untrusted)).apiVersion, 1)
  assert.throws(() => enter(api, request('state?token=x', token)), { status: 400 })
  assert.throws(() => enter(api, request('skills?project=a&project=b', token)), { status: 400 })
  assert.throws(() => enter(api, request('projects', token, 'POST', { 'content-type': 'text/plain' })), { status: 415 })
  assert.equal(enter(api, request('files/shared/public/a%20b/file.txt', token)).target, '/shared/public/a b/file.txt')
  for (const path of ['files/shared/private/work', 'assets/ui/preview.js','files/projects/p%2Fx','files/shared/public/../private/p']) {
    assert.throws(() => enter(api, request(path, token)), { status: 404 })
  }
  const profile = randomUUID()
  assert.equal(enter(api, request('profiles/' + profile + '/login', token)).target, '/api/profiles/' + profile + '/login')
  const start = request('sessions/start', token, 'POST')
  enter(api, start)
  const payload = { mode: 'resume', project: 'demo', chat: randomUUID(), profile }
  assert.deepEqual(api.parse(start, payload), { ...payload, view: 'utaru', preview: true })
  assert.deepEqual(api.parse(start, { ...payload, view: 'utaru' }), { ...payload, view: 'utaru', preview: true })
  assert.throws(() => api.parse(start, { ...payload, view: 'cli' }), { status: 400 })
  const logoutAll = request('auth/logout-all', token, 'POST')
  enter(api, logoutAll)
  assert.deepEqual(api.parse(logoutAll, { includeDevices: true }), { includeDevices: true })
  assert.equal(enter(api, request('files/shared/public/%d1%82%d0%b5%d1%81%d1%82/file.txt', token)).target, '/shared/public/тест/file.txt')
  assert.equal(enter(api, request('files/shared/public/тест/file.txt', token)).target, '/shared/public/тест/file.txt')
  auth.revokeDevice(start.native.context.device.id)
  assert.throws(() => api.parse(start, payload), { status: 401 })
})

test('v1 expiration slides on activity, supports token rotation, and isolates anonymous IP rate limits', async t => {
  const { auth, api, id, token } = await fixture(t)
  auth.updateDevicePushToken(id, 'test')
  assert.equal(auth.fcmTargets().length, 1)
  const clients = Array.from({ length: 16 }, () => new EventEmitter())
  for (const client of clients) enter(api, request('info', token), client)
  const limitedRes = new EventEmitter()
  assert.throws(() => enter(api, request('state', token), limitedRes), { status: 429, retryAfter: 1 })
  assert.ok(limitedRes.headers['x-request-id'])
  assert.equal(limitedRes.headers['x-utaru-api'], '1')
  clients[0].emit('close')
  const stateRes = new EventEmitter()
  enter(api, request('state', token), stateRes)
  for (const client of [...clients.slice(1), stateRes]) client.emit('close')

  // One anonymous IP flooding auth/status must not block logins from another IP.
  const spamReq = () => Object.assign(request('auth/status'), { socket: { encrypted: true, remoteAddress: '198.51.100.10' } })
  for (let i = 0; i < 20; i++) {
    const res = new EventEmitter()
    enter(api, spamReq(), res)
    res.emit('close')
  }
  assert.throws(() => enter(api, spamReq()), { status: 429, retryAfter: 1 })
  const otherIp = Object.assign(request('auth/status'), { socket: { encrypted: true, remoteAddress: '198.51.100.20' } })
  const otherRes = new EventEmitter()
  enter(api, otherIp, otherRes)
  otherRes.emit('close')

  // Explicit token refresh rotates bearer secret while keeping the same device id and extending expiry.
  const device = auth.authenticate(request('state', token), true).device
  const refreshed = auth.refreshDevice(device)
  assert.equal(refreshed.device.id, id)
  assert.notEqual(refreshed.device.token, token)
  assert.throws(() => enter(api, request('state', token)), { status: 401 })
  enter(api, request('state', refreshed.device.token))

  // Inactivity expiry removes access and push delivery, while old created_at with recent last_seen_at stays valid.
  auth.db.prepare('UPDATE auth_devices SET created_at=? WHERE id=?').run(Date.now() - NATIVE_TTL_MS - 1000, id)
  assert.equal(auth.fcmTargets().length, 1)
  enter(api, request('info', refreshed.device.token))
  auth.db.prepare('UPDATE auth_devices SET last_seen_at=? WHERE id=?').run(Date.now() - NATIVE_TTL_MS, id)
  assert.equal(auth.fcmTargets().length, 0)
  assert.throws(() => enter(api, request('info', refreshed.device.token)), { status: 401 })
  api.prune()
  assert.equal(auth.listSessions().devices.length, 0)
})

test('a concurrent TOTP step authorizes just one device', async t => {
  const { auth } = await fixture(t)
  const { secret } = await auth.beginTotp(credentials.password)
  const step = Math.floor(Date.now() / 30000)
  auth.enableTotp(generateTotpCode(secret, step))
  const code = generateTotpCode(secret, step + 1)
  const attempts = await Promise.allSettled(['linux','android'].map(platform =>
    auth.login({ ...credentials, platform, code }, request(''), true)))
  assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(attempts.find(r => r.status === 'rejected').reason.code, 'UTR-553')
})

test('submission keys survive restart without saving request content or credentials', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'utaru-native-'))
  const file = join(dir, 'test.db')
  const db = new DatabaseSync(file)
  const auth = new Auth(db)
  const api = new NativeApi(auth)
  const { device } = await auth.setup(credentials, request(''), true)
  const key = randomUUID()
  const submit = instance => {
    const req = request('chat/prompt', device.token, 'POST', { 'idempotency-key': key })
    enter(instance, req)
    return instance.parse(req, { id: randomUUID(), text: 'private draft' })
  }
  submit(api)
  assert.throws(() => submit(api), { code: 'UTR-678' })
  db.close()
  const next = new DatabaseSync(file)
  t.after(() => { next.close(); rmSync(dir, { recursive: true }) })
  const restarted = new NativeApi(new Auth(next))
  assert.throws(() => submit(restarted), { status: 409 })
  const record = next.prepare('SELECT * FROM native_requests').get()
  assert.deepEqual(Object.keys(record), ['device','key','at'])
  next.exec('UPDATE native_requests SET at=0')
  restarted.prune()
  submit(restarted)
})

test('sync cursors coalesce changes, reset on restart and ignore polling operations', () => {
  const changes = new Changes()
  const since = changes.cursor
  assert.equal(mutation('/api/bots', { action: 'read' }), null)
  assert.equal(mutation('/api/packages', { action: 'list' }), null)
  changes.change(mutation('/api/projects/bind'))
  changes.change(mutation('/api/packages', { action: 'save' }))
  changes.change(mutation('/api/projects/note'))
  assert.deepEqual(changes.read(since), { cursor: changes.cursor, reset: false, domains: ['projects','packages'] })
  assert.deepEqual(changes.read(changes.cursor).domains, [])
  assert.equal(new Changes().read(since).reset, true)
  assert.equal(changes.read(changes.cursor + '1').reset, true)
})

test('native event sockets authenticate at upgrade and publish changes without secrets', async t => {
  const { api, auth: owner, token } = await fixture(t)
  const server = createServer()
  let revoke
  server.on('upgrade', (req, socket, head) => api.upgrade(req, socket, head, {
    heartbeat() {}, notifications: { attachWs() {} }, webChats: new Map(),
    track(ctx, close) { revoke = close; return () => {} },
  }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { for (const socket of api.sockets.clients) socket.terminate(); server.close() })
  const base = 'ws://127.0.0.1:' + server.address().port + '/ws/v1/'
  const headers = { 'X-Forwarded-Proto': 'https', Authorization: 'Bearer ' + token }
  for (const [path, expected, auth] of [['events',401,false],['events?token=x',404,true],['chat/' + randomUUID(),404,true]]) {
    const bad = new WebSocket(base + path, { headers: auth ? headers : { 'X-Forwarded-Proto': 'https' } })
    const [error] = await once(bad, 'error')
    assert.match(error.message, new RegExp(String(expected)))
  }
  owner.db.exec('UPDATE auth_devices SET last_seen_at=last_seen_at-120000; PRAGMA query_only=ON')
  const blocked = new WebSocket(base + 'events', { headers })
  assert.match((await once(blocked, 'error'))[0].message, /503/)
  owner.db.exec('PRAGMA query_only=OFF')
  const ws = new WebSocket(base + 'events', { headers })
  const [first] = await once(ws, 'message')
  assert.deepEqual(JSON.parse(first), { type: 'ready', cursor: api.changes.cursor })
  const change = once(ws, 'message')
  api.changes.change('integrations')
  const [packet] = await change
  assert.deepEqual(JSON.parse(packet), { type: 'changed', cursor: api.changes.cursor, domains: ['integrations'] })
  revoke()
  assert.equal((await once(ws, 'close'))[0], 4001)
})

test('password verification rechecks device revocation before changing owner credentials', async t => {
  const { api, auth, token, id } = await fixture(t)
  const req = request('auth/password', token, 'POST')
  const { context } = enter(api, req)
  const changing = auth.changeCredentials({ currentPassword: credentials.password, username: 'replacement' }, context, req)
  auth.revokeDevice(id)
  await assert.rejects(changing, { status: 401 })
  assert.equal(auth.account().username, credentials.username)
})
