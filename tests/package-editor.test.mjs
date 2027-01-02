import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { chromium } from 'playwright-core'

const executablePath = [chromium.executablePath(), '/usr/local/bin/chromium', '/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync)

test('package editor preserves edits while loading, switching files and saving', { skip: !executablePath }, async t => {
  const bundle = execFileSync('npm', ['run', '--silent', 'build:editor'], { maxBuffer: 2_000_000 })
  const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(7000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const load = Promise.withResolvers()
  let fail = false
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.hostname !== 'test.invalid') return route.abort()
    if (url.pathname === '/') return route.fulfill({
      contentType: 'text/html',
      body: '<main style="--interface-scale:1"><div class="plugin-list"><div class="plugin-card"></div></div></main>',
    })
    if (url.pathname === '/vendor/codemirror.js' && !fail) {
      await load.promise
      return route.fulfill({ contentType: 'application/javascript', body: bundle })
    }
    return route.abort()
  })
  const open = async readOnly => {
    await page.goto('http://test.invalid/')
    await page.addStyleTag({ path: 'terminal/plugins.css' })
    await page.addScriptTag({ path: 'terminal/ui/packages.js' })
    await page.evaluate(readOnly => {
      const element = (tag, cls = '', text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text })
      const root = document.querySelector('main')
      const ui = window.UtaruPackages({
        root, kind: 'skills', element, t: String, refresh() {}, errorText: String,
        control(label, title, onclick, cls) { return Object.assign(element('button', cls, label), { title, onclick }) },
        async api(_, request) {
          if (request.action === 'save') { window.saved = request; return { version: 'next' } }
          return { version: 'current', files: [
            { path: 'SKILL.md', data: btoa('# Title\r\n') },
            { path: 'script.py', data: btoa('print(1)') },
            { path: 'binary', data: btoa('\0') },
          ] }
        },
      })
      ui.configure({ readOnly, items: [] })
      ui.decorate({ id: 'example' }, root.querySelector('.plugin-card'))
    }, readOnly)
    await page.locator('.plugin-card button').first().click()
  }
  const area = page.locator('.package-plain')
  const editor = page.locator('.cm-content')
  const choose = path => page.locator('.package-file[title="' + path + '"]').click()
  await open(false)
  await area.fill('# Новый текст\n')
  load.resolve()
  await editor.waitFor()
  assert.equal(await editor.getAttribute('aria-label'), 'SKILL.md')
  assert.equal(await editor.locator('.cm-line').first().textContent(), '# Новый текст')
  await choose('script.py')
  await editor.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' # edited')
  await choose('binary')
  assert.equal(await editor.count(), 0)
  assert.equal(await area.isHidden(), true)
  await choose('SKILL.md')
  await editor.press('Control+s')
  const saved = await page.evaluate(() => window.saved)
  assert.equal(saved.version, 'current')
  const contents = path => Buffer.from(saved.files.find(f => f.path === path).data, 'base64').toString()
  assert.equal(contents('SKILL.md'), '# Новый текст\r\n')
  assert.equal(contents('script.py'), 'print(1) # edited')
  assert.equal(contents('binary'), '\0')
  await page.locator('.package-head button').click()
  await page.locator('.package-editor').waitFor({ state: 'detached' })

  await open(true)
  assert.equal(await editor.getAttribute('contenteditable'), 'false')
  assert.equal(await page.locator('.package-editor .package-save').isHidden(), true)

  fail = true
  await open(false)
  await page.locator('.package-editor-status.plugin-error').waitFor()
  await area.fill('plain')
  await area.press('Control+s')
  assert.equal(await page.evaluate(() => atob(window.saved.files[0].data)), 'plain')
  assert.deepEqual(errors, [])
})
