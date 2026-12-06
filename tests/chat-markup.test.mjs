import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { chromium } from 'playwright-core'

const executablePath = [chromium.executablePath(), '/usr/local/bin/chromium', '/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync)

test('renders rich chat markup and sanitizes HTML before inserting it', { skip: !executablePath }, async t => {
  const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.route('http://utaru-markup.test/', route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }))
  await page.goto('http://utaru-markup.test/')
  for (const script of ['node_modules/marked/lib/marked.umd.js', 'node_modules/dompurify/dist/purify.min.js', 'terminal/ui/chat-markup.js']) {
    await page.addScriptTag({ path: fileURLToPath(new URL('../' + script, import.meta.url)) })
  }
  const markup = [
    '# Heading', '', '> A *quoted* line.', '', '- Parent', '  - [x] Child', '', '~~Old~~ [new][ref]', '', '[ref]: https://example.com/',
    '', '| Label | Value |', '| --- | ---: |', '| Example | \x60x|y\x60 |',
    '', '\x60\x60\x60text', '<details>Literal code</details>', '\x60\x60\x60',
    '', '<details open><summary>More</summary><kbd>Enter</kbd></details>', '',
    '<form><input type="text"></form><p style="color: red" class="action" id="open-settings">Safe text</p>',
    '<img src="/api/state" alt="Unavailable"><script type="application/json">{}</script>',
  ].join('\n')
  await page.evaluate(text => {
    document.querySelector('main').append(window.UtaruChatMarkup(text, code => {
      const button = document.createElement('button')
      button.textContent = code
      return button
    }))
  }, markup)
  assert.equal(await page.locator('h1').textContent(), 'Heading')
  assert.equal(await page.locator('blockquote em').textContent(), 'quoted')
  assert.equal(await page.locator('li li input').isDisabled(), true)
  assert.equal(await page.locator('li li input').isChecked(), true)
  assert.equal(await page.locator('del').textContent(), 'Old')
  assert.equal(await page.locator('a').getAttribute('rel'), 'noopener noreferrer')
  assert.equal(await page.locator('td[align=right] code').textContent(), 'x|y')
  assert.equal(await page.locator('.web-code-block button').textContent(), '<details>Literal code</details>')
  assert.equal(await page.locator('details[open] kbd').textContent(), 'Enter')
  assert.equal(await page.locator('main :is(script, form, input[type=text], #open-settings, .action, p[style], img[src])').count(), 0)
})
