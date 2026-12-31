import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Builds, startToolPublisher } from '../scripts/builds.mjs'

const run = promisify(execFile)
const uid = process.getuid()
const day = 86_400_000
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'builds-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  return root
}

test('build storage is isolated, follows renames and prunes only idle managed output', async t => {
  const root = fixture(t)
  const builds = new Builds(root)
  const recovered = join(root, 'apps/.accounts', String(uid))
  mkdirSync(recovered, { recursive: true })
  const { dir, env, writable } = builds.prepare('demo', uid)
  const job = builds.prepare('demo', uid, true)
  assert.ok(writable.includes(recovered))
  assert.ok(!job.writable.includes(recovered))
  assert.ok(env.includes('TMPDIR=' + dir))
  for (const key of ['TEMP', 'TMP', 'GOTMPDIR', 'PYTHONPYCACHEPREFIX', 'NODE_COMPILE_CACHE', 'CARGO_TARGET_DIR']) {
    const value = env.find(entry => entry.startsWith(key + '=')).split('=')[1]
    assert.ok(value === dir || value.startsWith(dir + '/'), key)
  }
  for (const key of ['GOPATH', 'NUGET_PACKAGES', 'DOTNET_CLI_HOME', 'YARN_CACHE_FOLDER', 'COREPACK_HOME', 'BUN_INSTALL_CACHE_DIR']) {
    assert.ok(env.some(entry => entry.startsWith(key + '=' + join(root, 'cache/xdg', String(uid)) + '/')), key)
    assert.ok(job.env.some(entry => entry.startsWith(key + '=' + join(root, 'cache/xdg', 'bot-' + uid) + '/')), key)
  }
  assert.ok(job.writable.every(path => !writable.includes(path)))
  assert.throws(() => builds.prepare('../demo', uid))
  symlinkSync(dir, join(root, 'apps', 'link'))
  assert.throws(() => builds.prepare('link', uid))
  const foreign = join(root, 'apps/demo/unmanaged')
  mkdirSync(foreign)
  writeFileSync(join(dir, 'recent'), 'ok')
  const later = Date.now() + 3 * day
  await builds.prune(() => 0, () => false, later)
  assert.ok(existsSync(dir))
  await builds.prune(() => 1, () => true, later)
  assert.ok(existsSync(dir) && existsSync(job.dir))
  const used = new Date(later + 2 * day)
  utimesSync(join(dir, 'recent'), used, new Date())
  await builds.prune(() => 1, () => false, used.getTime() + 10)
  assert.ok(existsSync(dir))
  assert.ok(!existsSync(job.dir))
  await builds.prune(() => 1, () => false, later + 5 * day)
  assert.ok(!existsSync(dir))
  assert.ok(existsSync(foreign))
  assert.ok(writable.slice(1).every(existsSync))
  builds.move({ action: 'rename', oldName: 'demo', newName: 'next' })
  assert.ok(existsSync(join(root, 'apps/next/unmanaged')))
})

test('a live build lock protects idle output without starting another retention period', async t => {
  const builds = new Builds(fixture(t))
  const { dir } = builds.prepare('demo', uid)
  const worker = spawn('flock', ['-sF', dir, 'sh', '-c', 'echo locked; read -r line'])
  t.after(() => worker.kill())
  await once(worker.stdout, 'data')
  const later = Date.now() + 2 * day
  await builds.prune(() => 1, () => false, later)
  assert.ok(existsSync(dir))
  worker.stdin.end('done\n')
  await once(worker, 'close')
  await builds.prune(() => 1, () => false, later + 100)
  assert.ok(!existsSync(dir))
})

test('recovered files follow the project, remain private and stay outside automatic cleanup', async t => {
  const { State } = await import('../scripts/state.mjs')
  const { measureStorage } = await import('../scripts/storage.mjs')
  const root = fixture(t)
  const projects = join(root, 'projects')
  mkdirSync(join(projects, 'demo'), { recursive: true })
  const builds = new Builds(join(root, 'builds'), join(root, 'utilities'))
  const key = '2a'.repeat(16)
  const dirs = ['builds/apps', 'builds/cache/projects', 'utilities/versions'].map(base => join(root, base, '.recovered', key))
  for (const dir of dirs) mkdirSync(dir, { recursive: true })
  writeFileSync(join(dirs[0], 'artifact'), Buffer.alloc(65536))
  mkdirSync(builds.path('demo'))
  writeFileSync(join(builds.path('demo'), '.recovery-id'), key)
  symlinkSync(join(dirs[0], 'artifact'), join(projects, 'demo', 'previous'))
  const access = new Map()
  const sandbox = { shared: { builds }, metadata: async () => [],
    assignAccess: (path, previous, next) => access.set(path, next?.id) }
  const state = new State(root, projects, sandbox, { forProject: () => false, list: () => [] })
  t.after(() => state.db.close())
  const owner = state.addProfile('codex', 'A')
  const next = state.addProfile('codex', 'B')
  await state.bind('demo', owner.id)
  for (const dir of dirs) assert.equal(access.get(dir), owner.id)
  await state.mutate('rename', 'demo', 'moved')
  assert.deepEqual(builds.recovered('moved'), dirs)
  assert.equal(readFileSync(join(projects, 'moved', 'previous')).length, 65536)
  const data = await measureStorage([], ['moved'], root)
  assert.ok(data.projects[0].builds >= 65536)
  const writable = builds.prepare('moved', uid, false, true).writable
  assert.ok(writable.includes(dirs[0]) && writable.includes(dirs[1]) && !writable.includes(dirs[2]))
  for (const args of [[false, false], [true, true]]) {
    const job = builds.prepare('moved', uid, ...args)
    assert.ok(job.writable.every(dir => !dirs.includes(dir)))
  }
  await state.bind('moved', next.id)
  for (const dir of dirs) assert.equal(access.get(dir), next.id)
  await state.bind('moved', null)
  for (const dir of dirs) assert.equal(access.get(dir), undefined)
  await builds.prune(() => 1, () => false, Date.now() + 10 * day)
  assert.ok(existsSync(join(dirs[0], 'artifact')))
  writeFileSync(join(builds.path('moved'), '.recovery-id'), '../invalid')
  assert.deepEqual(builds.recovered('moved'), [])
})

test('parallel installs publish one version once and reject escaping symlinks', async t => {
  const root = fixture(t)
  const server = await startToolPublisher(root, root)
  t.after(() => server.close())
  const install = (version, command) => run('python3', ['-IB', '-c', `
import sys, runpy
from pathlib import Path
install = runpy.run_path('scripts/utaru-tool.py')['install']
base = Path(sys.argv[1])
install.__globals__.update(ROOT=base / 'versions', SOCKET=str(base / 'tools.sock'))
print(install('demo',sys.argv[2],['sh','-c',sys.argv[3]]))
`, root, version, command], { timeout: 10000 })
  const command = 'echo 1 >> "' + root + '/count"; echo ok > "$UTARU_TOOL_DIR/file"'
  const result = await Promise.all([install('1', command), install('1', command)])
  assert.equal(result[0].stdout, result[1].stdout)
  assert.equal(readFileSync(join(root, 'count'), 'utf8'), '1\n')
  assert.equal(readFileSync(join(root, 'versions/demo/1/file'), 'utf8'), 'ok\n')
  await assert.rejects(install('2', 'ln -s /etc/passwd "$UTARU_TOOL_DIR/link"'))
  assert.ok(!existsSync(join(root, 'versions/demo/2')))
  await install('2', command)
})

test('offline build migration, deduplication and recovery', async () => {
  await run('python3', ['-B', 'tests/build-migration.py'], { env: { ...process.env, PYTHONPATH: process.cwd() } })
  for (const name of ['account', 'rust', 'work']) {
    await run('python3', ['-B', 'tests/legacy-' + name + '.py'], { env: { ...process.env, PYTHONPATH: process.cwd() } })
  }
})

test('storage report only exposes totals for known accounts and projects without following links', async t => {
  const { measureStorage } = await import('../scripts/storage.mjs')
  const root = fixture(t)
  for (const dir of ['core/codex-1', 'core/secret', 'projects/demo', 'projects/.hidden', 'builds/apps/demo/20001',
    'builds/cache/npm/20001', 'builds/cache/npm/20002', 'utilities', 'terminal', 'skills', 'uploads', 'plugins', 'shared']) {
    mkdirSync(join(root, dir), { recursive: true })
    writeFileSync(join(root, dir, 'private'), Buffer.alloc(65536))
  }
  symlinkSync(join(root, 'core'), join(root, 'projects/demo/home'))
  const read = () => measureStorage([{ id: 'one', folder: 'codex-1', uid: 20001 }], ['demo'], root)
  const data = await read()
  assert.equal(data.partial, false)
  assert.equal(data.projects.length, 1)
  assert.ok(data.sizes.core > data.projects[0].folder)
  assert.ok(data.accounts[0].home >= 65536)
  assert.ok(data.accounts[0].cache < data.cache)
  assert.ok(data.accounts[0].builds >= 65536 && data.accounts[0].builds <= data.projects[0].builds)
  assert.ok(data.projects[0].builds >= 65536)
  assert.doesNotMatch(JSON.stringify(data), /secret|codex-1|private|hidden|20002/)
  rmSync(join(root, 'plugins'), { recursive: true })
  const partial = await read()
  assert.equal(partial.partial, true)
  assert.equal(partial.sizes.plugins, null)
  assert.equal(partial.sizes.core, data.sizes.core)
})

test('storage progress is shared, has a fixed denominator and retains the final result for polls', async t => {
  const { StorageMeter, measureStorage } = await import('../scripts/storage.mjs')
  const root = fixture(t)
  mkdirSync(join(root, 'core'))
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  const seen = []
  const meter = new StorageMeter(options => measureStorage([{ uid: 3, folder: 'hidden', id: 'one' }], ['demo'], root, {
    ...options,
    async read(parent, name) {
      seen.push(name)
      if (name === 'projects') {
        started.resolve()
        await gate.promise
      }
      if (name === 'skills') throw new Error('do not reveal /skills/hidden')
      return { stdout: '100\t' + join(parent, name) + '\0' }
    },
  }))
  t.after(() => gate.resolve())
  assert.equal(meter.read('poll'), null)
  const first = meter.read('start')
  assert.equal(first.progress.completed, 0)
  assert.equal(first.progress.total, 9)
  assert.equal(first.accounts[0].cache, null)
  assert.equal(first.projects[0].builds, null)
  await started.promise
  const halfway = meter.read('poll')
  assert.ok(halfway.disk.total > 0 && halfway.disk.available >= 0)
  assert.equal(halfway.progress.name, 'projects')
  assert.equal(halfway.progress.completed, seen.length - 1)
  assert.ok(halfway.progress.seconds >= 0)
  assert.equal(halfway.sizes.core, 100)
  assert.equal(halfway.sizes.projects, null)
  assert.deepEqual(halfway.unavailable, ['skills'])
  assert.doesNotMatch(JSON.stringify(halfway), /hidden/)
  assert.equal(meter.read('start').progress.name, 'projects')
  const legacy = meter.read()
  gate.resolve()
  const final = await legacy
  assert.equal(final.progress, undefined)
  assert.equal(final.sizes.projects, 100)
  assert.equal(final.sizes.skills, null)
  assert.equal(final.partial, true)
  assert.equal(meter.read('poll'), final)
  assert.equal(seen.length, first.progress.total)
  assert.equal(new Set(seen).size, seen.length)
})

test('storage deadlines keep measured folders, ignore incomplete output and allow another scan', async t => {
  const { StorageMeter, measureStorage } = await import('../scripts/storage.mjs')
  const root = fixture(t)
  mkdirSync(join(root, 'core'))
  let stall = true
  const meter = new StorageMeter(options => measureStorage([], [], root, {
    ...options,
    budgetMs: 300,
    async read(parent, name, signal) {
      const stdout = '1024\t' + join(parent, name) + '\0'
      if (name !== 'core' || !stall) return { stdout }
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 2000)
        signal.addEventListener('abort', () => {
          clearTimeout(timer)
          reject(Object.assign(new Error('timeout'), { stdout: stdout.slice(0, -1) }))
        }, { once: true })
      })
      return { stdout }
    },
  }))
  const partial = await meter.read()
  assert.equal(partial.sizes.terminal, 1024)
  assert.equal(partial.sizes.core, null)
  assert.equal(partial.sizes.builds, null)
  assert.ok(partial.partial)
  stall = false
  const retry = await meter.read()
  assert.equal(retry.partial, false)
  assert.equal(retry.sizes.builds, 1024)
})
