import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { chromium } from 'playwright-core'

const vendor = {
  'marked.js': 'marked/lib/marked.umd.js', 'purify.js': 'dompurify/dist/purify.min.js',
  'xterm.js': '@xterm/xterm/lib/xterm.js', 'fit.js': '@xterm/addon-fit/lib/addon-fit.js',
  'xterm.css': '@xterm/xterm/css/xterm.css',
}

function delayed() {
  const started = Promise.withResolvers()
  const response = Promise.withResolvers()
  return {
    handle: body => { started.resolve(body); return response.promise },
    started: started.promise,
    reply: (json, status = 200) => response.resolve({ json, status }),
  }
}

async function setup(browser, t) {
  const page = await browser.newPage({ locale: 'ru-RU', serviceWorkers: 'block' })
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', error => errors.push(error.stack))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  const sessions = ['A', 'B', 'C'].map(id => ({
    id, chat: id, project: 'sample', profile: 'one', status: 'idle', view: 'utaru', mode: 'resume',
  }))
  const state = {
    profiles: [{ id: 'one', provider: 'codex', label: 'Test' }, { id: 'two', provider: 'codex', label: 'Second' }],
    projects: [{ name: 'sample', profile: 'one', chats: [] }],
    sessions, projectLists: [], pending: [], unavailable: [], jobs: [], remote: [], releases: [],
    preferences: { chatView: 'utaru' },
  }
  const handlers = {
    '/auth/status': () => ({ json: { authenticated: true } }),
    '/appearance': () => ({ json: { fonts: [], themes: [], sounds: [] } }),
    '/state': () => ({ json: state }),
    '/github/projects': () => ({ json: { repos: [] } }),
  }
  const posts = []
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.hostname !== 'test.invalid') return route.abort()
    const path = url.pathname
    if (!path.startsWith('/api/')) {
      const file = path === '/' ? 'terminal/index.html' : path.startsWith('/vendor/') ? 'node_modules/' + vendor[path.slice(8)]
        : path.startsWith('/languages/') ? path.slice(1) : 'terminal' + path
      return existsSync(file) ? route.fulfill({ path: file }) : route.abort()
    }
    const body = route.request().postDataJSON()
    const endpoint = path.slice(4)
    if (body) posts.push({ endpoint, body })
    if (endpoint.startsWith('/usage/')) return route.fulfill({ json: { windows: [], at: Date.now() } })
    const response = await handlers[endpoint]?.(body, url.searchParams)
    await route.fulfill(response ?? { json: {} })
  })
  const sockets = []
  await page.routeWebSocket('**/*', socket => {
    const info = sessions.find(item => socket.url().endsWith('/' + item.id))
    const entry = { id: info.id, messages: [] }
    sockets.push(entry)
    socket.onMessage(message => entry.messages.push(JSON.parse(message)))
    socket.send(JSON.stringify({
      type: 'web-chat', full: true, info, items: [],
      settings: { attachments: { text: true }, commands: [] },
    }))
  })
  await page.goto('http://test.invalid/')
  await page.waitForFunction(() => snapshot.sessions.length === 3)
  await page.evaluate(() => selectSession('A'))
  await page.waitForFunction(() => webChat.status() === 'idle')
  return { page, handlers, state, posts, sockets }
}

async function assertRowGaps(rows) {
  const gaps = await rows.evaluateAll(items => {
    const rects = items.map(el => el.getBoundingClientRect()).filter(rect => rect.height)
    return rects.slice(1).map((rect, i) => rect.top - rects[i].bottom)
  })
  assert.ok(gaps.length && gaps.every(px => px >= 3), `${rows} gaps in pixels: ${gaps}`)
}

test('browser operations remain attached to their original chats and dialogs', { timeout: 180_000 }, async t => {
  const executablePath = [chromium.executablePath(), '/usr/local/bin/chromium', '/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync)
  if (!executablePath) return t.skip('Chromium unavailable')
  const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] })
  t.after(() => browser.close())

  await t.test('web motion keeps the sidebar usable and respects both reduced motion controls', async t => {
    const { page } = await setup(browser, t)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    const edge = page.locator('#sidebar-resizer')
    await edge.hover()
    assert.deepEqual(await edge.evaluate(el => [getComputedStyle(el).backgroundColor, getComputedStyle(el).cursor]),
      ['rgba(0, 0, 0, 0)', 'col-resize'])
    const toggle = () => page.evaluate(async () => {
      const drawer = document.getElementById('sidebar')
      document.getElementById('sidebar-toggle-btn').click()
      const animations = drawer.getAnimations()
      const sliding = animations.some(animation => animation.transitionProperty === 'translate')
      // The final display:none can cancel the last frame of the outgoing slide.
      await Promise.allSettled(animations.map(animation => animation.finished))
      return [sliding, drawer.inert, drawer.offsetWidth > 0]
    })
    const slide = await page.evaluate(() => CSS.supports('transition-behavior: allow-discrete'))
    assert.deepEqual(await toggle(), [slide, true, false])
    assert.deepEqual(await toggle(), [slide, false, true])
    const entrances = () => page.evaluate(async () => {
      const names = []
      for (const id of ['sidebar-mode-menu', 'settings-dialog']) {
        const el = document.getElementById(id)
        if (el.popover) document.getElementById('sidebar-title').click()
        else openSettingsDialog('main')
        const animations = el.getAnimations()
        names.push(...animations.map(a => a.animationName).filter(Boolean))
        await Promise.all(animations.map(a => a.finished))
        const box = el.getBoundingClientRect()
        if (el.popover) el.hidePopover()
        else el.close()
        if (el.offsetWidth && (el.offsetWidth !== box.width || el.offsetHeight !== box.height)) {
          throw new Error(id + ' changed size while closing')
        }
        await Promise.allSettled(el.getAnimations().map(a => a.finished))
      }
      return names
    })
    assert.deepEqual(await entrances(), ['menu-in', 'window-in'])
    for (const system of [true, false]) {
      await page.emulateMedia({ reducedMotion: system ? 'reduce' : 'no-preference' })
      if (!system) await page.evaluate(() => { document.documentElement.dataset.prefMotion = 'off' })
      assert.deepEqual(await toggle(), [false, true, false])
      assert.deepEqual(await toggle(), [false, false, true])
      assert.deepEqual(await entrances(), [])
    }
  })

  await t.test('Free and Turbo shields share the warning color across web themes', async t => {
    const { page } = await setup(browser, t)
    for (const current of ['never', 'turbo']) {
      await page.evaluate(current => webChat.receive({
        type: 'web-chat', full: true, info: activeSession(), items: [],
        settings: { commands: [], mode: { current, values: [{ id: current }] } },
      }), current)
      for (const theme of ['light', 'dark', 'silver', 'custom:Rose']) {
        const colors = await page.evaluate(theme => {
          if (theme.startsWith('custom:')) chatTheme.apply(theme, { mode: 'dark', colors: { warning: '#fbbf24' } })
          else paintUtaruTheme(theme)
          return [
            getComputedStyle(document.querySelector('#web-chat-mode .web-mode-shield path')).fill,
            getComputedStyle(document.querySelector('#web-chat-interrupt')).backgroundColor,
          ]
        }, theme)
        assert.deepEqual(colors, ['rgb(255, 146, 43)', 'rgb(255, 146, 43)'], current + ' in ' + theme)
      }
    }
  })

  await t.test('hovering a neighbor leaves space around the selected menu item', async t => {
    const { page, handlers } = await setup(browser, t)
    handlers['/github/projects'] = () => ({ json: { repos: [{ owner: 'demo', name: 'sample', fullName: 'demo/sample' }] } })
    const menu = page.locator('#sidebar-mode-menu')
    for (const [theme, target] of [['dark', 'projects'], ['light', 'chats'], ['silver', 'projects']]) {
      await page.evaluate(theme => paintUtaruTheme(theme), theme)
      await page.locator('#sidebar-title').click()
      const next = menu.locator('#sidebar-mode-' + target)
      await next.hover()
      assert.equal(await next.getAttribute('aria-checked'), 'false')
      assert.equal(await menu.locator('[aria-checked="true"]').count(), 1)
      await assertRowGaps(menu.locator('button'))
      assert.ok(await menu.evaluate(el => [el, ...el.children].every(node =>
        getComputedStyle(node).backgroundColor !== 'rgba(0, 0, 0, 0)')))
      await next.click()
      assert.equal(await next.getAttribute('aria-checked'), 'true')
      assert.equal(await menu.evaluate(el => el.matches(':popover-open')), false)
      await menu.waitFor({ state: 'hidden' })
    }
    const repos = page.locator('#projects-sidebar .gh-sidebar-row')
    await repos.nth(1).hover()
    await assertRowGaps(repos)
    await page.evaluate(() => openSettingsDialog('appearance'))
    await page.locator('#theme').click()
    await assertRowGaps(page.locator('#theme-menu button'))
    await page.keyboard.press('Escape')
    await page.locator('#settings-tab-main').click()
    await page.locator('#language').click()
    await assertRowGaps(page.locator('#language-menu button'))
  })

  await t.test('dragging a project tints just the destination and clears it on cancel and drop', async t => {
    const { page, state, posts } = await setup(browser, t)
    state.profiles[1].accent = '#e14a72'
    state.projectLists = [{ id: 'later', name: 'Later' }]
    state.projects.push({ name: 'inside', profile: null, list: 'later', chats: [] })
    await page.evaluate(() => refresh())
    const source = page.locator('.project-name[data-project="sample"]')
    const account = page.locator('.account:has([data-account="two"])')
    const list = page.locator('.account-list')
    const target = page.locator('#sidebar-scroll .account[data-drag-over]')
    const moves = () => posts.filter(post => post.endpoint === '/projects/bind')
    const tint = node => node.evaluate(el => getComputedStyle(el).backgroundImage)
    const start = async () => {
      await source.hover()
      await page.mouse.down()
    }
    const over = async node => {
      const box = await node.boundingBox()
      await page.mouse.move(box.x + 20, box.y + box.height / 2, { steps: 4 })
      assert.equal(await target.count(), 1)
    }
    await list.locator('.account-identity').click()
    await start()
    await over(account)
    const accountTint = await tint(account)
    assert.notEqual(accountTint, 'none')
    assert.equal(await tint(list), 'none')
    await over(list)
    assert.equal(await tint(account), 'none')
    assert.notEqual(await tint(list), 'none')
    assert.notEqual(await tint(list), accountTint)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    assert.equal(await target.count(), 0)
    assert.equal(moves().length, 0)
    await start()
    await over(list)
    const request = page.waitForRequest(req => req.url().endsWith('/api/projects/bind'))
    await page.mouse.up()
    await request
    await page.waitForFunction(() => !document.querySelector('.project-drag-preview'))
    assert.equal(await target.count(), 0)
    assert.deepEqual(moves().map(p => p.body), [{ name: 'sample', profile: null, list: 'later' }])
  })

  await t.test('project settings separate accounts and lists but submit a single destination', async t => {
    const { page, handlers, state, posts } = await setup(browser, t)
    const empty = { tools: [], skills: [], plugins: [] }
    handlers['/policy'] = () => ({ json: { catalog: empty, policy: empty } })
    handlers['/projects/bind'] = body => {
      Object.assign(state.projects[0], body)
      return { json: {} }
    }
    state.profiles[0].avatar = '🐏'
    state.projectLists = [{ id: 'later', name: 'Test', emoji: '📦' }]
    await page.evaluate(() => refresh())
    const open = async () => {
      await page.locator('.project-name[data-project="sample"]').hover()
      await page.locator('.project-more[data-project="sample"]').click()
      await page.locator('#project-settings').click()
      await page.locator('#dialog[open] .project-destinations').waitFor()
    }
    const save = async () => {
      await page.locator('#dialog-save').click()
      await page.locator('#dialog').waitFor({ state: 'hidden' })
    }
    const groups = page.locator('.project-destinations .destination-group')
    const selected = page.locator('.project-destinations input:checked')
    const moves = () => posts.filter(post => post.endpoint === '/projects/bind').map(p => p.body)
    await open()
    assert.equal(await groups.count(), 2)
    assert.equal(await selected.inputValue(), 'one')
    assert.equal(await groups.first().locator('.project-destination').count(), 2)
    assert.equal(await groups.last().locator('.project-destination').count(), 1)
    await assertRowGaps(groups.first().locator('.project-destination'))
    await groups.last().locator('input').check()
    assert.equal(await selected.inputValue(), 'list:later')
    await page.locator('#dialog-cancel').click()
    // The closing dialog can still display the previously checked radio until the fade ends.
    await page.locator('#dialog').waitFor({ state: 'hidden' })
    assert.equal(moves().length, 0)
    await open()
    assert.equal(await selected.inputValue(), 'one')
    await groups.last().locator('input').check()
    assert.equal(await selected.inputValue(), 'list:later')
    await save()
    assert.deepEqual(moves(), [{ name: 'sample', profile: null, list: 'later' }])
    await open()
    assert.equal(await selected.inputValue(), 'list:later')
    await groups.first().locator('input[value="two"]').check()
    await save()
    assert.deepEqual(moves().at(-1), { name: 'sample', profile: 'two', list: null })
    await open()
    await page.locator('.project-destinations input[value=""]').check()
    await save()
    assert.deepEqual(moves().at(-1), { name: 'sample', profile: null, list: null })
    await open()
    await save()
    assert.equal(moves().length, 3)
  })

  await t.test('project tabs and actions stay inside the dialog while long lists scroll', async t => {
    const { page, handlers, posts } = await setup(browser, t)
    const list = prefix => Array.from({ length: 60 }, (_, i) => ({ key: prefix + i, name: 'Item ' + i }))
    handlers['/policy'] = () => ({ json: {
      catalog: { tools: list('ssh:'), skills: list('skill'), plugins: list('plugin') },
      policy: { tools: [], skills: [], plugins: [] },
    } })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate(() => projectOptions(snapshot.projects[0]))
    const tabs = page.locator('.policy-editor .bot-tabs button')
    for (const [width, height, scale] of [[1440, 1080, 1], [390, 740, 1], [360, 720, 1.5]]) {
      await page.setViewportSize({ width, height })
      await page.evaluate(k => document.documentElement.style.setProperty('--interface-scale', k), scale)
      const footer = await page.locator('#dialog-form footer').boundingBox()
      for (const i of [0, 1, 2, 3]) {
        await tabs.nth(i).click()
        const panel = page.locator('.policy-editor > section:not([hidden])')
        const metrics = await panel.evaluate(el => {
          const dialog = el.closest('dialog')
          const tabs = dialog.querySelector('.bot-tabs')
          const top = tabs.getBoundingClientRect().top
          const initial = el.scrollTop
          el.scrollTop = el.scrollHeight
          const actions = dialog.querySelector('footer').getBoundingClientRect()
          return {
            initial, usable: el.clientHeight > 40, scrolled: el.scrollTop > 0, fixed: top === tabs.getBoundingClientRect().top,
            inside: actions.bottom < dialog.getBoundingClientRect().bottom && actions.top >= el.getBoundingClientRect().bottom,
            outer: dialog.scrollHeight - dialog.clientHeight,
          }
        })
        assert.deepEqual(metrics, { initial: 0, usable: true, scrolled: i > 0 || width < 400, fixed: true, inside: true, outer: 0 })
        assert.deepEqual(await page.locator('#dialog-form footer').boundingBox(), footer)
      }
    }
    await page.locator('.policy-list .bot-check').last().click()
    await page.locator('#dialog-save').click()
    await page.locator('#dialog').waitFor({ state: 'hidden' })
    assert.deepEqual(posts.find(p => p.endpoint === '/policy').body.policy.plugins, ['plugin59'])
  })

  await t.test('Grok offers both login routes and retries a missing link without asking for pasted codes', async t => {
    const { page, handlers, posts } = await setup(browser, t)
    let login = { stage:'failed', view:'utaru' }
    handlers['/profiles/two/login'] = () => ({ json: login })
    handlers['/profiles/login'] = ({loginMethod}) => {
      login = { stage:'ready', view:'utaru', attempt:'test', loginMethod, authUrl:'https://cursor.com/api/auth/login' }
      return { json:{ attempt:'test' } }
    }
    await page.setViewportSize({ width:960, height:680 })
    await page.evaluate(() => accountLogin.open({ id:'two', provider:'grok' }))
    const methods = page.locator('#login-methods')
    await methods.waitFor()
    assert.deepEqual(await methods.locator('button').allTextContents(), ['Grok', 'Grok Build'])
    await page.locator('#login-code').click()
    await page.locator('#login-link').waitFor()
    assert.equal(await page.locator('#login-entry').isVisible(), false)
    assert.equal(await page.locator('#login-stage').isVisible(), false)
    login = { stage:'failed', view:'utaru', code:'UTR-709' }
    await methods.waitFor()
    assert.match(await page.locator('#login-error').innerText(), /UTR-709.*Grok/)
    assert.equal(await page.locator('#login-link').getAttribute('href'), null)
    await page.locator('#login-oauth').click()
    await page.locator('#login-link').waitFor()
    assert.deepEqual(posts.filter(p => p.endpoint === '/profiles/login').map(p => p.body.loginMethod), ['code','oauth'])
    await page.locator('#login-dismiss').click()
    await page.locator('#login-view').waitFor({ state:'hidden' })
    assert.equal(await page.locator('#login-link').getAttribute('href'),null)
  })

  await t.test('Grok cancels a live sign-in before changing methods after a connection failure', async t => {
    const { page, handlers } = await setup(browser, t)
    let current
    const actions = []
    handlers['/profiles/two/login'] = () => current === 'oauth' ? {status:503,json:{code:'UTR-009'}} :
      {json:{stage:current ? 'ready' : 'failed', view:'utaru', attempt:current, authUrl:current && 'https://test.invalid/auth'}}
    handlers['/profiles/login'] = ({loginMethod}) => {
      actions.push(loginMethod)
      if (current) return {status:409,json:{code:'UTR-099'}}
      current = loginMethod
      return {json:{attempt:current}}
    }
    handlers['/profiles/login/cancel'] = ({attempt}) => {
      actions.push('cancel-' + attempt)
      if (attempt === current) current = null
      return {json:{ok:true}}
    }
    await page.evaluate(() => accountLogin.open({id:'two',provider:'grok'}))
    await page.locator('#login-oauth').click()
    await page.locator('#login-error').waitFor()
    await page.locator('#login-code').click()
    await page.locator('#login-link').waitFor()
    assert.deepEqual(actions,['oauth','cancel-oauth','code'])
  })

  await t.test('Home Assistant connects through Vault, clears credentials and separates project rights', async t => {
    const { page, handlers, posts } = await setup(browser, t)
    const tools = ['states','dashboards','edit','automations','devices','restart'].map(key => ({ key:'hass:' + key, name:key }))
    let hass = { connected:false }
    handlers['/integrations'] = () => ({ json:{ github:{}, mcp:[], ssh:[], secrets:[], hass } })
    handlers['/integrations/hass/connect'] = ({ url }) => {
      hass = { connected:true, url, tools }
      return { json:{ ok:true } }
    }
    handlers['/integrations/hass/test'] = () => ({ json:{ ok:true } })
    handlers['/policy'] = () => ({ json:{ revision:'test-revision', catalog:{tools,skills:[],plugins:[]}, policy:{tools:[],skills:[],plugins:[]} } })
    await page.emulateMedia({ reducedMotion:'reduce' })
    await page.setViewportSize({width:390,height:720})
    await page.evaluate(() => openSettingsDialog('vault'))
    await page.locator('#hass-row button').click()
    assert.equal(await page.locator('#vault-hass-form .vault-item-sub:visible').count(),0)
    const token = page.locator('#vault-hass-form input[name=token]')
    assert.equal(await token.getAttribute('type'),'password')
    await page.locator('#vault-hass-form input[name=url]').fill('http://127.0.0.1:8123')
    await token.fill('temporary-test-only')
    await page.locator('#vault-hass-form button[type=submit]').click()
    await page.locator('#hass-row .vault-check-btn').click()
    await page.locator('#hass-row .vault-check-btn[data-state=ok]').waitFor()
    handlers['/integrations/hass/test'] = () => ({ status:502, json:{code:'UTR-703'} })
    await page.locator('#hass-row .vault-check-btn').click()
    await page.locator('#hass-row [data-status=fail]').waitFor()
    assert.equal(await page.locator('#hass-row [data-status=ok]').count(),0)
    assert.equal(await token.inputValue(),'')
    assert.ok(!(await page.locator('#hass-row').innerText()).includes('temporary-test-only'))
    await page.locator('#hass-row .vault-row-actions button').nth(1).click()
    assert.equal(await token.inputValue(),'')
    await page.locator('#hass-revoke-note').waitFor()
    await page.locator('#vault-hass-cancel').click()
    await page.evaluate(() => document.getElementById('settings-dialog').close())
    await page.evaluate(() => projectOptions(snapshot.projects[0]))
    await page.locator('.policy-editor .bot-tabs button').nth(1).click()
    const checks = page.locator('.policy-editor label[title^="hass:"] input')
    assert.equal(await checks.count(),6)
    await page.locator('.policy-editor label[title="hass:states"] input').check()
    assert.equal(await page.locator('.policy-editor label[title="hass:restart"] input').isChecked(),false)
    await page.locator('#dialog-save').click()
    await page.locator('#dialog-form').waitFor({state:'hidden'})
    assert.equal(posts.find(p => p.endpoint === '/policy').body.revision,'test-revision')
    assert.equal(posts.filter(p => p.endpoint === '/integrations/hass/connect').length,1)
  })

  await t.test('vault actions stay visible when connection fields expand or report an error', async t => {
    const { page, handlers } = await setup(browser, t)
    handlers['/integrations'] = () => ({ json: { servers: [], ssh: [], secrets: [], github: {} } })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate(() => openSettingsDialog('vault'))
    for (const type of ['mcp', 'ssh']) {
      await page.locator('#vault-' + type + '-add').click()
      const save = page.locator('#vault-' + type + '-submit')
      const position = await save.boundingBox()
      if (type === 'mcp') await page.locator('#integration-form details summary').click()
      else await page.locator('#vault-ssh-auth').selectOption('key', { force: true })
      await page.locator('#vault-modal-error').evaluate(el => {
        el.textContent = 'Long error message '.repeat(60)
        el.hidden = false
      })
      await page.locator('#vault-modal input:visible').last().focus()
      assert.deepEqual(await save.boundingBox(), position)
      assert.ok(await save.evaluate(el => el.getBoundingClientRect().bottom < el.closest('dialog').getBoundingClientRect().bottom))
      await page.locator('#vault-' + type + '-cancel').click()
    }
  })

  await t.test('notification actions are visible before scrolling and submit the current form', async t => {
    const { page, handlers, posts } = await setup(browser, t)
    handlers['/notifications'] = () => ({ json: { proxy: {}, weeklyMinimum: 15, channel: 'direct' } })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize({ width: 940, height: 535 })
    await page.evaluate(() => openSettingsDialog('notifications'))
    await page.waitForFunction(() => document.getElementById('notif-minimum').value === '15')
    const save = page.locator('#settings-panel-notifications button[type=submit]')
    assert.ok(await save.evaluate(el => {
      const body = document.getElementById('settings-dialog-body')
      return body.scrollTop === 0 && body.scrollHeight > body.clientHeight &&
        el.getBoundingClientRect().bottom <= body.getBoundingClientRect().bottom
    }))
    await save.click()
    await page.locator('#notif-status-msg').waitFor()
    assert.ok(await page.locator('#settings-dialog').evaluate(el => el.scrollHeight <= el.clientHeight + 1))
    assert.equal(posts.find(post => post.endpoint === '/notifications').body.weeklyMinimum, 15)
  })

  await t.test('an empty workspace has no header gap and reopening a chat restores its title', async t => {
    const { page } = await setup(browser, t)
    const header = page.locator('#active-session-bar')
    const title = header.locator('.contour-title')
    await title.waitFor()
    const label = await title.textContent()
    await page.evaluate(() => selectSession(null))
    assert.ok(await header.isHidden())
    assert.ok(await page.locator('#empty').isVisible())
    assert.equal(await page.locator('#session-controls').evaluate(el => el.offsetHeight), 0)
    await page.evaluate(() => selectSession('A'))
    await title.waitFor()
    assert.equal(await title.textContent(), label)
    assert.equal(await header.locator('.contour-project').textContent(), 'sample')
  })

  await t.test('storage, provider preference and short titles keep full names available', async t => {
    const { page, handlers } = await setup(browser, t)
    let scans = 0
    handlers['/storage'] = () => ({ json: {
      sizes: { core: 1200000000, projects: 3450000, builds: 4000 }, persistent: true,
      apps: 1000, cache: 3000, projects: [{ name: 'sample', builds: 1000, folder: 3450000 }],
      accounts: [{ id: 'one', home: 1200000, builds: 1000, cache: 3000 }],
      summary: { completed: ++scans, failed: 0, skipped: 2, movedBytes: 123000000 },
    } })
    const title = '👩‍💻1234567890123456789'
    await page.evaluate(title => {
      snapshot.projects[0].chats = [{ id: 'A', title, profile: 'one' }]
      render()
    }, title)
    const header = page.locator('.contour-title').first()
    assert.equal(await header.textContent(), '👩‍💻12345678901234…')
    assert.equal(await header.getAttribute('title'), title)
    const provider = page.locator('.account-header .provider-label').first()
    assert.equal(await provider.isVisible(), false)
    await page.evaluate(() => openSettingsDialog('appearance'))
    await page.locator('.pref-entry').filter({ hasText: 'Показ среды аккаунта' }).click()
    assert.equal(await provider.isVisible(), true)
    assert.equal(await page.evaluate(() => localStorage.getItem('utaru.prefProvider')), 'on')
    await page.locator('#settings-tab-data').click()
    const result = page.locator('#storage-result')
    await result.locator('table').first().waitFor()
    assert.match(await result.innerText(), /\/core/)
    await result.getByText('По аккаунтам').click()
    assert.match(await result.innerText(), /Test/)
    await result.getByText('По проектам').click()
    assert.match(await result.innerText(), /sample/)
    await page.locator('#storage-refresh').click()
    await result.getByText(/Перенесено 2/).waitFor()
    assert.equal(scans, 2)
  })

  await t.test('disk usage shows progress, keeps expanded rows and recovers after a stalled refresh', async t => {
    const { page, handlers } = await setup(browser, t)
    const snapshot = {
      sizes: { core: 1200000000, projects: null, builds: null }, persistent: true,
      disk: { available: 6800000000, total: 250000000000 }, apps: null, cache: null,
      projects: [{ name: 'sample', builds: null, folder: null }],
      accounts: [{ id: 'one', home: 1200000, builds: null, cache: null }],
    }
    const scanning = { ...snapshot, progress: { completed: 7, total: 9, name: 'projects', seconds: 14 } }
    const finish = delayed()
    const requests = []
    handlers['/storage'] = (_, params) => {
      const mode = params.get('progress')
      requests.push(mode)
      return mode === 'poll' ? finish.handle() : { json: scanning }
    }
    await page.evaluate(() => openSettingsDialog('data'))
    const result = page.locator('#storage-result')
    await result.locator('table').first().waitFor()
    assert.match(await page.locator('#storage-space').innerText(), /Свободно.*6,8.*250/)
    assert.match(await page.locator('#storage-stage').innerText(), /77%.*7 из 9.*\/projects.*14 с/)
    assert.equal(await page.locator('#storage-progress progress').evaluate(bar => bar.value), 77)
    assert.match(await result.innerText(), /1,2/)
    await result.getByText('По проектам').click()
    await finish.started
    finish.reply({ ...snapshot, partial: true, unavailable: ['builds'] })
    await page.locator('#storage-progress').waitFor({ state: 'hidden' })
    assert.deepEqual(requests, ['start', 'poll'])
    assert.match(await result.innerText(), /Часть папок.*\/builds/)
    assert.match(await result.innerText(), /sample/)
    const stalled = delayed()
    handlers['/storage'] = stalled.handle
    await page.clock.install()
    await page.locator('#storage-refresh').click()
    await stalled.started
    await page.clock.fastForward(11000)
    await page.locator('#storage-error').waitFor()
    assert.match(await page.locator('#storage-error').innerText(), /Сервер не отвечает/)
    assert.match(await result.innerText(), /1,2/)
    assert.ok(await page.locator('#storage-refresh').isEnabled())
    stalled.reply(scanning)
    handlers['/storage'] = () => ({ json: { ...snapshot, sizes: { core: 3200000000 } } })
    await page.locator('#storage-refresh').click()
    await result.getByText(/3,2/).waitFor()
    assert.ok(await page.locator('#storage-progress').isHidden())
    assert.ok(await page.locator('#storage-error').isHidden())
  })

  await t.test('leaving Data stops polling and a late scan cannot replace fresh sizes', async t => {
    const { page, handlers } = await setup(browser, t)
    const snapshot = { sizes: { core: 7000000000 }, projects: [], accounts: [], persistent: true }
    const pending = delayed()
    let polls = 0
    handlers['/storage'] = (_, params) => {
      if (params.get('progress') === 'poll') {
        polls++
        return pending.handle()
      }
      return { json: { ...snapshot, progress: { completed: 1, total: 9, name: 'core', seconds: 1 } } }
    }
    await page.evaluate(() => openSettingsDialog('data'))
    await pending.started
    await page.locator('#settings-tab-main').click()
    handlers['/storage'] = () => ({ json: { ...snapshot, sizes: { core: 3400000000 } } })
    await page.locator('#settings-tab-data').click()
    const result = page.locator('#storage-result')
    await result.getByText(/3,4/).waitFor()
    pending.reply(snapshot)
    await page.waitForTimeout(100)
    assert.equal(polls, 1)
    assert.match(await result.innerText(), /3,4/)
    assert.ok(await page.locator('#storage-progress').isHidden())
  })

  await t.test('Data orders folders, children, projects and accounts by total bytes, keeping unknown totals last', async t => {
    const { page, handlers } = await setup(browser, t)
    handlers['/storage'] = () => ({ json: {
      persistent: true, sizes: { core: 5e9, projects: null, uploads: 0, builds: 20e9, utilities: 8e9 },
      apps: 6e9, cache: 14e9,
      projects: [{ name: 'small', folder: 3e9, builds: 0 }, { name: 'big', folder: 1e9, builds: 4e9 }],
      accounts: [{ id: 'one', home: 3e9, builds: 1e9, cache: 0 }, { id: 'two', home: 1e9, builds: 1e9, cache: 3e9 }],
    } })
    await page.evaluate(() => openSettingsDialog('data'))
    const tables = page.locator('#storage-result table')
    await tables.first().waitFor()
    const labels = index => tables.nth(index).locator('tr th:first-child').allTextContents()
    assert.deepEqual(await labels(0), ['/builds', '↳ cache', '↳ apps', '/utilities', '/core', '/uploads', '/projects'])
    assert.deepEqual(await labels(1), ['', 'big', 'small'])
    assert.deepEqual(await labels(2), ['', 'Second', 'Test'])
  })

  await t.test('disk warning opens Data, cleanup is selective and tool removal requires confirmation', async t => {
    const { page, handlers, state, posts } = await setup(browser, t)
    handlers['/storage'] = () => ({ json: { persistent: true, sizes: { core: 1200000000 }, projects: [], accounts: [] } })
    const responses = {
      preview: { token: 'preview', sizes: { builds: 2e9, cache: 3e9 } },
      apply: { sizes: { cache: 3e9 } },
      tools: { token: 'tools', tools: [{ id: 'tool', name: 'Demo', version: '2', lastUsed: Date.now(),
        size: 2e9, used: ['sample'], hints: [], removable: true },
      { id: 'legacy', name: 'Java', version: '17', size: 4e9, used: [], hints: ['old-project'],
        references: ['/core/codex-2'], linked: true, removable: false }] },
      drop: { bytes: 2e9, removed: true },
    }
    handlers['/storage/maintenance'] = (body, params) => ({ json: body ? { id: body.action } : responses[params.get('id')] })
    const requests = () => posts.filter(p => p.endpoint === '/storage/maintenance').map(p => p.body)
    state.diskWarning = { level: 'critical', free: 3e9 }
    await page.evaluate(() => refresh())
    await page.locator('#disk-warning').click()
    assert.equal(await page.locator('#cache-days').inputValue(), '7')
    assert.equal(await page.locator('#build-days').inputValue(), '7')
    await page.locator('#storage-preview').click()
    const list = page.locator('#storage-care-list')
    const remove = list.locator('button.danger')
    await remove.waitFor()
    assert.ok(await remove.isDisabled())
    assert.equal(await list.locator('input').first().inputValue(), 'cache')
    await list.locator('input[value=cache]').check()
    assert.match(await remove.textContent(), /3/)
    await remove.click()
    await page.waitForFunction(() => !document.querySelector('#storage-tools').disabled)
    assert.deepEqual(requests().at(-1), { action: 'apply', token: 'preview', groups: ['cache'] })
    await page.locator('#storage-tools').click()
    await remove.waitFor()
    assert.match(await list.innerText(), /sample/)
    assert.match(await list.innerText(), /old-project/)
    assert.match(await list.innerText(), /Обнови ссылки.*codex-2/)
    assert.equal(await list.locator('.storage-tool-head strong').first().innerText(), 'Java 17')
    for (const theme of ['dark', 'light', 'silver']) {
      await page.evaluate(theme => {
        paintUtaruTheme(theme)
        interfaceScaleValue = '150'
        applyInterfaceScale()
      }, theme)
      assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    }
    responses.tools.token = 'refreshed'
    responses.tools.tools = [{ ...responses.tools.tools[1], hints: [], references: [], linked: false, removable: true }]
    await list.getByRole('button', { name: 'Обновить', exact: true }).click()
    await list.locator('.storage-tool').nth(1).waitFor({ state: 'detached' })
    await remove.waitFor()
    await remove.click()
    await list.locator('.storage-tool button:not(.danger)').click()
    assert.equal(requests().at(-1).action, 'tools')
    await remove.click()
    await remove.click()
    await page.waitForFunction(() => !document.querySelector('#storage-preview').disabled)
    assert.deepEqual(requests().at(-1), { action: 'drop', token: 'refreshed', id: 'legacy' })
    state.diskWarning = null
    await page.evaluate(() => refresh())
    await page.locator('#disk-warning').waitFor({ state: 'hidden' })
  })

  await t.test('rendering usage and toggling a project cannot inflate the header', async t => {
    const { page } = await setup(browser, t)
    await page.evaluate(() => {
      expanded.add('sample')
      render()
      interfaceScaleValue = '150'
      applyInterfaceScale()
    })
    await page.evaluate(() => document.fonts.ready)
    const header = page.locator('#topbar')
    const measure = () => header.evaluate(el => [el.getBoundingClientRect().height, headerHeightInput.value])
    for (const width of [1440, 980]) {
      await page.setViewportSize({ width, height: 850 })
      await page.evaluate(() => renderUsage())
      const initial = await measure()
      await page.locator('.account-more').first().hover()
      await page.evaluate(() => {
        for (let i = 0; i < 12; i++) {
          document.querySelector('.project-name').click()
          renderUsage()
        }
      })
      assert.deepEqual(await measure(), initial)
    }
    await page.evaluate(() => {
      applyDevPreferences({ headerHeightPx: 90 })
      renderUsage()
      applyDevPreferences({ headerHeightPx: 54 })
    })
    assert.deepEqual(await measure(), [81, '54'])
  })

  await t.test('writable chat titles use the available width and the Xray shortcut is opt-in', async t => {
    const { page, handlers } = await setup(browser, t)
    handlers['/proxy'] = () => ({ json: { phase: 'off', version: 'v1', profiles: [], subscriptions: [], logs: [], settings: {} } })
    const title = 'Проверяю загрузку файлов'
    await page.evaluate(title => {
      snapshot.projects[0].chats = ['one', 'two'].map(profile => ({ id: 'A', title, profile }))
      showAllChats = true
      expanded.add('sample')
      setSidebarWidth(460)
      render()
    }, title)
    const own = page.locator('.chat-row-btn:not(:has(.ro-badge)) .chat-row-title').filter({ hasText: title })
    assert.ok(await own.evaluate(el => el.clientWidth >= el.scrollWidth))
    const readOnly = page.locator('.chat-row-btn:has(.ro-badge) .chat-row-title').first()
    assert.equal(await readOnly.textContent(), 'Проверяю загруз')
    await page.evaluate(() => {
      snapshot.profiles[0].signedIn = true
      setSidebarWidth(215)
      render()
    })
    for (const label of [own, readOnly]) {
      await label.hover()
      assert.ok(await label.evaluate(el => el.clientWidth > 0 && el.clientWidth < el.scrollWidth && getComputedStyle(el).textOverflow === 'clip'))
      assert.equal(await label.evaluate(el => el.closest('button').title), title)
    }
    const proxy = page.locator('.contour-proxy')
    assert.ok(await proxy.isHidden())
    await page.evaluate(() => openSettingsDialog('appearance'))
    const toggle = page.locator('.pref-entry').filter({ hasText: 'Кнопка прокси в шапке' })
    assert.match(await toggle.evaluate(el => el.previousElementSibling.innerText), /Показ среды аккаунта/)
    await toggle.click()
    assert.ok(await proxy.isVisible())
    assert.ok(await proxy.evaluate(el => el.nextElementSibling.id === 'new-account'))
    await page.reload()
    await page.waitForFunction(() => snapshot.sessions.length === 3)
    await proxy.click()
    await page.locator('#settings-panel-proxy .proxy-status-slot').waitFor()
    await page.locator('#settings-tab-appearance').click()
    await toggle.click()
    assert.ok(await proxy.isHidden())
    assert.equal(await page.evaluate(() => localStorage.getItem('utaru.prefProxy')), 'off')
  })

  await t.test('model menus grow upward and scroll only the choices above the effort control', async t => {
    const { page, handlers } = await setup(browser, t)
    await page.setViewportSize({ width: 1280, height: 980 })
    await page.evaluate(() => webChat.receive({
      type: 'web-chat', full: true, info: activeSession(), items: [],
      settings: {
        commands: [],
        summary: { current: 'detailed', values: [{ id: 'detailed' }] },
        model: { current: 'model-1', values: Array.from({ length: 14 }, (_, i) =>
          ({ id: 'model-' + i, label: 'Model ' + i, efforts: ['medium', 'high'] })) },
        effort: { current: 'high', values: [{ id: 'medium' }, { id: 'high' }] },
      },
    }))
    const menu = page.locator('#web-chat-model-list')
    const choices = page.locator('#web-chat-model-items')
    const trigger = page.locator('#web-chat-model')
    await trigger.click()
    await menu.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
    const tall = await menu.boundingBox()
    assert.ok(tall.height > 500 && tall.y >= 7)
    assert.ok(Math.abs(tall.y + tall.height + 6 - (await trigger.boundingBox()).y) <= 1)
    assert.equal(await choices.locator('button').count(), 14)
    assert.ok(await choices.evaluate(el => el.scrollHeight <= el.clientHeight + 1))

    async function checkScroll(prefix) {
      const list = page.locator('#' + prefix + '-model-items')
      const effort = page.locator('#' + prefix + '-effort-trigger')
      assert.equal(await page.locator('#' + prefix + '-model-list').getByText('Подробность мыслей').count(), 0)
      await page.waitForFunction(id => {
        const items = document.getElementById(id)
        return items.clientHeight > 0 && items.scrollHeight > items.clientHeight + 1
      }, prefix + '-model-items')
      await list.evaluate(el => Promise.all(el.parentElement.getAnimations().map(a => a.finished)))
      const before = await effort.boundingBox()
      const box = await page.locator('#' + prefix + '-model-list').boundingBox()
      assert.ok(box.y >= 7 && before.y + before.height <= box.y + box.height)
      await list.evaluate(el => { el.scrollTop = el.scrollHeight })
      await page.mouse.move(2, 2)
      const last = await list.locator('button').last().boundingBox()
      assert.ok(last.y + last.height <= before.y + 1)
      assert.ok(await list.evaluate(el => el.scrollTop > 0 && el.parentElement.scrollTop === 0))
      assert.deepEqual(await effort.boundingBox(), before)
      await effort.click()
      await page.locator('#' + prefix + '-effort-list:popover-open').waitFor()
      assert.ok(await list.evaluate(el => el.scrollTop + el.clientHeight >= el.scrollHeight - 1))
      await page.locator('#' + prefix + '-effort-list button').first().click()
      await page.locator('#' + prefix + '-model-list').waitFor({ state: 'hidden' })
    }

    await page.setViewportSize({ width: 1280, height: 435 })
    await checkScroll('web-chat')
    await page.setViewportSize({ width: 1280, height: 710 })
    handlers['/schedule'] = () => ({ json: { timezone: 'UTC', serverNow: Date.now(), items: [] } })
    await page.locator('#web-chat-schedule').click()
    await page.locator('#schedule-model-btn').click()
    await page.locator('#schedule-model-items button').nth(1).click()
    await page.locator('#schedule-model-btn').click()
    await checkScroll('schedule')
  })

  await t.test('chat scroll honors reduced motion and the original timer confirms before stopping', async t => {
    const { page, posts } = await setup(browser, t)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.evaluate(() => webChat.receive({
      type: 'web-chat', full: true, info: { ...activeSession(), status: 'working' },
      taskElapsedMs: 123000, settings: { commands: [] },
      items: Array.from({ length: 32 }, (_, i) => ({ id: 'm' + i, role: i % 2 ? 'user' : 'agent', text: 'Row ' + i })),
    }))
    const stop = page.locator('#web-chat-interrupt')
    await stop.waitFor()
    const timerStyle = () => stop.evaluate(button => {
      const style = getComputedStyle(button)
      return [style.borderRadius, style.letterSpacing, style.backgroundColor, style.color]
    })
    assert.deepEqual((await timerStyle()).slice(0, 2), ['999px', 'normal'])
    assert.match(await stop.locator('#web-chat-elapsed').innerText(), /^2:\d{2}$/)
    assert.equal(await page.locator('#web-chat-model > svg:first-child').count(), 0)
    const pane = page.locator('#web-chat-scroll')
    await page.waitForFunction(() => {
      const el = document.getElementById('web-chat-scroll')
      return el.scrollTop > 300 && el.scrollTop + el.clientHeight >= el.scrollHeight - 2
    })
    const bottom = await pane.evaluate(el => el.scrollTop)
    const initial = await page.evaluate(() => {
      window.liveStatus = document.getElementById('web-chat-status')
      window.statusSlides = 0
      liveStatus.addEventListener('transitionrun', event => {
        if (event.target === liveStatus) window.statusSlides++
      })
      return { width: liveStatus.getBoundingClientRect().width, timer: document.getElementById('web-chat-interrupt').getBoundingClientRect().right }
    })
    await pane.hover()
    await page.mouse.wheel(0, -220)
    await page.waitForFunction(top => document.getElementById('web-chat-scroll').scrollTop <= top - 218, bottom)
    const jumpButton = page.locator('#web-chat-jump')
    await jumpButton.waitFor()
    await page.waitForFunction(() => getComputedStyle(document.getElementById('web-chat-jump')).opacity === '1')
    const checkCenter = async () => {
      const { offset, gap, width } = await page.evaluate(() => {
        const rect = id => document.getElementById('web-chat-' + id).getBoundingClientRect()
        const input = rect('input-panel'), jump = rect('jump'), status = rect('status')
        return { offset: jump.x + jump.width / 2 - input.x - input.width / 2, gap: jump.x - status.right, width: status.width }
      })
      assert.ok(Math.abs(offset) < 0.5)
      assert.ok(Math.abs(gap - 8) < 0.5)
      assert.ok(width < initial.width)
    }
    await checkCenter()
    const layout = await page.evaluate(() => {
      const rect = id => document.getElementById('web-chat-' + id).getBoundingClientRect()
      const status = rect('status'), jump = rect('jump'), timer = rect('interrupt')
      return [document.querySelectorAll('.web-work-label').length, liveStatus === document.getElementById('web-chat-status'),
        status.bottom === timer.bottom, jump.bottom === timer.bottom, jump.height, jump.width, status.height,
        rect('input-panel').top - timer.bottom, timer.right]
    })
    assert.deepEqual(layout, [1, true, true, true, 42, 42, 34, 8, initial.timer])
    const [composer, jump, status] = await page.evaluate(() => ['input-panel', 'jump', 'status'].map(id =>
      getComputedStyle(document.getElementById('web-chat-' + id)).backgroundColor))
    assert.equal(jump, composer)
    assert.equal(status, composer)
    await jumpButton.click()
    await jumpButton.waitFor({ state: 'hidden' })
    await page.waitForFunction(width => liveStatus.getBoundingClientRect().width === width, initial.width)
    assert.equal(await page.evaluate(() => statusSlides), 2)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await pane.evaluate(el => { el.scrollTop -= 220 })
    await jumpButton.waitFor()
    await checkCenter()
    await jumpButton.click()
    assert.ok(Math.abs((await pane.evaluate(el => el.scrollTop)) - bottom) <= 2)
    assert.equal(await page.evaluate(() => statusSlides), 2)
    await stop.click()
    assert.equal(await stop.getAttribute('data-armed'), 'true')
    await page.mouse.move(0, 0)
    await stop.evaluate(button => Promise.all(button.getAnimations().map(animation => animation.finished)))
    assert.deepEqual(await timerStyle(), ['999px', 'normal', 'rgb(204, 25, 25)', 'rgb(255, 255, 255)'])
    assert.ok(!posts.some(post => post.endpoint === '/chat/cancel'))
    const cancelled = page.waitForRequest('**/api/chat/cancel')
    await stop.click()
    assert.deepEqual((await cancelled).postDataJSON(), { id: 'A' })
  })

  await t.test('a long completed work group keeps its fold control within reach', async t => {
    const { page } = await setup(browser, t)
    const pane = page.locator('#web-chat-scroll')
    const summary = page.locator('#web-chat-items .web-work-group > summary')
    const steps = Array.from({ length: 36 }, (_, i) =>
      ({ id: 'tool' + i, role: 'tool', title: 'Step ' + i, text: 'Result', status: 'completed' }))
    const items = [{ id: 'q', role: 'user', text: 'Question' }, ...steps,
      { id: 'answer', role: 'agent', text: 'Done', final: true }]
    await page.evaluate(items => webChat.receive({ type: 'web-chat', full: true, items }), items)
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    const foldPoint = () => summary.evaluate(heading => {
      const rect = heading.getBoundingClientRect()
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2
      return heading.contains(document.elementFromPoint(x, y)) ? { x, y } : null
    })
    await summary.click()
    await settle()
    assert.equal(await pane.evaluate(el => el.scrollTop), 0)
    assert.ok(await foldPoint())
    await pane.evaluate(el => { el.scrollTop = el.scrollHeight / 2 })
    await settle()
    const point = await foldPoint()
    assert.ok(point)
    await page.mouse.click(point.x, point.y)
    await settle()
    assert.equal(await summary.evaluate(el => el.parentElement.open), false)
    assert.ok(await foldPoint())
    await page.evaluate(() => webChat.receive({ type: 'web-chat', items: [
      { id: 'answer', role: 'agent', text: 'Long reply. '.repeat(400), final: true },
    ] }))
    await settle()
    assert.ok(await pane.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight < 3))
  })

  await t.test('streaming follows the end, preserves reading position and never moves on usage refresh', async t => {
    const { page, state } = await setup(browser, t)
    const pane = page.locator('#web-chat-scroll')
    const jump = page.locator('#web-chat-jump')
    const gap = el => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop)
    const items = Array.from({ length: 28 }, (_, i) => ({ id: 'm' + i, role: 'agent', text: 'Row ' + i }))
    const deliver = (items, full = false) => page.evaluate(({ items, full }) => {
      webChat.receive({ type: 'web-chat', full, items })
    }, { items, full })
    await deliver(items, true)
    await page.evaluate(() => applyDevPreferences({ headerHeightPx: 80 }))
    await page.waitForFunction(() => document.getElementById('topbar').offsetHeight === 80)
    await pane.evaluate(el => { el.scrollTop = el.scrollHeight })
    await page.evaluate(() => { renderUsage(); render() })
    assert.equal(await pane.evaluate(gap), 0)
    await pane.evaluate(el => { el.scrollTop -= 48 })
    await jump.waitFor()
    assert.equal(await jump.evaluate(btn => getComputedStyle(btn).borderRadius), '50%')
    const reading = await pane.evaluate(el => el.scrollTop)
    const more = { id: 'reply', role: 'agent', text: 'Growing reply. '.repeat(190) }
    await deliver([more])
    assert.equal(await pane.evaluate(el => el.scrollTop), reading)
    await deliver([...items, more, { ...more, id: 'another' }], true)
    assert.equal(await pane.evaluate(el => el.scrollTop), reading)
    const before = await pane.evaluate(el => el.scrollHeight)
    await deliver([{ ...more, id: 'early' }, ...items, more, { ...more, id: 'another' }], true)
    assert.ok(Math.abs(await pane.evaluate(el => el.scrollTop - el.scrollHeight) - (reading - before)) <= 1)
    await jump.click()
    await jump.waitFor({ state: 'hidden' })
    state.sessions[0].status = 'working'
    await page.evaluate(() => webChat.receive({ type: 'web-chat', info: { ...activeSession(), status: 'working' } }))
    for (let i = 1; i <= 4; i++) {
      await deliver([{ ...more, id: 'another', text: more.text.repeat(i) }])
      assert.ok(Math.abs(await pane.evaluate(gap)) <= 2)
    }
    await pane.hover()
    await page.mouse.wheel(0, -180)
    await jump.waitFor()
    await page.mouse.wheel(0, 900)
    await jump.waitFor({ state: 'hidden' })
    await deliver([{ ...more, id: 'last' }])
    assert.equal(await pane.evaluate(gap), 0)
  })

  await t.test('folding a row with the mouse does not keep its add button visible', async t => {
    const { page, state } = await setup(browser, t)
    state.profiles[0].signedIn = true
    await page.evaluate(() => refresh())
    const rows = ['.account-identity[data-account="one"]', '.project-name[data-project="sample"]']
    const plus = row => page.locator(row).locator('..').locator('.account-add-project,.project-add-chat')
    for (const row of rows) {
      const toggle = page.locator(row)
      const initial = await toggle.getAttribute('aria-expanded')
      for (let i = 0; i < 2; i++) {
        await toggle.hover()
        assert.equal(await plus(row).evaluate(el => getComputedStyle(el).pointerEvents), 'auto')
        await toggle.click()
        await page.mouse.move(900, 200)
        assert.equal(await toggle.getAttribute('aria-expanded'), i ? initial : String(initial !== 'true'))
        assert.equal(await plus(row).evaluate(el => getComputedStyle(el).pointerEvents), 'none')
      }
    }
    await page.keyboard.press('Tab')
    await plus(rows[0]).focus()
    assert.equal(await plus(rows[0]).evaluate(el => getComputedStyle(el).pointerEvents), 'auto')
    await page.locator('#sidebar-show-add-buttons').evaluate(el => el.click())
    for (const row of rows) {
      assert.equal(await plus(row).evaluate(el => getComputedStyle(el).pointerEvents), 'auto')
    }
  })

  await t.test('Dev message padding is live, independent and measured from the avatar when present', async t => {
    const { page, handlers } = await setup(browser, t)
    const saved = {}
    handlers['/preferences'] = patch => { Object.assign(saved, patch); return { json: {} } }
    await page.evaluate(() => {
      webChat.receive({ type: 'web-chat', full: true, items: [
        { id: 'q', role: 'user', text: 'Question' }, { id: 'a', role: 'agent', text: 'Reply', final: true },
      ] })
      settingsTabDev.hidden = false
      openSettingsDialog('dev')
    })
    const groups = page.locator('#settings-panel-dev [role="group"]')
    assert.equal(await groups.count(), 6)
    const read = () => page.locator('#web-chat-items .web-message').evaluateAll(messages => messages.map(el => {
      const rect = el.getBoundingClientRect()
      const body = el.querySelector('.web-message-body').getBoundingClientRect()
      const icon = el.querySelector('.reply-square')?.getBoundingClientRect()
      const border = parseFloat(getComputedStyle(el).borderTopWidth)
      return [body.top - rect.top, rect.bottom - body.bottom, (icon || body).left - rect.left, rect.right - body.right]
        .map(n => Math.round(n - border))
    }))
    const defaults = [[15, 15, 20, 20], [15, 15, 20, 20]]
    assert.deepEqual(await read(), defaults)
    const fields = page.locator('#settings-panel-dev input[id*="-padding-"]')
    assert.equal(await fields.count(), 8)
    for (let i = 0; i < 8; i++) await fields.nth(i).fill(String(i + 1))
    assert.deepEqual(await read(), [[1, 2, 3, 4], [5, 6, 7, 8]])
    await fields.last().press('Tab')
    await page.evaluate(() => document.documentElement.setAttribute('data-agent-bordered', ''))
    await page.setViewportSize({ width: 900, height: 760 })
    assert.deepEqual(await read(), [[1, 2, 3, 4], [5, 6, 7, 8]])
    await page.waitForFunction(() => !savingPreferences && !preferenceTimer)
    const names = await fields.evaluateAll(nodes => nodes.map(el => el.name))
    assert.deepEqual(names.map(name => saved[name]), [1, 2, 3, 4, 5, 6, 7, 8])
    await page.locator('#reset-dev-settings').click()
    assert.deepEqual(await read(), defaults)
  })

  await t.test('Dev dimensions round-trip and the width label cannot click minus', async t => {
    const { page } = await setup(browser, t)
    await page.setViewportSize({ width: 1400, height: 840 })
    await page.evaluate(() => { settingsTabDev.hidden = false; openSettingsDialog('main') })
    const width = page.locator('#terminal-width')
    const wrap = page.locator('.value-stepper').filter({ has: width })
    const actual = () => page.locator('#web-chat-transcript').evaluate(el => el.offsetWidth)
    const initial = await actual()
    assert.equal(Number(await width.inputValue()), initial)
    await page.locator('label[for="terminal-width"] [data-text="296"]').click()
    assert.equal(Number(await width.inputValue()), initial)
    assert.ok(await width.evaluate(el => el === document.activeElement))
    await wrap.locator('button').last().click()
    assert.equal(await actual(), initial + 1)
    await wrap.locator('button').first().click()
    assert.equal(await actual(), initial)
    await page.locator('#settings-tab-dev').click()
    const toggle = page.locator('#sidebar-show-add-buttons')
    await toggle.evaluate(el => el.click())
    const selected = await toggle.isChecked()
    const read = () => page.evaluate(() => ({
      width: Number(widthInput.value),
      ...Object.fromEntries(devInputs.filter(el => el.type === 'number').map(el => [el.name, Number(el.value)])),
    }))
    const current = await read()
    assert.deepEqual(current, {
      width: initial, chatInputRadius: 22, chatInputBottomMargin: 10, chatInputTopGap: 3, chatInputToolbarGap: 12,
      chatInputSideGap: 5, headerHeightPx: 54, brandLogoSize: 40, chatWorkTitleOffset: -1, chatWorkCodeOffset: -2,
      chatWorkRowHeight: 34, chatUserWidth: 80, chatAgentWidth: 100,
      chatUserPaddingTop: 15, chatUserPaddingBottom: 15, chatUserPaddingLeft: 20, chatUserPaddingRight: 20,
      chatAgentPaddingTop: 15, chatAgentPaddingBottom: 15, chatAgentPaddingLeft: 20, chatAgentPaddingRight: 20,
    })
    await page.locator('#dev-previous').click()
    assert.deepEqual(await read(), {
      ...current, width: 830, chatInputRadius: 30, chatInputBottomMargin: 17, chatInputTopGap: 22, chatInputToolbarGap: 15,
      chatInputSideGap: 23, brandLogoSize: 39, chatWorkRowHeight: 32, chatUserWidth: 75, chatAgentWidth: 75,
    })
    assert.equal(await actual(), 830)
    await page.locator('#dev-current').click()
    assert.deepEqual(await read(), current)
    assert.equal(await actual(), initial)
    assert.equal(await toggle.isChecked(), selected)
    await page.setViewportSize({ width: 1000, height: 840 })
    await page.waitForFunction(() => Number(widthInput.value) === document.getElementById('web-chat-transcript').offsetWidth)
  })

  await t.test('avatar is centered on the first line and +1 still queues for the next turn', async t => {
    const { page, state } = await setup(browser, t)
    state.sessions[0].status = 'working'
    await page.evaluate(() => webChat.receive({
      type: 'web-chat', full: true, info: { ...activeSession(), status: 'working' },
      items: [{ id: 'test', role: 'agent', text: 'The first line.\n\nA second paragraph.' }],
    }))
    await page.locator('#web-chat-input').fill('Next please')
    const queue = page.locator('#web-chat-enqueue')
    assert.equal(await queue.innerText(), '+1')
    const submit = page.locator('#web-chat-send')
    const [a, b] = await Promise.all([queue.boundingBox(), submit.boundingBox()])
    assert.ok(a.y + a.height < b.y)
    assert.equal(a.x, b.x)
    assert.equal(a.width, b.width)
    assert.ok(await page.evaluate(() => {
      const avatar = document.querySelector('#web-chat-items .reply-square').getBoundingClientRect()
      const p = document.querySelector('#web-chat-items p')
      const center = p.getBoundingClientRect().top + parseFloat(getComputedStyle(p).lineHeight) / 2
      return Math.abs(avatar.y + avatar.height / 2 - center) < 1
    }))
    const request = page.waitForRequest('**/api/chat/prompt')
    await queue.click()
    const body = (await request).postDataJSON()
    assert.equal(body.queue, true)
    assert.equal(body.text, 'Next please')
  })

  await t.test('a CLI upgrade retries a stuck Antigravity widget without disturbing Codex', async t => {
    const { page } = await setup(browser, t)
    await page.waitForFunction(() => quotaRequests.size === 0)
    const requests = []
    await page.route('**/api/usage/*', route => {
      requests.push(new URL(route.request().url()).pathname)
      return route.fulfill({ json: { at: Date.now(), windows: [
        { label: '5h', remaining: 52 }, { label: '1w', remaining: 73 },
      ] } })
    })
    await page.evaluate(() => {
      const previous = { ...snapshot, releases: [{ provider: 'antigravity', current: '1.6.4' }] }
      snapshot.profiles[1].provider = 'antigravity'
      for (const { id } of snapshot.profiles) quotas.set(id, { unavailable: true, issue: 'flags', retryAt: null, windows: [] })
      snapshot.releases = [{ provider: 'antigravity', current: '1.6.5' }]
      refreshUsage(previous)
    })
    const meters = page.locator('[data-usage-account="two"] .usage-meter strong')
    await meters.last().waitFor()
    assert.deepEqual(await meters.allInnerTexts(), ['52%', '73%'])
    assert.deepEqual(requests, ['/api/usage/two'])
    const [refreshed, error] = await page.evaluate(() => {
      const previous = { ...snapshot, releases: [{provider:'grok',current:'2.0.30'}] }
      Object.assign(snapshot.profiles[1], {provider:'grok', signedIn:true})
      quotas.set('two',{unavailable:true,issue:'flags',retryAt:null,windows:[]})
      snapshot.releases = [{provider:'grok',current:'2.0.31'}]
      refreshUsage(previous)
      return [quotaRequests.has('two'),errorText({code:'UTR-701'})]
    })
    assert.ok(refreshed)
    assert.match(error,/Grok/)
  })

  await t.test('Antigravity offers sign-in for an expired account and reloads quota immediately on login', async t => {
    const { page } = await setup(browser, t)
    await page.waitForFunction(() => quotaRequests.size === 0)
    await page.route('**/api/usage/two', route => route.fulfill({ json: {
      at: Date.now(), windows: [{ label: '5h', remaining: 67 }],
    } }))
    await page.evaluate(() => {
      Object.assign(snapshot.profiles[1], { provider: 'antigravity', signedIn: false })
      quotas.set('two', { unavailable: true, issue: 'auth', signedIn: false, windows: [], retryAt: Date.now() + 60_000 })
      renderUsage()
    })
    const card = page.locator('[data-usage-account="two"]')
    assert.equal(await card.evaluate(node => node.tagName), 'BUTTON')
    assert.equal(await card.locator('.usage-issue').count(), 0)
    await page.evaluate(() => {
      const previous = structuredClone(snapshot)
      snapshot.profiles[1].signedIn = true
      refreshUsage(previous)
    })
    await card.locator('.usage-meter strong').waitFor()
    assert.equal(await card.locator('.usage-meter strong').first().innerText(), '67%')
  })

  await t.test('usage keeps the last percentages next to the error and retry time', async t => {
    const { page } = await setup(browser, t)
    await page.evaluate(() => {
      quotas.set('one', {
        unavailable: true, issue: 'network', detail: 'Temporary outage', retryAt: Date.now() + 60_000,
        windows: [{ label: '5h', remaining: 47 }, { label: '7d', remaining: 89 }],
      })
      renderUsage()
    })
    const card = page.locator('[data-usage-account="one"]')
    for (const width of [1400, 960]) {
      await page.setViewportSize({ width, height: 800 })
      assert.match(await card.innerText(), /Устарело/)
      assert.match(await card.innerText(), /Повтор в/)
      assert.deepEqual(await card.locator('.usage-meter strong').allInnerTexts(), ['47%', '89%'])
      assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth))
    }
    await page.evaluate(async () => {
      languageValue = 'en'
      await applyLanguage()
      quotas.get('one').manualOnly = true
      renderUsage()
    })
    assert.match(await card.innerText(), /Manual retry at/)
    assert.ok(await card.evaluate(el => [...el.children].every(child =>
      child.offsetLeft >= 0 && child.offsetLeft + child.offsetWidth <= el.clientWidth + 1)))
    await card.locator('.usage-issue').click()
    assert.equal(await page.locator('#usage-issue-detail').innerText(), 'Temporary outage')
    assert.ok(await page.locator('#usage-issue-copy').isVisible())
    assert.ok(await page.locator('#usage-issue-retry').isDisabled())
  })

  await t.test('the correct chat menu stays open on refresh and active Remote Control can only be disabled', async t => {
    const { page, posts } = await setup(browser, t)
    await page.evaluate(() => {
      snapshot.projects[0].chats = ['A', 'B'].map(id => ({ id, profile: 'one', title: 'Same' }))
      expanded.add('sample')
      render()
    })
    const actions = page.locator('[data-chat-key="sample/one/B"]')
    const toggle = actions.locator('.chat-row-actions-toggle')
    const tray = actions.locator('.chat-row-actions-tray:popover-open')
    await actions.locator('..').hover()
    await toggle.click()
    await assertRowGaps(tray.locator('.chat-row-actions-inner > button'))
    await tray.locator('.chat-restart-btn').focus()
    await page.evaluate(() => render())
    assert.ok(await tray.isVisible())
    assert.equal(await tray.evaluate(el => getComputedStyle(el).animationName), 'none')
    assert.ok(await tray.locator('.chat-restart-btn').evaluate(el => el === document.activeElement))
    assert.equal(await page.evaluate(() => active), 'A')
    await toggle.click()
    assert.equal(await tray.count(), 0)
    await toggle.click()
    await page.keyboard.press('Escape')
    assert.equal(await tray.count(), 0)
    await page.evaluate(() => {
      showProjectMenu(snapshot.projects[0], document.querySelector('.project-more'))
    })
    const remote = page.locator('#project-remote-toggle')
    assert.ok(await remote.isHidden())
    await page.evaluate(() => {
      snapshot.remote.push({ project: 'sample', status: 'enabled' })
      syncProjectMenu()
    })
    assert.ok(await remote.isVisible())
    const request = page.waitForRequest('**/api/projects/remote')
    await remote.click()
    assert.deepEqual((await request).postDataJSON(), { project: 'sample', enabled: false })
    assert.equal(posts.filter(p => p.endpoint === '/projects/remote').length, 1)
  })

  await t.test('CLI is temporary and reopening the same conversation requests Utaru', async t => {
    const { page, handlers, state, posts } = await setup(browser, t)
    handlers['/chats/view'] = ({ view }) => {
      state.sessions[0].view = view
      return { json: state.sessions[0] }
    }
    await page.evaluate(() => switchChat('cli'))
    assert.equal(await page.evaluate(() => activeSession().view), 'cli')
    assert.equal(await page.evaluate(() => localStorage.getItem('utaru.chatViewOverrides')), null)
    await page.evaluate(() => {
      selectSession('B')
      snapshot.projects[0].chats = [{ id: 'A', profile: 'one', title: 'Reopen' }]
      expanded.add('sample')
      render()
    })
    await page.locator('.chat-row-btn').filter({ hasText: 'Reopen' }).click()
    await page.waitForFunction(() => activeSession()?.id === 'A' && activeSession()?.view === 'utaru')
    assert.deepEqual(posts.filter(p => p.endpoint === '/chats/view').map(p => p.body.view), ['cli', 'utaru'])
    assert.equal(await page.evaluate(() => localStorage.getItem('utaru.chatViewOverrides')), null)
  })

  await t.test('startup retries transient responses without showing a login form or reloading', async t => {
    const { page, handlers, posts } = await setup(browser, t)
    let checks = 0
    let navigations = 0
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++ })
    handlers['/auth/status'] = () => {
      if (++checks === 1) return { status: 503, json: { code: 'UTR-690' } }
      if (checks === 2) return { status: 502, contentType: 'text/html', body: 'Bad Gateway' }
      return { json: { authenticated: true } }
    }
    await page.route('**/languages/English.ini', route => route.abort(), { times: 1 })
    await page.route('**/ui/usage-policy.js', route => route.abort(), { times: 1 })
    await page.reload()
    await page.locator('#web-auth-gate').waitFor()
    assert.equal(await page.locator('#web-auth-form').isVisible(), false)
    await page.waitForFunction(() => snapshot.sessions.length === 3)
    assert.equal(await page.locator('#app').isVisible(), true)
    assert.equal(await page.locator('#web-auth-gate').isVisible(), false)
    assert.equal(checks, 3)
    assert.equal(navigations, 1)
    assert.equal(posts.some(post => post.endpoint.startsWith('/auth/')), false)
  })

  await t.test('a failed status read after login never replays credentials', async t => {
    const { page, handlers, posts } = await setup(browser, t)
    let checks = 0
    handlers['/auth/status'] = () => {
      if (++checks === 1) return { json: { authenticated: false } }
      if (checks === 2) return { status: 503, json: { code: 'UTR-690' } }
      return { json: { authenticated: true } }
    }
    await page.reload()
    await page.locator('#web-auth-user').fill('sample')
    await page.locator('#web-auth-pass').fill('sample')
    await page.locator('#web-auth-submit').click()
    await page.waitForFunction(() => snapshot.sessions.length === 3)
    assert.equal(checks, 3)
    assert.equal(posts.filter(post => post.endpoint === '/auth/login').length, 1)
  })

  await t.test('missing translations and permanent startup errors offer a manual refresh', async t => {
    const { page, handlers } = await setup(browser, t)
    let checks = 0
    handlers['/auth/status'] = () => ++checks === 1 ? { status: 403, json: {} } : { json: { authenticated: true } }
    await page.route('**/languages/Russian.ini', route => route.fulfill({ status: 404 }), { times: 1 })
    await page.reload()
    const retry = page.getByRole('button', { name: 'Refresh', exact: true })
    await retry.waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.lang), 'en')
    assert.equal(await page.locator('#web-auth-form').isVisible(), false)
    await page.route('**/languages/English.ini', route => route.fulfill({ status: 404 }), { times: 1 })
    await Promise.all([page.waitForEvent('load'), retry.click()])
    await retry.waitFor()
    assert.equal(await page.locator('#web-auth-heading').textContent(), 'Could not connect to Utaru.')
    assert.equal(checks, 1)
    await Promise.all([page.waitForEvent('load'), retry.click()])
    await page.waitForFunction(() => snapshot.sessions.length === 3)
    assert.equal(checks, 2)
  })

  await t.test('a temporary state outage preserves links to running chats', async t => {
    const { page, handlers, state, posts } = await setup(browser, t)
    let snapshots = 0
    handlers['/state'] = () => ++snapshots === 1 ? { status: 503, json: { code: 'UTR-690' } } : { json: state }
    await page.goto('http://test.invalid/?project=sample&chat=B&profile=one')
    await page.waitForFunction(() => active === 'B')
    assert.equal(await page.evaluate(() => location.search), '')
    assert.equal(posts.some(post => post.endpoint === '/sessions/start'), false)
  })

  await t.test('delayed schedules, scoped deletes, multi-day edit and daylight saving errors', async t => {
    const { page, handlers, posts } = await setup(browser, t)
    const old = delayed()
    const runAt = Date.UTC(2026, 11, 30, 11, 22)
    const list = id => ({
      timezone: 'UTC', serverNow: Date.UTC(2026, 11, 27), serverWall: { isoDate: '2026-12-27' },
      items: [{ id, text: 'Task ' + id, runAt, status: 'pending', wall: { hour: 11, minute: 22, time: '11:22', isoDate: '2026-12-30' } }],
    })
    handlers['/schedule'] = (_, query) => query.has('id') ? { json: { files: [], skills: [] } }
      : query.get('chat') === 'A' ? old.handle() : { json: list('B') }
    const open = page.locator('#web-chat-schedule')
    await open.click()
    await old.started
    await page.locator('#schedule-dialog-close').click()
    await page.evaluate(() => selectSession('B'))
    await open.click()
    await page.locator('.schedule-item').waitFor()
    const late = page.waitForResponse(response => response.url().includes('chat=A') && response.url().includes('/schedule?'))
    old.reply(list('A'))
    await (await late).finished()
    await page.locator('.schedule-item-actions button').first().click()
    await page.waitForFunction(() => document.getElementById('schedule-text').value === 'Task B')
    assert.match(await page.locator('#schedule-edit-date').textContent(), /2026-12-30.*11:22.*UTC/)
    await page.locator('#schedule-text').fill('Revised')
    handlers['/schedule/update'] = () => ({ json: { code: 'UTR-685' }, status: 400 })
    await page.locator('#schedule-submit').click()
    await page.locator('#schedule-error').waitFor()
    assert.match(await page.locator('#schedule-error').textContent(), /UTR-685.*таймер/)
    const update = posts.find(post => post.endpoint === '/schedule/update').body
    assert.equal(update.originalRunAt, runAt)
    assert.equal(update.chat, 'B')
    handlers['/schedule/delete'] = () => ({ json: { ...list('B'), items: [] } })
    await page.locator('.schedule-item-actions .danger').click()
    await page.locator('#schedule-empty').waitFor()
    assert.deepEqual(posts.find(post => post.endpoint === '/schedule/delete').body,
      { id: 'B', chat: 'B', project: 'sample', profile: 'one' })

    handlers['/schedule'] = () => ({ json: list('B') })
    await page.locator('#schedule-tab-timer').click()
    await page.locator('#schedule-timer-minutes').fill('15')
    await page.locator('#schedule-text').fill('Task B')
    await page.locator('#schedule-submit').click()
    await page.locator('.schedule-item').waitFor()
    const gap = await page.locator('#schedule-dialog').evaluate(dialog => {
      const last = dialog.querySelector('.schedule-item:last-child')
      const padding = parseFloat(getComputedStyle(dialog.querySelector('.schedule-dialog-box')).paddingBottom)
      return dialog.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom - padding - dialog.clientTop
    })
    assert.ok(Math.abs(gap) <= 1, 'the dialog should end just below the last scheduled message')
  })

  await t.test('a skill pill leaves 11px above the draft and removal restores the input spacing', async t => {
    const { page, handlers } = await setup(browser, t)
    handlers['/skills'] = () => ({ json: [{ name: 'github-core', path: 'github-core/SKILL.md' }] })
    const input = page.locator('#web-chat-input')
    await input.evaluate(el => el.style.setProperty('--chat-input-top-gap', '7px'))
    await page.locator('#web-chat-attach').click()
    await page.locator('#web-chat-skills-trigger').click()
    await page.locator('#web-chat-skills-list button').first().click()
    await input.fill('Test')
    const pill = page.locator('#web-chat-files .skill-pill')
    const box = await pill.boundingBox()
    assert.equal((await input.boundingBox()).y - box.y - box.height, 11)
    await pill.locator('button').click()
    assert.equal(await input.evaluate(el => getComputedStyle(el).marginTop), '7px')
  })

  await t.test('file reads block send, only submitted files clear, draft versions survive a late reply', async t => {
    const { page, handlers } = await setup(browser, t)
    const prompt = delayed()
    handlers['/chat/prompt'] = prompt.handle
    const input = page.locator('#web-chat-input')
    const send = page.locator('#web-chat-send')
    const files = page.locator('#web-chat-file-picker')
    await page.evaluate(() => {
      const read = FileReader.prototype.readAsDataURL
      FileReader.prototype.readAsDataURL = function(file) {
        FileReader.prototype.readAsDataURL = read
        window.completeRead = () => read.call(this, file)
      }
    })
    const file = name => ({ name, buffer: Buffer.from('sample'), mimeType: 'text/plain' })
    await input.fill('first')
    await files.setInputFiles(file('first.txt'))
    assert.ok(await send.isDisabled())
    await page.evaluate(() => completeRead())
    await send.click()
    const body = await prompt.started
    assert.equal(body.files.length, 1)
    assert.ok(body.draftUpdatedAt > 0)
    await files.setInputFiles(file('next.txt'))
    await input.fill('second')
    prompt.reply({ ok: true })
    await page.waitForFunction(() => !document.getElementById('web-chat-send').disabled)
    assert.equal(await input.inputValue(), 'second')
    assert.match(await page.locator('#web-chat-files').textContent(), /next.txt/)
    assert.doesNotMatch(await page.locator('#web-chat-files').textContent(), /first.txt/)
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('utaru.draft.one.sample.A')))
    assert.equal(stored.text, 'second')
    assert.ok(stored.updatedAt > body.draftUpdatedAt)
  })

  await t.test('/btw opens in place from a menu or keyboard and preserves the main draft', async t => {
    const { page, handlers, posts } = await setup(browser, t)
    const input = page.locator('#web-chat-input')
    const box = page.locator('#web-chat-btw')
    handlers['/skills'] = () => ({json:[]})
    handlers['/chat/btw'] = body => ({ json: { question: body.question, answer: 'Answer in place' } })
    await input.fill('pending draft')
    await page.locator('#web-chat-attach').click()
    await page.locator('#web-chat-add-btw').click()
    await box.locator('textarea').fill('side question')
    await box.locator('textarea').press('Enter')
    await box.getByText('Answer in place').waitFor()
    assert.equal(await input.inputValue(),'pending draft')
    assert.equal(posts.find(p => p.endpoint === '/chat/btw').body.question,'side question')
    await box.locator('button').click()
    await page.setViewportSize({width:360,height:720})
    await page.evaluate(() => setSidebar(false))
    await input.fill('/btw')
    await page.locator('#web-chat-send').click()
    await box.locator('textarea').waitFor()
    assert.equal(await input.inputValue(),'')
    assert.ok(await box.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    await box.locator('textarea').press('Escape')
    await box.waitFor({state:'hidden'})
    assert.equal(posts.filter(p=>['/chat/prompt','/chat/command','/sessions'].includes(p.endpoint)).length,0)
  })

  await t.test('empty draft retries after network failure and an old /btw cannot reopen', async t => {
    const { page, handlers } = await setup(browser, t)
    const input = page.locator('#web-chat-input')
    const attempts = []
    handlers['/chat/draft'] = body => {
      if (!body) return { json: {} }
      attempts.push(body)
      return { json: {}, status: attempts.length === 1 ? 503 : 200 }
    }
    await input.fill('delete me')
    const failed = page.waitForResponse(response => response.url().endsWith('/chat/draft') && response.status() === 503)
    await input.fill('')
    await (await failed).finished()
    const retried = page.waitForResponse(response => response.url().endsWith('/chat/draft') && response.ok())
    await page.evaluate(() => dispatchEvent(new Event('online')))
    await retried
    assert.equal(attempts[0].text, '')
    assert.deepEqual(attempts[1], attempts[0])
    const old = delayed()
    handlers['/chat/btw'] = old.handle
    await input.fill('/btw old')
    await page.locator('#web-chat-send').click()
    await old.started
    await page.locator('#web-chat-btw button').click()
    const late = page.waitForResponse(response => response.url().endsWith('/chat/btw'))
    old.reply({ answer: 'late' })
    await (await late).finished()
    assert.ok(await page.locator('#web-chat-btw').isHidden())
  })

  await t.test('a late recognition result offers a copy and never enters another editor', async t => {
    const { page } = await setup(browser, t)
    await page.evaluate(() => {
      window.SpeechRecognition = class {
        start() { window.recognition = this }
        stop() {}
      }
      window.prompt = (_, text) => { window.dictation = text }
      webChat.syncVoice()
    })
    await page.locator('#web-chat-send').click()
    await page.evaluate(() => {
      selectSession('B')
      recognition.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'message A' } }] })
    })
    assert.equal(await page.locator('#web-chat-input').inputValue(), '')
    assert.equal(await page.evaluate(() => window.dictation), 'message A')
  })

  await t.test('explicit enqueue, discard confirmation and pause ownership', async t => {
    const { page, handlers } = await setup(browser, t)
    const prompt = delayed()
    handlers['/chat/prompt'] = prompt.handle
    handlers['/chat/get-queued'] = () => ({ json: { text: 'queued', skills: [], files: [], resume: true } })
    const resume = delayed()
    handlers['/chat/resume-queue'] = resume.handle
    await page.evaluate(() => webChat.receive({
      type: 'web-chat', info: { ...activeSession(), status: 'working' },
      queued: [{ id: 'existing', editable: true, text: 'queued' }],
    }))
    await page.locator('#web-chat-input').fill('another')
    await page.locator('#web-chat-enqueue').click()
    assert.equal((await prompt.started).queue, true)
    prompt.reply({ ok: true })
    await page.waitForFunction(() => !document.getElementById('web-chat-input').value)
    await page.locator('.web-queue-item button').first().click()
    await page.waitForFunction(() => document.getElementById('web-chat-input').value === 'queued')
    page.once('dialog', dialog => dialog.dismiss())
    await page.evaluate(() => selectSession('B'))
    assert.equal(await page.evaluate(() => active), 'A')
    page.once('dialog', dialog => dialog.accept())
    await page.evaluate(() => selectSession('B'))
    assert.equal(await page.evaluate(() => active), 'B')
    assert.deepEqual(await resume.started, { id: 'A', itemId: 'existing' })
    resume.reply({ ok: true })
  })

  await t.test('CLI fits its pane, copies selections and opens each link once', async t => {
    const { page, state } = await setup(browser, t)
    state.sessions.find(item => item.id === 'C').view = 'cli'
    const url = 'https://test.invalid/auth?response_type=code'
    const typed = []
    const sizes = []
    await page.routeWebSocket('**/ws/C', socket => {
      socket.onMessage(message => {
        if (typeof message !== 'string') return typed.push(message.toString())
        const { cols } = JSON.parse(message)
        if (cols) sizes.push(cols)
      })
      socket.send(Buffer.from('Utaru terminal\r\n' + url + '\r\n'))
    })
    await page.evaluate(() => {
      window.openedLinks = []
      window.open = href => window.openedLinks.push(href)
      Object.defineProperty(navigator, 'clipboard', { value: null })
      document.execCommand = () => { window.copiedText = document.activeElement.value; return true }
      snapshot.sessions.find(item => item.id === 'C').view = 'cli'
      selectSession('C')
    })
    await page.locator('#terminal-pane .auth-bar').waitFor()
    const screen = page.locator('#terminal-pane .xterm-screen')
    const { x, y, width, height } = await screen.boundingBox()
    const [cols, rows] = await page.evaluate(() => [terminal.cols, terminal.rows])
    const cell = width / cols, line = height / rows
    await page.mouse.click(x + cell * 4, y + line * 1.5)
    await page.mouse.click(x + cell * 4, y + line * 1.5)
    assert.deepEqual(await page.evaluate(() => window.openedLinks), [url, url])
    await page.mouse.move(x + 1, y + line / 2)
    await page.mouse.down()
    await page.mouse.move(x + cell * 5, y + line / 2, { steps: 6 })
    await page.mouse.up()
    assert.equal(await page.evaluate(() => window.copiedText), 'Utaru')
    await page.keyboard.press('k')
    await page.keyboard.press('Shift+Enter')
    await page.evaluate(() => setTerminalWidth(320))
    await page.waitForFunction(() => terminal.element.offsetWidth === 320)
    assert.ok((await screen.boundingBox()).width <= 320)
    assert.ok(sizes.at(-1) < sizes[0])
    assert.equal(typed.join(''), 'k\n')
    await page.evaluate(() => selectSession('A'))
    await page.waitForFunction(() => webChat.status() === 'idle')
    assert.equal(await screen.count(), 0)
  })

  await t.test('split drafts, hidden views and a fresh socket after reauthentication', async t => {
    const { page, handlers, sockets } = await setup(browser, t)
    const prompt = delayed()
    handlers['/chat/prompt'] = prompt.handle
    await page.evaluate(async () => {
      snapshot.sessions.find(item => item.id === 'C').view = 'cli'
      await openInSplit({ name: 'sample' }, { id: 'C', profile: 'one' })
    })
    assert.equal(await page.evaluate(() => splitChat.sessionId()), null)
    await page.evaluate(() => openInSplit({ name: 'sample' }, { id: 'B', profile: 'one' }))
    const field = page.locator('#split-chat-pane textarea')
    await field.fill('first')
    await field.press('Enter')
    assert.equal((await prompt.started).id, 'B')
    await field.fill('next')
    const late = page.waitForResponse(response => response.url().endsWith('/chat/prompt'))
    prompt.reply({ ok: true })
    await (await late).finished()
    await page.evaluate(() => setSidebarMode('projects'))
    await page.locator('#projects-view .gh-state-card').waitFor()
    for (const id of ['A', 'B']) {
      const messages = sockets.find(socket => socket.id === id).messages
      assert.equal(messages.filter(message => 'viewing' in message).at(-1).viewing, false)
    }
    await page.evaluate(() => setSidebarMode('chats'))
    assert.equal(await field.inputValue(), 'next')
    await page.evaluate(() => {
      authUi.requireLogin()
      document.getElementById('web-auth-form').dispatchEvent(new Event('submit', { cancelable: true }))
    })
    await page.waitForFunction(() => socket?.readyState === WebSocket.OPEN)
    assert.equal(sockets.filter(socket => socket.id === 'A').length, 2)
  })

  await t.test('batch progress, partial scans, retry and recovery keyboard selection', async t => {
    const { page, handlers } = await setup(browser, t)
    const issue = { profile: 'one', id: 'missing', title: 'Lost', suggestedProject: 'first' }
    handlers['/recovery'] = () => ({ json: { issues: [issue], projects: ['first', 'second'], unavailable: ['two'] } })
    await page.evaluate(() => openRecoveryDialog())
    assert.match(await page.locator('#recovery-summary').textContent(), /Second/)
    const trigger = page.locator('#recovery-dialog .ui-menu-trigger')
    await trigger.focus()
    await page.keyboard.press('Enter')
    assert.equal(await page.evaluate(() => document.activeElement.dataset.value), 'first')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    assert.equal(await page.locator('.recovery-project-select').inputValue(), 'second')
    assert.ok(await trigger.evaluate(btn => document.activeElement === btn))
    const issues = Array.from({ length: 101 }, (_, index) => ({
      profile: 'one', id: 'issue-' + index, kind: 'corrupt-ui-json', title: 'Row ' + index,
    }))
    handlers['/recovery'] = () => ({ json: { issues } })
    handlers['/recovery/fix'] = () => ({ status: 500, json: { code: 'UTR-018' } })
    await page.evaluate(() => openRecoveryDialog())
    await page.locator('.recovery-controls .primary').first().click()
    await page.locator('#recovery-dialog-error').waitFor()
    assert.ok(await page.locator('.recovery-controls .primary').first().isEnabled())
    const batches = []
    const second = delayed()
    handlers['/recovery/fix-all'] = body => {
      batches.push(body.items)
      if (batches.length === 2) return second.handle(body)
      if (batches.length === 3) return { json: { issues: [] } }
      return { json: { issues: [issues[0], issues.at(-1)], failures: [{ ...issues[0], code: 'UTR-018' }] } }
    }
    await page.locator('#recovery-fix-all-btn').click()
    await second.started
    const status = await page.locator('#recovery-summary').textContent()
    second.reply({ issues: [issues[0]] })
    assert.match(status, /100.*101/)
    await page.locator('#recovery-retry-btn').waitFor()
    assert.match(await page.locator('#recovery-dialog-error').textContent(), /Row 0.*UTR-018/)
    await page.locator('#recovery-retry-btn').click()
    await page.locator('#recovery-dialog-empty').waitFor()
    assert.deepEqual(batches.map(batch => batch.length), [100, 1, 1])
    assert.equal(batches[2][0].id, 'issue-0')
  })

  await t.test('a superseded dialog cannot close the account form or reset its keyboard choice', async t => {
    const { page } = await setup(browser, t)
    await page.evaluate(() => {
      const old = Promise.withResolvers()
      window.saved = old
      ask('Saving', [], () => old.promise)
      document.getElementById('dialog-form').requestSubmit()
      dialog.close()
      accountForm()
    })
    await page.locator('#dialog .edit-provider').first().focus()
    await page.keyboard.press('End')
    await page.evaluate(() => saved.resolve())
    assert.ok(await page.locator('#dialog').isVisible())
    assert.equal(await page.evaluate(() => new FormData(document.getElementById('dialog-form')).get('provider')), 'grok')
  })

  await t.test('GitHub columns recover after A → B → A and show last success after a retry', async t => {
    const { page, handlers } = await setup(browser, t)
    const repos = ['first', 'second'].map(name => ({ name, fullName: 'team/' + name, owner: 'team' }))
    const old = delayed()
    let released = false
    let failures = 0
    handlers['/github/projects'] = body => {
      if (body.action === 'repos') return { json: { repos } }
      if (body.action !== 'items') return { json: { issues: [], pulls: [], actions: [] } }
      if (!released && body.repo === 'team/first') return old.handle(body)
      if (body.refresh && body.kind === 'actions') {
        failures++
        return { status: 502, json: { code: 'UTR-609' } }
      }
      return { json: { items: [], page: 1 } }
    }
    await page.evaluate(() => setSidebarMode('projects'))
    const first = page.locator('#projects-sidebar button[title="team/first"]')
    await first.click()
    await old.started
    await page.locator('#projects-sidebar button[title="team/second"]').click()
    released = true
    await first.click()
    await page.waitForFunction(() => [...document.querySelectorAll('.gh-column .gh-count')].filter(el => el.textContent === '0').length === 3)
    old.reply({ items: [], page: 1 })
    await page.evaluate(() => projectsUi.header().actions.at(-1).click())
    await page.locator('.gh-column .gh-error-inline').waitFor()
    assert.equal(failures, 2)
    assert.match(await page.locator('.gh-column .gh-error-inline').textContent(), /UTR-609.*успешная проверка/)
  })

  await t.test('GitHub still shows issues when Actions alone stays unavailable', async t => {
    const { page, handlers } = await setup(browser, t)
    const repos = [{ name: 'first', fullName: 'team/first', owner: 'team' }]
    let attempts = 0
    handlers['/github/projects'] = body => {
      if (body.action === 'repos') return { json: { repos } }
      attempts++
      return { json: {
        issues: [{ number: 7, title: 'Visible issue', status: 'open' }], pulls: [], actions: [], actionsError: 'UTR-609',
      } }
    }
    await page.evaluate(() => setSidebarMode('projects'))
    const error = page.locator('.gh-section .gh-error-inline')
    await error.waitFor({ state: 'attached' })
    assert.equal(attempts, 2)
    assert.equal(await error.count(), 1)
    assert.match(await error.textContent(), /UTR-609/)
    assert.match(await page.locator('.gh-section .gh-item-text').textContent(), /Visible issue/)
  })

  await t.test('horizontal bots share the fold state and keep two equal columns on hover', async t => {
    const { page, state } = await setup(browser, t)
    state.preferences.botLayout = 'horizontal'
    state.bots = ['Alpha', 'A long bot name that must fit in one cell', 'Gamma'].map((title, i) => ({
      id: 'bot' + i, title, paused: i === 1, unread: i === 1,
    }))
    await page.reload()
    const toggle = page.locator('.bot-toggle')
    const grid = page.locator('.bot-grid')
    const rows = grid.locator('.bot-row')
    await grid.waitFor()
    assert.equal(await toggle.locator('small').textContent(), '3')
    assert.ok(await page.locator('.bot-header-row .bot-add-btn').isVisible())
    const bounds = () => rows.evaluateAll(nodes => nodes.map(node => {
      const { x, y, width, height } = node.getBoundingClientRect()
      return { x, y, width, height }
    }))
    for (const width of [200, 320, 560]) {
      await page.evaluate(width => setSidebarWidth(width), width)
      const before = await bounds()
      const [a, b, c] = before
      assert.equal(a.y, b.y)
      assert.ok(b.x >= a.x + a.width && c.y >= a.y + a.height)
      assert.equal(c.x, a.x)
      assert.ok(before.every(rect => Math.abs(rect.width - a.width) < 1 && rect.height === 34))
      assert.ok(await grid.evaluate(el => el.scrollWidth === el.clientWidth))
      await rows.first().hover()
      assert.deepEqual(await bounds(), before)
      assert.equal(await rows.first().evaluate(el => getComputedStyle(el, '::before').inset), '0px')
    }
    await toggle.click()
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
    assert.ok(await grid.isHidden())
    await page.reload()
    await toggle.waitFor()
    assert.ok(await grid.isHidden())
    await page.evaluate(() => { snapshot.preferences.botLayout = 'vertical'; render() })
    assert.ok(await page.locator('.bot-column').isHidden())
    await toggle.click()
    assert.ok(await page.locator('.bot-column').isVisible())
    await page.reload()
    await grid.waitFor()
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
  })

  await t.test('bot polling preserves loaded pages and a new draft in an inactive task', async t => {
    const { page, handlers, state } = await setup(browser, t)
    const send = delayed()
    const bot = { id: 'bot1', name: 'Test Bot', title: 'Test Bot', memory: -1, project: 'sample' }
    const tabs = ['first', 'second'].map(id => ({ id, name: id, project: 'sample' }))
    state.bots = [bot]
    await page.evaluate(() => refresh())
    await page.waitForFunction(() => snapshot.bots?.length)
    let count = 120
    handlers['/bots'] = body => {
      if (body.action === 'send') return send.handle(body)
      const selected = tabs.find(item => item.id === body.taskId) || tabs[0]
      const jobs = Array.from({ length: count }, (_, n) => ({
        id: 'job' + n, created: Date.now(), source: 'user', message: 'message ' + (n + 1), cursor: n + 1, status: 'queued',
      })).filter(job => !body.before || job.cursor < body.before).slice(-100)
      return { json: { selected, tabs, bot, requests: [], jobs } }
    }
    await page.evaluate(() => botUi.open('bot1', 'first'))
    await page.locator('.bot-feed > button').first().click()
    const length = n => page.waitForFunction(n => document.querySelectorAll('.bot-feed .bot-user').length === n, n)
    await length(120)
    count++
    await length(121)
    const history = await page.locator('.bot-feed .web-message-body').allTextContents()
    assert.deepEqual(history, Array.from({ length: 121 }, (_, index) => 'message ' + (index + 1)))
    const textarea = page.locator('.bot-composer textarea')
    await textarea.fill('sent')
    await textarea.press('Enter')
    await send.started
    await textarea.fill('replacement')
    await page.locator('.bot-task-tabs button').nth(1).click()
    const late = page.waitForResponse(response => response.url().endsWith('/bots') && response.request().postDataJSON().action === 'send')
    send.reply({ ok: true })
    await (await late).finished()
    await page.locator('.bot-task-tabs button').first().click()
    assert.equal(await textarea.inputValue(), 'replacement')
  })

  await t.test('deferred sound catalog, notification counts and upload limits', async t => {
    const { page, handlers } = await setup(browser, t)
    const result = await page.evaluate(() => {
      const sound = 'notifications/done/custom.wav'
      const selected = []
      const picker = window.UtaruChatSounds({
        t, updatePreferences() {}, playAudio(file) { selected.push(file) },
      })
      picker.applyPreferences({ soundWorkDone: sound })
      picker.setSounds({ done: ['notifications/done/default.wav', sound] })
      document.getElementById('sound-done-play').click()
      return { sound, selected }
    })
    assert.deepEqual(result.selected, [result.sound])
    assert.match(await page.locator('#web-chat-attach').getAttribute('title'), /8.*16.*200.*32.*64/)
    const testNotification = () => page.evaluate(() => document.getElementById('notif-test-btn').onclick())
    handlers['/notifications/test'] = () => ({ status: 409, json: { code: 'UTR-687' } })
    await testNotification()
    assert.match(await page.locator('#notif-error-msg').textContent(), /UTR-687/)
    handlers['/notifications/test'] = () => ({ json: { sent: 2 } })
    await testNotification()
    assert.match(await page.locator('#notif-status-msg').textContent(), /Firebase.*2/)
  })
})
