import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright-core'
import { projectFile } from '../scripts/project-files.mjs'

const executablePath = [chromium.executablePath(), '/usr/local/bin/chromium', '/usr/bin/chromium'].find(existsSync)

async function fixture(t) {
  const projects = mkdtempSync(join(tmpdir(), 'utaru-preview-'))
  const folder = join(projects, 'ArchiveScout', 'review')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'concept.html'), '<link rel="stylesheet" href="style.css"><button>ok</button><img src="тест 1.png"><script src="app.js"></script>')
  writeFileSync(join(folder, 'app.js'), `document.querySelector('button').onclick = () => {
    let isolated = 0
    try { parent.document.body } catch { isolated++ }
    try { localStorage.getItem('key') } catch { isolated++ }
    try { document.cookie } catch { isolated++ }
    document.querySelector('button').textContent = String(isolated)
  }`)
  writeFileSync(join(folder, 'style.css'), 'button{color:rgb(100, 50, 23)}')
  writeFileSync(join(folder, 'тест 1.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0uUAAAAASUVORK5CYII=', 'base64'))
  writeFileSync(join(folder, 'данные.txt'), '<script>example</script>')
  writeFileSync(join(folder, 'file.zip'), 'archive')
  writeFileSync(join(folder, '.env'), 'private')
  symlinkSync(join(folder, '.env'), join(folder, 'link'))
  symlinkSync(folder, join(folder, 'dir'))
  linkSync(join(folder, '.env'), join(folder, 'alias'))
  mkdirSync(join(folder, 'sub'))
  writeFileSync(join(folder, 'sub', 'отчёт 1.txt'), 'result')
  const state = { projects, project(name) {
    if (!existsSync(join(projects, name))) throw Object.assign(Error(), { code: 'UTR-014' })
  } }
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname)
    if (path === '/ui/preview.js' || path === '/ui/i18n.js') {
      response.setHeader('Content-Type', 'text/javascript')
      return response.end(readFileSync('terminal' + path))
    }
    try { projectFile(request, response, path, state, { exchange: folder, uploads: { root: projects } }) }
    catch (error) { response.writeHead(404).end(error.code) }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(projects, { recursive: true, force: true }) })
  return `http://127.0.0.1:${server.address().port}/projects/ArchiveScout%20/review/`
}

test('project files support encoded paths and reject links, hidden files and directories', async t => {
  const base = await fixture(t)
  for (const path of ['link', 'dir/concept.html', '.env', '%2eenv', '%2e%2e%2fother', '']) {
    assert.equal((await fetch(base + path)).status, 404, path)
  }
  const file = await fetch(base + 'данные.txt')
  assert.match(file.headers.get('content-type'), /text\/plain/)
  assert.equal(await file.text(), '<script>example</script>')
  for (const name of ['file.zip', 'concept.html?download']) {
    assert.match((await fetch(base + name)).headers.get('content-disposition'), /^attachment/)
  }
})

test('shared files use the exchange root and keep the authenticated file viewer restrictions', async t => {
  const base = new URL('/shared/public/', await fixture(t))
  assert.equal((await fetch(new URL('/shared/private/sub/отчёт%201.txt', base))).status, 404)
  assert.equal((await fetch(new URL('/shared/%70rivate/sub/отчёт%201.txt', base))).status, 404)
  assert.equal(await (await fetch(new URL('/shared/file.zip', base))).text(), 'archive')
  for (const path of ['link', 'alias', 'dir/concept.html', '.env', '%2eenv', '%2e%2e%2fother', 'sub', '']) {
    assert.equal((await fetch(new URL(path, base))).status, 404, path)
  }
  const file = await fetch(new URL('sub/отчёт 1.txt', base))
  assert.equal(await file.text(), 'result')
  assert.match(file.headers.get('content-disposition'), /^inline/)
  for (const name of ['file.zip', 'concept.html?download', 'sub/отчёт 1.txt?download']) {
    assert.match((await fetch(new URL(name, base))).headers.get('content-disposition'), /^attachment/)
  }
  assert.equal(await (await fetch(new URL('/uploads/ArchiveScout/review/file.zip', base))).text(), 'archive')
})

test('interactive HTML can load local CSS, JS and images without inheriting the Utaru origin', { skip: !executablePath }, async t => {
  const base = await fixture(t)
  const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(4000)
  for (const path of [base + 'concept.html', new URL('/shared/concept.html', base).href, new URL('/shared/public/concept.html', base).href]) {
    await page.goto(path)
    const preview = page.frameLocator('iframe')
    const button = preview.locator('button')
    await button.click()
    assert.equal(await button.textContent(), '3')
    assert.equal(await button.evaluate(el => getComputedStyle(el).color), 'rgb(100, 50, 23)')
    assert.equal(await preview.locator('img').evaluate(el => el.naturalWidth), 1)
  }
})
