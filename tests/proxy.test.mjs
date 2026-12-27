import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { proxyRequest } from '../scripts/proxy-client.mjs'
import { chromium } from 'playwright-core'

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

test('proxy settings show the failed check, ignore late edits and connect the saved profile', async t => {
  const executablePath = [chromium.executablePath(), '/usr/local/bin/chromium', '/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync)
  if (!executablePath) return t.skip('Chromium unavailable')
  const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.setContent('<html lang="en"><dialog open><div id="proxy"></div></dialog></html>')
  await page.addScriptTag({ path: resolve('terminal/ui/proxy.js') })
  await page.evaluate(async () => {
    const element = (tag, cls, label = '') => {
      const node = document.createElement(tag)
      node.className = cls
      node.textContent = label
      return node
    }
    const control = (label, title, action, cls) => Object.assign(element('button', cls, label), { title, onclick: action })
    const model = { phase: 'failed', desired: 'one', problem: 'UTR-636', problemKind: 'tls', version: 'v1',
      profiles: [{ name: 'first', id: 'one', checked: 1, failed: true, problemKind: 'tls', protocol: 'socks' }],
      subscriptions: [], logs: [], settings: { block: true } }
    window.delayedEdit = Promise.withResolvers()
    const api = async (_, { action, id }) => {
      if (action === 'inspect') return delayedEdit.promise
      if (action === 'connect') window.connected = id
      if (action === 'save') {
        model.profiles.push({ id: 'saved', name: 'second', protocol: 'socks' }, { id: 'other', name: 'third', protocol: 'socks' })
        return { ...model, savedId: 'saved' }
      }
      return model
    }
    await UtaruProxy({ api, t: String, errorText: String, element, control, root: document.getElementById('proxy') }).open()
  })
  assert.match(await page.locator('.proxy-status-slot .plugin-error').textContent(), /UTR-636.*1427/)
  assert.ok(await page.locator('.proxy-card button[title="1004"]').isVisible())
  await page.locator('button[title="597"]').click()
  await page.locator('button[title="1002"]').click()
  await page.locator('input[aria-label="823"]').fill('second')
  await page.evaluate(() => delayedEdit.resolve({ fields: {}, type: 'socks', name: 'first' }))
  assert.equal(await page.locator('input[aria-label="823"]').inputValue(), 'second')
  await page.locator('.proxy-editor button[title="1004"]').click()
  await page.waitForFunction(() => window.connected)
  assert.equal(await page.evaluate(() => window.connected), 'saved')
})
