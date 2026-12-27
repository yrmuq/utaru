import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { history } from '../scripts/history.mjs'
import { Sessions } from '../scripts/sessions.mjs'
import { State } from '../scripts/state.mjs'

const target = '108c3875-3305-4591-aca9-623933b0d517'
const neighbor = '39aeb191-8d0c-4787-b99d-053a19dbef1f'

function tempHome(t) {
  const path = mkdtempSync(join(tmpdir(), 'utaru-chat-'))
  t.after(() => rmSync(path, { force: true, recursive: true }))
  return path
}

test('Antigravity exposes prompt timestamps with digests only for the selected conversation', t => {
  const home = tempHome(t)
  const dir = join(home, '.gemini/antigravity-cli')
  mkdirSync(dir, { recursive: true })
  const sentAt = Date.UTC(2026, 11, 4, 21)
  writeFileSync(join(dir, 'history.jsonl'), [
    { conversationId: neighbor, display: 'Neighbor', timestamp: sentAt },
    { conversationId: target, display: ' Private prompt ', timestamp: sentAt + 5_000 },
  ].map(row => JSON.stringify(row)).join('\n') + '\n')
  assert.deepEqual(history('antigravity', 'chat-times', { id: target }, home), [
    { digest: createHash('sha256').update('Private prompt').digest('hex'), sentAt: sentAt + 5_000 },
  ])
})

test('Antigravity moves workspace URIs and removes archived history from only the selected directory', t => {
  const home = tempHome(t)
  const dir = join(home, '.gemini/antigravity-cli')
  mkdirSync(join(dir, 'conversations'), { recursive: true })
  const db = new DatabaseSync(join(dir, 'conversation_summaries.db'))
  db.exec('CREATE TABLE conversation_summaries(conversation_id TEXT, title TEXT, workspace_uris TEXT, last_modified_time TEXT)')
  const insert = db.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)')
  insert.run(target, 'Target', '["file:///projects/name/sub","file:///projects/other"]', '2026-01-02T03:04:05Z')
  insert.run(neighbor, 'Neighbor', '["file:///projects/name-suffix"]', '2026-01-01T03:04:05Z')
  db.close()
  const chat = join(dir, 'conversations', target + '.db')
  writeFileSync(chat, '')
  writeFileSync(join(dir, 'terminal-ui.json'), JSON.stringify({ archivedChats: [target] }))
  assert.equal(history('antigravity', 'rename', { oldName: 'name', newName: 'тест #1' }, home), 1)
  const renamed = history('antigravity', 'list', {}, home)
  assert.deepEqual(history('antigravity', 'list', { id: target }, home),
    renamed.filter(row => row.id === target).map(({ id, project }) => ({ id, project })))
  assert.ok(renamed.some(item => item.id === target && item.archived && item.project === 'тест #1'))
  assert.ok(renamed.some(item => item.id === target && item.project === 'other'))
  assert.ok(renamed.some(item => item.id === neighbor && item.project === 'name-suffix'))
  const selected = { id: target, oldName: 'тест #1' }
  assert.equal(history('antigravity', 'chat-title', { ...selected, title: 'New "title" $1' }, home), 1)
  assert.equal(history('antigravity', 'chat-archive', { ...selected, archived: false }, home), 1)
  assert.ok(history('antigravity', 'list', {}, home).some(item => item.id === target && !item.archived && item.title === 'New "title" $1'))
  assert.equal(history('antigravity', 'chat-delete', selected, home), 1)
  assert.ok(!existsSync(chat))
  assert.deepEqual(history('antigravity', 'list', {}, home).map(item => item.id), [neighbor])
})

test('Codex moves the SQLite cwd and rollout paths for archived chats without rewriting messages', t => {
  const home = tempHome(t)
  const dir = join(home, '.codex')
  mkdirSync(join(dir, 'archived_sessions'), { recursive: true })
  const rollout = join(dir, 'archived_sessions', `rollout-2026-01-02T03-04-05-${target}.jsonl`)
  const record = (type, payload) => JSON.stringify({ type, payload })
  writeFileSync(rollout, [
    record('session_meta', { id: target, cwd: '/projects/name/sub' }),
    record('turn_context', { cwd: '/projects/name' }),
    record('response_item', { content: '/projects/name' }),
  ].join('\n') + '\n')
  const db = new DatabaseSync(join(dir, 'state_5.sqlite'))
  db.exec('CREATE TABLE threads(id TEXT, cwd TEXT, rollout_path TEXT, title TEXT, archived INTEGER)')
  const insert = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?)')
  insert.run(target, '/projects/name/sub', '/core/.codex/archived_sessions/' + rollout.split('/').pop(), 'Target', 1)
  insert.run(neighbor, '/projects/name-suffix', '', 'Neighbor', 0)
  assert.equal(history('codex', 'relocate-home', {}, home), 1)
  assert.equal(db.prepare('SELECT rollout_path FROM threads WHERE id = ?').get(target).rollout_path, rollout)
  assert.equal(history('codex', 'relocate-home', {}, home), 0)
  db.close()
  writeFileSync(join(dir, 'session_index.jsonl'), JSON.stringify({ id: target, thread_name: 'Saved title' }) + '\n')
  assert.equal(history('codex', 'rename', { oldName: 'name', newName: 'new name' }, home), 1)
  const renamed = history('codex', 'list', {}, home)
  assert.deepEqual(history('codex', 'list', { id: target }, home),
    renamed.filter(row => row.id === target).map(({ id, project }) => ({ id, project })))
  assert.ok(renamed.some(item => item.id === target && item.archived && item.project === 'new name' && item.title === 'Saved title'))
  const lines = readFileSync(rollout, 'utf8').trim().split('\n').map(line => JSON.parse(line).payload)
  assert.deepEqual(lines, [
    { id: target, cwd: '/projects/new name/sub' }, { cwd: '/projects/new name' }, { content: '/projects/name' },
  ])
  const selected = { id: target, oldName: 'new name' }
  assert.equal(history('codex', 'chat-title', { ...selected, title: 'New title' }, home), 1)
  assert.equal(history('codex', 'chat-archive', { ...selected, archived: false }, home), 1)
  const restored = join(dir, 'sessions', '2026', '01', '02', rollout.split('/').pop())
  assert.ok(existsSync(restored))
  assert.ok(history('codex', 'list', {}, home).some(item => item.id === target && !item.archived && item.title === 'New title'))
  assert.equal(history('codex', 'chat-archive', { ...selected, archived: true }, home), 1)
  assert.ok(existsSync(rollout))
  assert.equal(history('codex', 'chat-delete', selected, home), 1)
  assert.ok(!existsSync(rollout))
  assert.equal(readFileSync(join(dir, 'session_index.jsonl'), 'utf8'), '')
  assert.deepEqual(history('codex', 'list', {}, home).map(item => item.id), [neighbor])
})

test('Codex discovers rollout chats missing from a newer state SQLite and Antigravity tolerates corrupt UI JSON and plain paths', t => {
  const codexHome = tempHome(t)
  const codexDir = join(codexHome, '.codex')
  mkdirSync(join(codexDir, 'sessions', '2026', '12', '09'), { recursive: true })
  const unindexed = join(codexDir, 'sessions', '2026', '12', '09', `rollout-2026-12-09T10-00-00-${target}.jsonl`)
  writeFileSync(unindexed, JSON.stringify({
    type: 'session_meta',
    timestamp: '2026-12-09T10:00:00Z',
    payload: { id: target, cwd: '/projects/demo' },
  }) + '\n')
  // Newer state_6.sqlite exists but does not contain the rollout thread yet (e.g. after CLI update).
  const codexDb = new DatabaseSync(join(codexDir, 'state_6.sqlite'))
  codexDb.exec('CREATE TABLE threads(id TEXT, cwd TEXT, title TEXT, archived INTEGER)')
  codexDb.prepare('INSERT INTO threads VALUES (?, ?, ?, ?)').run(neighbor, '/projects/demo', 'Indexed', 0)
  codexDb.close()
  assert.deepEqual(history('codex', 'list', { id: target }, codexHome), [{ id: target, project: 'demo' }])
  const codexChats = history('codex', 'list', {}, codexHome)
  assert.deepEqual(new Set(codexChats.map(item => item.id)), new Set([target, neighbor]))

  const agyHome = tempHome(t)
  const agyDir = join(agyHome, '.gemini', 'antigravity-cli')
  mkdirSync(agyDir, { recursive: true })
  writeFileSync(join(agyDir, 'terminal-ui.json'), '{not-valid-json')
  const agyDb = new DatabaseSync(join(agyDir, 'conversation_summaries.db'))
  agyDb.exec('CREATE TABLE conversation_summaries(conversation_id TEXT, title TEXT, workspace_uris TEXT, last_modified_time TEXT)')
  agyDb.exec('CREATE TABLE conversations_fts(conversation_id TEXT, workspace TEXT)')
  agyDb.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)').run(target, 'Plain path', '["/projects/demo"]', '2026-12-09T10:00:00Z')
  agyDb.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)').run(neighbor, 'Fallback FTS', '[]', '2026-12-09T10:01:00Z')
  agyDb.prepare('INSERT INTO conversations_fts VALUES (?, ?)').run(neighbor, 'demo')
  agyDb.close()
  assert.deepEqual(history('antigravity', 'list', { id: neighbor }, agyHome), [{ id: neighbor, project: 'demo' }])
  const agyChats = history('antigravity', 'list', {}, agyHome)
  assert.deepEqual(new Set(agyChats.map(item => item.id)), new Set([target, neighbor]))
  assert.ok(agyChats.every(item => item.project === 'demo'))

  // Project rename, chat title/archive, and delete must also handle FTS-only chats with empty workspace_uris.
  assert.equal(history('antigravity', 'rename', { oldName: 'demo', newName: 'renamed-demo' }, agyHome), 2)
  const afterRename = history('antigravity', 'list', {}, agyHome)
  assert.deepEqual(new Set(afterRename.map(item => item.id)), new Set([target, neighbor]))
  assert.ok(afterRename.every(item => item.project === 'renamed-demo'))
  assert.equal(history('antigravity', 'chat-title', { id: neighbor, oldName: 'renamed-demo', title: 'FTS renamed' }, agyHome), 1)
  assert.equal(history('antigravity', 'chat-archive', { id: neighbor, oldName: 'renamed-demo', archived: true }, agyHome), 1)
  assert.ok(history('antigravity', 'list', {}, agyHome).some(item => item.id === neighbor && item.title === 'FTS renamed' && item.archived))
  assert.equal(history('antigravity', 'delete', { oldName: 'renamed-demo' }, agyHome), 2)
  assert.equal(history('antigravity', 'list', {}, agyHome).length, 0)
})

test('diagnose and recover restore orphaned Antigravity conversations, corrupt terminal-ui.json, and unlinked Codex rollouts', t => {
  const emptyId = '11111111-1111-4111-8111-111111111111'
  const subagentId = '22222222-2222-4222-8222-222222222222'
  // Antigravity: real orphaned conversation DB + empty DB + subagent DB + corrupt terminal-ui.json.
  const agyHome = tempHome(t)
  const agyDir = join(agyHome, '.gemini', 'antigravity-cli')
  mkdirSync(join(agyDir, 'conversations'), { recursive: true })
  mkdirSync(join(agyDir, 'annotations'), { recursive: true })
  writeFileSync(join(agyDir, 'terminal-ui.json'), '{broken')
  writeFileSync(join(agyDir, 'annotations', `${target}.pbtxt`), 'title: "Recovered Agy Chat"\n')
  const convDb = new DatabaseSync(join(agyDir, 'conversations', `${target}.db`))
  convDb.exec('CREATE TABLE trajectory_metadata_blob(id TEXT, data BLOB)')
  convDb.exec('CREATE TABLE steps(idx INTEGER PRIMARY KEY, metadata BLOB, step_payload BLOB)')
  convDb.exec('CREATE TABLE parent_references(idx INTEGER PRIMARY KEY, data BLOB)')
  convDb.prepare('INSERT INTO trajectory_metadata_blob VALUES (?, ?)').run('main', Buffer.from('file:///projects/utaru'))
  convDb.prepare('INSERT INTO steps VALUES (?, ?, ?)').run(0, Buffer.from(''), Buffer.from('hello'))
  convDb.close()
  const emptyConvDb = new DatabaseSync(join(agyDir, 'conversations', `${emptyId}.db`))
  emptyConvDb.exec('CREATE TABLE steps(idx INTEGER PRIMARY KEY, metadata BLOB, step_payload BLOB)')
  emptyConvDb.close()
  const subagentConvDb = new DatabaseSync(join(agyDir, 'conversations', `${subagentId}.db`))
  subagentConvDb.exec('CREATE TABLE steps(idx INTEGER PRIMARY KEY, metadata BLOB, step_payload BLOB)')
  subagentConvDb.exec('CREATE TABLE parent_references(idx INTEGER PRIMARY KEY, data BLOB)')
  subagentConvDb.prepare('INSERT INTO steps VALUES (?, ?, ?)').run(0, Buffer.from(''), Buffer.from('subagent work'))
  subagentConvDb.prepare('INSERT INTO parent_references VALUES (?, ?)').run(0, Buffer.from(target))
  subagentConvDb.close()
  const sumDb = new DatabaseSync(join(agyDir, 'conversation_summaries.db'))
  sumDb.exec('CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_uris TEXT NOT NULL, last_modified_time TEXT NOT NULL, last_user_input_time TEXT NOT NULL)')
  sumDb.close()

  const agyIssues = history('antigravity', 'diagnose', { projects: ['utaru', 'other'] }, agyHome)
  assert.equal(agyIssues.length, 2)
  assert.ok(agyIssues.some(item => item.kind === 'corrupt-ui-json'))
  const agyChatIssue = agyIssues.find(item => item.id === target)
  assert.equal(agyChatIssue.reason, 'missing-index')
  assert.equal(agyChatIssue.title, 'Recovered Agy Chat')
  assert.equal(agyChatIssue.suggestedProject, 'utaru')
  assert.equal(agyIssues.some(item => item.id === emptyId || item.id === subagentId), false)

  history('antigravity', 'recover', { kind: 'corrupt-ui-json', id: 'terminal-ui.json' }, agyHome)
  history('antigravity', 'recover', { kind: 'chat', id: target, project: 'utaru' }, agyHome)
  assert.deepEqual(history('antigravity', 'diagnose', { projects: ['utaru', 'other'] }, agyHome), [])
  const listedAgy = history('antigravity', 'list', {}, agyHome)
  assert.equal(listedAgy.length, 1)
  assert.equal(listedAgy[0].id, target)
  assert.equal(listedAgy[0].project, 'utaru')
  assert.equal(listedAgy[0].title, 'Recovered Agy Chat')

  // Codex: rollout with real message points to removed project; empty rollout is ignored.
  const codexHome = tempHome(t)
  const codexDir = join(codexHome, '.codex')
  mkdirSync(join(codexDir, 'sessions', '2026', '12', '09'), { recursive: true })
  const rollout = join(codexDir, 'sessions', '2026', '12', '09', `rollout-2026-12-09T11-00-00-${neighbor}.jsonl`)
  writeFileSync(rollout, [
    JSON.stringify({ type: 'session_meta', timestamp: '2026-12-09T11:00:00Z', payload: { id: neighbor, cwd: '/projects/old-name' } }),
    JSON.stringify({ type: 'turn_context', payload: { cwd: '/projects/old-name', note: '/projects/utaru' } }),
    JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'Please check /projects/utaru' } }),
  ].join('\n') + '\n')
  const emptyRollout = join(codexDir, 'sessions', '2026', '12', '09', `rollout-2026-12-09T11-05-00-${emptyId}.jsonl`)
  writeFileSync(emptyRollout, [
    JSON.stringify({ type: 'session_meta', timestamp: '2026-12-09T11:05:00Z', payload: { id: emptyId, cwd: '/core' } }),
    JSON.stringify({ type: 'turn_context', payload: { cwd: '/core' } }),
  ].join('\n') + '\n')
  const codexDb = new DatabaseSync(join(codexDir, 'state_5.sqlite'))
  codexDb.exec('CREATE TABLE threads(id TEXT PRIMARY KEY, cwd TEXT, title TEXT, archived INTEGER)')
  codexDb.prepare('INSERT INTO threads VALUES (?, ?, ?, ?)').run(neighbor, '/projects/old-name', 'Lost Codex Chat', 0)
  codexDb.close()

  const codexIssues = history('codex', 'diagnose', { projects: ['utaru'] }, codexHome)
  assert.equal(codexIssues.length, 1)
  assert.equal(codexIssues[0].id, neighbor)
  assert.equal(codexIssues[0].reason, 'missing-project')
  assert.equal(codexIssues[0].previousProject, 'old-name')
  assert.equal(codexIssues[0].suggestedProject, 'utaru')

  history('codex', 'recover', { kind: 'chat', id: neighbor, project: 'utaru' }, codexHome)
  assert.deepEqual(history('codex', 'diagnose', { projects: ['utaru'] }, codexHome), [])
  const listedCodex = history('codex', 'list', {}, codexHome)
  assert.equal(listedCodex.length, 1)
  assert.equal(listedCodex[0].id, neighbor)
  assert.equal(listedCodex[0].project, 'utaru')
})

test('recover-delete removes orphaned Antigravity and Codex chats and State.scanRecovery includes project owners', async t => {
  const orphanAgy = '33333333-3333-4333-8333-333333333333'
  const orphanCodex = '44444444-4444-4444-8444-444444444444'
  const root = tempHome(t)
  const agyHome = join(root, 'agy-home')
  const codexHome = join(root, 'codex-home')

  // Prepare orphaned Antigravity chat with summary, annotation, and archived entry.
  const agyDir = join(agyHome, '.gemini', 'antigravity-cli')
  mkdirSync(join(agyDir, 'conversations'), { recursive: true })
  mkdirSync(join(agyDir, 'annotations'), { recursive: true })
  writeFileSync(join(agyDir, 'terminal-ui.json'), JSON.stringify({ archivedChats: [orphanAgy] }))
  writeFileSync(join(agyDir, 'annotations', `${orphanAgy}.pbtxt`), 'title: "Delete Me Agy"\n')
  const agyConv = new DatabaseSync(join(agyDir, 'conversations', `${orphanAgy}.db`))
  agyConv.exec('CREATE TABLE steps(idx INTEGER PRIMARY KEY, metadata BLOB, step_payload BLOB)')
  agyConv.prepare('INSERT INTO steps VALUES (?, ?, ?)').run(0, Buffer.from(''), Buffer.from('hello'))
  agyConv.close()

  // Prepare orphaned Codex chat with rollout, index, and threads row.
  const codexDir = join(codexHome, '.codex')
  mkdirSync(join(codexDir, 'sessions', '2026', '12', '09'), { recursive: true })
  const rollout = join(codexDir, 'sessions', '2026', '12', '09', `rollout-2026-12-09T12-00-00-${orphanCodex}.jsonl`)
  writeFileSync(rollout, [
    JSON.stringify({ type: 'session_meta', timestamp: '2026-12-09T12:00:00Z', payload: { id: orphanCodex, cwd: '/projects/gone' } }),
    JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'hello' } }),
  ].join('\n') + '\n')
  writeFileSync(join(codexDir, 'session_index.jsonl'), JSON.stringify({ id: orphanCodex, thread_name: 'Delete Me Codex' }) + '\n')
  const codexDb = new DatabaseSync(join(codexDir, 'state_5.sqlite'))
  codexDb.exec('CREATE TABLE threads(id TEXT PRIMARY KEY, cwd TEXT, title TEXT, archived INTEGER)')
  codexDb.prepare('INSERT INTO threads VALUES (?, ?, ?, ?)').run(orphanCodex, '/projects/gone', 'Delete Me Codex', 0)
  codexDb.close()

  const projectsRoot = join(root, 'projects')
  mkdirSync(projectsRoot, { recursive: true })
  const sandbox = {
    shared: { projects: projectsRoot },
    async metadata(profile, action, payload) {
      return history(profile.provider, action, payload, profile.provider === 'antigravity' ? agyHome : codexHome)
    },
  }
  const sessions = new Sessions(sandbox)
  const state = new State(root, projectsRoot, sandbox, sessions)
  t.after(() => {
    sessions.close()
    state.db.close()
  })
  const agyProfile = state.addProfile('antigravity', 'Agy Main')
  const codexProfile = state.addProfile('codex', 'Codex Main')
  state.create('alpha', agyProfile.id)
  state.create('beta', null)

  const scanned = await state.scanRecovery()
  assert.equal(scanned.issues.length, 2)
  assert.deepEqual(scanned.projectList, [
    { name: 'alpha', profile: agyProfile.id, profileLabel: 'Agy Main', provider: 'antigravity' },
    { name: 'beta', profile: null, profileLabel: null, provider: null },
  ])

  const afterAgyDelete = await state.deleteRecoveryChat({ profile: agyProfile.id, id: orphanAgy })
  assert.equal(afterAgyDelete.issues.length, 1)
  assert.equal(afterAgyDelete.issues[0].id, orphanCodex)

  const afterCodexDelete = await state.deleteRecoveryChat({ profile: codexProfile.id, id: orphanCodex })
  assert.deepEqual(afterCodexDelete.issues, [])
})

test('subagent retention skips parent, running, open and scheduled chats and supports indefinite storage', async t => {
  const home = tempHome(t)
  const dir = join(home, '.codex/sessions')
  mkdirSync(dir, { recursive: true })
  const file = id => join(dir, 'rollout-2026-01-02T03-04-05-' + id + '.jsonl')
  const db = new DatabaseSync(join(home, '.codex/state_5.sqlite'))
  db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY, cwd TEXT, source TEXT, updated_at INTEGER)')
  for (const id of [neighbor, target]) {
    const source = id === target ? { subagent: { thread_spawn: { parent_thread_id: neighbor } } } : 'cli'
    db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?)').run(id, '/projects/test', JSON.stringify(source), Math.floor(Date.now() / 1000))
    writeFileSync(file(id), JSON.stringify({ type: 'session_meta', payload: { id, cwd: '/projects/test', source } }) +
      '\n{"type":"event_msg","payload":{"type":"task_started"}}\n')
  }
  db.close()
  const active = []
  const sandbox = { shared: { projects: home }, async metadata(profile, action, payload) {
    return history(profile.provider, action, payload, home)
  } }
  const state = new State(home, home, sandbox, { list: () => active })
  t.after(() => state.db.close())
  const profile = state.addProfile('codex', 'Codex').id
  state.create('test', profile)
  const chats = (await state.list()).projects.find(p => p.name === 'test').chats
  assert.equal(chats.find(c => c.id === target).subagent, true)
  assert.equal(chats.find(c => c.id === target).parentChat, neighbor)
  assert.ok(!chats.find(c => c.id === neighbor).subagent)
  const later = Date.now() + 3 * 86400_000
  await state.pruneSubagents(later)
  assert.ok(existsSync(file(target)))
  for (const id of [target, neighbor]) writeFileSync(file(id), '{"type":"event_msg","payload":{"type":"task_complete"}}\n', { flag: 'a' })
  await state.pruneSubagents()
  assert.ok(existsSync(file(target)))
  state.savePreferences({ subagentDays: 0 })
  await state.pruneSubagents(later)
  assert.ok(existsSync(file(target)))
  state.savePreferences({ subagentDays: 2 })
  active.push({ chat: target, project: 'test', profile, status: 'idle' })
  await state.pruneSubagents(later)
  assert.ok(existsSync(file(target)))
  active.pop()
  const scheduled = state.addScheduled({ profile, chat: target, project: 'test', text: 'later', runAt: later })
  await state.pruneSubagents(later)
  assert.ok(existsSync(file(target)))
  state.deleteScheduled(scheduled.id)
  await state.pruneSubagents(later)
  assert.ok(!existsSync(file(target)))
  assert.ok(existsSync(file(neighbor)))
})

test('antigravity detects modern summary-column subagents, extracts role titles, and skips them in recovery', t => {
  const home = tempHome(t)
  const dir = join(home, '.gemini/antigravity-cli')
  mkdirSync(join(dir, 'conversations'), { recursive: true })
  const encodeField = (num, bytes) => {
    const tag = Buffer.from([(num << 3) | 2])
    const len = Buffer.from([bytes.length])
    return Buffer.concat([tag, len, bytes])
  }
  const spec = Buffer.concat([
    encodeField(1, Buffer.from('research')),
    encodeField(2, Buffer.from('Settings Parity Auditor')),
  ])
  const metaBlob = Buffer.concat([
    encodeField(5, Buffer.from(neighbor)),
    encodeField(8, spec),
  ])
  const rawSummary = Buffer.concat([
    Buffer.from([0x8a, 0x01, metaBlob.length]),
    metaBlob,
  ])

  const sumDb = new DatabaseSync(join(dir, 'conversation_summaries.db'))
  sumDb.exec(`CREATE TABLE conversation_summaries(
    conversation_id TEXT PRIMARY KEY,
    title TEXT,
    workspace_uris TEXT,
    last_modified_time TEXT,
    agent_name TEXT,
    parent_conversation_id TEXT,
    nesting_depth INTEGER,
    raw_summary BLOB
  )`)
  sumDb.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(neighbor, 'Main chat', '["file:///projects/demo"]', '2026-12-23T10:00:00Z', '', '', 0, null)
  sumDb.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(target, '', '["file:///projects/demo"]', '2026-12-23T10:05:00Z', 'research', neighbor, 1, rawSummary)
  sumDb.close()

  const listed = history('antigravity', 'list', {}, home)
  const mainChat = listed.find(c => c.id === neighbor)
  const subChat = listed.find(c => c.id === target)
  assert.ok(mainChat && !mainChat.subagent)
  assert.equal(mainChat.title, 'Main chat')
  assert.equal(subChat.subagent, true)
  assert.equal(subChat.parentChat, neighbor)
  assert.equal(subChat.title, 'Settings Parity Auditor')
  assert.equal(subChat.agentRole, 'Settings Parity Auditor')
  assert.equal(subChat.nickname, 'research')

  // Orphaned subagent DB with empty parent_references but trajectory_metadata_blob must be skipped by recovery
  const orphanSubId = '33333333-3333-4333-8333-333333333333'
  const convDb = new DatabaseSync(join(dir, 'conversations', `${orphanSubId}.db`))
  convDb.exec('CREATE TABLE parent_references(idx INTEGER PRIMARY KEY, data BLOB)')
  convDb.exec('CREATE TABLE steps(idx INTEGER PRIMARY KEY, metadata BLOB, step_payload BLOB)')
  convDb.exec('CREATE TABLE trajectory_metadata_blob(id TEXT PRIMARY KEY, data BLOB)')
  convDb.prepare('INSERT INTO steps VALUES (?, ?, ?)').run(0, Buffer.from(''), Buffer.from('subagent work'))
  convDb.prepare('INSERT INTO trajectory_metadata_blob VALUES (?, ?)').run('main', metaBlob)
  convDb.close()

  const issues = history('antigravity', 'diagnose', { projects: ['demo'] }, home)
  assert.equal(issues.some(item => item.id === orphanSubId), false)
})

test('antigravity rename and recover rewrite raw_summary, conversations_fts, and trajectory_metadata_blob protobufs', t => {
  const home = tempHome(t)
  const dir = join(home, '.gemini/antigravity-cli')
  mkdirSync(join(dir, 'conversations'), { recursive: true })

  const varint = n => {
    const out = []
    let v = n >>> 0
    while (v >= 0x80) { out.push((v & 0x7f) | 0x80); v >>>= 7 }
    out.push(v)
    return Buffer.from(out)
  }
  const pbBytes = (num, bytes) => Buffer.concat([varint((num << 3) | 2), varint(bytes.length), bytes])
  const pbStr = (num, str) => pbBytes(num, Buffer.from(str, 'utf8'))
  const pbVarintRaw = (num, rawBytes) => Buffer.concat([varint((num << 3) | 0), Buffer.from(rawBytes)])

  const makeMetaBlob = uri => Buffer.concat([
    pbBytes(1, pbStr(1, uri)),
    pbStr(7, uri),
    // Include a 10-byte 64-bit negative varint to ensure large varints are preserved verbatim.
    pbVarintRaw(12, [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01]),
  ])
  const makeRawSummary = uri => Buffer.concat([
    pbStr(1, 'Router setup'),
    pbBytes(9, pbStr(1, uri)),
    pbBytes(17, makeMetaBlob(uri)),
  ])

  const oldUri = 'file:///projects/keenetic'
  const renamedUri = 'file:///projects/router-long-project-name'
  const recoveredUri = 'file:///projects/rt'

  const sumDb = new DatabaseSync(join(dir, 'conversation_summaries.db'))
  sumDb.exec(`CREATE TABLE conversation_summaries(
    conversation_id TEXT PRIMARY KEY,
    title TEXT,
    workspace_uris TEXT,
    last_modified_time TEXT,
    raw_summary BLOB
  )`)
  sumDb.exec('CREATE TABLE conversations_fts(conversation_id TEXT, workspace TEXT)')
  sumDb.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?)')
    .run(target, 'Router setup', JSON.stringify([oldUri]), '2026-12-25T02:39:46Z', makeRawSummary(oldUri))
  sumDb.prepare('INSERT INTO conversations_fts VALUES (?, ?)').run(target, 'keenetic')
  sumDb.close()

  const convPath = join(dir, 'conversations', `${target}.db`)
  const convDb = new DatabaseSync(convPath)
  convDb.exec('CREATE TABLE steps(idx INTEGER PRIMARY KEY, metadata BLOB, step_payload BLOB)')
  convDb.exec('CREATE TABLE trajectory_metadata_blob(id TEXT PRIMARY KEY, data BLOB)')
  convDb.prepare('INSERT INTO steps VALUES (?, ?, ?)').run(0, Buffer.from(''), Buffer.from('hello'))
  convDb.prepare('INSERT INTO trajectory_metadata_blob VALUES (?, ?)').run('main', makeMetaBlob(oldUri))
  convDb.close()

  // 1. Project rename must update all 4 places even when new name has a very different byte length.
  assert.equal(history('antigravity', 'rename', { oldName: 'keenetic', newName: 'router-long-project-name' }, home), 1)
  {
    const sdb = new DatabaseSync(join(dir, 'conversation_summaries.db'), { readOnly: true })
    const row = sdb.prepare('SELECT workspace_uris, raw_summary FROM conversation_summaries WHERE conversation_id = ?').get(target)
    const fts = sdb.prepare('SELECT workspace FROM conversations_fts WHERE conversation_id = ?').get(target)
    sdb.close()
    assert.deepEqual(JSON.parse(row.workspace_uris), [renamedUri])
    assert.ok(Buffer.from(row.raw_summary).equals(makeRawSummary(renamedUri)))
    assert.equal(fts.workspace, 'router-long-project-name')

    const cdb = new DatabaseSync(convPath, { readOnly: true })
    const meta = cdb.prepare('SELECT data FROM trajectory_metadata_blob WHERE id = ?').get('main')
    cdb.close()
    assert.ok(Buffer.from(meta.data).equals(makeMetaBlob(renamedUri)))
  }

  // 2. Recovery of a chat pointing to a missing project must also rewrite all 4 places cleanly.
  const issues = history('antigravity', 'diagnose', { projects: ['rt', 'other'] }, home)
  assert.equal(issues.length, 1)
  assert.equal(issues[0].id, target)
  assert.equal(issues[0].reason, 'missing-project')
  assert.equal(issues[0].previousProject, 'router-long-project-name')

  history('antigravity', 'recover', { kind: 'chat', id: target, project: 'rt' }, home)
  assert.deepEqual(history('antigravity', 'diagnose', { projects: ['rt', 'other'] }, home), [])
  {
    const sdb = new DatabaseSync(join(dir, 'conversation_summaries.db'), { readOnly: true })
    const row = sdb.prepare('SELECT workspace_uris, raw_summary FROM conversation_summaries WHERE conversation_id = ?').get(target)
    const fts = sdb.prepare('SELECT workspace FROM conversations_fts WHERE conversation_id = ?').get(target)
    sdb.close()
    assert.deepEqual(JSON.parse(row.workspace_uris), [recoveredUri])
    assert.ok(Buffer.from(row.raw_summary).equals(makeRawSummary(recoveredUri)))
    assert.equal(fts.workspace, 'rt')

    const cdb = new DatabaseSync(convPath, { readOnly: true })
    const meta = cdb.prepare('SELECT data FROM trajectory_metadata_blob WHERE id = ?').get('main')
    cdb.close()
    assert.ok(Buffer.from(meta.data).equals(makeMetaBlob(recoveredUri)))
  }
})
