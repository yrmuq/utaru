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
import { pressure } from '../scripts/maintenance.mjs'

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
