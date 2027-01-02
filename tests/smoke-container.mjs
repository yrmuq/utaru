import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import WebSocket from 'ws'
import { once } from 'node:events'
import { operations } from '../scripts/api-contract.mjs'

const image = process.argv[2] || 'utaru:local'
const password = randomBytes(24).toString('hex')
const name = 'utaru-test-' + password.slice(0, 10)
let sessionCookie = ''
const webhookToken = randomBytes(24).toString('hex')
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim()
const chats = {
  antigravity: '010f3c6f-c8cf-4bbf-a304-4889c509f8a8',
  codex: '79f0455a-f924-4373-bc58-a494e36d3579',
}

async function until(callback, label, timeout = 25_000) {
  const end = Date.now() + timeout
  let last
  do {
    try {
      const result = await callback()
      if (result) return result
    } catch (error) {
      last = error.message
    }
    await sleep(250)
  } while (Date.now() < end)
  throw new Error(`${label}: ${last || 'timed out'}`)
}

const openContainer = name + '-open'
let origin

function startContainer(container, ...environment) {
  docker('run', '-d', '--name', container, '--init', '--security-opt', 'no-new-privileges:true',
    ...environment, '-p', '127.0.0.1::7681', image)
  return 'http://' + docker('port', container, '7681/tcp')
}

async function api(path, payload, expected = 200) {
  const res = await fetch(origin + path, {
    method: payload === undefined ? 'GET' : 'POST',
    headers: { Cookie: sessionCookie, 'Content-Type': 'application/json', Origin: origin },
    body: payload === undefined ? undefined : JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  })
  const data = await res.json()
  assert.equal(res.status, expected, JSON.stringify(data))
  return data
}

const nativeHeaders = token => ({ 'X-Forwarded-Proto': 'https', 'Content-Type': 'application/json',
  ...(token && { Authorization: 'Bearer ' + token }) })
async function nativeApi(token, path, payload, expected = 200, headers = {}) {
  const method = payload === undefined ? 'GET' : 'POST'
  const res = await fetch(origin + '/api/v1/' + path, { method, headers: { ...nativeHeaders(token), ...headers },
    body: payload === undefined ? undefined : JSON.stringify(payload), signal: AbortSignal.timeout(10000) })
  const value = await res.json()
  assert.equal(res.status, expected, method + ' ' + path + ' returned ' + res.status + ' ' + (value.code ?? ''))
  assert.equal(res.headers.has('set-cookie'), false)
  if (res.ok) {
    assert.equal(res.headers.get('x-utaru-api'), '1')
    const op = operations.find(o => o.method === method && o.path === path.split('?')[0])
    if (op?.output) op.output.parse(value)
  }
  return value
}
async function nativeSocket(token, channel) {
  const socket = new WebSocket(origin.replace('http:', 'ws:') + '/ws/v1/' + channel, { headers: nativeHeaders(token) })
  const [first] = await once(socket, 'message', { signal: AbortSignal.timeout(10000) })
  return { socket, packet: JSON.parse(first) }
}

async function webhook(path, payload, expected = 200, token = webhookToken) {
  const res = await fetch(origin + '/api/webhook' + path, {
    method: payload === undefined ? 'GET' : 'POST',
    headers: { 'X-Webhook-Token': token, 'Content-Type': 'application/json' },
    body: payload === undefined ? undefined : JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  })
  const data = await res.json()
  assert.equal(res.status, expected, JSON.stringify(data))
  return data
}

async function webhookResult(payload) {
  const accepted = await webhook('', payload, 202)
  return until(async () => {
    const job = await webhook('/jobs/' + accepted.jobId)
    return ['succeeded', 'failed'].includes(job.status) && job
  }, 'webhook result')
}

async function terminal(profile, project, mode, chat, input, marker, interact, loginMethod) {
  const active = await api('/api/sessions/start', { profile, project, mode, chat, loginMethod })
  const socket = new WebSocket(origin.replace('http:', 'ws:') + '/ws/' + active.id, {
    headers: { Cookie: sessionCookie, Origin: origin },
  })
  let tty = ''
  let inputSent = false
  const received = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Missing ${marker} in terminal: ${tty}`)), 15_000)
    socket.on('message', (data, binary) => {
      if (!binary) return
      tty += data.toString()
      if (input && !inputSent && tty.includes('%')) {
        inputSent = true
        socket.send(Buffer.from(input + '\r'))
      }
      if (tty.includes(marker)) {
        clearTimeout(timer)
        resolve(tty)
      }
    })
    socket.once('error', error => {
      clearTimeout(timer)
      reject(error)
    })
    socket.once('close', () => {
      clearTimeout(timer)
      if (!tty.includes(marker)) reject(new Error(`Terminal closed before ${marker}: ${tty}`))
    })
    socket.once('open', () => {
      socket.send(JSON.stringify({ cols: 120, rows: 30 }))
    })
  })
  try {
    const output = await received
    await interact?.(socket, active.id)
    return output
  } finally {
    socket.close()
    await api('/api/sessions/stop', { id: active.id })
    await until(async () => !(await api('/api/state')).sessions.some(session => session.id === active.id), 'terminal stop')
  }
}

try {
  docker('run', '--rm', '--network', 'none', '--entrypoint', 'sh', image, '-ec', `
    test -x /usr/local/bin/gh
    test -x /usr/local/bin/utaru-chrome-mcp
    test -x /usr/local/bin/chromium
    test -s /opt/utaru/terminal/codemirror.js
    test ! -e /opt/utaru/node_modules/esbuild
    test ! -e /opt/utaru/node_modules/codemirror
    test ! -e /usr/bin/pebble
    test -e /var/lib/dpkg/status
    test "$(id -u coder)" = 1000
    test -z "$(find /opt/utaru/node_modules "$PLAYWRIGHT_BROWSERS_PATH" /usr/local/bin/mise -newermt @0 -print -quit)"
    node -e "require('node:fs').accessSync(require('playwright-core').chromium.executablePath(), 1)"
  `)
  execFileSync('bash', ['tests/proxy-smoke.sh', image], { stdio: 'inherit' })
  docker('run', '--rm', '--network', 'none', '-v', process.cwd() + '/scripts/agent-skills:/skills:ro',
    '--entrypoint', 'node', image, '--input-type=module', '-e', `
      import { execFileSync } from 'node:child_process'
      import { Sandbox } from './scripts/sandbox.mjs'
      console.warn = (...args) => { throw new Error(args.join(' ')) }
      const sandbox = new Sandbox({ skills: '/skills' })
      await sandbox.refreshSkillsAccess()
      execFileSync('/bin/sh', ['-ec', 'test -r /skills/utaru-vault/SKILL.md && ! test -w /skills/utaru-vault/SKILL.md'],
        { uid: 20001, gid: 1000 })
    `)
  console.log('Verified shared skill access on a read-only bind mount.')
  const openOrigin = startContainer(openContainer, '-v', '/builds', '-v', '/utilities', '-e', 'UTARU_PROXY=true')
  await until(async () => (await fetch(openOrigin + '/healthz', { signal: AbortSignal.timeout(1000) })).ok, 'open container health')
  assert.equal((await (await fetch(openOrigin + '/livez')).json()).ready, true)
  docker('exec', openContainer, 'test', '-f', '/builds/.imported-v1')
  const runtime = docker('exec', openContainer, 'node', '--version')
  assert.equal(runtime, readFileSync('scripts/install-node.sh', 'utf8').match(/^version=(v[\d.]+)$/m)?.[1])
  console.log('Verified container Node.js', runtime)
  assert.equal((await fetch(openOrigin + '/')).status, 200)
  assert.deepEqual(await (await fetch(openOrigin + '/api/auth/status')).json(), { setupRequired: true, authenticated: false })
  assert.equal((await fetch(openOrigin + '/api/state')).status, 401)
  assert.equal((await fetch(openOrigin + '/api/integrations')).status, 401)
  assert.equal((await fetch(openOrigin + '/api/webhook', { method: 'POST' })).status, 503)
  const setupRes = await fetch(openOrigin + '/api/auth/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: openOrigin },
    body: JSON.stringify({ username: 'smokeadmin', password }),
  })
  assert.equal(setupRes.status, 200)
  const openCookie = (setupRes.headers.get('set-cookie') || '').split(';')[0]
  assert.ok(openCookie.startsWith('utaru_session='))
  assert.equal((await fetch(openOrigin + '/api/state', { headers: { Cookie: openCookie } })).status, 200)
  const createProfile = await fetch(openOrigin + '/api/profiles', {
    method: 'POST', headers: { Cookie: openCookie, Origin: openOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ label: 'Upgrade test', provider: 'codex' }),
  })
  assert.equal(createProfile.status, 200)
  const upgrade = await createProfile.json()
  assert.equal(upgrade.folder, 'codex-1')
  assert.ok(Number.isInteger(upgrade.uid))
  docker('exec', openContainer, 'sh', '-ec', `
    mkdir -p /core/codex-1/.codex/skills/extra /core/codex-1/.npm/_cacache
    printf 'old' > /core/codex-1/.codex/skills/extra/SKILL.md
    printf 'preserved' > /core/codex-1/.npm/_cacache/data
    mkdir -p /core/codex-1/android/sdk
    printf 'PK\\003\\004sample' > /core/codex-1/android/gradle.zip
    git init -q /projects/previous
    cd /projects/previous
    printf '/target/\\n' > .gitignore
    mkdir -p target/debug/build
    touch Cargo.toml target/.rustc_info.json target/debug/.cargo-lock
    printf 'Signature: 8a477f597d28d172789f06886806bc55' > target/CACHEDIR.TAG
    printf 'recovered' > target/debug/build/result
    mkdir -p .tools/jdk/bin
    printf '/.tools/\\n' >> .gitignore
    printf 'JAVA_VERSION="21"' > .tools/jdk/release
    printf 'sample' > .tools/jdk/bin/java
    chmod -R a+rX /projects/previous
    unlink /builds/.imported-v4
    unlink /builds/.imported-v5
    unlink /builds/.imported-v6
    install -d -o 1000 -g 1000 -m 2700 /skills/imported
    install -o 1000 -g 1000 -m 0600 /dev/null /skills/imported/SKILL.md
    printf '%s\\n' '---' 'name: Shared' '---' > /skills/imported/SKILL.md
    install -o 1000 -g 1000 -m 0600 /dev/null /tmp/unshared
    ln -s /tmp/unshared /skills/imported/unshared
  `)
  docker('restart', openContainer)
  const restartedOrigin = 'http://' + docker('port', openContainer, '7681/tcp')
  await until(async () => (await fetch(restartedOrigin + '/healthz', { signal: AbortSignal.timeout(1000) })).ok, 'restarted container health')
  docker('exec', openContainer, 'test', '-f', '/builds/.imported-v1')
  docker('exec', openContainer, 'test', '!', '-e', '/core/.personal-review')
  const oldSkill = '/core/codex-1/.codex/skills/extra/SKILL.md'
  docker('exec', openContainer, 'test', '!', '-e', oldSkill)
  assert.equal(docker('exec', openContainer, 'cat', '/builds/cache/npm/' + upgrade.uid + '/_cacache/data'), 'preserved')
  assert.equal(docker('exec', openContainer, 'cat', '/core/codex-1/.npm/_cacache/data'), 'preserved')
  docker('exec', openContainer, 'test', '-f', '/builds/.imported-v5')
  docker('exec', openContainer, 'test', '-f', '/builds/.imported-v6')
  assert.match(docker('exec', openContainer, 'readlink', '/core/codex-1/android/gradle.zip'), /^\/builds\/cache\/projects\//)
  assert.equal(docker('exec', openContainer, 'cat', '/core/codex-1/android/gradle.zip'), 'PK\x03\x04sample')
  assert.match(docker('exec', openContainer, 'readlink', '/projects/previous/target'), /^\/builds\/apps\/\.recovered\//)
  assert.match(docker('exec', openContainer, 'readlink', '/projects/previous/.tools/jdk'), /^\/utilities\/versions\/\.recovered\//)
  assert.equal(docker('exec', openContainer, 'cat', '/projects/previous/target/debug/build/result'), 'recovered')
  console.log('Verified persistent build and tool volumes on first launch and restart with an existing account.')
  assert.equal(docker('exec', openContainer, 'stat', '-c', '%a:%u:%g', '/skills/imported/SKILL.md'), '640:1000:1000')
  assert.equal(docker('exec', openContainer, 'stat', '-c', '%a', '/tmp/unshared'), '600')
  const cookie = { headers: { Cookie: openCookie } }
  assert.equal((await fetch(restartedOrigin + '/api/storage')).status, 401)
  const storage = await (await fetch(restartedOrigin + '/api/storage', cookie)).json()
  assert.equal(storage.persistent, true)
  assert.ok(storage.summary.completed >= 3 && storage.summary.failed === 0)
  assert.ok(storage.sizes.core > 0 && storage.cache > 0)
  assert.ok(storage.projects.some(project => project.name === 'previous' && project.builds > 0))
  assert.equal((await fetch(restartedOrigin + '/api/skills')).status, 401)
  assert.deepEqual(await (await fetch(restartedOrigin + '/api/skills', cookie)).json(),
    [{ name: 'Shared', path: '/skills/imported/SKILL.md' }])
  assert.equal(docker('exec', openContainer, 'stat', '-c', '%a:%u', '/run/utaru/admin'), '700:0')
  assert.match(docker('exec', openContainer, 'sh', '-ec',
    "printf 'RESET\\n' | script -qec utaru-reset-2fa /dev/null"), /2FA disabled/)
  assert.equal((await fetch(restartedOrigin + '/api/state', cookie)).status, 401)
  docker('rm', '-fv', openContainer)
  origin = startContainer(name, '--tmpfs', '/terminal:mode=0755', '--tmpfs', '/builds:mode=0755,exec',
    '-e', `UTARU_WEB_PASSWORD=${password}`, '-e', `UTARU_WEBHOOK_TOKEN=${webhookToken}`)
  await until(async () => (await fetch(origin + '/healthz', { signal: AbortSignal.timeout(1000) })).ok, 'container health')
  assert.equal((await fetch(origin + '/api/state')).status, 401)
  assert.deepEqual(await (await fetch(origin + '/api/auth/status')).json(), { setupRequired: false, authenticated: false })
  const loginRes = await fetch(origin + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ username: 'admin', password }),
  })
  assert.equal(loginRes.status, 200)
  sessionCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0]
  assert.ok(sessionCookie.startsWith('utaru_session='))
  assert.deepEqual(await api('/api/proxy', { action: 'status' }), { unavailable: true })
  const devLoginRes = await fetch(origin + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password, mode: 'device', deviceName: 'Smoke Pixel', platform: 'android' }),
  })
  assert.equal(devLoginRes.status, 200)
  const devData = await devLoginRes.json()
  assert.ok(devData.device.token.startsWith('utd_'))
  assert.equal((await fetch(origin + '/api/mobile/status', { headers: { Authorization: 'Bearer ' + devData.device.token } })).status, 200)
  await api('/api/auth/devices/revoke', { id: devData.device.id })
  assert.equal((await fetch(origin + '/api/mobile/status', { headers: { Authorization: 'Bearer ' + devData.device.token } })).status, 401)
  assert.equal((await fetch(origin + '/api/v1/auth/status')).status, 403)
  await nativeApi(null, 'state', undefined, 401)
  await nativeApi(null, 'state', undefined, 403, { Cookie: sessionCookie })
  const signIn = platform => nativeApi(null, 'auth/login', { username: 'admin', password, platform, deviceName: platform })
  const linux = (await signIn('linux')).device
  const android = (await signIn('android')).device
  assert.equal((await fetch(origin + '/api/state', { headers: nativeHeaders(linux.token) })).status, 401)
  assert.equal((await nativeApi(linux.token, 'info')).apiVersion, 1)
  assert.ok((await nativeApi(android.token, 'openapi.json')).paths['/profiles'].post)
  await nativeApi(android.token, 'mobile/status')
  await nativeApi(android.token, 'sessions/start', { mode: 'shell' }, 400)
  await nativeApi(linux.token, 'auth/device-session', {}, 404)
  const events = await nativeSocket(android.token, 'events')
  assert.equal(events.packet.type, 'ready')
  const onceKey = { 'Idempotency-Key': randomUUID() }
  const created = await nativeApi(linux.token, 'project-lists', { name: 'Native test' }, 200, onceKey)
  await nativeApi(linux.token, 'project-lists', { name: 'Native test' }, 409, onceKey)
  const sync = await nativeApi(android.token, 'changes?since=' + events.packet.cursor)
  assert.ok(sync.domains.includes('project-lists'))
  assert.ok((await nativeApi(android.token, 'state')).projectLists.some(l => l.id === created.id))
  await nativeApi(android.token, 'project-lists/delete', { id: created.id })
  await nativeApi(linux.token, 'packages', { kind: 'skills', action: 'list' })
  await nativeApi(android.token, 'integrations')
  const revoked = once(events.socket, 'close', { signal: AbortSignal.timeout(10000) })
  await nativeApi(linux.token, 'auth/devices/revoke', { id: android.id })
  assert.equal((await revoked)[0], 4001)
  await nativeApi(android.token, 'state', undefined, 401)
  await nativeApi(android.token, 'mobile/status', undefined, 401)
  console.log('Verified native API login, state sync, duplicate submission protection and socket revocation.')
  const page = await fetch(origin + '/', { headers: { Cookie: sessionCookie } })
  const markup = await page.text()
  assert.ok(markup.includes('<title>Utaru</title>'))
  assert.ok(markup.includes('href="/assets/favicon-large.ico"'))
  assert.ok(markup.includes('src="/assets/sheep-logo.png"'))
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  const shellScripts = [...markup.matchAll(/<script\b[^>]*\bsrc="(\/[^"]+)"/g)].map(match => match[1])
  for (const script of ['/vendor/marked.js', '/vendor/purify.js', '/ui/chat-markup.js', '/ui/chat-files.js', '/ui/appearance-menu.js',
    '/ui/icons.js', '/ui/workspace.js', '/ui/dialogs.js', '/ui/settings.js', '/ui/theme-demo.js', '/ui/proxy.js', '/ui/packages.js', '/ui/plugins.js', '/ui/project-policy.js', '/ui/github-projects.js',
    '/ui/bots.js', '/ui/auth-screen.js', '/ui/account-login.js', '/app.js']) {
    assert.ok(shellScripts.includes(script), script)
  }
  for (const script of [...shellScripts, '/vendor/codemirror.js']) {
    const asset = await fetch(origin + script)
    assert.equal(asset.status, 200, script)
    assert.match(asset.headers.get('content-type'), /javascript/, script)
    if (script === '/vendor/codemirror.js') assert.match(await asset.text(), /UtaruPackageEditor/)
    else await asset.arrayBuffer()
  }
  const shellStyles = [...markup.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*\bhref="(\/[^"]+)"/g)].map(match => match[1])
  for (const style of ['/style.css', '/workspace.css', '/dialogs.css', '/web-chat.css', '/bots.css', '/plugins.css', '/proxy.css', '/github-projects.css']) {
    assert.ok(shellStyles.includes(style), style)
  }
  for (const style of shellStyles) {
    const asset = await fetch(origin + style)
    assert.equal(asset.status, 200, style)
    assert.match(asset.headers.get('content-type'), /text\/css/, style)
    await asset.arrayBuffer()
  }
  for (const [path, file, format] of [
    ['/favicon.ico', 'favicon.ico', 'image/x-icon'],
    ['/assets/favicon-large.ico', 'favicon-large.ico', 'image/x-icon'],
    ['/assets/sheep-logo.png', 'sheep-logo.png', 'image/png'],
  ]) {
    const asset = await fetch(origin + path, { headers: { Cookie: sessionCookie } })
    assert.equal(asset.status, 200)
    assert.equal(asset.headers.get('content-type'), format)
    assert.deepEqual(Buffer.from(await asset.arrayBuffer()), readFileSync(new URL('../assets/' + file, import.meta.url)))
  }
  const packages = (action, data) => api('/api/packages', { action, kind: 'skills', id: 'editor', ...data })
  const { version: editorVersion } = await packages('save', {
    files: [{ path: 'SKILL.md', data: Buffer.from('---\nname: Editor\n---\n').toString('base64') }],
  })
  assert.deepEqual((await packages('list')).items.find(item => item.id === 'editor').projects, [])
  const exportUrl = origin + '/api/packages/export?kind=skills&id=editor'
  assert.equal((await fetch(exportUrl)).status, 401)
  const exported = await fetch(exportUrl, { headers: { Cookie: sessionCookie } })
  assert.equal(exported.headers.get('content-type'), 'application/zip')
  assert.equal(Buffer.from(await exported.arrayBuffer()).subarray(0, 2).toString(), 'PK')
  await packages('delete', { version: editorVersion })
  const ticket = (await packages('trash')).items.find(item => item.id === 'editor').ticket
  await packages('purge', { ticket })
  const operator = await api('/api/profiles', { label: 'Antigravity 1', provider: 'antigravity' })
  const reviewer = await api('/api/profiles', { label: 'Antigravity 2', provider: 'antigravity' })
  const codex = await api('/api/profiles', { label: 'Codex 1', provider: 'codex' })
  await webhook('', { project: 'one', message: 'test' }, 401, 'wrong')
  assert.deepEqual([operator.folder, reviewer.folder, codex.folder], ['agy-1', 'agy-2', 'codex-1'])
  assert.deepEqual([operator.avatar, reviewer.avatar, codex.avatar], [null, null, null])
  assert.equal(new Set([operator.uid, reviewer.uid, codex.uid]).size, 3)
  const version = (await api('/api/state')).appRelease.current
  assert.equal(version, docker('exec', name, 'cat', '/opt/utaru/VERSION'))
  const pickedAvatar = '🦊'
  await api('/api/profiles/avatar', { profile: operator.id, avatar: '../fox' }, 400)
  await api('/api/profiles/avatar', { profile: operator.id, avatar: pickedAvatar })
  assert.equal((await api('/api/state')).profiles.find(profile => profile.id === operator.id).avatar, pickedAvatar)
  const emojiCatalogRes = await fetch(origin + '/vendor/emoji-en.json', { headers: { Cookie: sessionCookie } })
  assert.equal(emojiCatalogRes.status, 200)
  assert.ok((await api('/api/fonts')).includes('JetBrains Mono.woff2'))
  assert.equal(docker('exec', name, 'stat', '-c', '%a', '/terminal/fonts', '/terminal/themes'), '755\n755')
  docker('exec', name, 'test', '-f', '/terminal/fonts/JetBrains Mono.woff2')
  const initialAppearance = await api('/api/appearance')
  assert.ok(initialAppearance.fonts.includes('Fira Code.woff2'))
  assert.deepEqual(initialAppearance.builtInThemes.map(item => item.id), ['dark', 'light', 'silver'])
  assert.deepEqual(initialAppearance.themes, [])
  const silverBg = await fetch(origin + '/theme-images/built-in/Silver/silver.png', { headers: { Cookie: sessionCookie } })
  assert.equal(silverBg.status, 200)
  assert.equal(silverBg.headers.get('content-type'), 'image/png')
  docker('exec', name, 'sh', '-ec', `
    cp '/terminal/fonts/Fira Code.woff2' '/terminal/fonts/Test font.woff2'
    mkdir /terminal/themes/Forest
    printf '%s\\n' '# Interface' 'background = #18232F' 'panel = #202E38' 'text = #EDF5F0' > /terminal/themes/Forest/Forest.ini
  `)
  const updatedAppearance = await api('/api/appearance?refresh=1')
  assert.ok(updatedAppearance.fonts.includes('Test font.woff2'))
  assert.equal(updatedAppearance.themes.length, 1)
  assert.equal(updatedAppearance.themes[0].id, 'custom:Forest')
  assert.equal(updatedAppearance.themes[0].legacy, true)
  const colors = { ...initialAppearance.builtInThemes[0].colors, background: '#18232f', light_text: '#edf5f0' }
  const createdTheme = await api('/api/appearance/themes', { name: 'Midnight', tone: 'Black', colors }, 201)
  assert.deepEqual(createdTheme, {
    id: 'custom:Midnight', name: 'Midnight', tone: 'Black', mode: 'dark', legacy: false, colors, backgroundImage: null,
  })
  assert.match(docker('exec', name, 'cat', '/terminal/themes/Midnight/Midnight.ini'), /^theme = Black\nbackground = #18232f/)
  assert.equal((await api('/api/appearance/themes', { name: 'Midnight', tone: 'Black', colors }, 409)).code, 'UTR-372')
  assert.deepEqual((await api('/api/appearance')).themes.at(-1), createdTheme)
  const edit = { id: 'custom:Forest', tone: 'Black', colors: { ...colors, input: '#225588' } }
  const editedTheme = await api('/api/appearance/themes', edit)
  assert.deepEqual(editedTheme, { ...edit, mode: 'dark', legacy: false, name: 'Forest', backgroundImage: null })
  assert.match(docker('exec', name, 'cat', '/terminal/themes/Forest/Forest.ini'), /^theme = Black\n# Interface\n[\s\S]*input = #225588/)
  assert.deepEqual((await api('/api/appearance?refresh=1')).themes, [editedTheme, createdTheme])
  const preferences = { buildDays: 0, sidebarWidth: 345, sidebarOpen: false, expanded: ['one'] }
  await api('/api/preferences', preferences)
  assert.deepEqual((await api('/api/state')).preferences, preferences)
  const catalog = await api('/themes.json')
  assert.equal(Object.keys(catalog.antigravity).length, 8)
  assert.equal(Object.keys(catalog.codex).length, 38)
  const operatorTheme = '/api/profiles/' + operator.id + '/theme'
  assert.deepEqual(await api(operatorTheme, { theme: 'tokyo night' }), { theme: 'tokyo night' })
  assert.deepEqual(await api('/api/profiles/' + reviewer.id + '/theme'), { theme: null })
  docker('exec', '--user', operator.uid + ':1000', name, 'sh', '-ec',
    'printf \'%s\' \'{"colorScheme":"solarized light","verbosity":"high"}\' > "$1"', 'sh',
    '/core/' + operator.folder + '/.gemini/antigravity-cli/settings.json')
  assert.deepEqual(await api(operatorTheme), { theme: 'solarized light' })
  assert.deepEqual(await api(operatorTheme, { theme: 'terminal' }), { theme: null })
  assert.deepEqual(JSON.parse(docker('exec', name, 'cat', '/core/' + operator.folder + '/.gemini/antigravity-cli/settings.json')),
    { verbosity: 'high' })
  docker('exec', name, 'sh', '-ec', 'for tool in gh git-lfs mise uv uvx npm npx fd fzf ss lsof shellcheck playwright chromium chrome-devtools-mcp; do command -v "$tool"; done')
  assert.equal(docker('exec', name, 'sh', '-ec', 'command -v gh'), '/usr/local/bin/gh')
  assert.match(docker('exec', name, 'git', 'config', '--system', '--get-all', 'credential.https://github.com.helper'), /!\/usr\/bin\/gh auth git-credential/)
  for (const profile of [operator, reviewer, codex]) docker('exec', name, 'test', '-d', '/core/' + profile.folder)
  docker('exec', name, 'sh', '-ec', `
    install -d -o 1000 -g 1000 -m 2700 /skills/shared
    install -o 1000 -g 1000 -m 0600 /dev/null /skills/shared/SKILL.md
    printf '%s\\n' '---' 'name: Shared' '---' 'shared' > /skills/shared/SKILL.md
    printf '%s' '{"entries":[{"path":"/personal-skills"}]}' > /core/${operator.folder}/.gemini/config/skills.json
  `)
  for (const [folder, account] of [['one', operator], ['two', reviewer]]) {
    await api('/api/projects', { name: folder, profile: account.id })
    docker('exec', name, 'install', '-d', '-m', '0755', '/uploads/' + folder)
    docker('exec', name, 'sh', '-ec', `echo ${folder} > /uploads/${folder}/seed`)
    docker('exec', name, 'sh', '-ec', `printf 'seed\\n' > /projects/${folder}/seed`)
  }
  assert.equal((await fetch(origin + '/projects/one/seed')).status, 401)
  const projectFile = await fetch(origin + '/projects/one%20/seed', { headers: { Cookie: sessionCookie } })
  assert.equal(projectFile.status, 200)
  assert.equal((await projectFile.text()).trim(), 'seed')
  assert.deepEqual((await api('/api/policy?project=one')).policy,{ tools:[],skills:[],plugins:[],skillsWrite:false,pluginsWrite:false })
  await until(async () => (await api('/api/skills')).some(s => s.path === '/skills/shared/SKILL.md'),'shared skill scan')
  await api('/api/policy',{ project:'one',policy:{skills:['/skills/shared/SKILL.md']} })
  assert.deepEqual(await api('/api/skills?project=two'),[])
  const scheduleScope = { profile: operator.id, project: 'one', chat: chats.antigravity }
  const schedule = { ...scheduleScope, kind: 'timer', minutes: 45,
    files: [{ name: 'sample.txt', kind: 'text', data: 'YWJj' }], text: '' }
  const { items: [pending] } = await api('/api/schedule', schedule)
  assert.deepEqual(pending.labels, ['sample.txt'])
  assert.equal(pending.files, undefined)
  const timer = { ...scheduleScope, id: pending.id }
  const rejected = await api('/api/schedule/delete', { ...timer, chat: randomUUID() }, 404)
  assert.equal(rejected.code, 'UTR-257')
  const assets = await api('/api/schedule?' + new URLSearchParams(timer))
  assert.deepEqual(assets.files, schedule.files)
  assert.deepEqual((await api('/api/schedule/delete', timer)).items, [])
  await api('/api/projects', { name: 'reorder fixture', profile: operator.id })
  await api('/api/projects/reorder', { name: 'reorder fixture', profile: operator.id, before: 'one' })
  const ordered = (await api('/api/state')).projects.filter(project => project.profile === operator.id).map(project => project.name)
  assert.deepEqual(ordered, ['reorder fixture', 'one'])
  await api('/api/projects/reorder', { name: 'reorder fixture', profile: operator.id, before: 'two' }, 409)
  await api('/api/projects/delete', { name: 'reorder fixture', confirm: 'reorder fixture' })
  await Promise.all([
    terminal(operator.id, 'one', 'shell', null,
      "umask 022; grep -q shared /skills/shared/SKILL.md && ! test -w /skills/shared/SKILL.md && ! mkdir ~/.gemini/config/skills/personal 2>/dev/null && ! mkdir ~/.agents/skills/personal 2>/dev/null && test -r /projects/two/seed && ! test -r /core/agy-2 && grep -q '^CapEff:[[:space:]]*0000000000000000$' /proc/self/status && printf 'ok' > ./own && ! touch /projects/two/foreign 2>/dev/null && test $(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:7681/api/state) = 403 && printf '\\nUTARU_WRITE_%s\\n' OK",
      'UTARU_WRITE_OK'),
    terminal(reviewer.id, 'two', 'shell', null,
      "test -r /projects/one/seed && printf 'ok' > ./own && ! touch /projects/one/foreign 2>/dev/null && printf '\\nUTARU_PEER_%s\\n' OK",
      'UTARU_PEER_OK'),
  ])
  await terminal(operator.id, 'one', 'shell', null,
    `! mkdir "$HOME/temporary-build" 2>/dev/null && ! mkdir "$HOME/.local/temporary-tools" 2>/dev/null && touch "$XDG_CACHE_HOME/smoke" "$UTARU_BUILD_DIR/output" && printf '\\nUTARU_STORAGE_%s\\n' OK`,
    'UTARU_STORAGE_OK')
  await terminal(operator.id, 'one', 'shell', null,
    `test -w "$UTARU_BUILD_DIR" && test -w "$CARGO_HOME" && test -d "$TMPDIR" && test -w "$UTARU_TASK_DIR" && test "$TMPDIR" != "$UTARU_BUILD_DIR" && utaru-tool install demo 1 sh -c 'echo ok > "$UTARU_TOOL_DIR/test"' && printf '\\nUTARU_TOOL_%s\\n' READY`,
    'UTARU_TOOL_READY')
  await terminal(reviewer.id, 'two', 'shell', null,
    `dir=$(utaru-tool install demo 1 false) && grep -q ok "$dir/test" && ! test -w "$dir/test" && printf '\\nUTARU_TOOL_%s\\n' REUSED`,
    'UTARU_TOOL_REUSED')
  const skillsManifest = '/core/' + operator.folder + '/.gemini/config/skills.json'
  assert.deepEqual(JSON.parse(docker('exec', name, 'cat', skillsManifest)).entries, [
    { path: '/skills' }, { path: '/opt/utaru/scripts/agent-skills' },
  ])
  assert.equal(docker('exec', name, 'cat', '/projects/one/own'), 'ok')
  assert.equal(docker('exec', name, 'cat', '/projects/two/own'), 'ok')
  docker('exec', name, 'test', '!', '-e', '/projects/one/foreign')
  docker('exec', name, 'test', '!', '-e', '/projects/two/foreign')

  await terminal(operator.id, 'one', 'shell', null,
    'zsh -fc $\'test "$TMPPREFIX" = "${TMPDIR%/}/zsh" && grep -qx heredoc <<EOF\\nheredoc\\nEOF\\n\' && printf \'\\nUTARU_HEREDOC_%s\\n\' OK',
    'UTARU_HEREDOC_OK')

  await terminal(operator.id, 'one', 'shell', null,
    'test "$(cat "$UTARU_UPLOADS_DIR/seed")" = one && ! touch "$UTARU_UPLOADS_DIR/write" 2>/dev/null && ! cat /uploads/two/seed >/dev/null 2>&1 && printf "\\nUTARU_UPLOADS_%s\\n" OK',
    'UTARU_UPLOADS_OK')

  await terminal(operator.id, 'one', 'shell', null,
    "umask 077; echo first > /shared/public/one/result.txt && ! touch /shared/public/foreign 2>/dev/null && printf '\\nUTARU_SHARE_%s\\n' OK",
    'UTARU_SHARE_OK')
  await terminal(reviewer.id, 'two', 'shell', null,
    "grep -qx first /shared/public/one/result.txt && ! touch /shared/public/one/hijack 2>/dev/null && (cat /shared/public/one/result.txt; echo second) > /shared/public/two/result.txt && printf '\\nUTARU_EXCHANGE_%s\\n' OK",
    'UTARU_EXCHANGE_OK')
  assert.equal((await fetch(origin + '/shared/public/two/result.txt')).status, 401)
  const exchangeFile = await fetch(origin + '/shared/public/two/result.txt', { headers: { Cookie: sessionCookie } })
  assert.equal(await exchangeFile.text(), 'first\nsecond\n')

  await terminal(operator.id, 'one', 'shell', null,
    "umask 077; echo fixture > /shared/private/one/key && ! mkdir /shared/private/foreign 2>/dev/null && printf '\\nUTARU_PRIVATE_%s\\n' OK",
    'UTARU_PRIVATE_OK')
  const hostListing = docker('exec', '--user', '1000:1000', name, 'ls', '/shared/private').split('\n')
  assert.ok(hostListing.includes('one') && hostListing.includes('two'))
  docker('exec', '--user', '1000:1000', name, 'sh', '-ec',
    'grep -qx fixture /shared/private/one/key && echo imported > /shared/private/one/host')
  await terminal(operator.id, 'one', 'shell', null,
    "grep -qx imported /shared/private/one/host && printf '\\nUTARU_IMPORT_%s\\n' OK", 'UTARU_IMPORT_OK')
  for (const profile of [operator, reviewer]) {
    await terminal(profile.id, 'two', 'shell', null,
      "! cat /shared/private/one/key 2>/dev/null && ! rm /shared/private/one/key 2>/dev/null && ! ls /shared/private 2>/dev/null && printf '\\nUTARU_ISOLATED_%s\\n' OK",
      'UTARU_ISOLATED_OK')
  }
  docker('exec', name, 'ln', '-s', '/shared/private/one/key', '/shared/public/alias')
  for (const path of ['/shared/private/one/key', '/shared/public/alias', '/shared/alias']) {
    assert.equal((await fetch(origin + path, { headers: { Cookie: sessionCookie } })).status, 404, path)
  }
  const download = await fetch(origin + '/api/v1/files/shared/public/two/result.txt', { headers: nativeHeaders(linux.token) })
  assert.match(download.headers.get('content-disposition'), /^attachment/)
  assert.equal(await download.text(), 'first\nsecond\n')
  await nativeApi(linux.token, 'files/shared/private/one/key', undefined, 404)
  await nativeApi(linux.token, 'files/shared/public/alias', undefined, 404)
  console.log('Verified public exchange, private file isolation and authenticated viewer restrictions.')

  const toolChecks = [
    'test ! -e /usr/bin/pebble',
    'actionlint -version',
    "test \"$(printf 'tool: utaru\\n' | yq -r '.tool')\" = utaru",
    "printf '%s\\n' '---' 'tool: utaru' | yamllint -",
    'python3 -c \'from PIL import Image; import yaml; assert Image.new("RGB", (1, 1)).size == (1, 1); assert yaml.safe_load("tool: utaru")["tool"] == "utaru"\'',
    "test \"$(convert -size 1x1 xc:black png:- | identify -format '%wx%h' png:-)\" = 1x1",
    'rsync --version >/dev/null',
    'socat -V >/dev/null',
    "printf '\\nUTARU_TOOLS_%s\\n' OK",
  ]
  await terminal(operator.id, 'one', 'shell', null, toolChecks.join(' && '), 'UTARU_TOOLS_OK')

  const extraToolChecks = [
    'for tool in dos2unix zip zstd xxd shfmt ninja xmlstarlet rsvg-convert optipng jpegoptim cwebp gpg pdftotext qpdf redis-cli skopeo websocat ast-grep hadolint; do command -v "$tool" || exit; done',
    'strace -qq -o /dev/null /usr/bin/true',
    'websocat --version',
    'ast-grep --version',
    'hadolint --version',
    'skopeo --version',
    "printf '\\nUTARU_EXTRA_TOOLS_%s\\n' OK",
  ]
  await terminal(operator.id, 'one', 'shell', null, extraToolChecks.join(' && '), 'UTARU_EXTRA_TOOLS_OK')

  const guiChecks = [
    'dpkg-query -W fonts-noto-core libxkbcommon-x11-0',
    'test ! -w /var/lib/dpkg/status',
    'pkg-config --exists wayland-client xkbcommon',
    'for tool in sway grim wtype gdbus Xvfb xwininfo; do command -v "$tool" || exit; done',
    'command -v wlrctl',
    "printf '\\nUTARU_GUI_TOOLS_%s\\n' OK",
  ]
  await terminal(operator.id, 'one', 'shell', null, guiChecks.join(' && '), 'UTARU_GUI_TOOLS_OK')

  const links = await terminal(operator.id, 'one', 'shell', null,
    '"$BROWSER" "https://example.com/"browser && printf \'\\033]8;;https://example.com/%s\\007example\\033]8;;\\007\\nUTARU_LINKS_%s\\n\' label OK',
    'UTARU_LINKS_OK')
  assert.match(links, /https:\/\/example\.com\/browser/)
  assert.match(links, /\x1b\]8;[^;]*;https:\/\/example\.com\/label/)

  await terminal(operator.id, 'one', 'shell', null,
    "seq 120; stty raw -echo; printf '\\r\\nUTARU_SCROLL_%s\\r\\n' READY; head -c 6 | od -An -tx1 > ./arrow-input; stty sane",
    'UTARU_SCROLL_READY', async (socket, id) => {
      const state = () => docker('exec', '--user', `${operator.uid}:1000`, name, 'tmux', '-S',
        `/run/utaru/${operator.id}/${id}`, 'display-message', '-p', '#{pane_in_mode}:#{scroll_position}:#{history_size}')
      socket.send(Buffer.from('\x1b[<64;10;5M'))
      await until(() => {
        assert.match(state(), /^1:12:/)
        return true
      }, 'mouse scrollback')
      socket.send(Buffer.from('\x1b[<64;10;5M'))
      await until(() => {
        assert.match(state(), /^1:24:/)
        return true
      }, 'mouse scrollback in copy mode')
      socket.send(Buffer.from('\x1b[A\x1b[B'))
      await until(() => docker('exec', name, 'cat', '/projects/one/arrow-input').length > 0, 'prompt arrow keys')
      assert.match(state(), /^0:/)
      assert.match(docker('exec', name, 'cat', '/projects/one/arrow-input'), /^1b (?:5b|4f) 41 1b (?:5b|4f) 42$/)
    })

  await api('/api/projects/bind', { name: 'one', profile: codex.id })
  await terminal(operator.id, 'one', 'shell', null,
    "test -r ./seed && test -r ./own && ! chmod 600 ./own 2>/dev/null && ! touch ./denied 2>/dev/null && printf '\\nUTARU_READ_%s\\n' OK", 'UTARU_READ_OK')
  docker('exec', name, 'test', '!', '-e', '/projects/one/denied')
  await terminal(codex.id, 'one', 'shell', null,
    "test -r /etc/codex/skills/shared/SKILL.md && ! test -L ~/.codex/skills && ! mkdir ~/.codex/skills/personal 2>/dev/null && ! touch ~/.codex/memories/MEMORY.md 2>/dev/null && test -r ~/.codex/skills/utaru-vault/SKILL.md && ! test -e /skills/utaru-vault && printf 'changed' > ./after && printf 'ok' > ./own && printf '\\nUTARU_MOVE_%s\\n' OK", 'UTARU_MOVE_OK')
  await terminal(codex.id, 'one', 'shell', null,
    "setsid sh -c 'echo $$ > ./detached-pid; exec sleep 300' < /dev/null > /dev/null 2>&1 & while ! test -s ./detached-pid; do sleep .05; done; printf '\\nUTARU_DETACH_%s\\n' OK",
    'UTARU_DETACH_OK')
  const detached = docker('exec', name, 'cat', '/projects/one/detached-pid')
  assert.match(detached, /^\d+$/)
  docker('exec', name, 'test', '!', '-e', `/proc/${detached}`)

  // Force the background-poll order even when this test runs in under a minute.
  assert.equal((await api('/api/usage/' + reviewer.id)).issue, 'setup')
  const seed = String.raw`
    import { mkdirSync, writeFileSync } from 'node:fs'
    import { DatabaseSync } from 'node:sqlite'
    mkdirSync('/plugins/shared/rules', { recursive: true })
    writeFileSync('/plugins/shared/plugin.json', '{"name":"Shared rules"}')
    writeFileSync('/plugins/shared/rules/AGENTS.md', 'SHARED_POLICY')
    const agyHome = '/core/${operator.folder}/.gemini/antigravity-cli'
    const codexHome = '/core/${codex.folder}/.codex'
    mkdirSync(agyHome, { recursive: true })
    mkdirSync(codexHome, { recursive: true })
    writeFileSync(codexHome + '/auth.json', '{}')
    const agyDb = new DatabaseSync(agyHome + '/conversation_summaries.db')
    agyDb.exec('CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, workspace_uris TEXT, last_modified_time TEXT)')
    agyDb.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)').run('${chats.antigravity}', 'Old chat', '["file:///projects/one"]', '2026-01-01')
    agyDb.close()
    const cdxDb = new DatabaseSync(codexHome + '/state_5.sqlite')
    cdxDb.exec('CREATE TABLE threads (id TEXT, cwd TEXT, title TEXT, archived INTEGER)')
    cdxDb.prepare('INSERT INTO threads VALUES (?, ?, ?, ?)').run('${chats.codex}', '/projects/one', 'Current chat', 1)
    cdxDb.close()
    const fixture = (provider, name, lines) => {
      const dir = '/core/cli/' + provider + '/.local/bin'
      mkdirSync(dir, { recursive: true })
      writeFileSync(dir + '/' + name, ['#!/bin/sh', ...lines, ''].join('\n'), { mode: 0o755 })
    }
    const emit = event => "printf '%s\\n' '" + JSON.stringify(event) + "'"
    fixture('antigravity', 'agy', [
      'if test "$1" = --disable-memory; then shift; if test "$1" = --version; then echo 1.6.4; exit 0; fi; fi',
      'if test "$1" = --help; then echo "  --no-server   Standalone session"; exit 0; fi',
      'if test "$1" = --no-server; then shift; fi',
      'test "$AGY_CLI_DISABLE_AUTO_UPDATE" = true || exit 1',
      'if test "$1" = --output-format; then',
      '  set -e',
      '  case " $* " in *" --model gemini-4-neon-high "*) ;; *) exit 1 ;; esac',
      '  case " $* " in *" --effort "*) exit 1 ;; esac',
      '  jq -e \' .message.content == "callback sample" \' > /dev/null',
      '  test -z "$UTARU_WEBHOOK_TOKEN"',
      '  if test -f ./codex-edit; then ! touch ./unexpected 2>/dev/null; else echo agy > ./agy-edit; fi',
      emit({ event: 'result', result: {
        conversation_id: '${chats.antigravity}', status: 'SUCCESS', response: 'agy', structured_output: { ok: true },
      } }),
      'elif test "$1" = --remote-control; then',
      '  test -w . && ! touch /projects/one\\ moved/blocked-by-remote 2>/dev/null || exit 1',
      '  printf "%s\\n" "Remote control on for this session."',
      '  sleep 45',
      'elif test "$1" = usage; then',
      '  if test -f "$HOME/.mock-requires-login" && ! test -f "$HOME/.mock-login"; then echo "Not logged in" >&2; exit 1; fi',
      emit({ command: { data: { groups: [{ buckets: [{ remaining_fraction: 0.62, window: '5h' }] }] } } }),
      'elif test "$1" = models; then',
      '  echo "gemini-4-neon-high      Gemini 4 Neon (High)"',
      '  echo "gemini-4-neon-medium    Gemini 4 Neon (Medium)"',
      'elif test "$*" = "login --status"; then',
      '  if test -f "$HOME/.mock-requires-login" && ! test -f "$HOME/.mock-login"; then echo "Error: not signed in" >&2; exit 1; fi',
      '  echo "Signed in"',
      'elif test "$*" = "login --no-browser" || test "$*" = "acp --login"; then',
      '  echo UTARU_AGY_CODE',
      '  echo "https://accounts.google.com/o/oauth2/auth?client_id=fixture"',
      '  IFS= read -r code && test "$code" = fixture-code && touch "$HOME/.mock-login"',
      'elif test "$*" = acp; then',
      '  exec /usr/local/bin/node /core/cli/antigravity/.local/bin/mock-acp.mjs',
      'elif test "$#" = 0; then',
      '  printf "UTARU_AGY_OAUTH\\nSelect login method:\\n > 1. Google OAuth\\n"',
      '  IFS= read -r selection && test -z "$selection" || exit 1',
      '  "$BROWSER" "https://accounts.google.com/o/oauth2/auth?client_id=fixture"',
      '  IFS= read -r code && test "$code" = fixture-code && touch "$HOME/.mock-login"',
      'else',
      '  echo \'{"hookEventName":"PreInvocation","conversationId":"${chats.antigravity}"}\' | python3 /opt/utaru/scripts/session-hook.py event PreInvocation | grep -q SHARED_POLICY || exit 1',
      '  test "$1" = --conversation && test "$3" = --no-server && test "$2" = ${chats.antigravity} && pwd && (touch ./unexpected 2>/dev/null || echo UTARU_RESUME_RO) && sleep 45',
      'fi',
    ])
    fixture('codex', 'codex', [
      'if test "$1" = -c && test "$2" != features.memories=false; then',
      '  test "$UTARU_SHARED_AUTH_CHAT" = 1 && test -S "$UTARU_SHARED_AUTH_SOCK" || exit 1',
      '  case "$2" in shell_environment_policy.set=*UTARU_SHARED_AUTH_SOCK=*"$UTARU_SHARED_AUTH_SOCK"*) shift 2 ;; *) exit 1 ;; esac',
      'fi',
      'if test "$1" = -c; then',
      '  test "$2" = features.memories=false && test "$4" = features.external_agent_memory_import=false || exit 1',
      '  test "$6" = memories.generate_memories=false && test "$8" = memories.use_memories=false || exit 1',
      '  shift 8',
      'fi',
      'case "$HOME" in /run/utaru/bot-*/home)',
      '  set -e',
      '  test -s "$CODEX_HOME/auth.json"',
      '  test -r /plugins/shared/rules/AGENTS.md',
      '  echo "{}" | python3 /opt/utaru/scripts/session-hook.py event SessionStart | grep -q SHARED_POLICY',
      '  ! touch /plugins/shared/rules/extra.md 2>/dev/null || exit 1',
      '  test ! -f "$CODEX_HOME/state_5.sqlite"',
      '  test -S "$UTARU_SHARED_AUTH_SOCK"',
      '  cat | grep -q "Current task: bot test"',
      '  ! cat /core/${codex.folder}/.codex/state_5.sqlite >/dev/null 2>&1 || exit 1',
      '  if test -f ./bot-check; then',
      '    grep -qx fixture "/shared/private/one moved/key"',
      '    echo approved > "/shared/private/one moved/result"',
      '  else',
      '    ! cat "/shared/private/one moved/key" 2>/dev/null || exit 1',
      '    ! touch "/shared/private/one moved/result" 2>/dev/null || exit 1',
      '  fi',
      '  echo bot > ./bot-check',
      emit({ type: 'item.completed', item: { type: 'agent_message', text: 'bot reply' } }),
      emit({ type: 'turn.completed' }),
      '  exit 0 ;; esac',
      'if test "$1" = exec; then',
      '  set -e',
      '  test -S "$UTARU_SHARED_AUTH_SOCK" && test "$UTARU_SHARED_AUTH_CHAT" = 1',
      '  case " $* " in *" --model gpt-6.2-sol --effort high "*) ;; *) exit 1 ;; esac',
      '  test "$(cat)" = "callback sample"',
      '  test -z "$UTARU_WEBHOOK_TOKEN"',
      '  echo codex > ./codex-webhook-edit',
      emit({ type: 'thread.started', thread_id: '${chats.codex}' }),
      emit({ type: 'item.completed', item: { type: 'agent_message', text: '{"ok":true}' } }),
      emit({ type: 'turn.completed', usage: { input_tokens: 8 } }),
      'elif test "$1" = app-server; then',
      '  case " $* " in *" --startup-client-info "*) exit 1 ;; esac',
      '  exec /usr/local/bin/node /core/cli/codex/.local/bin/mock-rpc.mjs',
      'elif test "$1" = login; then',
      '  case "$2" in',
      '    status) test -f "$CODEX_HOME/.mock-login" || { echo "Not logged in" >&2; exit 1; } ;;',
      '    --device-auth)',
      '      printf "https://auth.openai.com/codex/device\\nEnter this one-time code\\nTEST-CODE\\n"',
      '      if test -f "$HOME/.mock-hold-signin"; then',
      '        while ! test -f "$HOME/.mock-device-approved"; do sleep 0.1; done',
      '      fi',
      '      touch "$CODEX_HOME/.mock-login" ;;',
      '    "") exec /usr/local/bin/node /core/cli/codex/.local/bin/mock-oauth.mjs ;;',
      '    *) exit 1 ;;',
      '  esac',
      'else',
      '  test "$*" = "--no-daemon --sandbox danger-full-access --ask-for-approval on-request resume ${chats.codex}" || exit 1',
      '  test -S "$UTARU_SHARED_AUTH_SOCK" && test "$UTARU_SHARED_AUTH_CHAT" = 1 || exit 1',
      '  touch ./codex-edit && echo UTARU_CODEX_RESUME',
      '  IFS= read -r line && echo UTARU_DRAFT_RECEIVED',
      '  while IFS= read -r line; do',
      '    if test "$line" = finish; then',
      '      ' + emit({ session_id: '${chats.codex}', hookEventName: 'Stop' }) +
        ' | /usr/bin/python3 /opt/utaru/scripts/session-hook.py event Stop >/dev/null && echo UTARU_TURN_FINISHED',
      '    fi',
      '  done',
      'fi',
    ])
    writeFileSync('/core/cli/codex/.local/bin/mock-oauth.mjs', [
      'import { execFileSync } from "node:child_process"',
      'import { writeFileSync } from "node:fs"',
      'import { createServer } from "node:http"',
      'const server = createServer((request, response) => {',
      '  if (request.url === "/auth/callback?code=fixture&state=login") {',
      '    response.writeHead(302, { Location: "/success" }).end()',
      '  } else if (request.url === "/success") {',
      '    writeFileSync(process.env.CODEX_HOME + "/.mock-login", "")',
      '    response.end("Signed in")',
      '    server.close()',
      '  } else response.writeHead(400).end()',
      '})',
      'server.listen(1455, "127.0.0.1", () => {',
      '  const url = "https://auth.openai.com/oauth/authorize?state=login&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback"',
      '  execFileSync(process.env.BROWSER, [url], { stdio: "inherit" })',
      '})',
    ].join('\n'))
    writeFileSync('/core/cli/antigravity/.local/bin/mock-acp.mjs', [
      'import { createInterface } from "node:readline"',
      'for await (const line of createInterface({ input: process.stdin })) {',
      '  const { id, method, params } = JSON.parse(line)',
      '  if (method === "session/load" && params.cwd !== "/projects/one moved") process.exit(1)',
      '  console.log(JSON.stringify({ jsonrpc: "2.0", id, result: method === "initialize"',
      '    ? { protocolVersion: 1, agentCapabilities: { loadSession: true } } : {} }))',
      '}',
    ].join('\n'))
    writeFileSync('/core/cli/codex/.local/bin/mock-rpc.mjs', [
      'import { existsSync, readFileSync, writeFileSync } from "node:fs"',
      'import { createInterface } from "node:readline"',
      'const redeemedPath = process.env.CODEX_HOME + "/.mock-redeemed-reset"',
      'for await (const line of createInterface({ input: process.stdin })) {',
      '  const { id, method, params } = JSON.parse(line)',
      '  if (id === undefined) continue',
      '  if (method === "config/value/write") {',
      '    if (params.keyPath !== "tui.theme" || params.mergeStrategy !== "replace") process.exit(1)',
      '    const theme = params.value === null ? "" : "theme = " + JSON.stringify(params.value) + "\\n"',
      '    writeFileSync(process.env.CODEX_HOME + "/config.toml", "[tui]\\n" + theme)',
      '  }',
      '  if (method === "remoteControl/enable" && !process.cwd().startsWith("/projects/")) process.exit(1)',
      '  const redeemed = existsSync(redeemedPath) ? readFileSync(redeemedPath, "utf8") : null',
      '  if (method === "account/rateLimitResetCredit/consume") {',
      '    if (!params?.idempotencyKey || params.creditId) process.exit(1)',
      '    const outcome = redeemed === params.idempotencyKey ? "alreadyRedeemed" : redeemed ? "noCredit" : "reset"',
      '    if (outcome === "reset") writeFileSync(redeemedPath, params.idempotencyKey)',
      '    console.log(JSON.stringify({ id, result: { outcome } }))',
      '    continue',
      '  }',
      '  const result = method === "account/rateLimits/read" ? {',
      '    rateLimits: { primary: { usedPercent: redeemed ? 0 : 23, windowDurationMins: 300 }, secondary: { usedPercent: 12, windowDurationMins: 10080 } },',
      '    rateLimitResetCredits: { availableCount: redeemed ? 0 : 1 },',
      '  }',
      '    : method === "model/list" ? { data: [{ model: "gpt-6.2-sol", supportedReasoningEfforts: [{ reasoningEffort: "high" }] }], nextCursor: null }',
      '    : method === "thread/resume" && params.cwd === "/projects/one moved" ? { thread: { id: params.threadId }, model: "gpt-6.2-sol" }',
      '    : method === "thread/turns/list" ? { data: [], nextCursor: null }',
      '    : { status: method === "remoteControl/disable" ? "disabled" : "connected" }',
      '  console.log(JSON.stringify({ id, result }))',
      '}',
    ].join('\n'))
  `
  docker('exec', name, 'node', '--input-type=module', '-e', seed)
  const [plugin] = await api('/api/plugins', { action: 'list' })
  assert.equal(plugin.name, 'Shared rules')
  assert.equal(plugin.active, true)
  for (const project of ['one','two']) {
    const { policy } = await api('/api/policy?' + new URLSearchParams({project}))
    assert.deepEqual(policy.plugins,[])
    await api('/api/policy',{project,policy:{...policy,plugins:['shared']}})
  }
  docker('exec', name, 'chown', String(operator.uid) + ':1000',
    '/core/' + operator.folder + '/.gemini/antigravity-cli/conversation_summaries.db')
  docker('exec', name, 'chown', String(codex.uid) + ':1000',
    '/core/' + codex.folder + '/.codex/auth.json', '/core/' + codex.folder + '/.codex/state_5.sqlite')
  docker('exec', name, 'chown', '-R', '1000:1000', '/core/cli/antigravity')
  const codexTheme = '/api/profiles/' + codex.id + '/theme'
  await api(codexTheme, { theme: 'tokyo night' }, 400)
  assert.deepEqual(await api(codexTheme, { theme: 'dracula' }), { theme: 'dracula' })
  assert.deepEqual(await api(codexTheme), { theme: 'dracula' })
  assert.deepEqual(await api(codexTheme, { theme: null }), { theme: null })
  let before
  for (let attempt = 0; attempt < 15; attempt++) {
    before = (await api('/api/state')).projects.find(project => project.name === 'one')
    if (before && new Set(before.chats.map(chat => chat.profile)).size === 2) break
    await sleep(250)
  }
  assert.deepEqual(new Set(before.chats.map(chat => chat.profile)), new Set([operator.id, codex.id]))
  assert.equal(before.profile, codex.id)
  await api('/api/projects/rename', { name: 'one', newName: 'one moved' })
  const after = (await api('/api/state')).projects.find(project => project.name === 'one moved')
  assert.equal(after.chats.length, 2)
  assert.equal(after.chats.find(chat => chat.id === chats.codex).archived, true)
  assert.equal(docker('exec', name, 'cat', '/projects/one moved/after'), 'changed')
  assert.equal(docker('exec', name, 'cat', '/shared/private/one moved/key'), 'fixture')
  const agyUsage = await api('/api/usage/' + reviewer.id)
  assert.equal(agyUsage.windows[0]?.remaining, 62, agyUsage.issue)
  assert.equal(agyUsage.availableResets, undefined)
  const codexUsage = '/api/usage/' + codex.id
  const quota = await api(codexUsage)
  assert.equal(quota.windows[0].remaining, 77)
  assert.equal(quota.availableResets, 1)
  const reset = codexUsage + '/reset'
  assert.equal((await api(reset, {}, 400)).code, 'UTR-181')
  const attempt = { idempotencyKey: randomUUID() }
  assert.equal((await api('/api/usage/' + reviewer.id + '/reset', attempt, 409)).code, 'UTR-180')
  const redeemed = await api(reset, attempt)
  assert.equal(redeemed.outcome, 'reset')
  assert.equal(redeemed.usage.availableResets, 0)
  assert.equal(redeemed.usage.windows[0].remaining, 100)
  assert.equal((await api(codexUsage)).availableResets, 0)
  assert.equal((await api(reset, attempt)).outcome, 'alreadyRedeemed')
  assert.equal((await api(reset, { idempotencyKey: randomUUID() })).outcome, 'noCredit')
  await api('/api/projects/remote', { project: 'two', enabled: true })
  await api('/api/projects/remote', { project: 'one moved', enabled: true })
  const enabled = await api('/api/state')
  assert.equal(enabled.sessions.length, 0)
  assert.deepEqual(enabled.remote.map(project => project.status), ['enabled', 'enabled'])
  await api('/api/projects/remote', { project: 'two', enabled: false })
  assert.deepEqual((await api('/api/state')).remote.map(project => project.project), ['one moved'])
  await api('/api/projects/remote', { project: 'one moved', enabled: false })
  const chatEdit = { project: 'one moved', profile: codex.id, id: chats.codex }
  await api('/api/chats/title', { ...chatEdit, title: 'Renamed in Utaru' })
  await api('/api/chats/archive', { ...chatEdit, archived: false })
  const updatedChat = (await api('/api/state')).projects.find(project => project.name === 'one moved').chats.find(chat => chat.id === chats.codex)
  assert.equal(updatedChat.title, 'Renamed in Utaru')
  assert.equal(updatedChat.archived, false)
  await terminal(operator.id, 'one moved', 'resume', chats.antigravity, null, 'UTARU_RESUME_RO')
  docker('exec', name, 'test', '!', '-e', '/projects/one moved/unexpected')
  await terminal(codex.id, 'one moved', 'resume', chats.codex, null, 'UTARU_CODEX_RESUME', async (socket, id) => {
    let output = ''
    socket.on('message', (data, binary) => { if (binary) output += data.toString() })
    socket.send(Buffer.from('Draft\nSecond line\r'))
    await until(() => output.includes('UTARU_DRAFT_RECEIVED'), 'draft reaches the CLI')
    const state = (await api('/api/state')).sessions.find(session => session.id === id)
    assert.equal(state.status, 'idle', 'terminal input alone must not start chat activity')
    const unread = async () => (await api('/api/state')).projects.find(project => project.name === 'one moved')
      .chats.find(chat => chat.id === chats.codex).unread
    assert.equal(await unread(), false)
    socket.send(JSON.stringify({ viewing: false }))
    socket.send(Buffer.from('finish\r'))
    await until(() => output.includes('UTARU_TURN_FINISHED'), 'background turn completes')
    await until(unread, 'background chat is unread')
    socket.send(JSON.stringify({ viewing: true }))
    await until(async () => !(await unread()), 'opening the chat clears unread')
    socket.send(Buffer.from('finish\r'))
    await until(() => output.split('UTARU_TURN_FINISHED').length === 3, 'viewed turn completes')
    assert.equal(await unread(), false)
  })
  docker('exec', name, 'test', '-f', '/projects/one moved/codex-edit')
  for (const [owner, chat] of [[operator, chats.antigravity], [codex, chats.codex]]) {
    const project = 'one moved'
    const saved = await api('/api/sessions/start', { mode: 'resume', view: 'utaru', profile: owner.id, project, chat })
    assert.equal(saved.view, 'utaru')
    assert.equal(saved.writable, owner.id === codex.id)
    if (owner.id === operator.id) {
      assert.equal(docker('exec', name, 'cat', '/uploads/one moved/seed'), 'one')
      const file = Buffer.from([0xef, 0xbb, 0xbf, 65, 13, 10])
      await api('/api/chat/prompt', { id: saved.id, files: [{ name: 'note.txt', kind: 'text', data: file.toString('base64') }] })
      await until(async () => (await api('/api/state')).sessions.some(session =>
        session.id === saved.id && session.status === 'idle'), 'attachment turn completes')
      assert.equal(docker('exec', name, 'base64', '/uploads/one moved/note.txt'), file.toString('base64'))
    }
    const linked = await nativeApi(linux.token, 'sessions/start', { mode: 'resume', profile: owner.id, project, chat })
    assert.equal(linked.id, saved.id)
    const { socket, packet } = await nativeSocket(linux.token, 'chat/' + linked.id)
    assert.equal(packet.full, true)
    assert.equal(packet.info.id, linked.id)
    const snapshot = await nativeApi(linux.token, 'chat/snapshot?id=' + linked.id)
    assert.equal(snapshot.info.id, linked.id)
    socket.close()
    await once(socket, 'close', { signal: AbortSignal.timeout(10000) })
    const cli = await api('/api/chats/view', { id: saved.id, view: 'cli' })
    assert.equal(cli.chat, chat)
    assert.equal(cli.profile, owner.id)
    const reopened = await api('/api/chats/view', { id: cli.id, view: 'utaru' })
    assert.equal(reopened.chat, chat)
    assert.equal(reopened.project, project)
    assert.equal(reopened.writable, saved.writable)
    await api('/api/sessions/stop', { id: reopened.id })
    const fast = await api('/api/sessions/start', { mode: 'resume', view: 'utaru', profile: owner.id, project, chat, preview: true })
    assert.equal(fast.chat, chat)
    assert.equal(fast.writable, saved.writable)
    await until(async () => (await api('/api/state')).sessions.some(s => s.id === fast.id && !s.connecting), 'background chat resume')
    await api('/api/sessions/stop', { id: fast.id })
  }
  await nativeApi(linux.token, 'auth/logout', {})
  await nativeApi(linux.token, 'state', undefined, 401)
  const jsonSchema = { type: 'object' }
  const modelOptions = { model: ['sol', 'neon'], reasoning: 'high' }
  const agyJob = await webhookResult({ project: 'two', message: 'callback sample', chat: 'errors', jsonSchema, ...modelOptions })
  assert.equal(agyJob.status, 'succeeded', agyJob.error)
  assert.equal(agyJob.profile, reviewer.id)
  assert.equal(agyJob.model, 'gemini-4-neon-high')
  assert.equal(agyJob.reasoning, 'high')
  assert.deepEqual(agyJob.structuredOutput, { ok: true })
  docker('exec', name, 'test', '-f', '/projects/two/agy-edit')
  const codexJob = await webhookResult({ project: 'one moved', message: 'callback sample', jsonSchema, ...modelOptions })
  assert.equal(codexJob.status, 'succeeded', codexJob.error)
  assert.equal(codexJob.profile, codex.id)
  assert.equal(codexJob.model, 'gpt-6.2-sol')
  assert.equal(codexJob.reasoning, 'high')
  assert.deepEqual(codexJob.structuredOutput, { ok: true })
  const unavailable = await webhookResult({ project: 'two', message: 'callback sample', ...modelOptions, reasoning: 'max' })
  assert.equal(unavailable.status, 'failed')
  assert.match(unavailable.error, /^UTR-118: /)
  const oldChat = await webhookResult({ project: 'one moved', message: 'callback sample', chat: chats.antigravity, ...modelOptions })
  assert.equal(oldChat.status, 'succeeded', oldChat.error)
  assert.equal(oldChat.profile, operator.id)
  assert.equal(oldChat.model, 'gemini-4-neon-high')
  await api('/api/plugins', { action: 'set', project: 'one moved', id: 'shared', value: false })
  const bot = await api('/api/bots', { action:'create',project:'one moved',config:{name:'Alice',alias:'releases', plugins:{shared:true}} })
  const { taskId } = await api('/api/bots',{ action:'task', id:bot.id,
    task:{ name:'Bot check', project:'one moved',trigger:'webhook' } })
  const saved = await api('/api/bots', { action:'settings', id:bot.id })
  const botPayload = { task:taskId, message:'bot test', idempotencyKey:'bot-test' }
  await webhook('', botPayload, 401)
  await webhook('', botPayload, 401, saved.tasks[0].token + 'wrong')
  const request = await webhook('', botPayload, 202, saved.tasks[0].token)
  const reply = await until(async () => {
    const job = await webhook('/jobs/'+request.jobId,undefined,200,saved.tasks[0].token)
    return ['failed','succeeded'].includes(job.status) && job
  }, 'isolated bot job')
  assert.equal(reply.status,'succeeded',reply.error)
  assert.equal(reply.response,'bot reply')
  docker('exec',name,'test','!','-e','/run/utaru/bot-'+request.jobId)
  assert.equal(docker('exec',name,'cat','/projects/one moved/bot-check'),'bot')
  docker('exec', name, 'test', '!', '-e', '/projects/one moved/unexpected')
  await api('/api/bots', { action: 'save', id: bot.id, config: { ...saved.bot, privateFiles: true } })
  const granted = await webhook('', { ...botPayload, idempotencyKey: 'approved' }, 202, saved.tasks[0].token)
  const grantedReply = await until(async () => {
    const job = await webhook('/jobs/' + granted.jobId, undefined, 200, saved.tasks[0].token)
    return ['failed', 'succeeded'].includes(job.status) && job
  }, 'bot private grant')
  assert.equal(grantedReply.status, 'succeeded', grantedReply.error)
  assert.equal(docker('exec', name, 'cat', '/shared/private/one moved/result'), 'approved')
  await api('/api/projects/delete', { name: 'one moved', confirm: 'one moved' })
  docker('exec', name, 'test', '!', '-e', '/shared/private/one moved')
  assert.equal(docker('exec', name, 'sh', '-ec', 'cat /shared/private/.archive/*/"one moved/key"'), 'fixture')
  docker('exec', name, 'test', '!', '-e', '/projects/one moved')
  docker('exec', name, 'test', '!', '-e', '/shared/public/one moved')
  assert.equal(docker('exec', name, 'sh', '-ec', 'cat /shared/public/.archive/*/"one moved/result.txt"'), 'first')
  docker('exec', name, 'test', '-f', '/shared/public/two/result.txt')
  for (const database of [
    `/core/${operator.folder}/.gemini/antigravity-cli/conversation_summaries.db`,
    `/core/${codex.folder}/.codex/state_5.sqlite`,
  ]) {
    const table = database.endsWith('state_5.sqlite') ? 'threads' : 'conversation_summaries'
    assert.equal(docker('exec', name, 'sqlite3', database, `SELECT count(*) FROM ${table}`), '0')
  }
  const oauth = await api('/api/profiles/login', { profile: codex.id, loginMethod: 'oauth' })
  assert.equal(oauth.ok, true)
  const browserSession = await until(async () => (await api('/api/state')).sessions.find(session =>
    session.profile === codex.id && session.loginMethod === 'oauth' && session.authUrl), 'Codex browser sign-in')
  await api('/api/sessions/oauth', { id: browserSession.id, callback: 'http://127.0.0.1:1455/auth/callback?code=fixture&state=wrong' }, 400)
  await api('/api/sessions/oauth', { id: browserSession.id, callback: 'http://127.0.0.1:1455/auth/callback?code=fixture&state=login' })
  await until(async () => !(await api('/api/state')).sessions.some(session => session.id === browserSession.id), 'browser sign-in exit')
  for (const [loginMethod, marker] of [['code', 'UTARU_AGY_CODE'], ['oauth', 'UTARU_AGY_OAUTH']]) {
    await terminal(operator.id, null, 'login', null, null, marker, undefined, loginMethod)
  }
  const startLogin = await api('/api/profiles/login', { profile: codex.id })
  assert.equal(startLogin.ok, true)
  const login = await until(async () => {
    const progress = await api('/api/profiles/' + codex.id + '/login')
    return progress.stage === 'ready' && progress
  }, 'sign-in preparation')
  assert.equal(login.percent, 100)
  assert.equal(login.session.profile, codex.id)
  await until(async () => (await api('/api/state')).profiles.find(profile => profile.id === codex.id).signedIn, 'signed-in account')

  async function signInCard(profile, loginMethod, expectChallenge) {
    const path = '/api/profiles/' + profile.id + '/login'
    const start = () => api('/api/profiles/login', { profile: profile.id, loginMethod, view: 'utaru' })
    const { attempt } = await start()
    assert.ok(attempt)
    assert.equal((await start()).attempt, attempt)
    const challenge = await until(async () => {
      const progress = await api(path)
      return progress.authUrl && progress
    }, 'Utaru ' + profile.provider + ' ' + loginMethod + ' challenge')
    const session = (await api('/api/state')).sessions.find(item => item.id === challenge.session.id)
    assert.equal(session.view, 'utaru')
    assert.equal(session.authUrl, undefined)
    assert.equal(session.deviceCode, undefined)
    await expectChallenge(challenge)
    await until(async () => (await api(path)).stage === 'complete', 'Utaru sign-in confirmation')
    await until(async () => !(await api('/api/state')).sessions.some(item => item.id === session.id), 'Utaru sign-in exit')
  }

  for (const loginMethod of ['code', 'oauth']) {
    const account = await api('/api/profiles', { provider: 'antigravity', label: 'Utaru Google ' + loginMethod })
    docker('exec', name, 'touch', '/core/' + account.folder + '/.mock-requires-login')
    await signInCard(account, loginMethod, async ({ session, input }) => {
      assert.equal(input, 'code')
      await api('/api/sessions/login-code', { id: session.id, code: 'http://localhost/?code=first%0Asecond' }, 400)
      await api('/api/sessions/login-code', { id: session.id, code: 'http://localhost/?code=fixture-code' })
    })
  }
  for (const loginMethod of ['code', 'oauth']) {
    const account = await api('/api/profiles', { provider: 'codex', label: 'Utaru Codex ' + loginMethod })
    docker('exec', name, 'touch', '/core/' + account.folder + '/.mock-hold-signin')
    await signInCard(account, loginMethod, async ({ authUrl, deviceCode, input, session }) => {
      assert.equal(session.loginMethod, 'code')
      assert.equal(authUrl, 'https://auth.openai.com/codex/device')
      assert.equal(deviceCode, 'TEST-CODE')
      assert.equal(input, undefined)
      await api('/api/sessions/oauth', { id: session.id, callback: 'http://127.0.0.1:1455/auth/callback?code=fixture&state=login' }, 404)
      docker('exec', name, 'touch', '/core/' + account.folder + '/.mock-device-approved')
    })
  }

  const cancelledAccount = await api('/api/profiles', { provider: 'codex', label: 'Utaru Cancelled' })
  const { attempt: cancelledAttempt } = await api('/api/profiles/login', { profile: cancelledAccount.id, loginMethod: 'oauth', view: 'utaru' })
  await api('/api/profiles/login/cancel', { profile: cancelledAccount.id, attempt: randomUUID() }, 404)
  await api('/api/profiles/login/cancel', { profile: cancelledAccount.id, attempt: cancelledAttempt })
  await api('/api/profiles/' + cancelledAccount.id + '/login', undefined, 404)

  const editedAccount = await api('/api/profiles/edit', {
    profile: reviewer.id, label: 'New display name', avatar: '🦉', accent: '#123abc',
  })
  assert.equal(editedAccount.avatar, '🦉')
  assert.equal(editedAccount.accent, '#123abc')
  await api('/api/profiles/delete', { profile: reviewer.id, confirm: reviewer.label }, 400)
  await api('/api/profiles/delete', { profile: reviewer.id, confirm: 'New display name' })
  const deleted = await api('/api/state')
  assert.ok(!deleted.profiles.some(profile => profile.id === reviewer.id))
  assert.equal(deleted.projects.find(project => project.name === 'two').profile, null)
  docker('exec', name, 'test', '!', '-e', '/core/' + reviewer.folder)
  docker('exec', name, 'test', '-f', '/projects/two/seed')
  await webhook('/jobs/' + agyJob.jobId, undefined, 404)

  const sharedToken = 'fixture-gh-token'
  docker('exec', name, 'sh', '-ec', `
    umask 077
    printf 'github.com:\\n    user: fixture\\n    oauth_token: %s\\n    git_protocol: https\\n' "$1" > /core/shared-auth/github/hosts.yml
  `, 'sh', sharedToken)
  assert.equal((await api('/api/integrations')).github.connected, true)
  await api('/api/integrations/mcp/add', {
    name: 'local-fixture', kind: 'local', command: '/usr/bin/printenv', args: ['MCP_FIXTURE'], env: { MCP_FIXTURE: 'fixture' },
  })
  docker('exec', '-d', name, 'node', '--input-type=module', '-e', `
    import { createServer } from 'node:http'
    createServer(async (req, res) => {
      if (req.method === 'GET') return res.writeHead(405).end()
      if (req.headers.authorization !== 'Bearer remote-fixture') return res.writeHead(401).end()
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const { id, method, params } = JSON.parse(Buffer.concat(chunks).toString())
      if (id === undefined) return res.writeHead(202).end()
      const result = method === 'initialize'
        ? { protocolVersion: params.protocolVersion, serverInfo: { name: 'fixture', version: '1' }, capabilities: { tools: {} } }
        : { tools: [{ name: 'shared_fixture', inputSchema: { type: 'object' } }] }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }))
    }).listen(37681, '127.0.0.1')
  `)
  await until(() => docker('exec', name, 'curl', '-sS', '-o', '/dev/null', '-w', '%{http_code}', 'http://127.0.0.1:37681/mcp') === '405',
    'shared MCP test server')
  await api('/api/integrations/mcp/add', {
    name: 'remote-fixture', kind: 'remote', url: 'http://127.0.0.1:37681/mcp', bearer: 'remote-fixture',
  })
  docker('exec', name, 'node', '-e', 'require("node:fs").writeFileSync("/opt/utaru/probe-shared-mcp.mjs", process.argv[1])', `
    import assert from 'node:assert/strict'
    import { Client } from '@modelcontextprotocol/sdk/client/index.js'
    import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
    const client = new Client({ name: 'fixture', version: '1' })
    try {
      await client.connect(new StdioClientTransport({ command: process.execPath,
        args: ['/opt/utaru/scripts/shared-cli.mjs', 'remote', 'remote-fixture'] }))
      assert.equal((await client.listTools()).tools[0].name, 'shared_fixture')
      console.log('UTARU_INTEGRATIONS_OK')
    } finally { await client.close() }
  `)
  const afterSetup = await api('/api/profiles', { label: 'Codex added after setup', provider: 'codex' })
  await terminal(operator.id,'two','shell',null,
    "! cat /skills/shared/SKILL.md && ! gh auth token && printf '\\nUTARU_POLICY_%s\\n' OK", 'UTARU_POLICY_OK')
  const log = await api('/api/security/log',{})
  assert.equal(log.events[0].tool,'github')
  assert.equal(log.events[0].project,'two')
  await api('/api/policy',{project:'two',policy:{tools:['github','mcp:local-fixture','mcp:remote-fixture']}})
  for (const profile of [operator, afterSetup]) {
    await terminal(profile.id, 'two', 'shell', null,
      'test "$(gh auth token)" = fixture-gh-token && test "$(node /opt/utaru/scripts/shared-cli.mjs local local-fixture)" = fixture && ! test -r /core/shared-auth/github/hosts.yml && node /opt/utaru/probe-shared-mcp.mjs',
      'UTARU_INTEGRATIONS_OK')
  }
  const agyMcp = JSON.parse(docker('exec', name, 'cat', '/core/' + operator.folder + '/.gemini/config/mcp_config.json'))
  assert.deepEqual(agyMcp.mcpServers['utaru-local-fixture'].args, ['/opt/utaru/scripts/shared-cli.mjs', 'local', 'local-fixture'])
  docker('exec', name, 'sh', '-ec', `cat > /core/cli/codex/.local/bin/codex <<'EOF'
#!/bin/sh
test "$1" = -c && case "$2" in
  mcp_servers.utaru-local-fixture=*) echo UTARU_CODEX_INTEGRATION_OK ;;
esac
EOF`)
  await terminal(afterSetup.id, 'two', 'shell', null, 'codex --version', 'UTARU_CODEX_INTEGRATION_OK')
  assert.equal((await api('/api/integrations')).mcp[0].name, 'local-fixture')
  await api('/api/integrations/mcp/remove', { name: 'local-fixture' })
  await api('/api/integrations/github/logout', {})
  assert.equal((await api('/api/integrations')).github.connected, false)
  console.log('Verified account isolation, WebSocket terminals, reassignment, resume, rename, and deletion.')
} catch (error) {
  console.error(error)
  try { console.error(docker('logs', openContainer)) } catch {}
  try { console.error(docker('logs', name)) } catch {}
  process.exitCode = 1
} finally {
  try { docker('rm', '-f', name) } catch {}
  try { docker('rm', '-fv', openContainer) } catch {}
}
