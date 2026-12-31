import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter, once } from 'node:events'
import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { promisify } from 'node:util'
import { Builds, startToolPublisher } from '../scripts/builds.mjs'
import { activeBuilds, pressure } from '../scripts/maintenance.mjs'

const uid = process.getuid()
const day = 86400_000
function file(path, data = 'test') {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, data)
  return path
}
function fixture(t) {
  const parent = mkdtempSync(join(tmpdir(), 'maint-'))
  t.after(() => rmSync(parent, { recursive: true, force: true }))
  const root = join(parent, 'builds')
  const utilities = join(parent, 'utilities')
  mkdirSync(utilities)
  const builds = new Builds(root, utilities)
  const { care } = builds
  care.core = join(parent, 'core')
  mkdirSync(care.core)
  care.projects = join(parent, 'projects')
  mkdirSync(care.projects)
  const prepare = (project = 'demo', scratch = false) => {
    const { env } = builds.prepare(project, uid, false, true, scratch)
    return Object.fromEntries(env.map(item => item.split('=')))
  }
  return { builds, care, prepare, root, utilities }
}
async function until(fn) {
  for (let i = 0; i < 250; i++) {
    if (fn()) return
    await wait(20)
  }
  assert.fail('Timed out waiting for storage worker')
}

test('preview is read-only, scoped, expires and is rechecked before deleting', async t => {
  const { care, prepare } = fixture(t)
  const v = prepare()
  const output = file(join(v.UTARU_BUILD_DIR, 'output'))
  const pkg = file(join(v.NPM_CONFIG_CACHE, '_cacache', 'data'))
  const other = file(join(v.GRADLE_USER_HOME, 'caches', 'recent'))
  const kept = [file(join(v.CARGO_HOME, 'bin/tool')), file(join(v.GRADLE_USER_HOME, 'wrapper/dists/tool')),
    file(join(v.GRADLE_USER_HOME, 'gradle.properties')), file(join(v.XDG_CACHE_HOME, 'unknown/notes'))]
  symlinkSync(dirname(kept[0]), join(v.PIP_CACHE_DIR, 'wheels'))
  const now = Date.now()
  let offset = 6 * day
  t.mock.method(Date, 'now', () => now + offset)
  assert.deepEqual((await care.request('preview')).sizes, {})
  offset = 8 * day
  const { token, sizes } = await care.request('preview')
  assert.ok(sizes.builds > 0 && sizes.cache > 0)
  assert.ok([output, pkg, other].every(existsSync))
  file(join(dirname(other), 'added'), Buffer.alloc(65536))
  const apply = token => care.request('apply', { token, groups: ['cache'] })
  const removed = await apply(token)
  assert.ok(removed.sizes.cache > 0 && removed.sizes.cache < sizes.cache)
  assert.ok(!existsSync(pkg))
  assert.ok([output, other, ...kept].every(existsSync))
  await assert.rejects(apply(token))
  const stale = await care.request('preview')
  offset += 301000
  await assert.rejects(apply(stale.token))
  const changed = await care.request('preview')
  care.preferences = () => ({ buildDays: 0, cacheDays: 0 })
  await assert.rejects(apply(changed.token))
  await care.automatic()
  assert.ok(existsSync(other) && existsSync(output))
  care.preferences = () => ({ cacheDays: 0 })
  await care.automatic()
  assert.ok(!existsSync(output))
  assert.ok([other, ...kept].every(existsSync))
})

test('opening a chat only protects expired output until the session closes', async t => {
  const { care, prepare } = fixture(t)
  const dir = prepare().UTARU_BUILD_DIR
  const output = file(join(dir, 'cargo/app'))
  const old = new Date(Date.now() - 8 * day)
  for (const path of [output, dirname(output), dir]) utimesSync(path, old, old)
  const session = prepare('demo', true)
  for (const path of [session.PYTHONPYCACHEPREFIX, session.NODE_COMPILE_CACHE]) {
    assert.ok(path.startsWith(session.TMPDIR + '/'))
    file(join(path, 'startup'))
  }
  care.busy = () => true
  assert.deepEqual((await care.automatic()).sizes, {})
  assert.ok(existsSync(output))
  care.busy = () => false
  const preview = await care.request('preview')
  assert.ok(preview.sizes.builds > 0)
  await wait(10)
  prepare('demo', true)
  assert.deepEqual((await care.request('apply', { token: preview.token, groups: ['builds'] })).sizes, {})
  const updated = await care.request('preview')
  assert.ok(updated.sizes.builds > 0)
  file(join(dir, 'cargo/fresh'))
  assert.deepEqual((await care.request('apply', { token: updated.token, groups: ['builds'] })).sizes, {})
  assert.ok(existsSync(output))
})

test('a session protects its account only, with independent bot and project guards', async t => {
  const { care, builds, root, prepare } = fixture(t)
  const first = file(join(prepare().UTARU_BUILD_DIR, 'output'))
  const bot = file(join(builds.prepare('demo', uid, true).dir, 'output'))
  const second = file(join(root, 'apps/demo', String(uid + 1), 'output'))
  file(join(root, 'apps/demo/.active-' + (uid + 1)))
  const other = file(join(prepare('other').UTARU_BUILD_DIR, 'output'))
  const profiles = [{ id: 'a', uid }, { id: 'b', uid: uid + 1 }]
  const sessions = [{ project: 'demo', profile: 'a' }]
  const jobs = [{ project: 'demo', profile: 'a' }]
  care.activeBuilds = () => activeBuilds(profiles, sessions, jobs)
  const now = Date.now() + 8 * day
  t.mock.method(Date, 'now', () => now)
  const preview = await care.request('preview')
  sessions.push({ project: 'demo', profile: 'b' })
  await care.request('apply', { token: preview.token, groups: ['builds'] })
  assert.ok([first, second, bot].every(existsSync) && !existsSync(other))
  sessions.pop()
  await care.automatic()
  assert.ok(!existsSync(second) && existsSync(first) && existsSync(bot))
  jobs.pop()
  sessions.push({ project: 'demo', profile: 'missing' })
  await care.automatic()
  assert.ok(existsSync(bot))
  sessions.pop()
  await care.automatic()
  assert.ok(!existsSync(bot) && existsSync(first))
})

test('expired Cargo units and Gradle modules can be cleaned alongside recent outputs', async t => {
  const { care, prepare, root } = fixture(t)
  const dir = prepare().UTARU_BUILD_DIR
  const debug = join(dir, 'cargo/_root/debug')
  function unit(hash) {
    const path = join(debug, 'build/desktop', hash.repeat(16))
    file(join(path, 'fingerprint/metadata'))
    return file(join(path, 'out/binary'))
  }
  const old = unit('a'), recent = unit('b'), changed = unit('c')
  const stale = [
    join(debug, 'build/desktop', 'a'.repeat(16)),
    file(join(debug, 'incremental/desktop-0x123456789ab/cache')),
    file(join(dir, 'cargo/other/release/library')),
    file(join(dir, 'gradle/mobile/lib/build/classes/data')),
  ]
  const keep = [recent, changed, file(join(dir, 'gradle/mobile/app/build/file')),
    file(join(debug, 'build/desktop/unrecognized/out/data')), file(join(debug, 'incremental/unknown/data'))]
  const outside = file(join(root, 'untouched/out/data'))
  symlinkSync(dirname(dirname(outside)), join(debug, 'build/desktop', 'd'.repeat(16)))
  const now = Date.now() + 3 * day
  const touch = path => utimesSync(path, new Date(now - 1000), new Date(now - 3 * day))
  for (const path of [recent, keep[2]]) touch(path)
  t.mock.method(Date, 'now', () => now)
  care.preferences = () => ({ buildDays: 2 })
  const preview = await care.request('preview')
  assert.ok(preview.sizes.builds > 0 && existsSync(old))
  touch(changed)
  const result = await care.request('apply', { token: preview.token, groups: ['builds'] })
  assert.ok(result.sizes.builds > 0 && result.sizes.builds < preview.sizes.builds)
  assert.ok(stale.every(path => !existsSync(path)))
  assert.ok([...keep, outside].every(existsSync))
  assert.deepEqual((await care.automatic()).sizes, {})
})

test('automatic cleanup respects retention and recognizes only tagged custom Cargo targets', async t => {
  const { care, prepare } = fixture(t)
  const dir = prepare().UTARU_BUILD_DIR
  const target = join(dir, 'desktop-target')
  file(join(target, 'CACHEDIR.TAG'))
  const old = file(join(target, 'debug/build/app/0123456789abcdef/out/data'))
  file(join(target, 'debug/build/app/0123456789abcdef/fingerprint/data'))
  const active = file(join(target, 'debug/app'))
  const other = file(join(dir, 'unmarked-target/debug/app'))
  const now = Date.now() + 3 * day
  utimesSync(active, new Date(now), new Date(now))
  t.mock.method(Date, 'now', () => now)
  for (const buildDays of [0, 7, 2]) {
    care.preferences = () => ({ buildDays })
    await care.automatic()
    assert.equal(existsSync(old), buildDays !== 2)
    assert.ok(existsSync(other) && existsSync(active))
  }
})

test('partial cleanup honors the account lock, a new lease and the previous preview boundary', async t => {
  const { care, prepare } = fixture(t)
  const dir = prepare().UTARU_BUILD_DIR
  const old = file(join(dir, 'cargo/client/debug/old'))
  const current = file(join(dir, 'cargo/client/release/new'))
  const now = Date.now() + 8 * day
  utimesSync(current, new Date(now), new Date(now))
  t.mock.method(Date, 'now', () => now)
  const preview = await care.request('preview')
  const worker = spawn('flock', ['-sF', dir, 'sh', '-c', 'echo locked; read -r line'])
  t.after(() => worker.kill())
  await once(worker.stdout, 'data')
  assert.deepEqual((await care.request('apply', { token: preview.token, groups: ['builds'] })).sizes, {})
  worker.stdin.end('done\n')
  await once(worker, 'close')
  const next = await care.request('preview')
  prepare()
  assert.deepEqual((await care.request('apply', { token: next.token, groups: ['builds'] })).sizes, {})
  const last = await care.request('preview')
  utimesSync(current, new Date(now - 8 * day), new Date(now - 8 * day))
  await care.request('apply', { token: last.token, groups: ['builds'] })
  assert.ok(!existsSync(old) && existsSync(current))
})

test('an archived build gets the retention period from deletion and stays separate from a reused name', async t => {
  const { builds, care, prepare, root } = fixture(t)
  const dir = prepare().UTARU_BUILD_DIR
  const id = randomUUID()
  const archive = join(root, 'apps/.archive', id)
  const previous = file(join(dir, 'cargo/output'))
  const old = new Date(Date.now() - 9 * day)
  for (const path of [previous, dirname(previous), dir]) utimesSync(path, old, old)
  builds.move({ action: 'delete', id, oldName: 'demo' })
  const active = file(join(prepare().UTARU_BUILD_DIR, 'new'))
  const archived = join(archive, 'demo', String(uid), 'cargo/output')
  const untouched = file(join(root, 'apps/.archive/unknown/demo', String(uid), 'data'))
  const now = Date.now()
  let offset = 6 * day
  t.mock.method(Date, 'now', () => now + offset)
  assert.deepEqual((await care.automatic()).sizes, {})
  offset = 8 * day
  care.preferences = () => ({ buildDays: 0 })
  assert.deepEqual((await care.automatic()).sizes, {})
  care.preferences = () => ({})
  care.busy = name => name === 'demo'
  const preview = await care.request('preview')
  assert.ok(existsSync(archived) && preview.sizes.builds > 0)
  const result = await care.request('apply', { token: preview.token, groups: ['builds'] })
  assert.deepEqual(result.sizes, preview.sizes)
  assert.ok(!existsSync(archive))
  assert.ok(existsSync(active) && existsSync(untouched))
})

test('automatic archive cleanup removes managed bot output only and honors a newer read', async t => {
  const { builds, care, root } = fixture(t)
  const { dir } = builds.prepare('demo', uid, true)
  file(join(dir, 'result'))
  const id = randomUUID()
  builds.move({ action: 'delete', id, oldName: 'demo' })
  const archived = join(root, 'apps/.archive', id, 'demo')
  const result = join(archived, 'bot-' + uid, 'result')
  const unknown = file(join(archived, '123456', 'unmanaged'))
  const kept = file(join(root, 'apps/.recovered', 'a'.repeat(32), 'old'))
  symlinkSync(dirname(kept), join(archived, '654321'))
  file(join(archived, '.active-654321'), '')
  const now = Date.now()
  const lastRead = new Date(now + 4 * day)
  utimesSync(result, lastRead, new Date(now))
  let offset = 8 * day
  t.mock.method(Date, 'now', () => now + offset)
  assert.deepEqual((await care.automatic()).sizes, {})
  assert.ok(existsSync(result))
  offset = 12 * day
  assert.ok((await care.automatic()).sizes.builds > 0)
  assert.ok(!existsSync(result))
  assert.ok(existsSync(kept) && existsSync(unknown) && existsSync(join(archived, '654321')))
})

test('stale browser and D-Bus sockets no longer pin an entire build, live sockets and FIFOs do', async t => {
  const { care, prepare } = fixture(t)
  const dir = prepare().UTARU_BUILD_DIR
  const output = file(join(dir, 'cargo/output'))
  const child = spawn('python3', ['-ISB', '-c', `
import socket
stale = socket.socket(socket.AF_UNIX)
stale.bind('dbus-old')
stale.close()
live = socket.socket(socket.AF_UNIX)
live.bind('SingletonSocket')
live.listen()
print('ready', flush=True)
input()
`], { cwd: dir })
  t.after(() => child.kill())
  await once(child.stdout, 'data')
  const now = Date.now() + 8 * day
  t.mock.method(Date, 'now', () => now)
  assert.deepEqual((await care.automatic()).sizes, {})
  assert.ok(existsSync(output))
  child.stdin.end('done\n')
  await once(child, 'close')
  await promisify(execFile)('mkfifo', [join(dir, 'pipe')])
  assert.deepEqual((await care.automatic()).sizes, {})
  assert.ok(existsSync(output))
  rmSync(join(dir, 'pipe'))
  const preview = await care.request('preview')
  assert.ok(preview.sizes.builds > 0 && existsSync(output))
  assert.deepEqual((await care.automatic()).sizes, preview.sizes)
  assert.ok(!existsSync(dir))
})

test('old account links survive automatic and manual cache cleanup and are repaired on launch', async t => {
  const { care, prepare } = fixture(t)
  const v = prepare()
  const links = [join(v.NPM_CONFIG_CACHE, '_cacache'), join(v.NPM_CONFIG_CACHE, '_npx'),
    join(v.GRADLE_USER_HOME, 'caches')].map(target => {
    const link = join(care.projects, target.split('/').at(-1))
    symlinkSync(target, link)
    return link
  })
  await promisify(execFile)('bash', ['scripts/build-env.sh', 'true'], { env: { ...v, PATH: '/usr/bin:/bin' } })
  const now = Date.now() + 8 * day
  t.mock.method(Date, 'now', () => now)
  for (const manual of [false, true]) {
    for (const path of links) {
      assert.deepEqual(readdirSync(path), [])
      file(join(path, 'data'))
    }
    if (manual) {
      const { token } = await care.request('preview')
      await care.request('apply', { token, groups: ['cache'] })
    } else await care.automatic()
    for (const path of links) {
      assert.deepEqual(readdirSync(path), [])
      assert.equal(statSync(path).uid, uid)
      assert.equal(statSync(path).mode & 0o777, 0o700)
    }
    assert.equal((await care.request('preview')).sizes.cache, undefined)
  }
})

test('cache guard from the real launcher protects active work and releases on exit', async t => {
  const { care, prepare } = fixture(t)
  const v = prepare()
  const data = file(join(v.NPM_CONFIG_CACHE, '_cacache/value'))
  const worker = spawn('bash', ['scripts/build-env.sh', 'sh', '-c', 'echo locked; read -r line'], {
    env: { ...v, PATH: '/usr/bin:/bin' },
  })
  t.after(() => worker.kill())
  await once(worker.stdout, 'data')
  const now = Date.now() + 8 * day
  t.mock.method(Date, 'now', () => now)
  care.busy = name => name === 'demo'
  assert.deepEqual((await care.automatic()).sizes, {})
  assert.ok(existsSync(data))
  worker.stdin.end('done\n')
  await once(worker, 'close')
  assert.ok((await care.automatic()).sizes.cache > 0)
  assert.ok(!existsSync(data))
})

test('disk warnings, emergency cooldown, and a working new build with 3 GB free', async t => {
  const { care, prepare } = fixture(t)
  assert.equal(pressure(20e9 + 1), null)
  assert.equal(pressure(20e9), 'low')
  assert.equal(pressure(10e9), 'critical')
  let free = 3e9
  const read = path => ({ bavail: path === care.root ? free : 40e9, bsize: 1 })
  const automatic = t.mock.method(care, 'automatic')
  await care.checkDisk(0, read)
  assert.deepEqual(care.warning, { level: 'critical', free })
  const v = prepare()
  const saved = file(join(v.UTARU_BUILD_DIR, 'fresh'))
  await care.checkDisk(1000, read)
  assert.equal(automatic.mock.callCount(), 1)
  await care.checkDisk(900000, read)
  assert.equal(automatic.mock.callCount(), 2)
  assert.ok(existsSync(saved))
  free = 25e9
  await care.checkDisk(901000, read)
  assert.equal(care.warning, null)
})

test('a manual request can wait for an automatic pass and safely handle legacy caches', async t => {
  const { care, root } = fixture(t)
  const old = file(join(root, 'cache/npm', String(uid), '_cacache/value'))
  const now = Date.now() + 8 * day
  t.mock.method(Date, 'now', () => now)
  const sweep = care.automatic()
  const { id } = care.start({ action: 'preview' })
  assert.equal(care.poll(id).pending, true)
  await sweep
  await until(() => !care.poll(id).pending)
  assert.deepEqual(care.poll(id).sizes, {})
  assert.ok(!existsSync(old))
  assert.throws(() => care.poll('unknown'), { code: 'UTR-697' })
})

test('a task ends independently of the session, other tasks and cached tools survive', async t => {
  const { care, prepare } = fixture(t)
  const mask = process.umask(0o077)
  let v
  try { v = prepare('demo', true) } finally { process.umask(mask) }
  assert.equal(statSync(v.UTARU_SCRATCH).mode & 0o777, 0o711)
  for (const dir of [v.TMPDIR, v.UTARU_TASK_DIR]) assert.equal(statSync(dir).mode & 0o777, 0o700)
  const child = new EventEmitter()
  care.watch(Object.entries(v).map(pair => pair.join('=')), child, 's')
  const task = file(join(v.UTARU_TASK_DIR, 'result'))
  const session = file(join(v.TMPDIR, 'live'))
  const retained = file(join(v.UTARU_BUILD_DIR, 'build'))
  const tool = file(join(v.CARGO_HOME, 'bin/tool'))
  care.finish('other', uid)
  assert.ok(existsSync(task))
  care.finish('s', uid)
  assert.deepEqual(readdirSync(v.UTARU_TASK_DIR), [])
  assert.ok(existsSync(session))
  file(join(v.UTARU_TASK_DIR, 'next'))
  child.emit('close')
  await until(() => readdirSync(care.tmp).length === 0)
  assert.ok([retained, tool].every(existsSync))
})

test('scratch cleanup preserves a database with a server PID even when its socket is elsewhere', async t => {
  const { care, prepare } = fixture(t)
  const previous = prepare('demo', true)
  const pid = file(join(previous.UTARU_TASK_DIR, 'database/postmaster.pid'))
  await care.startup()
  assert.ok(existsSync(pid))
  rmSync(pid)
  await care.startup()
  assert.ok(!existsSync(previous.UTARU_TASK_DIR))
})

test('startup checks the transfer receipt and content, never sweeps a newly opened session', async t => {
  const { care, root, prepare } = fixture(t)
  const old = prepare('demo', true)
  await promisify(execFile)('python3', ['-ISB', '-c', "import socket; socket.socket(socket.AF_UNIX).bind('SingletonSocket')"],
    { cwd: old.TMPDIR })
  function staged(name, data) {
    const dir = join(root, '.migration', name)
    file(join(dir, 'destination'), 'cache/verified')
    return file(join(dir, 'data/copied'), data)
  }
  const verified = staged('tmp12345678', 'same')
  const partial = staged('tmp00000000', 'different')
  const dest = file(join(root, 'cache/verified/copied'), 'same')
  const legacy = join(root, '.migration/tmp99999999/data')
  file(join(legacy, 'index/entry'), 'index')
  file(join(legacy, 'src/package'), 'source')
  const registry = join(root, 'cache/cargo', String(uid), 'registry')
  file(join(registry, 'index/entry'), 'index')
  file(join(registry, 'src/package'), 'source')
  const unknown = join(root, '.migration/tmp88888888/data')
  file(join(unknown, 'index/entry'), 'index')
  file(join(unknown, 'src/package'), 'source')
  file(join(unknown, 'extra/file'), 'extra')
  file(join(registry, 'extra/file'), 'extra')
  const marker = file(join(root, '.imported-v6'), '{"failed":1}')
  assert.equal((await care.startup()).migrationBytes, 0)
  assert.ok(existsSync(verified) && !existsSync(old.TMPDIR))
  file(marker, '{"failed":0}')
  const checking = care.startup()
  const current = prepare('demo', true)
  assert.ok((await checking).migrationBytes > 0)
  assert.ok(!existsSync(verified))
  assert.ok(!existsSync(legacy))
  assert.ok([partial, dest, registry, unknown, current.TMPDIR].every(existsSync))
})

test('imported project tools are attributed to the project and kept outside removal', async t => {
  const { care, root, utilities } = fixture(t)
  const key = '12'.repeat(16)
  mkdirSync(join(care.projects, 'demo'))
  file(join(root, 'apps/demo/.recovery-id'), key)
  for (const name of ['pg/bin/pg_ctl', 'pg/bin/postgres', 'audit/bin/cargo-audit', 'ktfmt/ktfmt.jar']) {
    file(join(utilities, 'versions/.recovered', key, name), 'program')
  }
  const { tools } = await care.request('tools')
  assert.deepEqual(tools.map(item => item.name).sort(), ['PostgreSQL', 'cargo-audit', 'ktfmt'])
  for (const item of tools) {
    assert.deepEqual(item.hints, ['demo'])
    assert.ok(item.linked && !item.removable && item.size > 0)
  }
})

test('tool removal rechecks rewritten project pins and links even for imports without a publisher lock', async t => {
  const { care, utilities } = fixture(t)
  const family = join(utilities, 'versions/rust')
  const first = file(join(family, '1.100.1/bin/rustc'), Buffer.alloc(65536))
  const marker = file(join(family, '.linked-1.100.1'))
  const next = file(join(family, '1.101.0/bin/rustc'))
  const home = join(care.core, 'codex-2')
  mkdirSync(home)
  const link = join(home, 'stable')
  symlinkSync(dirname(dirname(first)), link)
  const pin = file(join(care.projects, 'demo/repo/rust-toolchain.toml'), '[toolchain]\nchannel = "1.100"')
  const shortcut = join(dirname(pin), 'rustc')
  symlinkSync('../../../utilities/versions/rust/1.100.1/bin/rustc', shortcut)
  const list = () => care.request('tools')
  const drop = plan => care.request('drop', { id: plan.tools[0].id, token: plan.token })
  const initial = await list()
  assert.deepEqual(initial.tools.map(x => x.version), ['1.100.1', '1.101.0'])
  assert.deepEqual(initial.tools[0].references, ['/core/codex-2', '/projects/demo'])
  assert.deepEqual(initial.tools[0].hints, ['demo'])
  assert.equal(initial.tools[0].removable, false)
  await assert.rejects(drop(initial))
  rmSync(link)
  rmSync(shortcut)
  symlinkSync(dirname(dirname(next)), link)
  file(pin, 'channel = "1.101"')
  const changed = await list()
  assert.ok(changed.tools[0].removable && !changed.tools[1].removable)
  symlinkSync(first, shortcut)
  await assert.rejects(drop(changed))
  rmSync(shortcut)
  const repinned = await list()
  file(join(care.projects, 'demo/mise.toml'), '[tools]\nrust = "1.100.1"')
  await assert.rejects(drop(repinned))
  rmSync(join(care.projects, 'demo/mise.toml'))
  assert.ok(existsSync(first) && existsSync(marker))
  const removed = await drop(await list())
  assert.ok(removed.removed && removed.bytes >= 65536)
  assert.ok(!existsSync(first) && !existsSync(marker) && existsSync(next) && existsSync(link))
})

test('a stale compatibility flag does not prevent removal, but current use and incomplete checks do', async t => {
  const { care, utilities } = fixture(t)
  const family = join(utilities, 'versions/demo')
  const version = join(family, '4')
  const app = file(join(version, 'program'))
  const marker = file(join(family, '.linked-4'))
  file(join(family, '.lock-4'))
  symlinkSync('program', join(version, 'relative'))
  const list = () => care.request('tools')
  const drop = plan => care.request('drop', { id: plan.tools[0].id, token: plan.token })
  const plan = await list()
  assert.ok(plan.tools[0].removable)
  const worker = spawn('sh', ['-c', 'echo running; read -r line'], { cwd: version })
  t.after(() => worker.kill())
  await once(worker.stdout, 'data')
  assert.ok((await list()).tools[0].busy)
  await assert.rejects(drop(plan))
  worker.stdin.end('done\n')
  await once(worker, 'close')
  const home = care.core
  care.core = join(home, 'unavailable')
  const unchecked = await list()
  assert.ok(unchecked.tools[0].unverified && !unchecked.tools[0].removable)
  care.core = home
  const before = await list()
  const alias = join(utilities, 'bin')
  symlinkSync(app, alias)
  await assert.rejects(drop(before))
  assert.ok(existsSync(app))
  rmSync(alias)
  await drop(await list())
  assert.ok(!existsSync(version) && !existsSync(marker))
})

test('a private version is attributed to its account and stays protected by a link to its parent', async t => {
  const { care, utilities } = fixture(t)
  care.toolAccounts = () => ({ 20012: 'Luna' })
  const root = join(utilities, 'versions/.accounts/20012/android')
  const java = file(join(root, 'jdk/bin/java'))
  const next = file(join(root, 'other/data'))
  file(join(root, 'jdk/release'), 'JAVA_VERSION="21.0.5"')
  const shortcut = join(care.core, 'codex-2/android')
  mkdirSync(dirname(shortcut))
  symlinkSync(root, shortcut)
  const current = await care.request('tools')
  assert.equal(current.tools[0].account, 'Luna')
  assert.equal(current.tools[0].removable, false)
  rmSync(shortcut)
  care.activeBuilds = () => ['other/bot-20012']
  assert.ok((await care.request('tools')).tools[0].busy)
  care.activeBuilds = () => ['other/20014']
  const { token, tools } = await care.request('tools')
  assert.ok(tools[0].removable)
  await care.request('drop', { id: tools[0].id, token })
  assert.ok(!existsSync(java) && existsSync(next))
})

test('a concurrent installer or damaged usage history prevents deletion', async t => {
  const { care, utilities } = fixture(t)
  const root = join(utilities, 'versions/demo')
  const program = file(join(root, '1/program'))
  file(join(root, '.linked-1'))
  const { token, tools } = await care.request('tools')
  const installer = spawn('flock', ['-sF', root, 'sh', '-c', 'echo locked; read -r line'])
  t.after(() => installer.kill())
  await once(installer.stdout, 'data')
  await assert.rejects(care.request('drop', { token, id: tools[0].id }))
  installer.stdin.end('done\n')
  await once(installer, 'close')
  file(join(root, '.lock-1'))
  file(join(root, '.use-1.json'), '{')
  const checked = await care.request('tools')
  assert.ok(!checked.tools[0].removable && checked.tools[0].unverified && existsSync(program))
})

test('tool sizes sort before names and Android settings protect the requested versions', async t => {
  const { care, utilities } = fixture(t)
  for (const [name, size] of [['android-36-2', 4096], ['android-37-1', 65536]]) {
    file(join(utilities, 'versions/android-platforms', name, 'source.properties'), Buffer.alloc(size))
  }
  file(join(care.projects, 'client/android/app/build.gradle.kts'), 'android {\n  compileSdk = 36\n}')
  const { tools } = await care.request('tools')
  assert.deepEqual(tools.map(x => x.version), ['android-37-1', 'android-36-2'])
  assert.deepEqual(tools.map(x => x.removable), [true, false])
  assert.deepEqual(tools[1].hints, ['client'])
  file(join(care.projects, 'demo/Makefile'), 'SDK=/utilities/versions/android-platforms/android-37-1')
  assert.deepEqual((await care.request('tools')).tools[0].hints, ['demo'])
})

test('tool history counts warm installations, distinguishes pins and rechecks deletion', async t => {
  const { care, prepare, utilities } = fixture(t)
  prepare()
  const publisher = await startToolPublisher(utilities, utilities)
  t.after(() => publisher.close())
  const install = (project, command) => promisify(execFile)('python3', ['-IB', '-c', `
import sys, runpy
from pathlib import Path
install = runpy.run_path('scripts/utaru-tool.py')['install']
base = Path(sys.argv[1])
install.__globals__.update(ROOT=base / 'versions', SOCKET=str(base / 'tools.sock'))
install('demo','1',['sh','-c',sys.argv[2]])
`, utilities, command], { env: { PATH: '/usr/bin:/bin', TMPDIR: tmpdir(), UTARU_PROJECT: project } })
  await install('demo', 'echo ok > "$UTARU_TOOL_DIR/program"')
  await install('second', 'exit 1')
  const pin = file(join(care.projects, 'legacy/.tool-versions'), 'demo 1')
  const version = join(utilities, 'versions/demo/1')
  const linked = file(join(utilities, 'versions/demo/2/tool'))
  const list = () => care.request('tools')
  const drop = plan => care.request('drop', { id: plan.tools[0].id, token: plan.token })
  const plan = await list()
  assert.deepEqual(plan.tools[0].used, ['demo', 'second'])
  assert.deepEqual(plan.tools[0].hints, ['legacy'])
  assert.ok(plan.tools[0].lastUsed > 0 && plan.tools[0].size > 0)
  assert.equal(plan.tools[1].removable, false)
  await assert.rejects(drop(plan))
  rmSync(pin)
  const idle = await list()
  care.busy = () => true
  await assert.rejects(drop(idle))
  assert.ok(existsSync(version))
  care.busy = () => false
  const before = await list()
  await install('third', 'exit 1')
  await assert.rejects(drop(before))
  await drop(await list())
  assert.ok(!existsSync(version) && existsSync(linked))
})
