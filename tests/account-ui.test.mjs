import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { chromium } from 'playwright-core'

test('account and recovery menus stay interactive in dialogs and quota errors can be copied after login', async t => {
  const executablePath = [chromium.executablePath(), '/usr/local/bin/chromium', '/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync)
  if (!executablePath) return t.skip('Chromium unavailable')
  const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] })
  t.after(() => browser.close())
  const page = await browser.newPage({ locale: 'ru-RU', serviceWorkers: 'block', permissions: ['clipboard-read', 'clipboard-write'] })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const account = { id: 'one', label: 'Test', provider: 'codex', signedIn: false }
  const state = { profiles: [account], projects: [], projectLists: [], sessions: [], jobs: [], pending: [],
    unavailable: [], remote: [], releases: [], preferences: { chatView: 'utaru' } }
  const projects = Array.from({ length: 32 }, (_, i) => 'Проект с длинным названием ' + i)
  const issue = { profile: 'one', provider: 'codex', id: 'lost', title: 'История' }
  const quota = { windows: [], issue: 'network', unavailable: true, retryAt: Date.now() + 600_000, detail: 'RPC -32603: connection reset' }
  let reads = 0
  const restored = []
  const vendor = {
    'marked.js': 'marked/lib/marked.umd.js', 'purify.js': 'dompurify/dist/purify.min.js',
    'xterm.js': '@xterm/xterm/lib/xterm.js', 'fit.js': '@xterm/addon-fit/lib/addon-fit.js',
  }
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname
    if (!path.startsWith('/api/')) {
      const file = path === '/' ? 'terminal/index.html' : path.startsWith('/vendor/') ? 'node_modules/' + vendor[path.slice(8)]
        : path.startsWith('/languages/') ? path.slice(1) : 'terminal' + path
      return existsSync(file) ? route.fulfill({ path: file }) : route.abort()
    }
    if (path === '/api/auth/status') return route.fulfill({ json: { authenticated: true } })
    if (path === '/api/state') return route.fulfill({ json: state })
    if (path === '/api/usage/one') {
      reads++
      return route.fulfill({ json: quota })
    }
    if (path === '/api/recovery') return route.fulfill({ json: { projects, issues: [issue] } })
    if (path === '/api/recovery/fix') restored.push(route.request().postDataJSON())
    return route.fulfill({ json: {} })
  })
  await page.goto('http://localhost/')
  await page.waitForFunction(() => snapshot.profiles.length === 1)
  assert.equal(reads, 0)
  async function editAccount() {
    await page.locator('.account-header').hover()
    await page.locator('.account-more[data-account="one"]').click()
    assert.deepEqual(await page.locator('#account-menu button').evaluateAll(buttons => buttons.map(b => b.id)),
      ['edit-account', 'account-storage', 'move-account-up', 'move-account-down'])
    await page.locator('#edit-account').click()
    assert.ok(await page.locator('#dialog .account-ops .delete').isVisible())
    assert.equal(await page.locator('#dialog .account-ops .logout').isVisible(), account.signedIn)
  }
  await editAccount()
  await page.locator('#dialog-close').click()
  account.signedIn = true
  await page.evaluate(() => refresh())
  for (const action of ['logout', 'delete']) {
    await editAccount()
    await page.locator('#dialog .account-ops .' + action).click()
    assert.ok(await page.locator('#dialog-save.danger').isVisible())
    assert.equal(await page.locator('#dialog input[name="confirm"]').isVisible(), action === 'delete')
    await page.locator('#dialog-cancel').click()
  }
  await page.locator('[data-usage-issue]').click()
  assert.ok(await page.locator('#usage-issue-retry').isDisabled())
  assert.match(await page.locator('#usage-next-time').textContent(), /\d+:\d+/)
  await page.locator('#usage-issue-copy').click()
  await page.locator('#usage-issue-copy[data-copied]').waitFor()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  assert.equal(copied, ['network', await page.locator('#usage-issue-text').textContent(), quota.detail].join('\n'))
  await page.locator('[data-usage-issue]').click()
  for (const [theme, width, scale] of [['dark', 1100, 100], ['light', 600, 80], ['silver', 390, 150]]) {
    await page.setViewportSize({ width, height: 680 })
    await page.evaluate(({ theme, scale }) => {
      document.documentElement.dataset.theme = theme
      document.documentElement.style.setProperty('--interface-scale', scale / 100)
      accountForm()
    }, { theme, scale })
    const provider = page.locator('#dialog .edit-provider[data-key=codex]')
    const grok = page.locator('#dialog .edit-provider[data-key=grok]')
    await grok.click()
    assert.equal(await grok.getAttribute('aria-pressed'), 'true')
    assert.equal(await page.evaluate(() => new FormData(document.querySelector('#dialog form')).get('provider')), 'grok')
    assert.ok(await grok.evaluate(button => button.scrollWidth <= button.clientWidth + 1))
    await grok.press('ArrowLeft')
    assert.equal(await provider.getAttribute('aria-pressed'), 'true')
    await provider.press('End')
    assert.equal(await grok.getAttribute('aria-pressed'), 'true')
    await provider.click()
    assert.equal(await provider.getAttribute('aria-pressed'), 'true')
    assert.equal(await page.locator('#dialog .edit-provider[data-key=antigravity]').getAttribute('aria-pressed'), 'false')
    assert.equal(await page.evaluate(() => new FormData(document.querySelector('#dialog form')).get('provider')), 'codex')
    await page.locator('#dialog-close').click()
    await page.evaluate(() => openRecoveryDialog())
    await page.locator('.recovery-controls .ui-menu-trigger').click()
    const menu = page.locator('#recovery-dialog .ui-menu-list.open')
    const bounds = await menu.boundingBox()
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width && bounds.y >= 0 && bounds.y + bounds.height <= 680, JSON.stringify(bounds))
    await menu.evaluate(list => { list.scrollTop = list.scrollHeight })
    await menu.locator('.ui-menu-opt').last().click()
    assert.equal(await page.locator('.recovery-controls .ui-menu-val').textContent(), projects.at(-1) + ' · ' + await page.evaluate(() => t(17)))
    await page.locator('.recovery-controls .primary').click()
    await page.locator('#recovery-dialog-empty').waitFor()
    assert.deepEqual(restored.at(-1), { profile: 'one', id: 'lost', kind: 'chat', project: projects.at(-1) })
    await page.locator('#recovery-dialog-close').click()
  }
  assert.equal(reads, 1)
  assert.deepEqual(errors, [])
})
