import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { chromium } from 'playwright-core'

test('browser edits stay in Utaru through failures, reconnects and forks', async t => {
  const executablePath = [chromium.executablePath(), '/usr/local/bin/chromium', '/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync)
  if (!executablePath) return t.skip('Chromium unavailable')
  const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] })
  t.after(() => browser.close())
  const page = await browser.newPage({ locale: 'ru-RU', serviceWorkers: 'block' })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const vendor = {
    'marked.js': 'marked/lib/marked.umd.js', 'purify.js': 'dompurify/dist/purify.min.js',
    'xterm.js': '@xterm/xterm/lib/xterm.js', 'fit.js': '@xterm/addon-fit/lib/addon-fit.js',
  }
  const session = { id: 'web', view: 'utaru', profile: 'account', project: 'example', mode: 'resume', chat: 'original', status: 'idle' }
  const cli = { ...session, id: 'console', view: 'cli' }
  const state = {
    profiles: [{ id: session.profile, provider: 'codex', label: 'Test', signedIn: true }],
    projects: [{ name: session.project, profile: session.profile, chats: [] }],
    sessions: [session], projectLists: [], pending: [], unavailable: [], jobs: [], remote: [], releases: [],
    preferences: { chatView: 'utaru' },
  }
  const posts = []
  let edit = Promise.withResolvers()
  await page.route('**/*', async route => {
    const path = new URL(route.request().url()).pathname
    if (!path.startsWith('/api/')) {
      const file = path === '/' ? 'terminal/index.html' : path.startsWith('/vendor/') ? 'node_modules/' + vendor[path.slice(8)]
        : path.startsWith('/languages/') ? path.slice(1) : 'terminal' + path
      return existsSync(file) ? route.fulfill({ path: file }) : route.abort()
    }
    const body = route.request().postDataJSON()
    if (body) posts.push({ path, body })
    if (path === '/api/auth/status') return route.fulfill({ json: { authenticated: true } })
    if (path === '/api/appearance') return route.fulfill({ json: { fonts: [], themes: [], sounds: [] } })
    if (path.startsWith('/api/usage/')) return route.fulfill({ json: { windows: [], at: Date.now() } })
    if (path === '/api/state') return route.fulfill({ json: state })
    if (path === '/api/chat/edit') return route.fulfill(await edit.promise)
    if (path === '/api/chat/fork') return route.fulfill({ json: { ...session, chat: 'branch' } })
    if (path === '/api/sessions/start') {
      const started = { ...body, id: 'fork', status: 'idle', view: body.view ?? 'cli' }
      state.sessions.push(started)
      return route.fulfill({ json: started })
    }
    return route.fulfill({ json: {} })
  })
  await page.routeWebSocket('**/*', ws => {
    const info = state.sessions.find(item => ws.url().endsWith('/' + item.id))
    ws.send(JSON.stringify({ type: 'web-chat', full: true, info, settings: { canFork: true }, items: [
      { role: 'user', id: 'q', text: 'Original', editTurn: 'turn1' },
      { role: 'agent', id: 'a', text: 'Answer', forkTurn: 'turn1' },
      { role: 'user', id: 'later', text: 'More', editTurn: 'turn2' },
    ] }))
  })
  await page.goto('http://utaru.test/')
  await page.waitForFunction(() => snapshot.sessions.length === 1)
  await page.evaluate(() => showSession(snapshot.sessions[0]))
  const pencil = page.locator('.web-message-edit').first()
  const field = page.locator('#web-chat-edit textarea')
  const submit = page.locator('#web-chat-edit button[type=submit]')
  await pencil.click()
  await field.fill('Edited')
  await submit.click()
  assert.equal(await field.isVisible(), true)
  assert.equal(await submit.isDisabled(), true)
  state.sessions = [cli]
  await page.evaluate(() => refresh())
  edit.resolve({ status: 502, json: { code: 'UTR-337' } })
  await page.locator('#web-chat-edit [role=alert]').waitFor()
  assert.equal(await field.inputValue(), 'Edited')
  assert.equal(await page.evaluate(() => active), 'web')
  assert.deepEqual(posts.filter(p => p.path.startsWith('/api/chat/')), [
    { path: '/api/chat/edit', body: { id: 'web', itemId: 'q', latest: 'later', text: 'Edited' } },
  ])
  state.sessions = [session]
  await page.evaluate(() => refresh())
  await page.locator('#web-chat-edit footer button[type=button]').click()
  edit = Promise.withResolvers()
  await page.evaluate(() => { pendingChatSwitch = { id: active, view: 'cli', remember: true } })
  await pencil.click()
  assert.equal(await page.evaluate(() => pendingChatSwitch), null)
  await field.fill('Updated')
  edit.resolve({ json: { ok: true } })
  await submit.click()
  await field.waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => activeSession().view), 'utaru')
  await page.locator('.web-message-fork').click()
  await page.waitForFunction(() => active === 'fork')
  assert.equal(await page.evaluate(() => activeSession().view), 'utaru')
  assert.deepEqual(posts.filter(p => p.path === '/api/sessions/start').map(p => p.body),
    [{ profile: 'account', project: 'example', mode: 'resume', chat: 'branch', view: 'utaru' }])
  assert.ok(!posts.some(p => p.path === '/api/chats/view'))
  assert.deepEqual(errors, [])
})
