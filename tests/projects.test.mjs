import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { State } from '../scripts/state.mjs'
import { filesystemArgs } from '../scripts/sandbox.mjs'

test('assigns a project once and recovers a cross-account rename before deleting it', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-state-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const projects = join(root, 'projects')
  mkdirSync(projects)
  const chats = new Map()
  let locked = true
  let offlineOnce = true
  const sandbox = { async metadata(profile, action, { oldName, newName } = {}) {
    const rows = chats.get(profile.id)
    if (action === 'list') return rows
    if (action === 'rename' && profile.provider === 'codex' && offlineOnce) {
      offlineOnce = false
      throw new Error('test failure while updating the second account')
    }
    const next = action === 'rename' ? rows.map(chat => chat.project === oldName ? { ...chat, project: newName } : chat)
      : rows.filter(chat => chat.project !== oldName)
    chats.set(profile.id, next)
  } }
  const state = new State(root, projects, sandbox, { forProject: () => locked, list: () => [] })
  t.after(() => state.db.close())
  const agy = state.addProfile('antigravity', 'A')
  const codex = state.addProfile('codex', 'B')
  chats.set(agy.id, [{ project: 'mako', id: 'agy', archived: true }])
  chats.set(codex.id, [{ project: 'mako', id: 'codex', archived: false }])
  mkdirSync(join(projects, 'mako'))

  assert.equal((await state.list()).projects[0].profile, null)
  assert.throws(() => state.bind('mako', agy.id), { code: 'UTR-015' })
  locked = false
  state.bind('mako', agy.id)
  state.bind('mako', codex.id)
  const assigned = (await state.list()).projects
  assert.equal(assigned.length, 1)
  assert.equal(assigned[0].profile, codex.id)
  assert.deepEqual(assigned[0].chats.map(chat => chat.profile), [agy.id, codex.id])

  await assert.rejects(state.mutate('rename', 'mako', 'new name'), { code: 'UTR-020' })
  const pending = (await state.list()).pending
  assert.equal(pending.length, 1)
  assert.deepEqual(readdirSync(projects), ['new name'])
  await state.retry(pending[0].id)
  const renamed = (await state.list()).projects
  assert.deepEqual(renamed[0].chats.map(chat => chat.project), ['new name', 'new name'])
  assert.equal(renamed[0].profile, codex.id)
  await assert.rejects(state.mutate('delete', 'new name', 'wrong'), { code: 'UTR-019' })
  await state.mutate('delete', 'new name', 'new name')
  assert.deepEqual(readdirSync(projects), [])
  assert.deepEqual(Array.from(chats.values()), [[], []])
})

test('workspace bind is read-only except the assigned current project', () => {
  const shared = { projects: '/source/projects', cli: '/source/cli', skills: '/source/skills', utilities: '/source/utilities', fonts: '/source/fonts' }
  const args = { shared, home: '/source/account', runtime: '/source/runtime', project: 'my project' }
  const readOnly = filesystemArgs(args)
  const owned = filesystemArgs({ ...args, writable: true })
  assert.equal(readOnly.slice(readOnly.indexOf('/source/projects') - 1, readOnly.indexOf('/source/projects') + 2).join(' '),
    '--ro-bind /source/projects /projects')
  assert.ok(!readOnly.includes('/source/projects/my project'))
  assert.deepEqual(owned.slice(-5), ['--bind', '/source/projects/my project', '/projects/my project', '--chdir', '/projects/my project'])
  assert.ok(owned.includes('--unshare-pid'))
})

test('moves existing account homes into provider-numbered folders without changing project links', t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-core-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const legacy = new DatabaseSync(join(root, 'utaru.sqlite'))
  legacy.exec(`
    CREATE TABLE profiles(id TEXT PRIMARY KEY, label TEXT NOT NULL, provider TEXT NOT NULL);
    CREATE TABLE projects(name TEXT PRIMARY KEY, profile TEXT REFERENCES profiles(id));
    INSERT INTO profiles VALUES ('old-google', 'Zebra', 'antigravity');
    INSERT INTO profiles VALUES ('old-codex', 'Apples', 'codex');
    INSERT INTO profiles VALUES ('other-google', 'First', 'antigravity');
    INSERT INTO projects VALUES ('yucha', 'old-google');
  `)
  legacy.close()
  mkdirSync(join(root, 'accounts', 'old-google'), { recursive: true })
  writeFileSync(join(root, 'accounts', 'old-google', 'example'), 'saved account')
  const sandbox = { createProfile: profile => mkdirSync(join(root, profile.folder)) }
  const state = new State(root, root, sandbox, {})
  assert.equal(state.profile('old-google').folder, 'agy-1')
  assert.equal(state.profile('other-google').folder, 'agy-2')
  assert.equal(state.profile('old-codex').folder, 'codex-1')
  assert.equal(state.binding('yucha'), 'old-google')
  assert.equal(readFileSync(join(root, 'agy-1', 'example'), 'utf8'), 'saved account')
  assert.equal(state.addProfile('antigravity', 'Third Google').folder, 'agy-3')
  assert.equal(state.addProfile('codex', 'Second OpenAI').folder, 'codex-2')
  state.db.close()
  const restarted = new State(root, root, sandbox, {})
  assert.equal(restarted.profile('old-google').folder, 'agy-1')
  restarted.db.close()
})
