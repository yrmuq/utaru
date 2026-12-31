import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { importBuilds, initializeBuildStorage } from '../scripts/builds.mjs'
import { startingResponse } from '../scripts/startup.mjs'
import { NativeApi } from '../scripts/native-api.mjs'
import { ProjectPolicy } from '../scripts/project-policy.mjs'
import { watchProxy } from '../scripts/proxy-client.mjs'

test('a busy database defers cleanup and proxy event setup without aborting startup', async t => {
  const { dir } = fixture(t)
  const path = join(dir, 'busy.sqlite')
  const db = new DatabaseSync(path)
  const writer = new DatabaseSync(path)
  t.after(() => { writer.close(); db.close() })
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE auth_devices(id TEXT, last_seen_at INTEGER);
    CREATE TABLE project_policy(project TEXT PRIMARY KEY, policy TEXT NOT NULL);
    INSERT INTO auth_devices VALUES ('v1_expired', 0)`)
  const policy = new ProjectPolicy({ db, preferences: () => ({}) })
  const native = new NativeApi({ db })
  db.exec(`INSERT INTO security_events(at) VALUES(0);
    INSERT INTO native_requests VALUES('test', 'old', 0);
    INSERT INTO auth_devices VALUES ('v1_old', 0)`)
  writer.exec('BEGIN IMMEDIATE')
  await policy.initialize()
  native.prune()
  t.mock.timers.enable({ apis: ['setInterval'] })
  const timer = watchProxy(db, {}, null, join(dir, 'offline.sock'))
  t.after(() => clearInterval(timer))
  const rows = table => db.prepare('SELECT count(*) AS n FROM ' + table).get().n
  const counts = () => ['security_events', 'native_requests', 'auth_devices'].map(rows)
  assert.deepEqual(counts(), [1, 1, 1])
  writer.exec('ROLLBACK')
  t.mock.timers.tick(5000)
  assert.equal(rows('proxy_events'), 0)
  policy.prune()
  native.prune()
  assert.deepEqual(counts(), [0, 0, 0])
})

function fixture(t, type = 'ext4') {
  const dir = mkdtempSync(join(tmpdir(), 'boot-'))
  const shared = { utilities: join(dir, 'tools') }
  const root = join(dir, 'builds')
  mkdirSync(root)
  mkdirSync(shared.utilities)
  const readMounts = () => [root, shared.utilities].map(p => '10 9 0:1 / ' + p + ' rw - ' + type + ' disk rw').join('\n')
  t.after(() => {
    shared.toolPublisher?.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { dir, shared, root, readMounts }
}

test('build import keeps the startup page responsive without accepting work', async t => {
  const { dir, shared, root, readMounts } = fixture(t)
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec("CREATE TABLE projects(name,profile); CREATE TABLE profiles(id,uid); INSERT INTO projects VALUES('demo','p'); INSERT INTO profiles VALUES('p',20001)")
  const state = { db, projectNames: () => ['demo', 'unbound'], profiles: () => [{ uid: 20001, folder: 'codex-1' }, { deleting: true }] }
  const script = join(dir, 'slow.py')
  writeFileSync(script, `import json, sys, time
from pathlib import Path
base = Path(__file__).parent
data = json.load(sys.stdin)
assert data == {'profiles':[{'uid':20001,'folder':'codex-1'}], 'assignments': {'demo':20001, 'unbound':None}}
(base / 'copying').touch()
print(json.dumps(dict(phase='copy', kind='cache', total=2, totalBytes=4194304, currentBytes=1048576, private='secret')), flush=True)
for _ in range(500):
    if (base / 'finish').exists():
        (base / 'builds/.imported-v1').touch()
        sys.exit(0)
    time.sleep(.01)
sys.exit(1)
`)
  const server = createServer((request, response) => startingResponse(request, response, request.url, shared.buildProgress))
  server.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const ready = initializeBuildStorage(shared, dir, state, { root, readMounts, migrate: (s, _, report) => importBuilds(s, script, report) })
  try {
    for (let i = 0; i < 300 && shared.buildProgress?.phase !== 'copy'; ++i) await sleep(10)
    assert.ok(existsSync(join(dir, 'copying')))
    for (const [language, phrase] of [['ru-RU', 'запускается'], ['en', 'starting']]) {
      const page = await fetch(url, { headers: { 'Accept-Language': language } })
      assert.equal(page.status, 503)
      const html = await page.text()
      assert.match(html, new RegExp(phrase))
      assert.match(html, /25%/)
      assert.match(html, /progress max="100" value="25"/)
      assert.doesNotMatch(html, /secret|codex-1/)
    }
    const response = await fetch(url + '/api/v1/chat/prompt', { method: 'POST' })
    assert.equal(response.status, 503)
    assert.equal(response.headers.get('retry-after'), '5')
    assert.equal((await response.json()).code, 'UTR-690')
    assert.equal(existsSync(join(root, '.imported-v1')), false)
  } finally {
    writeFileSync(join(dir,'finish'), '')
    await ready
  }
  assert.ok(existsSync(join(root, '.imported-v1')))
})

test('temporary and already imported volumes do not move existing data', async t => {
  for (const type of ['tmpfs','ramfs','ext4']) {
    const { dir, shared, root, readMounts } = fixture(t, type)
    if (type === 'ext4') {
      writeFileSync(join(root, '.imported-v1'), '')
      writeFileSync(join(root, '.imported-v2'), '{}')
      writeFileSync(join(root, '.imported-v3'), '{}')
      writeFileSync(join(root, '.imported-v4'), '{}')
      writeFileSync(join(root, '.imported-v5'), '{}')
      writeFileSync(join(root, '.imported-v6'), '{}')
    }
    let runs = 0
    await initializeBuildStorage(shared, dir, {}, { root, readMounts, migrate: async () => { runs++ } })
    assert.equal(runs, 0)
    assert.ok(shared.builds && shared.toolPublisher)
  }
})

test('v5 storage still needs the supplemental import on persistent mounts', async t => {
  const { dir, shared, root, readMounts } = fixture(t)
  writeFileSync(join(root, '.imported-v1'), '')
  writeFileSync(join(root, '.imported-v2'), '{}')
  writeFileSync(join(root, '.imported-v3'), '{}')
  writeFileSync(join(root, '.imported-v4'), '{}')
  writeFileSync(join(root, '.imported-v5'), '{}')
  let ran = false
  await initializeBuildStorage(shared, dir, {}, { root, readMounts, migrate: async () => { ran = true } })
  assert.equal(ran, true)
})

test('unavailable builds, conflicting tools and an interrupted copy do not abort startup', async t => {
  for (const conflict of ['apps','versions','import']) {
    const { dir, shared, root, readMounts } = fixture(t)
    const path = join(conflict === 'versions' ? shared.utilities : root, conflict)
    writeFileSync(path, 'keep')
    let runs = 0
    await initializeBuildStorage(shared, dir, {}, { root, readMounts, migrate: async () => {
      runs++
      throw new Error('test copy failed')
    } })
    assert.equal(runs, Number(conflict === 'import'))
    assert.equal(Boolean(shared.buildsUnavailable), conflict === 'apps')
    assert.equal(Boolean(shared.toolPublisher), conflict === 'import')
    assert.equal(existsSync(join(root, '.imported-v1')), false)
    assert.equal(readFileSync(path, 'utf8'), 'keep')
  }
})
