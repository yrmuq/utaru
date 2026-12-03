import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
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
