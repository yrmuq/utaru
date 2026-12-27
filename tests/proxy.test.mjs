import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { proxyRequest } from '../scripts/proxy-client.mjs'

test('Xray profiles, subscriptions, routing, failure recovery and persistence', () => {
  execFileSync('python3', ['-B', 'tests/proxy_test.py'], {
    env: { ...process.env, PYTHONPATH: resolve('scripts/proxy') },
  })
})

test('only the private notification monitor receives proxy event identifiers', async t => {
  const root = mkdtempSync(join(tmpdir(), 'proxy-test-'))
  const path = join(root, 'test.sock')
  const server = createServer(client => client.once('data', data => {
    const { action } = JSON.parse(data)
    client.end(JSON.stringify(action === 'status' ? { phase: 'online', events: [1] } : { error: 'UTR-631' }))
  }))
  await new Promise(resolve => server.listen(path, resolve))
  t.after(() => { server.close(); rmSync(root, { force: true, recursive: true }) })
  assert.deepEqual(await proxyRequest({ action: 'status' }, path), { phase: 'online' })
  assert.deepEqual((await proxyRequest({ action: 'status' }, path, true)).events, [1])
  await assert.rejects(proxyRequest({ action: 'save' }, path), { code: 'UTR-631' })
})
