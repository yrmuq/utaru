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

  await page.addScriptTag({ path: fileURLToPath(new URL('../terminal/ui/chat-files.js', import.meta.url)) })
  await page.evaluate(() => {
    const main = document.querySelector('main')
    main.replaceChildren(window.UtaruChatMarkup(
      '![one](sandbox:/projects/A%20B/first.png) ![two](./second.jpg) [demo](review/concept.html)', null, 'A B'))
    window.UtaruChatFiles(String).bindImages(main)
  })
  assert.equal(await page.locator('main a').getAttribute('href'), 'http://utaru-markup.test/projects/A%20B/review/concept.html')
  assert.deepEqual(await page.locator('main img').evaluateAll(imgs => imgs.map(img => new URL(img.src).pathname)),
    ['/projects/A%20B/first.png', '/projects/A%20B/second.jpg'])
  await page.locator('main img').first().press('Enter')
  assert.match(await page.locator('.photo-caption').innerText(), /1 \/ 2 · one/)
  await page.keyboard.press('ArrowRight')
  assert.match(await page.locator('.photo-caption').innerText(), /2 \/ 2 · two/)
  assert.match(await page.locator('dialog a').getAttribute('href'), /second\.jpg$/)
  await page.keyboard.press('Escape')
  await page.locator('dialog').waitFor({ state: 'hidden' })

  await page.evaluate(() => {
    document.querySelector('main').replaceChildren(window.UtaruChatMarkup(
      '[archive](/shared/public/file.zip) [report](sandbox:/shared/public/sub/a%20b.pdf?download) ![photo](file:///shared/public/photo.png) [private](/shared/private/A/key)', null, 'A B'))
  })
  assert.deepEqual(await page.locator('main a[href]').evaluateAll(links => links.map(a => a.href)), [
    'http://utaru-markup.test/shared/public/file.zip', 'http://utaru-markup.test/shared/public/sub/a%20b.pdf?download',
  ])
  assert.equal(await page.getByText('private', { exact: true }).getAttribute('href'), null)
  assert.equal(await page.locator('main img').getAttribute('src'), 'http://utaru-markup.test/shared/public/photo.png')

  // Russian letter lists nest under numbered questions, ignore single initials, and collapse extra blank lines.
  await page.evaluate(() => {
    const sample = [
      '1. Выбери вариант?',
      'А. ⭐ Первый вариант',
      'Б. Второй вариант',
      '',
      '',
      '',
      'А. С. Пушкин писал стихи.',
      '',
      '```txt',
      'А. Внутри кода',
      'Б. Не трогать',
      '```',
    ].join('\n')
    document.querySelector('main').replaceChildren(window.UtaruChatMarkup(sample, () => document.createElement('button')))
  })
  assert.deepEqual(await page.locator('ol > li > ol.ru-letter-list .ru-letter-marker').allTextContents(), ['А.', 'Б.'])
  assert.deepEqual(await page.locator('ol > li > ol.ru-letter-list .ru-letter-body').allTextContents(), ['⭐ Первый вариант', 'Второй вариант'])
  assert.equal(await page.locator('main > p').textContent(), 'А. С. Пушкин писал стихи.')
  assert.match(await page.locator('main pre code').textContent(), /А\. Внутри кода\nБ\. Не трогать/)

  // User messages preserve YAML/compose indentation without turning 4+ spaces into indented code blocks.
  await page.evaluate(() => {
    const compose = [
      '\uFEFF  services:',
      '\u00A0\u00A0\u00A0\u00A0app:',
      '      image: nginx',
      '      ports:',
      '        - "8080:80"',
      '',
      '1. Задача',
      '   - Подпункт',
    ].join('\n')
    document.querySelector('main').replaceChildren(
      window.UtaruChatMarkup(compose, () => document.createElement('button'), undefined, { preserveLeadingWhitespace: true }),
    )
  })
  assert.equal(await page.locator('main pre').count(), 0)
  assert.deepEqual(
    await page.locator('main .web-indent').allTextContents(),
    ['  ', '    ', '      ', '      ', '        '],
  )
  assert.equal(await page.locator('main ol > li > ul > li').textContent(), 'Подпункт')
})
