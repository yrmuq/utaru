import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readProjectDiff, parseAgyConversations, readSwarmSnapshot } from '../scripts/project-diff.mjs'
import { codexConversations } from '../scripts/history.mjs'
import { commandFor, parseCodexExecEvent } from '../scripts/headless.mjs'
import { promptInput } from '../scripts/web-chats.mjs'
import { MessageScheduler } from '../scripts/scheduler.mjs'
import { AccountAuth } from '../scripts/account-auth.mjs'
import { Usage, extractCodexSpend } from '../scripts/usage.mjs'
import { AntigravityChat, CodexChat } from '../scripts/chat-providers.mjs'
import { Plugins } from '../scripts/plugins.mjs'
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
  assert.ok(parsed.totalBytes > 90 * 1024 * 1024)
  assert.equal(parsed.backupSize, '12.3 MB')
  assert.equal(parsed.items.length, 2)
  assert.equal(parsed.items[0].title, 'Alpha task')
  assert.ok(parsed.items[0].sizeBytes > 50 * 1024 * 1024)
})

test('codexConversations measures rollout JSONL sizes across active and archived sessions', t => {
  const home = mkdtempSync(join(tmpdir(), 'utaru-codex-sizes-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const activeDir = join(home, '.codex', 'sessions', '2026', '12', '23')
  const archivedDir = join(home, '.codex', 'archived_sessions')
  mkdirSync(activeDir, { recursive: true })
  mkdirSync(archivedDir, { recursive: true })
  const id1 = '019a0000-0000-7000-8000-000000000001'
  const id2 = '019a0000-0000-7000-8000-000000000002'
  writeFileSync(
    join(activeDir, `rollout-2026-12-23T01-00-00-${id1}.jsonl`),
    `${JSON.stringify({ type: 'session_meta', payload: { id: id1, cwd: '/projects/utaru' } })}\n${'x'.repeat(2048)}\n`,
  )
  writeFileSync(
    join(archivedDir, `rollout-2026-12-22T01-00-00-${id2}.jsonl`),
    `${JSON.stringify({ type: 'session_meta', payload: { id: id2, cwd: '/projects/seika' } })}\n${'y'.repeat(1024)}\n`,
  )
  writeFileSync(
    join(home, '.codex', 'session_index.jsonl'),
    `${JSON.stringify({ id: id1, thread_name: 'Utaru active chat' })}\n`,
  )
  const result = codexConversations(home)
  assert.equal(result.count, 2)
  assert.ok(result.totalBytes > 3000)
  const byId = new Map(result.items.map(item => [item.id, item]))
  assert.equal(byId.get(id1)?.project, 'utaru')
  assert.equal(byId.get(id1)?.title, 'Utaru active chat')
  assert.equal(byId.get(id1)?.status, 'active')
  assert.equal(byId.get(id2)?.project, 'seika')
  assert.equal(byId.get(id2)?.status, 'archived')
})

test('State.reorderProjectList updates persisted custom project list ordering', t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-lists-order-'))
  const state = new State(root, root, {}, {})
  t.after(() => { state.db.close(); rmSync(root, { recursive: true, force: true }) })
  const a = state.addProjectList('Alpha', '🔥')
  const b = state.addProjectList('Beta', '🚀')
  const c = state.addProjectList('Gamma', '🌿')
  assert.deepEqual(state.projectLists().map(item => item.name), ['Alpha', 'Beta', 'Gamma'])
  state.reorderProjectList(c.id, a.id)
  assert.deepEqual(state.projectLists().map(item => item.name), ['Gamma', 'Alpha', 'Beta'])
  state.reorderProjectList(a.id, null)
  assert.deepEqual(state.projectLists().map(item => item.name), ['Gamma', 'Beta', 'Alpha'])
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

test('old summary preferences do not change the restored model, mode or effort', t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-summary-'))
  const state = new State(root, root, {}, {})
  t.after(() => {
    state.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const acc = state.addProfile('codex', 'Codex').id
  const chat = { profile: acc, project: 'demo', chat: 'c1' }
  const settings = { mode: 'ask', model: 'gpt-test', effort: 'high' }
  state.db.exec('ALTER TABLE web_chat_modes ADD COLUMN summary TEXT')
  state.saveChatSettings(chat, settings)
  state.db.prepare('UPDATE web_chat_modes SET summary = ?').run('detailed')
  assert.deepEqual(state.chatSettings(chat), settings)
  state.saveChatSettings(chat, { summary: 'none', effort: 'low' })
  assert.deepEqual(state.chatSettings(chat), { ...settings, effort: 'low' })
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
      if (method === 'thread/goal/get') return { goal: { objective: 'ship', status: 'active' } }
      if (method === 'turn/start') return { turn: { id: 'turn-1', status: 'inProgress' } }
      return {}
    },
    close: async () => {},
  }

  assert.equal(chat.nextOptions({ summary: 'detailed' }).summary, undefined)
  await assert.rejects(chat.setting('summary', 'detailed'), { code: 'UTR-241' })
  await chat.prompt('hello', [])
  assert.equal(sent.find(([m]) => m === 'turn/start')[1].summary, 'auto')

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

  let released = false
  chat.createRpc = () => ({
    ready: Promise.resolve(),
    async request(method, params) {
      sent.push([method, params])
      return { thread: { id: 't-forked' } }
    },
    async close() { released = true },
  })
  const forked = await chat.fork('turn-1')
  assert.equal(released, true)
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

test('extractCodexSpend normalizes monthly spend thresholds (70% warn, 85% danger) and credits', () => {
  assert.equal(extractCodexSpend({ rateLimits: {} }), null)
  const warn = extractCodexSpend({ monthlySpend: { usedCents: 1440, limitCents: 2000, currency: 'usd' } })
  assert.equal(warn.used, 14.4)
  assert.equal(warn.limit, 20)
  assert.equal(warn.percent, 72)
  assert.equal(warn.level, 'warn')
  const danger = extractCodexSpend({ spend: { used: 88, limit: 100 } })
  assert.equal(danger.percent, 88)
  assert.equal(danger.level, 'danger')
  const credits = extractCodexSpend({ credits: { hasCredits: true, balance: '$12.50' } })
  assert.equal(credits.balance, '$12.50')
})

test('parseCodexExecEvent parses message_phase, warnings, tool calls, hooks, and subagents', () => {
  assert.deepEqual(parseCodexExecEvent({ type: 'message_phase', phase: 'final_answer' }), { kind: 'phase', phase: 'final_answer' })
  assert.deepEqual(parseCodexExecEvent({ type: 'warning', message: 'Quota at 70%' }), { kind: 'warning', message: 'Quota at 70%' })
  assert.deepEqual(parseCodexExecEvent({
    type: 'item.completed',
    item: { type: 'collab_agent_tool_call', tool: 'spawn', status: 'completed' },
  }), { kind: 'subagent', completed: true, title: 'spawn', status: 'completed' })
  assert.deepEqual(parseCodexExecEvent({
    type: 'item.completed',
    item: { type: 'hook', name: 'PreToolUse', status: 'ok' },
  }), { kind: 'hook', completed: true, name: 'PreToolUse', status: 'ok' })
})

test('Plugins scan hooks.json & mcp.json, expose warning flags, and bundle extensions', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-pext-'))
  const pluginsDir = join(root, 'plugins')
  const projectsDir = join(root, 'projects')
  mkdirSync(join(pluginsDir, 'ext-pack', 'rules'), { recursive: true })
  mkdirSync(projectsDir, { recursive: true })
  writeFileSync(join(pluginsDir, 'ext-pack', 'plugin.json'), JSON.stringify({ name: 'Ext Pack', version: '1.1.0' }))
  writeFileSync(join(pluginsDir, 'ext-pack', 'rules', 'guide.md'), 'Always verify.')
  writeFileSync(join(pluginsDir, 'ext-pack', 'hooks.json'), JSON.stringify({
    PreToolUse: [{ command: 'echo check', timeout: 5 }],
  }))
  writeFileSync(join(pluginsDir, 'ext-pack', 'mcp.json'), JSON.stringify({
    mcpServers: { docs: { url: 'https://mcp.example.com/sse', eager: true } },
  }))
  const state = new State(root, projectsDir, { metadata: async () => [] }, { list: () => [], forProject: () => false })
  state.create('demo', null)
  const index = new Plugins(state, pluginsDir, root)
  t.after(() => {
    state.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const list = await index.api({ action: 'list' })
  assert.equal(list.length, 1)
  assert.equal(list[0].hasHooks, true)
  assert.equal(list[0].hasMcp, true)
  assert.deepEqual(list[0].mcpNames, ['docs'])
  const preview = await index.api({ action: 'preview', id: 'ext-pack' })
  assert.equal(preview.hasHooks, true)
  assert.equal(preview.hasMcp, true)
  assert.ok(preview.files.some(f => f.path === 'hooks.json'))
  assert.ok(preview.files.some(f => f.path === 'mcp.json'))
  const bundle = index.snapshotBundle('demo')
  assert.ok(bundle?.rulesPath)
  assert.ok(bundle?.extPath)
})

test('CodexChat supports audio inputs, animated GIF generation items, and buffered lazy history', async () => {
  const sent = []
  const prepended = []
  const optsHistory = []
  const fakeContext = {
    info: { project: 'p', writable: true, status: 'idle' },
    cwd: '/projects/p',
    identify: () => {},
    options: o => optsHistory.push(o),
    prepend: items => prepended.push(items),
    item: () => {},
    id: () => 'x',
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
  chat.rpc = {
    request: async (method, params) => {
      sent.push([method, params])
      if (method === 'turn/start') return { turn: { id: 'turn-1', status: 'inProgress' } }
      return {}
    },
    close: async () => {},
  }

  const gifItem = chat.item({ id: 'g1', type: 'imageGenerationAnimation', result: 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' })
  assert.match(gifItem.files[0].url, /^data:image\/gif;base64,/)

  await chat.prompt('listen', [{ name: 'clip.mp3', kind: 'audio', mime: 'audio/mpeg', data: Buffer.from('abc').toString('base64') }])
  const startInput = sent.find(([m]) => m === 'turn/start')[1].input
  assert.ok(startInput.some(b => b.type === 'audio' && b.mimeType === 'audio/mpeg'))

  chat.bufferedTurns = Array.from({ length: 30 }, (_, i) => ({
    id: `turn-${i}`,
    status: 'completed',
    items: [{ id: `u-${i}`, type: 'userMessage', content: [{ type: 'text', text: `msg ${i}` }] }],
  }))
  await chat.history('buffered')
  assert.equal(prepended[0].length, 25)
  assert.equal(optsHistory.at(-1).history, 'buffered')
  await chat.history('buffered')
  assert.equal(prepended[1].length, 5)
  assert.equal(optsHistory.at(-1).history, null)
})

test('AntigravityChat passes HTTP MCP servers and eagerMcpServers when advertised by ACP', async () => {
  const sent = []
  const { PassThrough } = await import('node:stream')
  const { EventEmitter } = await import('node:events')
  const proc = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => {},
  })
  const sandbox = {
    spawnCli: () => proc,
    shared: {
      pluginIndex: {
        activePlugins: () => [{
          id: 'p1',
          mcp: { docs: { url: 'https://mcp.example.com/http', eager: true, headers: { 'X-Test': '1' } } },
        }],
      },
    },
  }
  const chat = new AntigravityChat(sandbox, { id: 'a1', provider: 'antigravity' }, {
    info: { project: 'demo' },
    cwd: '/projects/demo',
    options: () => {},
    identify: () => {},
    saveSettings: () => {},
  })
  void chat.rpc.close?.().catch(() => {})
  chat.rpc = {
    request: async (method, params) => {
      sent.push([method, params])
      if (method === 'initialize') {
        return {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true, mcpCapabilities: { http: true }, sessionCapabilities: { fork: true } },
        }
      }
      if (method === 'session/new') return { sessionId: 's-new' }
      return {}
    },
    close: async () => {},
  }
  await chat.open(null, {})
  const initCall = sent.find(([m]) => m === 'initialize')[1]
  assert.equal(initCall.clientCapabilities?.mcpCapabilities?.http, true)
  const newCall = sent.find(([m]) => m === 'session/new')[1]
  assert.equal(newCall.mcpServers.length, 1)
  assert.equal(newCall.mcpServers[0].type, 'http')
  assert.equal(newCall.mcpServers[0].url, 'https://mcp.example.com/http')
  assert.deepEqual(newCall._meta, { antigravity: { eagerMcpServers: ['utaru-plugin-p1-docs'] } })
})

test('AntigravityChat modern configOptions keeps per-model efforts synced across switches, schedules, and forks', async () => {
  const { PassThrough } = await import('node:stream')
  const { EventEmitter } = await import('node:events')
  const { WebChats } = await import('../scripts/web-chats.mjs')
  const { resolveWebhookModel } = await import('../scripts/webhook-models.mjs')

  const calls = []
  let activeModel = 'gemini-4-neon'
  let activeEffort = 'xhigh'
  const availableModels = [
    { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
    { modelId: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
    { modelId: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
    { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
    { modelId: 'claude-opus-5-5-low', name: 'Claude Opus 5.5 (Low)' },
    { modelId: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
    { modelId: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
    { modelId: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
  ]
  const effortsFor = model => model === 'gemini-4-neon'
    ? ['low', 'medium', 'high', 'xhigh']
    : model === 'claude-opus-5-5'
      ? ['low', 'medium', 'high']
      : []
  const configOptionsFor = () => {
    const levels = effortsFor(activeModel)
    return [
      {
        id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: activeModel,
        options: [
          { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
          { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
        ],
      },
      ...(levels.length ? [{
        id: 'thought_level', name: 'Thinking Level', category: 'thought_level', type: 'select',
        currentValue: activeEffort,
        options: levels.map(v => ({ value: v, name: v })),
      }] : []),
      {
        id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default',
        options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan' }],
      },
    ]
  }

  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => {},
  })
  let buf = ''
  child.stdin.on('data', chunk => {
    buf += chunk.toString('utf8')
    const lines = buf.split('\n')
    buf = lines.pop()
    for (const line of lines) {
      if (!line.trim()) continue
      const msg = JSON.parse(line)
      calls.push(msg)
      if (msg.method === 'initialize') {
        child.stdout.write(JSON.stringify({
          jsonrpc: '2.0', id: msg.id,
          result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { fork: true } } },
        }) + '\n')
      } else if (msg.method === 'session/new') {
        child.stdout.write(JSON.stringify({
          jsonrpc: '2.0', id: msg.id,
          result: {
            sessionId: '11111111-1111-4111-8111-111111111111',
            configOptions: configOptionsFor(),
            models: { availableModels, currentModelId: 'gemini-4-neon-xhigh' },
          },
        }) + '\n')
      } else if (msg.method === 'session/set_config_option') {
        if (msg.params.configId === 'model') {
          activeModel = msg.params.value
          const levels = effortsFor(activeModel)
          // Simulate agy acp remembering 'medium' after switching back from orchestrator
          if (!levels.length) activeEffort = ''
          else if (!levels.includes(activeEffort)) activeEffort = levels.includes('medium') ? 'medium' : levels[0]
        } else if (msg.params.configId === 'thought_level') {
          activeEffort = msg.params.value
        }
        child.stdout.write(JSON.stringify({
          jsonrpc: '2.0', id: msg.id,
          result: { configOptions: configOptionsFor() },
        }) + '\n')
      } else if (msg.method === 'session/prompt') {
        child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n')
      } else if (msg.method === 'session/fork') {
        child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: '22222222-2222-4222-8222-222222222222' } }) + '\n')
      }
    }
  })

  const sandbox = { shared: { projects: '/tmp', uploads: null, skillIndex: null }, spawnCli: () => child }
  const state = {
    saveChatSettings: () => {},
    chatSettings: () => null,
    scheduledSummary: () => ({ pending: 0, missed: 0 }),
    onStatusChanged: () => {},
    completeChat: () => {},
    onChatNotification: () => {},
  }
  const chats = new WebChats(sandbox, state)
  const info = await chats.start({ id: 'p1', provider: 'antigravity' }, { project: 'demo', writable: true, mode: 'new' })
  const session = chats.get(info.id)

  // Initial state: per-model efforts are attached to every model option
  const initSummary = session.statusSummary()
  assert.deepEqual(initSummary.settings.model.values.find(m => m.id === 'claude-opus-5-5').efforts, ['low', 'medium', 'high'])
  assert.deepEqual(initSummary.settings.model.values.find(m => m.id === 'gemini-pro-orchestrator-neon').efforts, [])

  // 1. Switch from neon (xhigh) -> opus (no xhigh): effort clamps to high and xhigh is rejected
  await session.act('settings', { kind: 'model', value: 'claude-opus-5-5' })
  const afterOpus = session.statusSummary()
  assert.equal(afterOpus.settings.model.current, 'claude-opus-5-5')
  assert.equal(afterOpus.settings.effort.current, 'high')
  assert.deepEqual(afterOpus.settings.effort.values.map(v => v.id), ['low', 'medium', 'high'])
  await assert.rejects(session.act('settings', { kind: 'effort', value: 'xhigh' }), { code: 'UTR-241' })

  // 2. Switch to orchestrator: effort list becomes empty, current effort cleared
  await session.act('settings', { kind: 'model', value: 'gemini-pro-orchestrator-neon' })
  const afterOrch = session.statusSummary()
  assert.equal(afterOrch.settings.effort.current, '')
  assert.deepEqual(afterOrch.settings.effort.values, [])

  // Send prompt on orchestrator so ACP is now on orchestrator (activeEffort = '')
  await session.act('prompt', { text: 'run orchestrator' })
  await new Promise(r => setTimeout(r, 30))
  assert.equal(activeModel, 'gemini-pro-orchestrator-neon')

  // 3. Switch from orchestrator -> gemini-4-neon: efforts immediately reappear with 'high'
  await session.act('settings', { kind: 'model', value: 'gemini-4-neon' })
  const backNeon = session.statusSummary()
  assert.equal(backNeon.settings.effort.current, 'high')
  assert.deepEqual(backNeon.settings.effort.values.map(v => v.id), ['high', 'xhigh', 'medium', 'low'])

  // Send prompt -> ACP returned 'medium' on switch, so WebChat must sync thought_level to 'high' (what UI showed!)
  await session.act('prompt', { text: 'back to neon' })
  await new Promise(r => setTimeout(r, 30))
  assert.equal(activeModel, 'gemini-4-neon')
  assert.equal(activeEffort, 'high')

  // 4. Scheduled prompt with invalid effort for target model drops invalid effort instead of failing UTR-241
  await session.enqueueScheduled({ text: 'scheduled opus', model: 'claude-opus-5-5', effort: 'xhigh' })
  await new Promise(r => setTimeout(r, 30))
  assert.equal(activeModel, 'claude-opus-5-5')
  assert.equal(activeEffort, 'high')

  // 5. Fork flushes pending model selection before calling session/fork
  await session.act('settings', { kind: 'model', value: 'gemini-4-neon' })
  const forked = await session.act('fork', {})
  assert.equal(forked.chat, '22222222-2222-4222-8222-222222222222')
  assert.equal(activeModel, 'gemini-4-neon')

  // 6. resolveWebhookModel prefers 'high' over 'medium' when effort is null (default)
  const resolved = await resolveWebhookModel({
    runCli: async () => ({
      stdout: [
        'gemini-4-neon-medium   Gemini 4 Neon (Medium)',
        'gemini-4-neon-high     Gemini 4 Neon (High)',
        'gemini-4-neon-low      Gemini 4 Neon (Low)',
      ].join('\n'),
    }),
  }, { provider: 'antigravity', label: 'Agy' }, { project: 'demo', model: 'gemini-4-neon', effort: null })
  assert.equal(resolved.model, 'gemini-4-neon-high')

  chats.close()
})

test('CLI 0.180/1.6.3 upgrades: MCP live progress, per-project PublicFiles image saving, plugin commands summary, and headless --effort/--web-search', async t => {
  const { PublicFiles } = await import('../scripts/exchange.mjs')
  const { summarizePluginExtensions } = await import('../scripts/plugins.mjs')
  const { commandFor, parseCodexExecEvent } = await import('../scripts/headless.mjs')

  // 1. CodexChat routes item/mcpToolCall/progress to chat phase strip
  const phases = []
  const fakeChat = Object.create(CodexChat.prototype)
  fakeChat.thread = 't-mcp'
  fakeChat.context = {
    info: { project: 'demo', status: 'working' },
    touch: () => {},
    setPhase: (kind, title) => phases.push([kind, title]),
  }
  fakeChat.event('item/mcpToolCall/progress', { threadId: 't-mcp', turnId: 'turn-1', itemId: 'i1', message: 'Syncing 3/10 items' })
  assert.deepEqual(phases, [['mcp', 'Syncing 3/10 items']])

  // 2. PublicFiles saves generated images under /shared/public/<project>/ idempotently
  const root = mkdtempSync(join(tmpdir(), 'utaru-pub-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const pub = new PublicFiles(root)
  const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])
  const first = pub.saveImage('demo', pngBytes, 'png')
  const second = pub.saveImage('demo', pngBytes, 'png')
  assert.equal(first.url, second.url)
  assert.match(first.url, /^\/shared\/public\/demo\/generated-[a-f0-9]{12}\.png$/)
  assert.deepEqual(readFileSync(join(root, 'demo', first.name)), pngBytes)

  // 3. CodexChat persists generated images via PublicFiles
  const imgChat = Object.create(CodexChat.prototype)
  imgChat.sandbox = { shared: { publicFiles: pub } }
  imgChat.context = { info: { project: 'demo' } }
  const rendered = imgChat.item({ id: 'img-1', type: 'imageGeneration', mimeType: 'image/png', result: pngBytes.toString('base64') })
  assert.equal(rendered.role, 'agent')
  assert.equal(rendered.files[0].url, first.url)

  // 4. summarizePluginExtensions extracts portable/legacy hook commands and MCP servers
  const ext = summarizePluginExtensions(
    {
      hooks: {
        PreToolUse: [{ command: 'python3', args: ['check.py', '--strict'] }],
        PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo ok' }] }],
      },
    },
    {
      n8n: { url: 'https://n8n.example/mcp' },
      local: { command: 'node', args: ['srv.js'] },
    },
  )
  assert.deepEqual(ext.hookCommands, [
    { event: 'PreToolUse', command: 'python3 check.py --strict' },
    { event: 'PostToolUse', matcher: 'Bash', command: 'echo ok' },
  ])
  assert.deepEqual(ext.mcpServers, [
    { name: 'n8n', url: 'https://n8n.example/mcp' },
    { name: 'local', command: 'node srv.js' },
  ])

  // 5. Headless commandFor passes Codex --effort and --web-search disabled, plus AGY web search deny
  const codexCmd = commandFor('codex', { message: 'audit', effort: 'high', webSearch: false })
  assert.ok(codexCmd.args.includes('--effort') && codexCmd.args[codexCmd.args.indexOf('--effort') + 1] === 'high')
  assert.ok(codexCmd.args.includes('--web-search') && codexCmd.args[codexCmd.args.indexOf('--web-search') + 1] === 'disabled')
  const agyCmd = commandFor('antigravity', { message: 'audit', mode: 'turbo', webSearch: false })
  assert.ok(agyCmd.args.includes('--settings'))
  assert.match(agyCmd.args[agyCmd.args.indexOf('--settings') + 1], /search_web/)

  // 6. parseCodexExecEvent preserves live MCP progress
  const parsed = parseCodexExecEvent({
    type: 'item.updated',
    item: { type: 'mcp_tool_call', tool: 'fetch', status: 'in_progress', progress: 'Step 2 of 4' },
  })
  assert.equal(parsed.progress, 'Step 2 of 4')
})
