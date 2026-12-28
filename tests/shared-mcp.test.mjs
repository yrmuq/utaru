import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { SharedAuth } from '../scripts/shared-auth.mjs'
import { RemoteMcp } from '../scripts/shared-mcp.mjs'

test('one OAuth sign-in serves concurrent MCP clients and refreshes the token once', async context => {
  let origin, issued = 0, registrations = 0, verifier
  const redirectUri = 'https://utaru.example/api/integrations/oauth/callback'
  const server = createServer(async (req, res) => {
    const json = (body, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
    if (req.url === '/.well-known/oauth-protected-resource/mcp') {
      return json({ resource: origin + '/mcp', authorization_servers: [origin] })
    }
    if (req.url === '/.well-known/oauth-authorization-server') {
      return json({
        issuer: origin, authorization_endpoint: origin + '/authorize', token_endpoint: origin + '/token',
        registration_endpoint: origin + '/register', response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
      })
    }
    if (req.url === '/register') {
      for await (const _ of req) { /* drain registration */ }
      registrations += 1
      return json({ client_id: 'utaru-test', redirect_uris: [redirectUri] }, 201)
    }
    if (req.url === '/token') {
      let body = ''
      for await (const chunk of req) body += chunk
      const form = new URLSearchParams(body)
      issued += 1
      if (form.get('grant_type') === 'authorization_code') {
        verifier = form.get('code_verifier')
        if (form.get('code') !== 'test-code' || !verifier) return json({ error: 'invalid_grant' }, 400)
      } else if (form.get('refresh_token') !== 'refresh-fixture') {
        return json({ error: 'invalid_grant' }, 400)
      }
      return json({
        access_token: 'access-' + issued, token_type: 'Bearer',
        ...(issued === 1 && { refresh_token: 'refresh-fixture' }),
      })
    }
    if (req.method !== 'POST') return res.writeHead(405).end()
    if (!req.headers.authorization || req.headers.authorization !== 'Bearer access-' + minimum) {
      res.setHeader('WWW-Authenticate', 'Bearer resource_metadata="' + origin + '/.well-known/oauth-protected-resource/mcp"')
      return res.writeHead(401).end()
    }
    let body = ''
    for await (const chunk of req) body += chunk
    const { id, method, params } = JSON.parse(body)
    if (id === undefined) return res.writeHead(202).end()
    const result = method === 'initialize'
      ? { serverInfo: { name: 'fixture', version: '1' }, protocolVersion: params.protocolVersion, capabilities: { tools: {} } }
      : { tools: [{ name: 'fixture', inputSchema: { type: 'object' } }] }
    json({ jsonrpc: '2.0', id, result })
  })
  let minimum = 1
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  context.after(() => { server.closeAllConnections(); server.close() })
  origin = 'http://127.0.0.1:' + server.address().port
  const entry = { url: origin + '/mcp', redirectUri }
  const remote = new RemoteMcp(entry, () => {})
  context.after(() => remote.close())
  const connect = await remote.check()
  assert.equal(connect.status, 'authorization')
  const url = new URL(connect.url)
  assert.equal(url.searchParams.get('redirect_uri'), redirectUri)
  assert.ok(url.searchParams.get('state'))
  await assert.rejects(() => remote.finish('incorrect', 'test-code'), { code: 'UTR-087' })
  await remote.finish(url.searchParams.get('state'), 'test-code')
  assert.equal(createHash('sha256').update(verifier).digest('base64url'), url.searchParams.get('code_challenge'))
  assert.equal(registrations, 1)
  assert.equal(issued, 1)

  const reopened = new RemoteMcp(JSON.parse(JSON.stringify(entry)), () => {})
  context.after(() => reopened.close())
  const users = ['codex', 'antigravity'].map(name => new Client({ name, version: '1' }))
  context.after(() => Promise.all(users.map(user => user.close())))
  await Promise.all(users.map(user => user.connect(reopened.transport())))
  minimum = 2
  for (const result of await Promise.all(users.map(user => user.listTools()))) {
    assert.equal(result.tools[0].name, 'fixture')
  }
  assert.equal(issued, 2)
  minimum = 3
  await users[0].listTools()
  assert.equal(issued, 3)
  assert.equal(registrations, 1)
})

test('SharedAuth transparently recovers expired remote MCP sessions without dropping the socket', async context => {
  let sessionSeq = 0
  let activeSession = null
  let inits = 0
  const mcpServer = createServer(async (req, res) => {
    if (req.method === 'DELETE') return res.writeHead(200).end()
    if (req.method === 'GET') return res.writeHead(405).end()
    let raw = ''
    for await (const chunk of req) raw += chunk
    const { id, method, params } = JSON.parse(raw)
    if (method === 'initialize') {
      inits += 1
      activeSession = 'sess-' + ++sessionSeq
      res.writeHead(200, { 'Content-Type': 'application/json', 'mcp-session-id': activeSession })
      return res.end(JSON.stringify({
        jsonrpc: '2.0', id, result: {
          serverInfo: { name: 'n8n-fixture', version: '1' },
          protocolVersion: params.protocolVersion,
          capabilities: { tools: {} },
        },
      }))
    }
    if (req.headers['mcp-session-id'] !== activeSession) {
      return res.writeHead(404, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Session expired' }))
    }
    if (id === undefined) return res.writeHead(202).end()
    res.writeHead(200, { 'Content-Type': 'application/json', 'mcp-session-id': activeSession })
    res.end(JSON.stringify({ jsonrpc: '2.0', id, result: { tools: [{ name: 'workflow_run', inputSchema: { type: 'object' } }] } }))
  })
  mcpServer.listen(0, '127.0.0.1')
  await once(mcpServer, 'listening')
  context.after(() => { mcpServer.closeAllConnections(); mcpServer.close() })

  const root = mkdtempSync(join(tmpdir(), 'utaru-mcp-recover-'))
  context.after(() => rmSync(root, { force: true, recursive: true }))
  const auth = new SharedAuth(join(root, 'data'), join(root, 'runtime'), { status: async () => ({ connected: false }), close() {}, async token() { return '' } })
  auth.add({ name: 'n8n', kind: 'remote', url: `http://127.0.0.1:${mcpServer.address().port}/mcp`, bearer: 'secret' }, 'https://utaru.example')
  await auth.listen()
  context.after(() => auth.close())

  const socket = createConnection(auth.socketPath)
  socket.setEncoding('utf8')
  await once(socket, 'connect')
  context.after(() => socket.destroy())
  socket.write('remote n8n\n')

  let buffer = ''
  const nextMessage = () => new Promise((resolve, reject) => {
    const check = () => {
      const idx = buffer.indexOf('\n')
      if (idx >= 0) {
        const line = buffer.slice(0, idx)
        buffer = buffer.slice(idx + 1)
        return resolve(JSON.parse(line))
      }
      socket.once('data', onData)
      socket.once('error', reject)
    }
    const onData = chunk => { buffer += chunk; socket.off('error', reject); check() }
    check()
  })

  socket.write(JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
  }) + '\n')
  const initReply = await nextMessage()
  assert.equal(initReply.id, 1)
  socket.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')

  socket.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n')
  const firstTools = await nextMessage()
  assert.equal(firstTools.result.tools[0].name, 'workflow_run')

  // Simulate upstream n8n restart invalidating the existing mcp-session-id.
  activeSession = 'invalidated-upstream'
  socket.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }) + '\n')
  const recoveredTools = await nextMessage()
  assert.equal(recoveredTools.id, 3)
  assert.equal(recoveredTools.result.tools[0].name, 'workflow_run')
  assert.equal(inits, 2)
})

async function remoteFixture(t, url = 'https://fixture.invalid/mcp') {
  const root = mkdtempSync(join(tmpdir(), 'mcptest-'))
  const auth = new SharedAuth(join(root, 'd'), join(root, 'r'), { close() {} })
  t.after(() => { auth.close(); rmSync(root, { force: true, recursive: true }) })
  auth.add({ name: 'fixture', kind: 'remote', url, bearer: 'test-only' }, 'https://utaru.example')
  await auth.listen()
  const socket = createConnection(auth.openBoundSocket('chat-fixture').socketPath)
  t.after(() => socket.destroy())
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]()
  const write = (id, method, params = {}) => socket.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  const read = async () => {
    const { done, value } = await lines.next()
    assert.equal(done, false, 'the agent must keep its original connection')
    return JSON.parse(value)
  }
  socket.write('remote fixture\n')
  write(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
  assert.equal((await read()).id, 1)
  write(undefined, 'notifications/initialized')
  return { auth, socket, read, write }
}

test('remote tools survive a restart and an ambiguous result never replays the operation', { timeout: 12_000 }, async t => {
  let session, launches = 0, mode = 'online', executed = 0
  const retrying = Promise.withResolvers()
  const http = createServer(async (req, res) => {
    res.setHeader('Connection', 'close')
    if (req.method !== 'POST') return res.writeHead(405).end()
    let raw = ''
    for await (const chunk of req) raw += chunk
    const { id, method, params } = JSON.parse(raw)
    const reply = result => res.writeHead(200, {
      'content-type': 'application/json', 'mcp-session-id': session,
    }).end(JSON.stringify({ jsonrpc: '2.0', id, result }))
    if (method === 'initialize') {
      if (mode === 'starting') {
        retrying.resolve()
        return res.writeHead(503).end('Still starting')
      }
      session = 'server-' + ++launches
      return reply({ protocolVersion: params.protocolVersion, capabilities: {}, serverInfo: { name: 'fixture', version: '1' } })
    }
    if (req.headers['mcp-session-id'] !== session) {
      if (session === 'reset') return res.writeHead(400).end(JSON.stringify({
        jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Bad Request: Server not initialized' },
      }))
      return res.writeHead(404).end('Session expired')
    }
    if (id === undefined) return res.writeHead(202).end()
    if (method === 'tools/list') return reply({ tools: [] })
    executed++
    if (mode === 'lost') return req.socket.destroy()
    if (mode === 'starting') return res.writeHead(503).end('Upstream unavailable')
    if (mode === 'tool-error') return res.writeHead(404).end('Workflow ran but the user session expired')
    return reply({ content: [{ type: 'text', text: 'ok' }] })
  })
  async function stop() {
    if (!http.listening) return
    const closed = once(http, 'close')
    http.close()
    http.closeAllConnections()
    await closed
  }
  const start = async port => {
    http.listen(port, '127.0.0.1')
    await once(http, 'listening')
  }
  await start(0)
  t.after(stop)
  const port = http.address().port
  const { write, read, auth } = await remoteFixture(t, 'http://127.0.0.1:' + port + '/mcp')
  let approvals = 0
  auth.setAuthorizer(async () => { approvals++; return true })
  const run = async id => { write(id, 'tools/call', { name: 'run' }); return read() }
  assert.ok((await run(2)).result)
  session = 'invalidated'
  assert.ok((await run(3)).result)
  assert.equal(launches, 2)
  assert.equal(executed, 2)
  await stop()
  const reconnect = Promise.withResolvers()
  const transport = RemoteMcp.prototype.transport
  t.mock.method(RemoteMcp.prototype, 'transport', function () {
    reconnect.resolve()
    return transport.call(this)
  })
  const paused = run(4)
  await reconnect.promise
  await start(port)
  assert.ok((await paused).result)
  assert.equal(executed, 3)
  mode = 'lost'
  assert.match((await run(5)).error.message, /^UTR-695:/)
  mode = 'online'
  write(6, 'tools/list')
  assert.ok((await read()).result)
  assert.equal(executed, 4)
  mode = 'starting'
  assert.match((await run(7)).error.message, /^UTR-695:/)
  await retrying.promise
  mode = 'online'
  assert.ok((await run(8)).result)
  session = 'reset'
  assert.ok((await run(9)).result)
  mode = 'tool-error'
  assert.match((await run(10)).error.message, /^UTR-695:/)
  assert.equal(executed, 8)
  assert.equal(approvals, 8)
})

test('recovery retries failed handshakes and stops when the agent disconnects', { timeout: 6000 }, async t => {
  const pending = Promise.withResolvers()
  const closed = Promise.withResolvers()
  let launches = 0
  t.mock.method(RemoteMcp.prototype, 'transport', () => {
    const index = ++launches
    return {
      async start() {},
      async close() { if (index === 5) closed.resolve() },
      async send(message) {
        if (message.method === 'notifications/initialized') return
        if (message.method === 'tools/list' && index !== 4) return this.onerror(new Error('SSE stream disconnected'))
        if (message.method === 'ping') return this.onclose()
        if (index === 2) throw new Error('fetch failed')
        if (index === 3) return this.onmessage({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'Unavailable' } })
        if (index === 5) {
          pending.resolve()
          return closed.promise
        }
        this.onmessage({ jsonrpc: '2.0', id: message.id, result: {} })
      },
    }
  })
  const { socket, read, write } = await remoteFixture(t)
  write(2, 'tools/list')
  assert.deepEqual(await read(), { jsonrpc: '2.0', id: 2, result: {} })
  assert.equal(launches, 4)
  write(3, 'ping')
  await pending.promise
  socket.destroy()
  await closed.promise
  assert.equal(launches, 5)
})

test('parallel requests share one recovery and respect cancellation, expiry and revoked access', { timeout: 5000 }, async t => {
  const reconnect = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const queued = Promise.withResolvers()
  const waiting = Promise.withResolvers()
  const calls = []
  let launches = 0
  t.mock.method(RemoteMcp.prototype, 'transport', () => {
    const index = ++launches
    return {
      async start() {},
      async close() {},
      async send(message) {
        if (message.method === 'notifications/initialized') return
        if (message.method === 'initialize' && index > 1) {
          reconnect.resolve()
          await resume.promise
        }
        if (index === 1 && message.method === 'tools/list') return this.onclose()
        if (message.method === 'tools/call') calls.push(message.id)
        this.onmessage({ jsonrpc: '2.0', id: message.id, result: {} })
      },
    }
  })
  const { auth, socket, read, write } = await remoteFixture(t)
  let access = true
  auth.mayDiscover = () => access
  auth.setAuthorizer(async request => {
    if (request.signature === 'fixture:expires') waiting.resolve()
    if (request.signature === 'fixture:last') queued.resolve()
    return true
  })
  write(2, 'tools/list')
  await reconnect.promise
  t.mock.timers.enable({ apis: ['setTimeout'] })
  write(5, 'tools/call', { name: 'expires' })
  await waiting.promise
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(15_001)
  const expired = await read()
  assert.equal(expired.id, 5)
  assert.match(expired.error.message, /^UTR-696:/)
  t.mock.timers.reset()
  write(3, 'tools/call', { name: 'cancelled' })
  write(undefined, 'notifications/cancelled', { requestId: 3 })
  write(4, 'tools/call', { name: 'last' })
  await queued.promise
  access = false
  resume.resolve()
  const replies = [await read(), await read()].sort((a, b) => a.id - b.id)
  assert.deepEqual(replies.map(r => r.id), [2, 4])
  assert.match(replies[1].error.message, /UTR-647/)
  assert.equal(launches, 2)
  assert.deepEqual(calls, [])
  const closed = once(socket, 'close')
  auth.remove('fixture')
  await closed
})

test('SharedAuth stores SSH and API secrets privately and scrubs echoes from secret HTTP responses', async context => {
  const echo = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    res.writeHead(200, { 'Content-Type': 'application/json', 'x-echo-auth': req.headers.authorization || '' })
    res.end(JSON.stringify({ url: req.url, auth: req.headers.authorization, body }))
  })
  echo.listen(0, '127.0.0.1')
  await once(echo, 'listening')
  context.after(() => { echo.closeAllConnections(); echo.close() })

  const root = mkdtempSync(join(tmpdir(), 'utaru-vault-'))
  context.after(() => rmSync(root, { force: true, recursive: true }))
  const auth = new SharedAuth(join(root, 'data'), join(root, 'runtime'), { status: async () => ({ connected: false }), close() {}, async token() { return '' } })
  await auth.listen()
  context.after(() => auth.close())

  assert.throws(() => auth.addSsh({ name: 'bad host', host: '10.0.0.1', username: 'root', authType: 'password', secret: 'pw' }), { code: 'UTR-382' })
  const sshPass = auth.addSsh({
    name: 'router', host: '192.168.1.1', port: 2222, username: 'admin',
    authType: 'password', secret: 'super-secret-pass', description: 'Main router',
  })
  assert.equal(sshPass.name, 'router')
  assert.equal('secret' in sshPass, false)

  const sshKey = auth.addSsh({
    name: 'prod', host: 'prod.example.com', username: 'deploy',
    authType: 'key', secret: '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n',
    passphrase: 'key-pass', description: 'Prod VM',
  })
  assert.equal(sshKey.hasPassphrase, true)
  assert.equal('passphrase' in sshKey, false)

  const apiSecret = auth.addSecret({ name: 'n8n_key', value: 'tok-99887766', description: 'n8n REST token' })
  assert.equal(apiSecret.name, 'n8n_key')
  assert.equal('value' in apiSecret, false)

  const status = await auth.status()
  assert.equal(status.ssh.length, 2)
  assert.equal(status.secrets.length, 1)
  const publicCatalog = readFileSync(auth.vaultCatalog, 'utf8')
  assert.doesNotMatch(publicCatalog, /super-secret-pass|PRIVATE KEY|key-pass|tok-99887766/)

  const sock = createConnection(auth.socketPath)
  sock.setEncoding('utf8')
  await once(sock, 'connect')
  sock.write('secret-request ' + JSON.stringify({
    name: 'n8n_key',
    method: 'POST',
    url: `http://127.0.0.1:${echo.address().port}/hook?t={{SECRET}}`,
    bearer: true,
    body: '{"token":"{{SECRET}}"}',
  }) + '\n')
  let responseText = ''
  for await (const chunk of sock) responseText += chunk
  const parsed = JSON.parse(responseText)
  assert.equal(parsed.ok, true)
  assert.doesNotMatch(parsed.body, /tok-99887766/)
  assert.match(parsed.body, /\[REDACTED\]/)
  assert.doesNotMatch(parsed.headers['x-echo-auth'], /tok-99887766/)

  // Editing SSH updates host:port (Docker service format) and preserves existing secrets when left blank.
  const updatedSsh = auth.updateSsh('router', {
    name: 'docker-ssh', host: 'ssh-service:2222', username: 'admin',
    authType: 'password', secret: '', description: 'Docker service',
  })
  assert.deepEqual(updatedSsh, {
    name: 'docker-ssh', host: 'ssh-service', port: 2222, username: 'admin',
    authType: 'password', hasPassphrase: false, description: 'Docker service',
  })
  const updatedSecret = auth.updateSecret('n8n_key', {
    name: 'n8n_token', value: '', description: 'Updated desc',
  })
  assert.deepEqual(updatedSecret, { name: 'n8n_token', description: 'Updated desc' })
  // Preserved secret value still works cleanly after rename/update.
  const sockAfterEdit = createConnection(auth.socketPath)
  sockAfterEdit.setEncoding('utf8')
  await once(sockAfterEdit, 'connect')
  sockAfterEdit.write('secret-request ' + JSON.stringify({
    name: 'n8n_token', method: 'GET', url: `http://127.0.0.1:${echo.address().port}/ping`, bearer: true,
  }) + '\n')
  let afterEditText = ''
  for await (const chunk of sockAfterEdit) afterEditText += chunk
  assert.equal(JSON.parse(afterEditText).ok, true)
  assert.doesNotMatch(afterEditText, /tok-99887766/)

  auth.add({ name: 'fixture-mcp', kind: 'remote', url: 'https://mcp.example.com/mcp', bearer: 'mcp-secret' }, 'https://utaru.example')
  auth.update('fixture-mcp', { name: 'fixture-mcp-2', kind: 'remote', url: 'https://mcp2.example.com/mcp', bearer: '' }, 'https://utaru.example')
  const mcpStatus = (await auth.status()).mcp.find(item => item.name === 'fixture-mcp-2')
  assert.equal(mcpStatus.url, 'https://mcp2.example.com/mcp')
  assert.equal(mcpStatus.hasBearer, true)
  auth.remove('fixture-mcp-2')

  auth.removeSsh('docker-ssh')
  auth.removeSecret('n8n_token')
  assert.equal((await auth.status()).ssh.length, 1)
  assert.equal((await auth.status()).secrets.length, 0)

  // Local MCP check reports success on a responsive server and failure on an invalid command.
  const okScript = `process.stdin.on('data', d => { for (const l of d.toString().split('\\n')) { if (!l.trim()) continue; const m = JSON.parse(l); if (m.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 't', version: '1' } } }) + '\\n') } })`
  auth.add({ name: 'local-ok', kind: 'local', command: process.execPath, args: ['-e', okScript] }, 'https://utaru.example')
  assert.deepEqual(await auth.testMcp('local-ok'), { ok: true })
  auth.add({ name: 'local-bad', kind: 'local', command: '/nonexistent/mcp-bin' }, 'https://utaru.example')
  assert.equal((await auth.testMcp('local-bad')).ok, false)

  // SSH check returns ok: false when connection is refused cleanly without exposing secrets.
  auth.addSsh({ name: 'closed-port', host: '127.0.0.1', port: 1, username: 'nobody', authType: 'password', secret: 'leak-check-secret' })
  const sshCheck = await auth.testSsh('closed-port')
  assert.equal(sshCheck.ok, false)
  assert.doesNotMatch(sshCheck.error || '', /leak-check-secret/)
  await assert.rejects(auth.testSsh('missing-ssh'), { code: 'UTR-384' })
  await assert.rejects(auth.testMcp('missing-mcp'), { code: 'UTR-091' })
})

test('SharedAuth authorizes secret, ssh, github, and mcp tool calls when chat auth context is present', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-vault-auth-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const authRequests = []
  let decision = false
  const github = { token: async () => 'gho_test_token_123', status: async () => ({ connected: true }), close() {} }
  const auth = new SharedAuth(join(root, 'data'), join(root, 'runtime'), github)
  auth.setAuthorizer(async req => {
    authRequests.push(req)
    return decision
  })
  await auth.listen()
  t.after(() => auth.close())

  auth.addSecret({ name: 'api_key', value: 'sec-123456', description: 'API' })
  auth.addSsh({ name: 'prod', host: '127.0.0.1', port: 1, username: 'ops', authType: 'password', secret: 'ssh-pass' })

  const callBroker = async (lines, readFrames = false) => {
    const sock = createConnection(auth.socketPath)
    sock.setEncoding('utf8')
    await once(sock, 'connect')
    sock.write(lines.join('\n') + '\n')
    let text = ''
    for await (const chunk of sock) text += chunk
    if (readFrames) return text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    return JSON.parse(text)
  }

  // Raw requests without chat auth header pass without triggering authorizer (CLI/shell compatibility).
  const cliToken = await callBroker(['github'])
  assert.equal(cliToken, 'gho_test_token_123')
  assert.equal(authRequests.length, 0)

  // With chat auth header, denied calls fail with UTR-389.
  const header = 'auth ' + JSON.stringify({ chat: 'chat-1', token: 'proof-1' })
  assert.deepEqual(await callBroker([header, 'github ' + JSON.stringify({ detail: 'issue list' })]),
    { error: 'UTR-389: GitHub access denied by user.' })
  assert.deepEqual(await callBroker([header, 'secret-request ' + JSON.stringify({
    name: 'api_key', method: 'GET', url: 'https://api.example.com/v1?k={{SECRET}}',
  })]), { ok: false, status: 403, error: 'UTR-389: Secret request denied by user.' })
  const sshDenied = await callBroker([header, 'ssh-exec ' + JSON.stringify({ name: 'prod', command: 'uptime' })], true)
  assert.match(Buffer.from(sshDenied[0].d, 'base64').toString('utf8'), /UTR-389: SSH access denied/)
  assert.deepEqual(await callBroker([header, 'mcp-authorize ' + JSON.stringify({ server: 'ctx', tool: 'query', args: { q: 'hi' } })]),
    { allowed: false })

  assert.equal(authRequests.length, 4)
  assert.equal(authRequests[0].kind, 'vault:github')
  assert.equal(authRequests[1].kind, 'vault:secret')
  assert.doesNotMatch(authRequests[1].text, /sec-123456/)
  assert.equal(authRequests[2].kind, 'vault:ssh')
  assert.equal(authRequests[3].kind, 'vault:mcp')

  // Allowing unlocks github and mcp-authorize.
  decision = true
  assert.equal(await callBroker([header, 'github ' + JSON.stringify({ detail: 'pr view' })]), 'gho_test_token_123')
  assert.deepEqual(await callBroker([header, 'mcp-authorize ' + JSON.stringify({ server: 'ctx', tool: 'query' })]),
    { allowed: true })

  // Per-chat isolated socket ALWAYS authorizes even when no auth header is sent (or spoofed).
  auth.add({ name: 'local-tool', kind: 'local', command: process.execPath, args: ['-v'] }, 'https://utaru.example')
  const chatSocket = await auth.openChatSocket('chat-isolated-1')
  t.after(() => auth.closeChatSocket('chat-isolated-1'))
  const callChatBroker = async lines => {
    const sock = createConnection(chatSocket.socketPath)
    sock.setEncoding('utf8')
    await once(sock, 'connect')
    sock.write(lines.join('\n') + '\n')
    let text = ''
    for await (const chunk of sock) text += chunk
    return JSON.parse(text)
  }
  decision = false
  authRequests.length = 0
  // No auth line at all — cannot bypass approval!
  assert.deepEqual(await callChatBroker(['github']), { error: 'UTR-389: GitHub access denied by user.' })
  // Spoofed auth line targeting a different chat is ignored — still bound to chat-isolated-1!
  assert.deepEqual(
    await callChatBroker(['auth ' + JSON.stringify({ chat: 'other-chat', token: 'fake' }), 'github']),
    { error: 'UTR-389: GitHub access denied by user.' },
  )
  assert.equal(authRequests.length, 2)
  assert.equal(authRequests[0].chat, 'chat-isolated-1')
  assert.equal(authRequests[1].chat, 'chat-isolated-1')
  // Local MCP lookup on a chat socket instructs the client wrapper to enforce tools/call authorization.
  const localSpec = await callChatBroker(['local local-tool'])
  assert.equal(localSpec.requireAuth, true)

  auth.mayDiscover = (_ctx,key) => key !== 'mcp:local-tool' && key !== 'github'
  assert.deepEqual(await callChatBroker(['local local-tool']), {blocked:true})
  assert.match((await callChatBroker(['github'])).error,/UTR-647/)
  auth.mayDiscover = null

  // Remote MCP tools/call authorization includes the real server name and allow-all signature.
  auth.add({ name: 'n8n', kind: 'remote', url: 'https://mcp.example.com/mcp', bearer: 'mcp-secret' }, 'https://utaru.example')
  decision = false
  authRequests.length = 0
  const remoteSock = createConnection(chatSocket.socketPath)
  remoteSock.setEncoding('utf8')
  await once(remoteSock, 'connect')
  remoteSock.write('remote n8n\n')
  remoteSock.write(JSON.stringify({
    jsonrpc: '2.0',
    id: 42,
    method: 'tools/call',
    params: { name: 'update_workflow', arguments: { id: 'wf-1' } },
  }) + '\n')
  let remoteReply = ''
  await new Promise(resolve => {
    remoteSock.on('data', chunk => {
      remoteReply += chunk
      if (remoteReply.includes('\n')) resolve()
    })
  })
  remoteSock.destroy()
  const remoteJson = JSON.parse(remoteReply.trim())
  assert.equal(remoteJson.id, 42)
  assert.match(remoteJson.error.message, /UTR-389/)
  assert.equal(authRequests.length, 1)
  assert.equal(authRequests[0].kind, 'vault:mcp')
  assert.equal(authRequests[0].title, 'MCP · n8n')
  assert.equal(authRequests[0].signature, 'n8n:update_workflow')
  assert.equal(authRequests[0].allSignature, 'n8n:*')
  assert.match(authRequests[0].text, /^update_workflow\n/)

  auth.closeChatSocket('chat-isolated-1')
})

test('SharedAuth returns a scrubbed JSON-RPC error instead of closing the socket on initial MCP initialize failures', async context => {
  let requests = 0
  const mcpServer = createServer(async (req, res) => {
    requests += 1
    for await (const _ of req) { /* drain */ }
    res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'Rejected token super-secret-n8n-token' }))
  })
  mcpServer.listen(0, '127.0.0.1')
  await once(mcpServer, 'listening')
  context.after(() => { mcpServer.closeAllConnections(); mcpServer.close() })

  const root = mkdtempSync(join(tmpdir(), 'utaru-mcp-init-fail-'))
  context.after(() => rmSync(root, { force: true, recursive: true }))
  const auth = new SharedAuth(join(root, 'data'), join(root, 'runtime'), { close() {} })
  auth.add({ name: 'n8n', kind: 'remote', url: `http://127.0.0.1:${mcpServer.address().port}/mcp`, bearer: 'super-secret-n8n-token' }, 'https://utaru.example')
  await auth.listen()
  context.after(() => auth.close())

  const sock = createConnection(auth.socketPath)
  sock.setEncoding('utf8')
  await once(sock, 'connect')
  context.after(() => sock.destroy())
  sock.write('remote n8n\n')
  sock.write(JSON.stringify({
    jsonrpc: '2.0', id: 0, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codex', version: '1' } },
  }) + '\n')

  let reply = ''
  await new Promise((resolve, reject) => {
    sock.on('data', chunk => {
      reply += chunk
      if (reply.includes('\n')) resolve()
    })
    sock.once('close', () => reject(new Error('Socket closed before JSON-RPC error reply')))
    sock.once('error', reject)
  })
  const parsed = JSON.parse(reply.trim())
  assert.equal(parsed.id, 0)
  assert.equal(parsed.error.code, -32000)
  assert.match(parsed.error.message, /^UTR-094:/)
  assert.match(parsed.error.message, /\[REDACTED\]/)
  assert.doesNotMatch(parsed.error.message, /super-secret-n8n-token/)
  assert.equal(requests, 1)
})

test('RemoteMcp attaches MCP-Protocol-Version header from non-initialize request bodies like server/discover', async context => {
  const seen = []
  const remote = new RemoteMcp({
    name: 'n8n',
    url: 'https://mcp.example/endpoint',
    bearer: 'secret-token',
  }, () => {}, async (url, init) => {
    const headers = new Headers(init?.headers)
    seen.push({
      method: init?.method,
      protoHeader: headers.get('mcp-protocol-version'),
    })
    return new Response(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: { serverInfo: { name: 'n8n', version: '1' } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  })
  context.after(() => remote.close())
  const transport = remote.transport()
  await transport.start()
  context.after(() => transport.close())
  await transport.send({
    jsonrpc: '2.0',
    id: 1,
    method: 'server/discover',
    params: { protocolVersion: '2026-07-28' },
  })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].protoHeader, '2026-07-28')
})
