import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readProjectDiff, parseAgyConversations, readSwarmSnapshot } from '../scripts/project-diff.mjs'
import { commandFor } from '../scripts/headless.mjs'
import { promptInput } from '../scripts/web-chats.mjs'
import { MessageScheduler } from '../scripts/scheduler.mjs'
import { AccountAuth } from '../scripts/account-auth.mjs'
import { Usage } from '../scripts/usage.mjs'
import { AntigravityChat, CodexChat } from '../scripts/chat-providers.mjs'
import { State } from '../scripts/state.mjs'

test('readProjectDiff reports staged, unstaged, untracked files and non-git directories', async t => {
  const plain = mkdtempSync(join(tmpdir(), 'utaru-plain-'))
  t.after(() => rmSync(plain, { recursive: true, force: true }))
  assert.deepEqual(await readProjectDiff(plain), { isGit: false, branch: '', files: [] })

  const repo = mkdtempSync(join(tmpdir(), 'utaru-diff-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' })
  git('init', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.com')
  writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n')
  writeFileSync(join(repo, 'b.txt'), 'keep\n')
  git('add', '.')
  git('commit', '-m', 'init')

  writeFileSync(join(repo, 'a.txt'), 'one\nthree\n')
  writeFileSync(join(repo, 'b.txt'), 'staged\n')
  git('add', 'b.txt')
  writeFileSync(join(repo, 'new.txt'), 'hello\nworld\n')

  const result = await readProjectDiff(repo)
  assert.equal(result.isGit, true)
  assert.equal(result.branch, 'main')
  const byPath = new Map(result.files.map(f => [f.path, f]))
  assert.equal(byPath.get('a.txt')?.unstaged, true)
  assert.equal(byPath.get('a.txt')?.additions, 1)
  assert.equal(byPath.get('a.txt')?.deletions, 1)
  assert.equal(byPath.get('b.txt')?.staged, true)
  assert.match(byPath.get('b.txt')?.diff || '', /\+staged/)
  assert.equal(byPath.get('new.txt')?.untracked, true)
  assert.equal(byPath.get('new.txt')?.additions, 2)
})

test('parseAgyConversations extracts count, total size, backup size, and rows', () => {
  const sample = [
    'Saved conversations: 2 (total 91.7 MB)',
    'Pre-compact backups: 12.3 MB',
    '',
    'ID                                    SIZE     MODIFIED          STATUS  TITLE',
    '446edfcd-ae75-4170-bfc6-e75fdf3cdc61  50.4 MB  2026-12-10 20:59  idle    Alpha task',
    '6140000b-d597-45bd-b9b8-06efeb66cb5b  41.3 MB  2026-12-16 04:17  idle    Beta chat',
  ].join('\n')
  const parsed = parseAgyConversations(sample)
  assert.equal(parsed.count, 2)
  assert.equal(parsed.totalSize, '91.7 MB')
  assert.equal(parsed.backupSize, '12.3 MB')
  assert.equal(parsed.items.length, 2)
  assert.equal(parsed.items[0].title, 'Alpha task')
})

test('Codex headless command uses dedicated bypass flag instead of deprecated -c policy overrides', () => {
  const cmd = commandFor('codex', { message: 'hi', model: 'gpt-6.3-astra', effort: 'high' })
  assert.ok(cmd.args.includes('--dangerously-bypass-approvals-and-sandbox'))
  assert.ok(!cmd.args.some(arg => arg.includes('approval_policy=')))
  assert.ok(!cmd.args.some(arg => arg.includes('sandbox_mode=')))
})

test('promptInput supports audio, video, and PDF attachments when advertised', () => {
  const b64 = Buffer.from('sample-bytes').toString('base64')
  const attachments = { image: true, audio: true, video: true, pdf: true, text: true }
  const files = promptInput({
    text: 'analyze',
    files: [
      { name: 'clip.mp3', kind: 'audio', mime: 'audio/mpeg', data: b64 },
      { name: 'demo.mp4', kind: 'video', mime: 'video/mp4', data: b64 },
      { name: 'spec.pdf', kind: 'pdf', mime: 'application/pdf', data: b64 },
    ],
  }, attachments)
  assert.deepEqual(files.map(f => [f.kind, f.mime]), [
    ['audio', 'audio/mpeg'],
    ['video', 'video/mp4'],
    ['pdf', 'application/pdf'],
  ])
  assert.throws(() => promptInput({
    text: 'no audio',
    files: [{ name: 'clip.mp3', kind: 'audio', mime: 'audio/mpeg', data: b64 }],
  }, { image: true, text: true }), { code: 'UTR-245' })
})

test('AccountAuth falls back to native agy login --status when usage reports no-quota', async () => {
  const calls = []
  const sandbox = {
    binary: () => process.execPath,
    bus: async () => {},
    antigravityToken: () => null,
    hasAntigravityKeyring: async () => false,
    runCli: async (_profile, args) => {
      calls.push(args)
      if (args[0] === 'usage') return { stdout: JSON.stringify({ command: { data: {} } }) }
      if (args[0] === 'login' && args[1] === '--status') return { stdout: 'Signed in\n' }
      throw new Error('unexpected')
    },
  }
  const usage = new Usage(sandbox)
  const auth = new AccountAuth(sandbox, usage)
  const profile = { id: 'ws-1', provider: 'antigravity' }
  assert.equal(await auth.verify(profile), true)
  assert.ok(calls.some(args => args[0] === 'login' && args[1] === '--status'))
})

test('State persists Codex reasoning summary per chat and omits summary when unset', t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-summary-'))
  const state = new State(root, root, {}, {})
  t.after(() => {
    state.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const acc = state.addProfile('codex', 'Codex').id
  const chat = { profile: acc, project: 'demo', chat: 'c1' }
  state.saveChatSettings(chat, { mode: 'ask', summary: 'detailed' })
  assert.deepEqual(state.chatSettings(chat), { mode: 'ask', model: null, effort: null, summary: 'detailed' })
  state.saveChatSettings(chat, { summary: null })
  assert.deepEqual(state.chatSettings(chat), { mode: 'ask', model: null, effort: null })
})

test('CodexChat handles reasoning summary, tokenUsage context meter, /goal, /persistent and thread/fork', async () => {
  const sent = []
  const updates = []
  const items = []
  const fakeContext = {
    info: { project: 'p', writable: true, status: 'idle' },
    cwd: '/projects/p',
    identify: () => {},
    options: opts => updates.push(opts),
    item: (id, data) => items.push([id, data]),
    id: () => 'id-' + items.length,
    finish: () => {},
    working: () => {},
    touch: () => {},
    saveSettings: () => {},
  }
  const { PassThrough } = await import('node:stream')
  const { EventEmitter } = await import('node:events')
  const proc = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => {},
  })
  const chat = new CodexChat({ spawnCli: () => proc }, { id: 'p1', provider: 'codex' }, fakeContext)
  chat.rpc.ready?.catch(() => {})
  void chat.rpc.close?.().catch(() => {})
  chat.thread = 't-1'
  chat.model = 'gpt-6.3-astra'
  chat.modelsById = new Map([['gpt-6.3-astra', { model: 'gpt-6.3-astra', displayName: 'GPT-6.3', defaultReasoningEffort: 'high', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }]])
  chat.rpc = {
    request: async (method, params) => {
      sent.push([method, params])
      if (method === 'thread/fork') return { thread: { id: 't-forked' } }
      if (method === 'thread/goal/get') return { goal: { objective: 'ship', status: 'active' } }
      if (method === 'turn/start') return { turn: { id: 'turn-1', status: 'inProgress' } }
      return {}
    },
    close: async () => {},
  }

  await chat.setting('summary', 'detailed')
  assert.equal(chat.summary, 'detailed')
  await chat.prompt('hello', [])
  assert.equal(sent.find(([m]) => m === 'turn/start')[1].summary, 'detailed')

  chat.event('thread/tokenUsage/updated', {
    threadId: 't-1',
    tokenUsage: { last: { totalTokens: 60_000 }, modelContextWindow: 200_000 },
  })
  assert.deepEqual(updates.at(-1).contextUsage, { used: 60_000, limit: 200_000, percent: 30 })

  await chat.command('goal', 'finish tests')
  assert.deepEqual(sent.find(([m]) => m === 'thread/goal/set')[1], {
    threadId: 't-1', objective: 'finish tests', status: 'active', origin: 'user',
  })
  await chat.command('persistent', '')
  assert.equal(sent.filter(([m]) => m === 'thread/goal/set').at(-1)[1].status, 'paused')

  const forked = await chat.fork('turn-1')
  assert.equal(forked, 't-forked')
  assert.equal(sent.find(([m]) => m === 'thread/fork')[1].lastTurnId, 'turn-1')
})

test('AntigravityChat supports session/fork with messageId, media attachments, usage_update, and server default variant', async () => {
  const sent = []
  const updates = []
  const chat = Object.create(AntigravityChat.prototype)
  chat.session = 's-1'
  chat.canAudio = true
  chat.embedded = true
  chat.canFork = true
  chat.promptSeq = 0
  chat.replayMessages = new Map()
  chat.variants = new Map([['neon', [
    { id: 'neon-high', variant: 'high', label: 'Neon (High)' },
    { id: 'neon-medium', variant: 'medium', label: 'Neon (Medium)' },
  ]]])
  chat.context = {
    info: { project: 'p' },
    cwd: '/projects/p',
    id: () => 'm-1',
    item: () => {},
    options: opts => updates.push(opts),
    finish: () => {},
    touch: () => {},
  }
  chat.rpc = {
    request: async (method, params) => {
      sent.push([method, params])
      if (method === 'session/fork') return { sessionId: 's-forked' }
      if (method === 'session/prompt') return { stopReason: 'end_turn', usage: { inputTokens: 80_000, contextWindow: 1_000_000 } }
      return {}
    },
  }

  // No hardcoded medium fallback when effort is omitted — picks server's first advertised default.
  assert.equal(chat.variant('neon', undefined).id, 'neon-high')
  assert.equal(chat.variant('neon', 'medium').id, 'neon-medium')

  const forkedId = await chat.fork('msg-42')
  assert.equal(forkedId, 's-forked')
  assert.deepEqual(sent[0][1]._meta, { jetbrains: { air: { fork: { messageId: 'msg-42' } } } })

  const b64 = Buffer.from('abc').toString('base64')
  await chat.prompt('check media', [
    { name: 'a.mp3', kind: 'audio', mime: 'audio/mpeg', data: b64 },
    { name: 'v.mp4', kind: 'video', mime: 'video/mp4', data: b64 },
    { name: 'd.pdf', kind: 'pdf', mime: 'application/pdf', data: b64 },
  ])
  const promptBlocks = sent[1][1].prompt
  assert.ok(promptBlocks.some(b => b.type === 'audio' && b.mimeType === 'audio/mpeg'))
  assert.ok(promptBlocks.some(b => b.type === 'resource' && b.resource?.mimeType === 'video/mp4'))
  assert.ok(promptBlocks.some(b => b.type === 'resource' && b.resource?.mimeType === 'application/pdf'))
  assert.deepEqual(updates.at(-1).contextUsage, { used: 80_000, limit: 1_000_000, percent: 8 })
})

test('State stores scheduled model & effort, voice config (masking apiKey), and project permissions', t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-batch2-'))
  const projects = join(root, 'projects')
  mkdirSync(projects, { recursive: true })
  const state = new State(root, projects, {}, {})
  t.after(() => {
    state.db.close()
    rmSync(root, { recursive: true, force: true })
  })

  const acc = state.addProfile('codex', 'Codex').id
  state.create('demo', acc)
  const chatId = '11111111-1111-4111-8111-111111111111'

  const created = state.addScheduled({
    profile: acc,
    project: 'demo',
    chat: chatId,
    text: 'Run nightly check',
    mode: 'auto',
    model: 'gpt-6.3-astra',
    effort: 'high',
    runAt: Date.now() + 60_000,
  })
  assert.equal(created.model, 'gpt-6.3-astra')
  assert.equal(created.effort, 'high')

  const updated = state.updateScheduled({
    id: created.id,
    text: 'Run updated check',
    mode: 'ask',
    model: 'gpt-6.2',
    effort: 'medium',
    runAt: Date.now() + 120_000,
  })
  assert.equal(updated.model, 'gpt-6.2')
  assert.equal(updated.effort, 'medium')

  const listed = state.listScheduled({ profile: acc, project: 'demo', chat: chatId })
  assert.equal(listed.length, 1)
  assert.equal(listed[0].model, 'gpt-6.2')
  assert.equal(listed[0].effort, 'medium')

  // Voice config defaults, validation, and secret masking.
  assert.equal(state.voiceConfig().engine, 'browser')
  assert.equal(state.voiceConfig().hasApiKey, false)
  assert.throws(() => state.saveVoiceConfig({ engine: 'custom', url: 'ftp://bad.example' }), { code: 'UTR-652' })
  const savedVoice = state.saveVoiceConfig({
    engine: 'custom',
    url: 'https://whisper.local/v1/audio/transcriptions',
    model: 'whisper-large-v3',
    language: 'ru',
    apiKey: 'secret-token-123',
  })
  assert.equal(savedVoice.engine, 'custom')
  assert.equal(savedVoice.hasApiKey, true)
  assert.equal(savedVoice.apiKey, undefined)
  assert.equal(state.voiceConfig({ includeSecret: true }).apiKey, 'secret-token-123')

  // Project permissions listing & reset.
  state.addProjectPermission('demo', 'tool', 'run:npm test', 'Allow npm test')
  const perms = state.listProjectPermissions('demo')
  assert.equal(perms.length, 1)
  assert.equal(perms[0].signature, 'run:npm test')
  state.resetProjectPermissions('demo')
  assert.equal(state.listProjectPermissions('demo').length, 0)
})

test('MessageScheduler forwards scheduled model and effort to WebChat.enqueueScheduled', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-sched-'))
  const projects = join(root, 'projects')
  mkdirSync(projects, { recursive: true })
  const state = new State(root, projects, {}, {})
  t.after(() => {
    state.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const acc = state.addProfile('codex', 'Codex').id
  state.create('demo', acc)
  const chatId = '22222222-2222-4222-8222-222222222222'
  const created = state.addScheduled({
    profile: acc,
    project: 'demo',
    chat: chatId,
    text: 'Check status',
    mode: 'auto',
    model: 'gpt-6.3-astra',
    effort: 'xhigh',
    runAt: Date.now() + 60_000,
  })
  state.db.prepare('UPDATE scheduled_messages SET run_at = ? WHERE id = ?').run(Date.now() - 1000, created.id)
  const enqueued = []
  const fakeChat = {
    info: { profile: acc, project: 'demo', chat: chatId },
    enqueueScheduled: payload => enqueued.push(payload),
    notifyScheduledChanged: () => {},
  }
  const scheduler = new MessageScheduler({
    state,
    webChats: { get: () => fakeChat, findByChat: () => fakeChat },
    openChat: async () => fakeChat,
  })
  await scheduler.tick()
  assert.equal(enqueued.length, 1)
  assert.equal(enqueued[0].model, 'gpt-6.3-astra')
  assert.equal(enqueued[0].effort, 'xhigh')
  assert.equal(enqueued[0].mode, 'auto')
})

test('readSwarmSnapshot reads Antigravity swarm overview.json when present', t => {
  const dir = mkdtempSync(join(tmpdir(), 'utaru-swarm-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const chatId = '33333333-3333-4333-8333-333333333333'
  const brainDir = join(dir, 'agy-1', '.gemini', 'antigravity-cli', 'brain', chatId, 'swarm')
  mkdirSync(brainDir, { recursive: true })
  writeFileSync(join(brainDir, 'overview.json'), JSON.stringify({
    goal: 'Refactor test suite',
    groups: [{ title: 'Backend', status: 'in_progress' }],
  }))
  const snap = readSwarmSnapshot(dir, 'agy-1', chatId)
  assert.equal(snap?.goal, 'Refactor test suite')
  assert.equal(snap?.groups?.length, 1)
  assert.equal(readSwarmSnapshot(dir, 'agy-1', '44444444-4444-4444-8444-444444444444'), null)
})
