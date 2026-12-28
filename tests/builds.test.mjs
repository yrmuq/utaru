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
  const { dir, env, writable } = builds.prepare('demo', uid)
  const job = builds.prepare('demo', uid, true)
  assert.ok(env.includes('TMPDIR=' + dir))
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
  await builds.prune(() => 1, () => false, later + day / 2)
  assert.ok(existsSync(dir))
  const used = new Date(later + 2 * day)
  utimesSync(join(dir, 'recent'), used, used)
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

test('a live build lock protects even an old directory and extends its lifetime', async t => {
  const builds = new Builds(fixture(t))
  const { dir } = builds.prepare('demo', uid)
  const worker = spawn('flock', ['-sF', dir, 'sh', '-c', 'echo locked; read -r line'])
  t.after(() => worker.kill())
  await once(worker.stdout, 'data')
  const later = Date.now() + 2 * day
  await builds.prune(() => 1, () => false, later)
  worker.stdin.end('done\n')
  await once(worker, 'close')
  await builds.prune(() => 1, () => false, later + 100)
  assert.ok(existsSync(dir))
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
