import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { history } from '../scripts/history.mjs'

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
  const agyChats = history('antigravity', 'list', {}, agyHome)
  assert.deepEqual(new Set(agyChats.map(item => item.id)), new Set([target, neighbor]))
  assert.ok(agyChats.every(item => item.project === 'demo'))
})
