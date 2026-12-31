import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import { operations } from '../scripts/api-contract.mjs'
import { WebChats, promptInput } from '../scripts/web-chats.mjs'
import { AntigravityChat, CodexChat, antigravityPermissionRule, userPresentation } from '../scripts/chat-providers.mjs'
import { Sessions } from '../scripts/sessions.mjs'
import { State } from '../scripts/state.mjs'
import { ProjectUploads } from '../scripts/uploads.mjs'

const chatId = '93e8c472-cfee-40dc-bba0-719abcbc53f9'
const sentAt = Date.UTC(2026, 11, 4, 21)
const previousDigest = createHash('sha256').update('Previous question').digest('hex')
const codexModels = [{ model: 'gpt-test', displayName: 'Codex test', isDefault: true, defaultReasoningEffort: 'medium',
  supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'high' }] },
{ model: 'gpt-next', displayName: 'Codex next', defaultReasoningEffort: 'high',
  supportedReasoningEfforts: [{ reasoningEffort: 'high' }, { reasoningEffort: 'low' }] }]
const agyModels = [{ modelId: 'gemini-neon-medium', name: 'Neon (Medium)' }, { modelId: 'gemini-neon-high', name: 'Neon (High)' },
  { modelId: 'gemini-next-high', name: 'Next (High)' }, { modelId: 'gemini-next-low', name: 'Next (Low)' }]

test('distinguishes a search that found no matches from a failed operation', () => {
  const item = (command, exitCode, extra = {}) => CodexChat.prototype.item({
    id: 'tool', type: 'commandExecution', command, exitCode, status: 'completed', ...extra,
  })
  assert.equal(item('rg example', 1).status, 'completed')
  assert.equal(item('rg example', 1).warning, true)
  assert.equal(item('rg example', 2).status, 'failed')
  assert.equal(item('rg example && test -f required', 1).status, 'failed')
  assert.equal(item('read-example', 0, { warnings: ['Skipped optional item'] }).warning, true)
})

test('grants only the requested Codex permission and honors the supported approval scope', () => {
  let card, reply
  const instance = {
    thread: chatId,
    context: { approve: (id, details, respond) => { card = { ...details, respond } } },
    rpc: { reply: (id, result) => { reply = { id, result } } },
  }
  const request = (method, params) => CodexChat.prototype.request.call(instance, method, { threadId: chatId, ...params }, 'test')
  const select = id => card.options.some(option => option.id === id)
  const command = 'item/commandExecution/requestApproval'
  const session = 'acceptForSession'
  request(command, { availableDecisions: ['accept', 'decline'] })
  assert.equal(select(session), false)
  request(command, { kind: 'humanCommand', availableDecisions: ['accept', session] })
  assert.equal(select(session), false)
  request(command, { networkApprovalContext: { host: 'example.test' } })
  assert.equal(select(session), true)
  assert.equal(card.title, 'example.test')
  card.respond(session)
  assert.deepEqual(reply, { id: 'test', result: { decision: session } })
  request('item/fileChange/requestApproval', { grantRoot: '/workspace' })
  assert.equal(select(session), true)
  const permissions = { network: { enabled: true } }
  request('item/permissions/requestApproval', { permissions })
  assert.equal(select(session), true)
  card.respond(session)
  assert.deepEqual(reply.result, { permissions, scope: 'session' })
  card.respond('accept')
  assert.deepEqual(reply.result, { permissions, scope: 'turn' })
  card.respond('decline')
  assert.deepEqual(reply.result, { permissions: {}, scope: 'turn' })
})

function fixture(provider, { resumeError, paginated = false, initializeGate, previousTurns = 0 } = {}) {
  const calls = []
  const approvals = []
  const child = new EventEmitter()
  child.stdout = new PassThrough()
  child.stdin = new PassThrough()
  child.kill = () => {
    child.stdout.end()
    child.emit('close', 0)
  }
  const receive = message => child.stdout.write(JSON.stringify(message) + '\n')
  const notify = (method, params) => receive({ method, params })
  let finish
  child.stdin.on('data', data => {
    for (const line of data.toString().trim().split('\n')) {
      const message = JSON.parse(line)
      calls.push(message)
      const { id, method, params } = message
      if (!method && id === 'approval') {
        approvals.push(message.result)
        finish?.()
        continue
      }
      const result = result => receive({ id, result })
      switch (method) {
        case 'initialize':
          if (initializeGate) {
            initializeGate.then(() => result(provider === 'codex' ? {} : { protocolVersion: 1, agentCapabilities: { loadSession: true } }))
            break
          }
          result(provider === 'codex' ? {} : { protocolVersion: 1, agentCapabilities: {
            loadSession: true, sessionCapabilities: { list: {} }, promptCapabilities: { image: true, embeddedContext: true },
          } })
          break
        case 'thread/resume':
          assert.equal(params.threadId, chatId)
          if (resumeError) {
            receive({ id, error: resumeError })
            break
          }
          result({ thread: { id: chatId, historyMode: paginated ? 'paginated' : undefined }, model: 'gpt-test', reasoningEffort: 'medium' })
          break
        case 'thread/revert':
          result({ thread: { id: chatId }, turnsBackwardsCursor: null })
          break
        case 'thread/turns/list':
          result({ data: [{ id: 'old-turn', status: 'completed', durationMs: 12_345, items: [
            { type: 'userMessage', id: 'old-user', startedAtMs: sentAt, content: [{ type: 'text', text: 'Previous question' }] },
            { type: 'reasoning', id: 'old-thought', summary: ['First part', 'Second part'] },
            { type: 'reasoning', id: 'empty-thought', summary: [] },
            { type: 'mcpToolCall', id: 'old-tool', tool: 'lookup', result: { content: [
              { type: 'text', text: 'Tool result' },
              { type: 'text', text: 'For the assistant', annotations: { audience: ['assistant'] } },
            ] } },
            { type: 'commandExecution', id: 'old-command', command: 'rg -n foo\nrg -n bar', aggregatedOutput: 'No matches',
              commandActions: [{ type: 'search' }], status: 'completed', exitCode: 1 },
            { type: 'agentMessage', id: 'old-progress', phase: 'commentary', text: 'Checking progress' },
            { type: 'agentMessage', id: 'old-answer', phase: 'final_answer', text: 'Previous reply' },
          ] }], nextCursor: null })
          break
        case 'model/list': result({ data: codexModels }); break
        case 'turn/steer':
          assert.equal(params.threadId, chatId)
          assert.equal(params.expectedTurnId, 'turn1')
          notify('item/completed', { threadId: chatId, item: { type: 'userMessage', id: 'steered', content: params.input } })
          result({ turnId: params.expectedTurnId })
          break
        case 'turn/start':
          result({ turn: { id: 'turn1' } })
          notify('turn/started', { threadId: chatId, turn: { id: 'turn1' } })
          notify('item/completed', { threadId: chatId, item: { type: 'userMessage', id: 'user', content: params.input } })
          if (params.approvalPolicy === 'never') {
            notify('turn/completed', { threadId: chatId, turn: { id: 'turn1', status: 'completed' } })
            break
          }
          receive({ id: 'approval', method: 'item/commandExecution/requestApproval', params: {
            threadId: chatId, command: 'pwd', availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'],
          } })
          finish = () => {
            const thought = { threadId: chatId, itemId: 'thought' }
            notify('item/started', { threadId: chatId, item: { type: 'reasoning', id: thought.itemId, summary: [] } })
            notify('item/reasoning/summaryTextDelta', { ...thought, summaryIndex: 0, delta: 'First part' })
            notify('item/reasoning/summaryPartAdded', { ...thought, summaryIndex: 1 })
            notify('item/reasoning/summaryTextDelta', { ...thought, summaryIndex: 1, delta: 'Second part' })
            notify('item/completed', { threadId: chatId, item: { type: 'reasoning', id: thought.itemId, summary: [] } })
            notify('item/agentMessage/delta', { threadId: chatId, itemId: 'answer', delta: 'New ' })
            notify('item/agentMessage/delta', { threadId: chatId, itemId: 'answer', delta: 'reply' })
            notify('turn/completed', { threadId: chatId, turn: { id: 'turn1', status: 'completed' } })
          }
          break
        case 'session/load':
          assert.equal(params.sessionId, chatId)
          for (let i = 0; i < previousTurns; i++) {
            for (const role of ['user', 'agent']) {
              notify('session/update', { sessionId: chatId, update: { sessionUpdate: role + '_message_chunk',
                messageId: String(i), content: { type: 'text', text: role + ' ' + i } } })
            }
          }
          notify('session/update', { sessionId: chatId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Previous question' } } })
          notify('session/update', { sessionId: chatId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Previous reply' } } })
          result({ models: { availableModels: agyModels, currentModelId: 'gemini-neon-medium' },
            modes: { currentModeId: 'ask', availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'plan', name: 'Plan' }] } })
          break
        case 'session/set_model': result({}); break
        case 'session/set_mode': result({}); break
        case 'session/prompt':
          receive({ id: 'approval', method: 'session/request_permission', params: { sessionId: chatId, toolCall: { title: 'pwd' },
            options: [{ optionId: 'allowed', name: 'Allow', kind: 'allow_once' }] } })
          finish = () => {
            notify('session/update', { sessionId: chatId,
              update: { sessionUpdate: 'agent_thought_chunk', messageId: 'answer', content: { type: 'text', text: 'Checking' } } })
            for (const text of ['New ', 'reply']) notify('session/update', { sessionId: chatId,
              update: { sessionUpdate: 'agent_message_chunk', messageId: 'answer', content: { type: 'text', text } } })
            result({ stopReason: 'end_turn' })
          }
          break
      }
    }
  })
  return { child, calls, approvals }
}

test('a refused resume reports the failed method without exposing provider output', async t => {
  const { child, calls } = fixture('codex', { resumeError: { code: -32600, message: 'Private provider output' } })
  const chats = new WebChats({ shared: { projects: '/projects' }, spawnCli: () => child }, {})
  t.after(() => chats.close())
  const warning = t.mock.method(console, 'warn', () => {})
  await assert.rejects(
    chats.start({ id: 'account', provider: 'codex' }, { project: 'fixture', mode: 'resume', chat: chatId }),
    { code: 'UTR-247', message: 'The provider could not open this chat in Utaru.', detail: 'codex · thread/resume · -32600' },
  )
  assert.deepEqual(warning.mock.calls[0].arguments, ['UTR-247', 'codex · thread/resume · -32600'])
  assert.deepEqual(calls.map(call => call.method), ['initialize', 'initialized', 'thread/resume'])
  assert.deepEqual(chats.list(), [])
})

async function until(check) {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (check()) return
    await sleep(10)
  }
  assert.fail('Timed out waiting for the chat update')
}

for (const provider of ['codex', 'antigravity']) {
  test(`${provider} opens saved history and streams an approved turn using the chosen model and effort`, async t => {
    let now = Date.now()
    t.mock.method(Date, 'now', () => now)
    const { child, calls, approvals } = fixture(provider)
    const root = mkdtempSync(join(tmpdir(), 'utaru-unread-'))
    const uploads = new ProjectUploads(join(root, 'uploads'))
    const sandbox = {
      shared: { projects: root, uploads },
      metadata: async (_, action) => action === 'list' ? [{ id: chatId, project: 'fixture' }] : [],
      spawnCli(account, args, options) {
        assert.equal(account.provider, provider)
        assert.equal(args[0], provider === 'codex' ? 'app-server' : 'acp')
        assert.equal(options.project, 'fixture')
        assert.equal(options.writable, false)
        assert.equal(options.prepareChat, true)
        return child
      },
    }
    const sessions = new Sessions(sandbox)
    let state = new State(root, root, sandbox, sessions)
    const profile = state.addProfile(provider, 'Test account')
    state.create('fixture', profile.id)
    const unread = async () => (await state.list()).projects.find(project => project.name === 'fixture').chats[0].unread
    const completions = [], reads = [], timings = []
    const chats = new WebChats(sandbox, {
      completeChat: info => { completions.push(info.chat); state.completeChat(info) },
      markChatRead: info => { reads.push(info.chat); state.markChatRead(info) },
      chatTimings: () => new Map([[1, { digest: previousDigest, sentAt, durationMs: 12_345, completed: 1 }]]),
      saveChatTiming: (_, ...timing) => timings.push(timing),
    })
    sessions.web = chats
    t.after(() => {
      sessions.close()
      state.db.close()
      rmSync(root, { force: true, recursive: true })
    })
    const info = await chats.start(profile, { project: 'fixture', writable: false, mode: 'resume', chat: chatId })
    assert.equal(info.chat, chatId)
    assert.equal(info.view, 'utaru')
    const messages = []
    class Socket extends EventEmitter {
      readyState = 1
      send(message) { messages.push(JSON.parse(message)) }
      close() { this.readyState = 3; this.emit('close') }
    }
    const ws = new Socket()
    const chat = chats.get(info.id)
    chat.attach(ws)
    assert.equal(await unread(), false)
    assert.equal(messages[0].taskElapsedMs, null)
    if (provider === 'codex') {
      assert.equal(calls[0].params.capabilities.experimentalApi, true)
      assert.equal(messages[0].settings.mode.current, 'ask')
      assert.deepEqual(messages[0].settings.mode.values.map(option => option.id), ['ask', 'auto-review', 'never'])
    }
    assert.deepEqual(messages[0].items.map(item => [item.role, item.text]), [
      ['user', 'Previous question'],
      ...(provider === 'codex' ? [
        ['thought', 'First part\n\nSecond part'], ['thought', undefined], ['tool', 'Tool result'], ['tool', 'No matches'],
        ['agent', 'Checking progress'],
      ] : []),
      ['agent', 'Previous reply'],
    ])
    if (provider === 'codex') assert.deepEqual(messages[0].items.find(item => item.id === 'old-command'), {
      id: 'old-command', role: 'tool', kind: 'search', title: 'rg -n foo\nrg -n bar', text: 'No matches', status: 'failed',
      turnId: 'old-turn', turnOutcome: 'completed',
    })
    assert.equal(messages[0].items[0].sentAt, sentAt)
    assert.ok(!messages[0].items.at(-2).final)
    assert.equal(messages[0].items.at(-1).final, true)
    assert.equal(messages[0].items.at(-1).durationMs, 12_345)
    await chat.act('settings', { kind: 'effort', value: 'high' })
    assert.equal(messages[0].settings.effort.current, 'medium')
    const attachment = Buffer.from('\uFEFFattachment\r\n')
    const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0uUAAAAASUVORK5CYII='
    await chat.act('prompt', { text: 'New question', files: [
      { name: 'note.txt', kind: 'text', data: attachment.toString('base64') }, { name: 'image.png', mime: 'image/png', data: image },
    ] })
    await until(() => info.status === 'waiting' && messages.some(packet => packet.approvals?.length))
    now += 1_500
    const waiting = new Socket()
    chat.attach(waiting)
    assert.equal(messages.at(-1).taskElapsedMs, 1_500)
    waiting.close()
    const codex = provider === 'codex'
    const nextModel = codex ? 'gpt-next' : 'gemini-next'
    const callsBeforeSettings = calls.length
    await chat.act('settings', { kind: 'model', value: nextModel })
    await chat.act('settings', { kind: 'effort', value: 'low' })
    const nextMode = codex ? 'auto-review' : 'plan'
    await chat.act('settings', { kind: 'mode', value: nextMode })
    await until(() => messages.at(-1).settings?.effort.current === 'low')
    assert.equal(messages.at(-1).settings.model.current, nextModel)
    assert.equal(messages.at(-1).settings.mode.current, nextMode)
    assert.equal(calls.length, callsBeforeSettings)
    await assert.rejects(chat.act('answer', { request: 'approval', answer: 'invalid' }), { code: 'UTR-248' })
    now += 2_500
    await chat.act('answer', { request: 'approval', answer: codex ? 'acceptForSession' : 'allowed' })
    await until(() => messages.some(packet => packet.items?.some(item => item.role === 'agent' && item.text === 'New reply')))
    const recent = messages.slice(1).flatMap(packet => packet.items ?? [])
    assert.ok(recent.some(item => item.role === 'thought' &&
      item.text === (provider === 'codex' ? 'First part\n\nSecond part' : 'Checking')))
    const response = recent.findLast(item => item.role === 'agent')
    assert.equal(response.final, true)
    assert.equal(response.durationMs, 4_000)
    assert.ok(recent.some(item => item.role === 'boundary' && item.turnId === response.turnId))
    assert.equal(info.status, 'idle')
    assert.equal(messages.at(-1).taskElapsedMs, 4_000)
    const attachmentPath = join(uploads.path('fixture'), 'note.txt')
    assert.deepEqual(readFileSync(attachmentPath), attachment)
    assert.deepEqual(readFileSync(join(uploads.path('fixture'), 'image.png')), Buffer.from(image, 'base64'))
    now += 10_000
    const reopened = new Socket()
    chat.attach(reopened)
    assert.equal(messages.at(-1).taskElapsedMs, 4_000)
    reopened.close()
    assert.deepEqual(completions, [chatId])
    assert.equal(approvals.length, 1)
    assert.equal(await unread(), true)
    state.db.close()
    state = new State(root, root, sandbox, sessions)
    assert.equal(await unread(), true)
    ws.emit('message', '{"viewing":true}', false)
    assert.equal(chat.viewing, true)
    assert.deepEqual(reads, [chatId])
    assert.equal(await unread(), false)
    state.completeChat(info)
    assert.equal(await unread(), false)
    if (provider === 'codex') {
      const turn = calls.find(call => call.method === 'turn/start').params
      assert.equal(turn.approvalPolicy, 'on-request')
      assert.equal(turn.approvalsReviewer, 'user')
      assert.equal(turn.sandboxPolicy, undefined)
      assert.deepEqual(approvals[0], { decision: 'acceptForSession' })
      assert.equal(turn.model, 'gpt-test')
      assert.equal(turn.effort, 'high')
      assert.match(turn.input[0].text, /attachment/)
      assert.ok(turn.input[0].text.includes(attachmentPath))
      assert.equal(turn.input[1].url, 'data:image/png;base64,' + image)
    } else {
      assert.equal(calls.find(call => call.method === 'session/set_model').params.modelId, 'gemini-neon-high')
      const { prompt } = calls.find(call => call.method === 'session/prompt').params
      assert.ok(prompt[0].text.includes(attachmentPath))
      assert.equal(prompt[1].resource.text, 'attachment\r\n')
      assert.equal(prompt[2].data, image)
      assert.deepEqual(timings.at(-1).filter((_, index) => index !== 1), [2, now - 14_000, 4_000, true])
    }
    const beforeNext = calls.length
    await chat.act('prompt', { text: 'Follow-up question' })
    await until(() => info.status === 'waiting')
    const nextCalls = calls.slice(beforeNext)
    if (codex) {
      assert.equal(nextCalls[0].method, 'turn/start')
      assert.equal(nextCalls[0].params.model, nextModel)
      assert.equal(nextCalls[0].params.effort, 'low')
      assert.equal(nextCalls[0].params.approvalPolicy, 'on-request')
      assert.equal(nextCalls[0].params.approvalsReviewer, 'auto_review')
      await chat.act('settings', { kind: 'mode', value: 'never' })
      await chat.act('answer', { request: 'approval', answer: 'decline' })
      await until(() => info.status === 'idle')
      await chat.act('prompt', { text: 'Next message without confirmation requests' })
      const last = calls.findLast(call => call.method === 'turn/start').params
      assert.equal(last.approvalPolicy, 'never')
      assert.equal(last.approvalsReviewer, 'user')
      await until(() => info.status === 'idle')
    } else {
      assert.deepEqual(nextCalls.map(call => call.method), ['session/set_model', 'session/set_model', 'session/set_mode', 'session/prompt'])
      assert.equal(nextCalls[1].params.modelId, 'gemini-next-low')
      assert.equal(nextCalls[2].params.modeId, 'plan')
    }
  })
}

for (const [provider, desiredMode] of [['codex', 'never'], ['antigravity', 'plan']]) {
  test(`${provider} restores the saved shield mode after reopening a chat`, async t => {
    const root = mkdtempSync(join(tmpdir(), `utaru-mode-persist-${provider}-`))
    let sandbox = { shared: { projects: root }, spawnCli: () => fixture(provider).child }
    const sessions = new Sessions(sandbox)
    let state = new State(root, root, sandbox, sessions)
    const profile = state.addProfile(provider, 'Test')
    state.create('fixture', profile.id)
    let chats = new WebChats(sandbox, state)
    t.after(() => {
      chats.close()
      sessions.close()
      state.db.close()
      rmSync(root, { force: true, recursive: true })
    })

    const firstInfo = await chats.start(profile, { project: 'fixture', writable: true, mode: 'resume', chat: chatId })
    const firstChat = chats.get(firstInfo.id)
    await firstChat.act('settings', { kind: 'mode', value: desiredMode })
    assert.equal(state.chatMode({ profile: profile.id, chat: chatId }), desiredMode)
    chats.close()
    state.db.close()

    const f2 = fixture(provider)
    sandbox = { shared: { projects: root }, spawnCli: () => f2.child }
    state = new State(root, root, sandbox, sessions)
    chats = new WebChats(sandbox, state)
    const resumedInfo = await chats.start(profile, { project: 'fixture', writable: true, mode: 'resume', chat: chatId })
    const resumedChat = chats.get(resumedInfo.id)
    const messages = []
    class Socket extends EventEmitter {
      readyState = 1
      send(message) { messages.push(JSON.parse(message)) }
      close() { this.readyState = 3; this.emit('close') }
    }
    resumedChat.attach(new Socket())
    assert.equal(messages[0].settings.mode.current, desiredMode)
    if (provider === 'antigravity') {
      assert.ok(f2.calls.some(call => call.method === 'session/set_mode' && call.params.modeId === desiredMode))
    } else {
      assert.equal(messages[0].settings.summary, undefined)
      await resumedChat.act('settings', { kind: 'summary', value: 'none' })
      await resumedChat.act('prompt', { text: 'Test restored policy' })
      const start = f2.calls.find(call => call.method === 'turn/start').params
      assert.equal(start.approvalPolicy, 'never')
      assert.equal(start.summary, 'auto')
      await resumedChat.enqueueScheduled({ text: 'Timer', mode: 'never', model: 'gpt-test', effort: 'high', summary: 'detailed' })
      await until(() => f2.calls.filter(call => call.method === 'turn/start').length === 2)
      const timer = f2.calls.findLast(call => call.method === 'turn/start').params
      assert.equal(timer.summary, 'auto')
      assert.equal(timer.effort, 'high')
    }
  })
}

for (const [provider, nextModel, nextEffort, desiredMode] of [
  ['codex', 'gpt-next', 'low', 'auto-review'],
  ['antigravity', 'gemini-next', 'low', 'plan'],
]) {
  test(`${provider} saves model, effort, and mode per chat and resets stale fields on reopen`, async t => {
    const root = mkdtempSync(join(tmpdir(), `utaru-settings-persist-${provider}-`))
    let sandbox = { shared: { projects: root }, spawnCli: () => fixture(provider).child }
    const sessions = new Sessions(sandbox)
    let state = new State(root, root, sandbox, sessions)
    const profile = state.addProfile(provider, 'Test')
    state.create('fixture', profile.id)
    let chats = new WebChats(sandbox, state)
    t.after(() => {
      chats.close()
      sessions.close()
      state.db.close()
      rmSync(root, { force: true, recursive: true })
    })

    const chatInfo = await chats.start(profile, { project: 'fixture', writable: true, mode: 'resume', chat: chatId })
    const chat = chats.get(chatInfo.id)
    await chat.act('settings', { kind: 'mode', value: desiredMode })
    await chat.act('settings', { kind: 'model', value: nextModel })
    assert.deepEqual(state.chatSettings({ profile: profile.id, chat: chatId }), {
      mode: desiredMode, model: nextModel, effort: null,
    })
    await chat.act('settings', { kind: 'effort', value: nextEffort })
    assert.deepEqual(state.chatSettings({ profile: profile.id, chat: chatId }), {
      mode: desiredMode, model: nextModel, effort: nextEffort,
    })
    // Changing model must reset saved effort immediately.
    const defaultModel = provider === 'codex' ? 'gpt-test' : 'gemini-neon'
    await chat.act('settings', { kind: 'model', value: defaultModel })
    assert.deepEqual(state.chatSettings({ profile: profile.id, chat: chatId }), {
      mode: desiredMode, model: defaultModel, effort: null,
    })
    // Set target model + effort again and verify full restoration across reopen.
    await chat.act('settings', { kind: 'model', value: nextModel })
    await chat.act('settings', { kind: 'effort', value: nextEffort })
    chats.close()
    state.db.close()

    const f2 = fixture(provider)
    sandbox = { shared: { projects: root }, spawnCli: () => f2.child }
    state = new State(root, root, sandbox, sessions)
    chats = new WebChats(sandbox, state)
    const reopened = await chats.start(profile, { project: 'fixture', writable: true, mode: 'resume', chat: chatId })
    const s2 = new class extends EventEmitter {
      readyState = 1
      messages = []
      send(message) { this.messages.push(JSON.parse(message)) }
      close() { this.readyState = 3; this.emit('close') }
    }()
    chats.get(reopened.id).attach(s2)
    assert.equal(s2.messages[0].settings.model.current, nextModel)
    assert.equal(s2.messages[0].settings.effort.current, nextEffort)
    assert.equal(s2.messages[0].settings.mode.current, desiredMode)
    chats.close()

    // Invalid effort resets only effort; invalid model cascades and resets effort too; invalid mode resets only mode.
    state.saveChatSettings({ profile: profile.id, project: 'fixture', chat: chatId }, { effort: 'nonexistent-effort' })
    const f3 = fixture(provider)
    chats = new WebChats({ shared: { projects: root }, spawnCli: () => f3.child }, state)
    const afterBadEffort = await chats.start(profile, { project: 'fixture', writable: true, mode: 'resume', chat: chatId })
    assert.deepEqual(state.chatSettings({ profile: profile.id, chat: chatId }), {
      mode: desiredMode, model: nextModel, effort: null,
    })
    chats.get(afterBadEffort.id)
    chats.close()

    state.saveChatSettings({ profile: profile.id, project: 'fixture', chat: chatId }, {
      model: 'removed-model', effort: nextEffort, mode: 'removed-mode',
    })
    const f4 = fixture(provider)
    chats = new WebChats({ shared: { projects: root }, spawnCli: () => f4.child }, state)
    await chats.start(profile, { project: 'fixture', writable: true, mode: 'resume', chat: chatId })
    assert.equal(state.chatSettings({ profile: profile.id, chat: chatId }), null)
  })
}

test('codex steers active turns and antigravity queues follow-up messages mid-task', async t => {
  const noopState = { completeChat() {}, markChatRead() {} }
  const codex = fixture('codex')
  const codexChats = new WebChats({ shared: { projects: '/projects' }, spawnCli: () => codex.child }, noopState)
  t.after(() => codexChats.close())
  const codexInfo = await codexChats.start({ id: 'a1', provider: 'codex' }, { project: 'fixture', mode: 'resume', chat: chatId })
  const codexChat = codexChats.get(codexInfo.id)
  await codexChat.act('prompt', { text: 'Initial prompt' })
  await until(() => codexChat.info.status === 'waiting')
  await codexChat.act('prompt', { text: 'Steer mid-task' })
  assert.equal(codex.calls.some(c => c.method === 'turn/steer' && c.params.expectedTurnId === 'turn1'), true)
  await codexChat.act('answer', { request: 'approval', answer: 'accept' })
  await until(() => codexChat.info.status === 'idle')

  const agy = fixture('antigravity')
  const agyChats = new WebChats({ shared: { projects: '/projects' }, spawnCli: () => agy.child }, noopState)
  t.after(() => agyChats.close())
  const agyInfo = await agyChats.start({ id: 'a2', provider: 'antigravity' }, { project: 'fixture', mode: 'resume', chat: chatId })
  const agyChat = agyChats.get(agyInfo.id)
  const packets = []
  const socket = new class extends EventEmitter {
    readyState = 1
    send(msg) { packets.push(JSON.parse(msg)) }
    close() { this.readyState = 3; this.emit('close') }
  }()
  agyChat.attach(socket)
  await agyChat.act('prompt', { text: 'First prompt' })
  await until(() => agyChat.info.status === 'waiting')
  await agyChat.act('prompt', { text: 'Drop me' })
  await agyChat.act('prompt', { text: 'Follow-up prompt' })
  await until(() => packets.some(p => p.queued?.length === 2))
  const dropId = packets.findLast(p => p.queued?.length === 2).queued[0].id
  await agyChat.act('cancel-queued', { itemId: dropId })
  await until(() => packets.some(p => p.queued?.length === 1 && p.queued[0].text === 'Follow-up prompt'))
  await agyChat.act('answer', { request: 'approval', answer: 'allowed' })
  await until(() => agy.calls.filter(c => c.method === 'session/prompt').length === 2)
  assert.equal(agy.calls.filter(c => c.method === 'session/prompt')[1].params.prompt[0].text, 'Follow-up prompt')
})

test('antigravity turbo replies allow_once and always-allow saves resettable project rules', async t => {
  assert.deepEqual(antigravityPermissionRule({ kind: 'execute', title: 'npm test -- --grep foo' }),
    { kind: 'execute', signature: 'npm test', title: 'npm test -- --grep foo' })
  assert.deepEqual(antigravityPermissionRule({ kind: 'edit', title: 'Edit /projects/alpha/a.js' }),
    { kind: 'edit', signature: 'edit', title: 'Edit /projects/alpha/a.js' })

  const root = mkdtempSync(join(tmpdir(), 'utaru-agy-perms-'))
  const sandbox = { shared: { projects: root }, async metadata() { return [] } }
  const sessions = new Sessions(sandbox)
  let currentFixture = null
  sandbox.spawnCli = () => currentFixture.child
  let state = new State(root, root, sandbox, sessions)
  const profile = state.addProfile('antigravity', 'Agy')
  state.create('alpha', profile.id)
  state.create('other', profile.id)
  let chats = new WebChats(sandbox, state)
  t.after(() => {
    chats.close()
    sessions.close()
    state.db.close()
    rmSync(root, { force: true, recursive: true })
  })

  // Turbo mode auto-answers allow_once (never allow_always), switches cleanly back, and persists.
  currentFixture = fixture('antigravity')
  const f1 = currentFixture
  const c1Info = await chats.start(profile, { project: 'alpha', writable: true, mode: 'resume', chat: chatId })
  const c1 = chats.get(c1Info.id)
  await c1.act('settings', { kind: 'mode', value: 'turbo' })
  assert.equal(state.chatMode({ profile: profile.id, chat: chatId }), 'turbo')
  await c1.act('prompt', { text: 'Run in turbo' })
  await until(() => c1Info.status === 'idle')
  assert.equal(c1.agent.options.mode.current, 'turbo')
  assert.deepEqual(f1.approvals, [{ outcome: { outcome: 'selected', optionId: 'allowed' } }])
  assert.deepEqual(state.listPermissionProjects(), [])

  // Reopening a chat saved in turbo restores turbo directly without emitting allow_always.
  currentFixture = fixture('antigravity')
  const fReopen = currentFixture
  await c1.close()
  const cReopenInfo = await chats.start(profile, { project: 'alpha', writable: true, mode: 'resume', chat: chatId })
  const cReopen = chats.get(cReopenInfo.id)
  assert.equal(cReopen.agent.options.mode.current, 'turbo')
  await cReopen.act('prompt', { text: 'Run after reopen in turbo' })
  await until(() => cReopenInfo.status === 'idle')
  assert.deepEqual(fReopen.approvals, [{ outcome: { outcome: 'selected', optionId: 'allowed' } }])

  // Switching out of turbo restores approval prompts and injects allow_always option.
  await cReopen.act('settings', { kind: 'mode', value: 'ask' })
  const wsPackets = []
  const socket = new class extends EventEmitter {
    readyState = 1
    send(msg) { wsPackets.push(JSON.parse(msg)) }
    close() { this.readyState = 3; this.emit('close') }
  }()
  cReopen.attach(socket)
  await cReopen.act('prompt', { text: 'Ask normally' })
  await until(() => cReopenInfo.status === 'waiting' && wsPackets.some(p => p.approvals?.length))
  const offered = wsPackets.findLast(p => p.approvals?.length).approvals[0].options
  assert.deepEqual(offered.map(o => o.kind), ['allow_once', 'allow_always'])
  await cReopen.act('answer', { request: 'approval', answer: '__utaru_allow_always__' })
  await until(() => cReopenInfo.status === 'idle')
  assert.equal(fReopen.approvals.at(-1).outcome.optionId, 'allowed')
  assert.deepEqual(state.listPermissionProjects(), [{ project: 'alpha', count: 1 }])

  // Similar request on alpha auto-approves cleanly while other project still prompts.
  await cReopen.act('prompt', { text: 'Should auto allow' })
  await until(() => cReopenInfo.status === 'idle')
  assert.equal(fReopen.approvals.length, 3)

  currentFixture = fixture('antigravity')
  const fOther = currentFixture
  const cOtherInfo = await chats.start(profile, { project: 'other', writable: true, mode: 'resume', chat: chatId })
  const cOther = chats.get(cOtherInfo.id)
  await cOther.act('prompt', { text: 'Other project must ask' })
  await until(() => cOtherInfo.status === 'waiting')
  await cOther.act('answer', { request: 'approval', answer: 'allowed' })
  await until(() => cOtherInfo.status === 'idle')
  assert.equal(fOther.approvals.length, 1)

  // Renaming project keeps rules; resetting removes project from list and resumes prompts.
  await cReopen.close()
  await cOther.close()
  await state.mutate('rename', 'alpha', 'alpha-renamed')
  assert.deepEqual(state.listPermissionProjects(), [{ project: 'alpha-renamed', count: 1 }])
  state.resetProjectPermissions('alpha-renamed')
  assert.deepEqual(state.listPermissionProjects(), [])

  currentFixture = fixture('antigravity')
  const c2Info = await chats.start(profile, { project: 'alpha-renamed', writable: true, mode: 'resume', chat: chatId })
  const c2 = chats.get(c2Info.id)
  await c2.act('settings', { kind: 'mode', value: 'ask' })
  await c2.act('prompt', { text: 'Prompt again after reset' })
  await until(() => c2Info.status === 'waiting')
  await c2.act('answer', { request: 'approval', answer: 'allowed' })
  await until(() => c2Info.status === 'idle')
})

test('WebChat vault authorization shows blue vault prompt, honors always-allow, and skips in free modes', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-web-vault-'))
  const f = fixture('antigravity')
  const sandbox = { shared: { projects: root }, async metadata() { return [] }, spawnCli: () => f.child }
  const sessions = new Sessions(sandbox)
  const state = new State(root, root, sandbox, sessions)
  const profile = state.addProfile('antigravity', 'Agy')
  state.create('alpha', profile.id)
  const chats = new WebChats(sandbox, state)
  t.after(() => {
    chats.close()
    sessions.close()
    state.db.close()
    rmSync(root, { force: true, recursive: true })
  })

  const info = await chats.start(profile, { project: 'alpha', writable: true, mode: 'resume', chat: chatId })
  const chat = chats.get(info.id)
  const packets = []
  chat.attach(new class extends EventEmitter {
    readyState = 1
    send(msg) { packets.push(JSON.parse(msg)) }
    close() { this.readyState = 3; this.emit('close') }
  }())

  // Interactive mode prompts with vault tone and denies cleanly when declined.
  const deniedPromise = chat.authorizeVault({ kind: 'vault:ssh', signature: 'prod uptime', title: 'SSH · prod', text: 'uptime' })
  await until(() => packets.some(p => p.approvals?.some(a => a.tone === 'vault')))
  const vaultCard = packets.findLast(p => p.approvals?.length).approvals[0]
  assert.equal(vaultCard.tone, 'vault')
  assert.deepEqual(vaultCard.options.map(o => o.id), ['allow', 'always', 'deny'])
  await chat.act('answer', { request: vaultCard.id, answer: 'deny' })
  assert.equal(await deniedPromise, false)

  // Always allow persists rule on project so next call passes immediately without prompting.
  const alwaysPromise = chat.authorizeVault({ kind: 'vault:ssh', signature: 'prod uptime', title: 'SSH · prod', text: 'uptime' })
  await until(() => packets.some(p => p.approvals?.some(a => a.id !== vaultCard.id && a.tone === 'vault')))
  const alwaysCard = packets.findLast(p => p.approvals?.length).approvals[0]
  await chat.act('answer', { request: alwaysCard.id, answer: 'always' })
  assert.equal(await alwaysPromise, true)
  assert.equal(await chat.authorizeVault({ kind: 'vault:ssh', signature: 'prod uptime', title: 'SSH · prod', text: 'uptime' }), true)
  assert.deepEqual(state.listPermissionProjects(), [{ project: 'alpha', count: 1 }])

  // GitHub and MCP vault prompts offer "allow all" which grants wildcard access on the project.
  const ghPromise = chat.authorizeVault({ kind: 'vault:github', signature: 'run list', allSignature: '*', title: 'GitHub', text: 'gh run list' })
  await until(() => packets.some(p => p.approvals?.some(a => a.title === 'GitHub')))
  const ghCard = packets.findLast(p => p.approvals?.length).approvals[0]
  assert.deepEqual(ghCard.options.map(o => o.id), ['allow', 'always', 'allow_all', 'deny'])
  await chat.act('answer', { request: ghCard.id, answer: 'allow_all' })
  assert.equal(await ghPromise, true)
  assert.equal(await chat.authorizeVault({ kind: 'vault:github', signature: 'release create', allSignature: '*', title: 'GitHub', text: 'gh release create' }), true)

  const mcpPromise = chat.authorizeVault({ kind: 'vault:mcp', signature: 'n8n:list_workflows', allSignature: 'n8n:*', title: 'MCP · n8n', text: 'list_workflows' })
  await until(() => packets.some(p => p.approvals?.some(a => a.title === 'MCP · n8n')))
  const mcpCard = packets.findLast(p => p.approvals?.length).approvals[0]
  assert.deepEqual(mcpCard.options.map(o => o.id), ['allow', 'always', 'allow_all', 'deny'])
  await chat.act('answer', { request: mcpCard.id, answer: 'allow_all' })
  assert.equal(await mcpPromise, true)
  assert.equal(await chat.authorizeVault({ kind: 'vault:mcp', signature: 'n8n:run_workflow', allSignature: 'n8n:*', title: 'MCP · n8n', text: 'run_workflow' }), true)
  // Different MCP server still prompts.
  const otherMcpPromise = chat.authorizeVault({ kind: 'vault:mcp', signature: 'other:ping', allSignature: 'other:*', title: 'MCP · other', text: 'ping' })
  await until(() => packets.some(p => p.approvals?.some(a => a.title === 'MCP · other')))
  const otherMcpCard = packets.findLast(p => p.approvals?.length).approvals[0]
  await chat.act('answer', { request: otherMcpCard.id, answer: 'deny' })
  assert.equal(await otherMcpPromise, false)

  const revoked = chat.authorizeVault({kind:'vault:secret',signature:'api GET site',title:'Secret · api'})
  chat.policyChanged(['secret:api'],false)
  assert.equal(await revoked,false)

  // Turbo mode skips vault prompts even for unsaved vault requests.
  await chat.act('settings', { kind: 'mode', value: 'turbo' })
  assert.equal(await chat.authorizeVault({ kind: 'vault:secret', signature: 'api GET api.example.com', title: 'Secret · api', text: 'GET https://api.example.com' }), true)
})

test('WebChat supports ping/sync resync and recovers Codex from non-retrying errors, missed turn/completed, and failed interrupts', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-codex-stuck-'))
  let turnSeq = 0
  let readStatus = { turnStatus: 'inProgress', threadStatus: 'active' }
  let failInterrupt = false
  const child = new EventEmitter()
  child.stdout = new PassThrough()
  child.stdin = new PassThrough()
  child.kill = () => { child.stdout.end(); child.emit('close', 0) }
  const send = msg => child.stdout.write(JSON.stringify(msg) + '\n')
  const notify = (method, params) => send({ method, params })
  child.stdin.on('data', data => {
    for (const line of data.toString().trim().split('\n')) {
      const { id, method, params } = JSON.parse(line)
      const reply = result => send({ id, result })
      if (method === 'initialize') reply({})
      else if (method === 'thread/resume') reply({ thread: { id: chatId }, model: 'gpt-test', reasoningEffort: 'medium' })
      else if (method === 'thread/turns/list') reply({ data: [], nextCursor: null })
      else if (method === 'model/list') reply({ data: codexModels })
      else if (method === 'turn/start') {
        const turnId = `turn-${++turnSeq}`
        reply({ turn: { id: turnId, status: 'inProgress' } })
        notify('turn/started', { threadId: chatId, turn: { id: turnId } })
      } else if (method === 'turn/interrupt') {
        if (failInterrupt) send({ id, error: { code: -32000, message: 'Turn already gone' } })
        else reply({})
      } else if (method === 'thread/read') {
        reply({ thread: {
          id: chatId,
          status: { type: readStatus.threadStatus },
          turns: [{ id: `turn-${turnSeq}`, status: readStatus.turnStatus }],
        } })
      }
    }
  })

  const sandbox = { shared: { projects: root }, async metadata() { return [] }, spawnCli: () => child }
  const sessions = new Sessions(sandbox)
  const state = new State(root, root, sandbox, sessions)
  const profile = state.addProfile('codex', 'Codex')
  state.create('alpha', profile.id)
  const chats = new WebChats(sandbox, state)
  t.after(() => {
    chats.close()
    sessions.close()
    state.db.close()
    rmSync(root, { force: true, recursive: true })
  })

  const info = await chats.start(profile, {
    project: 'alpha', writable: true, mode: 'resume', chat: chatId,
    healthCheckIntervalMs: 80, cancelTimeoutMs: 80,
  })
  const chat = chats.get(info.id)
  const packets = []
  const socket = new class extends EventEmitter {
    readyState = 1
    send(msg) { packets.push(JSON.parse(msg)) }
    close() { this.readyState = 3; this.emit('close') }
  }()
  chat.attach(socket)

  // Application-level ping and sync resync work over the chat socket.
  socket.emit('message', Buffer.from(JSON.stringify({ ping: true })), false)
  assert.equal(packets.at(-1).type, 'pong')
  const beforeSync = packets.length
  socket.emit('message', Buffer.from(JSON.stringify({ sync: true })), false)
  assert.equal(packets.length, beforeSync + 1)
  assert.equal(packets.at(-1).full, true)

  // 1. Retrying error keeps working; non-retrying error exits working immediately.
  await chat.act('prompt', { text: 'First turn' })
  await until(() => info.status === 'working' && chat.agent.turn === 'turn-1')
  notify('error', { threadId: chatId, willRetry: true, error: { message: 'Temporary hiccup' } })
  await sleep(30)
  assert.equal(info.status, 'working')
  notify('error', { threadId: chatId, willRetry: false, error: { message: 'Stream terminated' } })
  await until(() => info.status === 'idle')
  await until(() => packets.some(p => p.items?.some(item => item.role === 'error' && item.text === 'Stream terminated')))

  // 2. Missed turn/completed is recovered automatically via thread/read health check.
  readStatus = { turnStatus: 'completed', threadStatus: 'idle' }
  await chat.act('prompt', { text: 'Second turn drops completion' })
  await until(() => info.status === 'working')
  await until(() => info.status === 'idle', 2000)

  // 3. Failed turn/interrupt exits working instead of hanging forever.
  readStatus = { turnStatus: 'inProgress', threadStatus: 'active' }
  failInterrupt = true
  await chat.act('prompt', { text: 'Third turn interrupt fails' })
  await until(() => info.status === 'working' && chat.agent.turn === 'turn-3')
  await chat.act('cancel', {})
  await until(() => info.status === 'idle')
})

test('Antigravity recovers cleanly when session/cancel is ignored or turn stalls silently', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-agy-hang-'))
  let spawnCount = 0
  const capabilities = [], loads = []
  let plugins = [{ id: 'example', mcp: { docs: { url: 'https://example.invalid/tools', eager: true } } }]
  let hangPrompt = true
  const spawnFakeAgy = () => {
    spawnCount++
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stdin = new PassThrough()
    child.kill = () => { child.stdout.end(); child.emit('close', 0) }
    const send = msg => child.stdout.write(JSON.stringify(msg) + '\n')
    const notify = (method, params) => send({ method, params })
    child.stdin.on('data', data => {
      for (const line of data.toString().trim().split('\n')) {
        const { id, method, params } = JSON.parse(line)
        const reply = result => send({ id, result })
        if (method === 'initialize') {
          capabilities.push(params.clientCapabilities)
          reply({ protocolVersion: 1, agentCapabilities: { loadSession: true, mcpCapabilities: { http: true }, promptCapabilities: { image: true } } })
        } else if (method === 'session/load') {
          loads.push(params)
          notify('session/update', { sessionId: chatId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'History Q' } } })
          notify('session/update', { sessionId: chatId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'History A' } } })
          reply({
            models: { availableModels: agyModels, currentModelId: 'gemini-neon-medium' },
            modes: { currentModeId: 'ask', availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'plan', name: 'Plan' }] },
          })
        } else if (method === 'session/set_mode' || method === 'session/set_model') {
          reply({})
        } else if (method === 'session/prompt') {
          if (hangPrompt) continue // Intentionally hang without responding to session/prompt or session/cancel!
          notify('session/update', { sessionId: chatId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Recovered reply' } } })
          reply({ stopReason: 'end_turn' })
        }
      }
    })
    return child
  }

  const sandbox = { shared: { projects: root, pluginIndex: { activePlugins: () => plugins } }, async metadata() { return [] }, spawnCli: spawnFakeAgy }
  const sessions = new Sessions(sandbox)
  const state = new State(root, root, sandbox, sessions)
  const profile = state.addProfile('antigravity', 'Agy')
  state.create('alpha', profile.id)
  const chats = new WebChats(sandbox, state)
  t.after(() => {
    chats.close()
    sessions.close()
    state.db.close()
    rmSync(root, { force: true, recursive: true })
  })

  const info = await chats.start(profile, {
    project: 'alpha', writable: true, mode: 'resume', chat: chatId,
    cancelTimeoutMs: 60, turnStallTimeoutMs: 120,
  })
  const chat = chats.get(info.id)
  const packets = []
  const socket = new class extends EventEmitter {
    readyState = 1
    send(msg) { packets.push(JSON.parse(msg)) }
    close() { this.readyState = 3; this.emit('close') }
  }()
  chat.attach(socket)
  await chat.act('settings', { kind: 'mode', value: 'turbo' })

  // 1. User cancels a hung Antigravity prompt: exits working, restarts ACP silently, keeps turbo, and next prompt works.
  await chat.act('prompt', { text: 'Hung prompt 1' })
  await until(() => info.status === 'working')
  await chat.act('cancel', {})
  await until(() => info.status === 'idle', 2000)
  assert.equal(socket.readyState, 1)
  hangPrompt = false
  await chat.act('prompt', { text: 'After cancel recovery' })
  await until(() => packets.some(p => p.items?.some(item => item.role === 'agent' && item.text === 'Recovered reply')), 2000)
  await until(() => info.status === 'idle')
  assert.equal(spawnCount, 2)
  assert.equal(chat.agent.turbo, true)
  assert.deepEqual(capabilities[1], capabilities[0])
  assert.deepEqual(capabilities[1].elicitation, { form: {} })
  assert.deepEqual(loads[1], loads[0])
  assert.deepEqual(loads[1]._meta.antigravity.eagerMcpServers, ['utaru-plugin-example-docs'])

  // Verify replay during restart did not duplicate initial history messages.
  socket.emit('message', Buffer.from(JSON.stringify({ sync: true })), false)
  const fullItems = packets.at(-1).items
  assert.equal(fullItems.filter(item => item.role === 'user' && item.text === 'History Q').length, 1)

  // 2. Silent stall timeout without user cancel also finishes with error and recovers ACP.
  plugins = []
  hangPrompt = true
  await chat.act('prompt', { text: 'Silent stall prompt' })
  await until(() => info.status === 'working')
  await until(() => info.status === 'idle', 2000)
  await until(() => packets.some(p => p.items?.some(item => item.role === 'error')))
  assert.equal(socket.readyState, 1)
  hangPrompt = false
  await chat.act('prompt', { text: 'After stall recovery' })
  await until(() => info.status === 'idle', 2000)
  assert.equal(spawnCount, 3)
  assert.deepEqual(loads[2].mcpServers, [])
  assert.equal(loads[2]._meta, undefined)
})

test('new Codex and Antigravity chats default to automatic approval mode and still allow switching', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-default-auto-'))
  const agySetModes = []
  const spawnCli = profile => {
    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.kill = () => { child.emit('close', 0, null) }
    const send = msg => child.stdout.write(JSON.stringify(msg) + '\n')
    child.stdin.on('data', data => {
      for (const line of data.toString().trim().split('\n')) {
        const { id, method, params } = JSON.parse(line)
        const reply = result => send({ id, result })
        if (profile.provider === 'codex') {
          if (method === 'initialize') reply({ userAgent: 'codex' })
          else if (method === 'thread/start') reply({ thread: { id: chatId }, model: 'gpt-test', reasoningEffort: 'medium' })
          else if (method === 'model/list') reply({ data: codexModels })
          else if (method === 'turn/start') reply({ turn: { id: 'turn1' } })
        } else {
          if (method === 'initialize') {
            reply({ protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } })
          } else if (method === 'session/new') {
            reply({
              sessionId: chatId,
              models: { availableModels: agyModels, currentModelId: 'gemini-neon-medium' },
              modes: {
                currentModeId: 'ask',
                availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'auto', name: 'Auto' }, { id: 'plan', name: 'Plan' }],
              },
            })
          } else if (method === 'session/prompt') {
            reply({ stopReason: 'end_turn' })
          } else if (method === 'session/set_mode') {
            agySetModes.push(params.modeId)
            reply({})
          }
        }
      }
    })
    return child
  }
  const sandbox = { shared: { projects: root }, async metadata() { return [] }, spawnCli }
  const sessions = new Sessions(sandbox)
  const state = new State(root, root, sandbox, sessions)
  const codexProfile = state.addProfile('codex', 'Codex')
  const agyProfile = state.addProfile('antigravity', 'Agy')
  state.create('p-codex', codexProfile.id)
  state.create('p-agy', agyProfile.id)
  const chats = new WebChats(sandbox, state)
  t.after(() => {
    chats.close()
    sessions.close()
    state.db.close()
    rmSync(root, { force: true, recursive: true })
  })

  const openAndReadSettings = async (profile, project) => {
    const info = await chats.start(profile, { project, writable: true, mode: 'new' })
    const session = chats.get(info.id)
    const packets = []
    session.attach({ readyState: 1, send: msg => packets.push(JSON.parse(msg)), close() {}, on() {} })
    return { info, session, packets }
  }

  const codexNew = await openAndReadSettings(codexProfile, 'p-codex')
  assert.equal(codexNew.packets[0].settings.mode.current, 'auto-review')
  assert.equal(state.chatSettings({ profile: codexProfile.id, chat: chatId })?.mode, 'auto-review')
  await codexNew.session.act('settings', { kind: 'mode', value: 'ask' })
  assert.equal(state.chatSettings({ profile: codexProfile.id, chat: chatId })?.mode, 'ask')

  const agyNew = await openAndReadSettings(agyProfile, 'p-agy')
  assert.equal(agyNew.packets[0].settings.mode.current, 'auto')
  assert.deepEqual(agySetModes, ['auto'])
  assert.equal(state.chatSettings({ profile: agyProfile.id, chat: chatId })?.mode, 'auto')
  await agyNew.session.act('settings', { kind: 'mode', value: 'plan' })
  assert.equal(state.chatSettings({ profile: agyProfile.id, chat: chatId })?.mode, 'plan')

  for (const { session, info } of [codexNew, agyNew]) {
    const title = () => state.db.prepare('SELECT title FROM chat_auto_titles WHERE profile = ? AND conversation = ?')
      .get(info.profile, chatId)?.title
    await session.act('prompt', { text: '  Привет\n  👩‍💻1234567890' })
    await until(() => title(), 2000)
    assert.equal(title(), 'Привет 👩‍💻1234567')
    state.saveAutomaticTitle(info, 'Follow-up')
    assert.equal(title(), 'Привет 👩‍💻1234567')
  }
  const manual = 'My manually written title'
  sandbox.metadata = async (_, action) => action === 'chat-title' ? 1 :
    [{ project: 'p-codex', id: chatId, title: manual }]
  const visible = async () => (await state.list()).projects.find(p => p.name === 'p-codex').chats[0].title
  assert.equal(await visible(), 'Привет 👩‍💻1234567')
  await state.editChat('chat-title', { project: 'p-codex', profile: codexProfile.id, id: chatId, title: manual })
  assert.equal(await visible(), manual)
})

test('preserves upload image previews in Codex items and Antigravity history replay', async t => {
  const project = 'Planlet (аналог Planify)'
  const pngPath = `/uploads/${project}/изображение (13).png`
  const jpgPath = `/uploads/${project}/photo "1".jpg`
  const expectedPngUrl = `/api/uploads/${encodeURIComponent(project)}/${encodeURIComponent('изображение (13).png')}`
  const expectedJpgUrl = `/api/uploads/${encodeURIComponent(project)}/${encodeURIComponent('photo "1".jpg')}`
  const sampleData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0uUAAAAASUVORK5CYII='

  // Codex prefers lightweight /api/uploads/ URLs over inline data: URLs and handles escaped quotes.
  const codexItem = CodexChat.prototype.item.call(
    { context: { info: { project } } },
    {
      id: 'u1',
      type: 'userMessage',
      content: [
        { type: 'text', text: `${JSON.stringify('изображение.png')} → ${JSON.stringify(pngPath)}\n${JSON.stringify('photo "1".jpg')} → ${JSON.stringify(jpgPath)}` },
        { type: 'image', url: `data:image/png;base64,${sampleData}` },
        { type: 'image', url: `data:image/jpeg;base64,${sampleData}` },
      ],
    },
  )
  assert.deepEqual(codexItem.files, [
    { type: 'image', name: 'изображение.png', url: expectedPngUrl },
    { type: 'image', name: 'photo "1".jpg', url: expectedJpgUrl },
  ])

  // Codex still falls back to inline data: URL when no upload path is present in text.
  const codexInline = CodexChat.prototype.item.call(
    { context: { info: { project } } },
    {
      id: 'u2',
      type: 'userMessage',
      content: [{ type: 'image', url: `data:image/png;base64,${sampleData}` }],
    },
  )
  assert.deepEqual(codexInline.files, [{ type: 'image', url: `data:image/png;base64,${sampleData}` }])

  // Antigravity history replay keeps all /api/uploads/ previews even across split text chunks
  // and trailing image chunks with empty/missing data.
  const root = mkdtempSync(join(tmpdir(), 'utaru-replay-img-'))
  const child = new EventEmitter()
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.kill = () => { child.emit('close', 0, null) }
  const send = msg => child.stdout.write(JSON.stringify(msg) + '\n')
  child.stdin.on('data', data => {
    for (const line of data.toString().trim().split('\n')) {
      const { id, method } = JSON.parse(line)
      if (method === 'initialize') {
        send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } } })
      } else if (method === 'session/load') {
        const line1 = `${JSON.stringify('изображение.png')} → ${JSON.stringify(pngPath)}\n`
        const line2 = `${JSON.stringify('photo "1".jpg')} → ${JSON.stringify(jpgPath)}`
        const full = line1 + line2
        const splitAt = Math.floor(full.length / 2)
        send({ method: 'session/update', params: { sessionId: chatId, update: { sessionUpdate: 'user_message_chunk', messageId: 'm1', content: { type: 'text', text: full.slice(0, splitAt) } } } })
        send({ method: 'session/update', params: { sessionId: chatId, update: { sessionUpdate: 'user_message_chunk', messageId: 'm1', content: { type: 'text', text: full.slice(splitAt) } } } })
        send({ method: 'session/update', params: { sessionId: chatId, update: { sessionUpdate: 'user_message_chunk', messageId: 'm1', content: { type: 'image', mimeType: 'image/png', data: '' } } } })
        send({ method: 'session/update', params: { sessionId: chatId, update: { sessionUpdate: 'user_message_chunk', messageId: 'm1', content: { type: 'image', mimeType: 'image/jpeg' } } } })
        for (const mimeType of ['image/png', 'image/jpeg']) {
          send({ method: 'session/update', params: { sessionId: chatId, update: { sessionUpdate: 'agent_message_chunk',
            messageId: 'm2', content: { type: 'image', mimeType, data: sampleData } } } })
        }
        send({ id, result: { sessionId: chatId, models: { availableModels: agyModels, currentModelId: 'gemini-neon-medium' }, modes: { currentModeId: 'auto', availableModes: [{ id: 'auto', name: 'Auto' }] } } })
      }
    }
  })
  const sandbox = { shared: { projects: root }, async metadata() { return [] }, spawnCli: () => child }
  const sessions = new Sessions(sandbox)
  const state = new State(root, root, sandbox, sessions)
  const profile = state.addProfile('antigravity', 'Agy')
  state.create(project, profile.id)
  const chats = new WebChats(sandbox, state)
  t.after(() => {
    chats.close()
    sessions.close()
    state.db.close()
    rmSync(root, { force: true, recursive: true })
  })
  const info = await chats.start(profile, { project, writable: true, mode: 'resume', chat: chatId })
  const packets = []
  chats.get(info.id).attach({ readyState: 1, send: msg => packets.push(JSON.parse(msg)), close() {}, on() {} })
  const userItem = packets[0].items.find(item => item.role === 'user')
  assert.equal(packets[0].items.find(item => item.role === 'agent').files.length, 2)
  assert.deepEqual(userItem.files, [
    { type: 'image', name: 'изображение.png', url: expectedPngUrl },
    { type: 'image', name: 'photo "1".jpg', url: expectedJpgUrl },
  ])
})

test('editing a paginated Codex request reverts the provider turn before resubmitting', async t => {
  const { child, calls } = fixture('codex', { paginated: true })
  const chats = new WebChats({ shared: { projects: '/projects' }, spawnCli: () => child }, { markChatRead() {} })
  t.after(() => chats.close())
  const info = await chats.start({ id: 'a', provider: 'codex' }, { project: 'fixture', mode: 'resume', chat: chatId })
  const chat = chats.get(info.id)
  const edit = { itemId: 'old-user', latest: 'old-answer', text: 'Updated' }
  await assert.rejects(chat.act('edit', { ...edit, latest: 'unseen' }), { code: 'UTR-338' })
  await assert.rejects(chat.act('edit', { ...edit, text: '' }), { code: 'UTR-245' })
  assert.ok(!calls.some(call => call.method === 'thread/revert'))
  await chat.act('edit', edit)
  await until(() => info.status === 'waiting' || chat.info.status === 'waiting')
  const reverted = calls.findIndex(call => call.method === 'thread/revert')
  assert.deepEqual(calls[reverted].params, { threadId: chatId, beforeTurnId: 'old-turn' })
  assert.equal(calls[reverted + 1].method, 'turn/start')
  assert.equal(calls[reverted + 1].params.input[0].text, 'Updated')
  await assert.rejects(chat.act('edit', edit), { code: 'UTR-249' })
})

test('Codex edits check blockers before reverting and hold the web session until the new prompt is accepted', async t => {
  const { child, calls } = fixture('codex', { paginated: true })
  const sandbox = { shared: { projects: '/projects' }, spawnCli: () => child }
  const sessions = new Sessions(sandbox)
  t.after(() => sessions.close())
  let bot = { policy: 'wait' }
  const chats = sessions.web = new WebChats(sandbox, { bots: { running: () => bot } })
  const profile = { id: 'a', provider: 'codex' }
  const info = await chats.start(profile, { project: 'fixture', mode: 'resume', chat: chatId })
  const chat = chats.get(info.id)
  const edit = { itemId: 'old-user', latest: 'old-answer', text: 'Replacement' }
  await assert.rejects(chat.act('edit', edit), { code: 'UTR-602' })
  assert.ok(!calls.some(call => call.method === 'thread/revert'))
  bot = null
  const revert = Promise.withResolvers()
  const start = Promise.withResolvers()
  t.mock.method(chat.agent, 'revert', () => revert.promise)
  t.mock.method(chat.agent.rpc, 'request', (method, params) => {
    assert.equal(method, 'turn/start')
    assert.equal(params.input[0].text, edit.text)
    return start.promise
  })
  const result = chat.act('edit', edit)
  await until(() => chat.agent.revert.mock.callCount())
  await assert.rejects(sessions.switchChat(info.id, profile, 'cli'), { code: 'UTR-249' })
  revert.resolve(null)
  await until(() => chat.agent.rpc.request.mock.callCount())
  assert.equal(chat.editing, true)
  start.reject(new Error('Rejected by provider'))
  await assert.rejects(result, { code: 'UTR-680' })
  assert.equal(chat.editing, false)
  assert.equal(info.view, 'utaru')
  assert.equal(info.status, 'idle')
})

test('Codex edits and forks use provider turn IDs for live messages and saved history', async t => {
  const { child } = fixture('codex', { paginated: true })
  const chats = new WebChats({ shared: { projects: '/projects' }, spawnCli: () => child }, {})
  t.after(() => chats.close())
  const info = await chats.start({ id: 'a', provider: 'codex' }, { project: 'fixture', mode: 'resume', chat: chatId })
  const chat = chats.get(info.id)
  const agent = chat.agent
  t.mock.method(agent, 'fork', async id => id)
  assert.equal((await chat.act('fork', { itemId: 'old-answer' })).chat, 'old-turn')
  agent.event('turn/started', { threadId: chatId, turn: { id: 'provider-turn' } })
  const params = { threadId: chatId, turnId: 'provider-turn' }
  agent.event('item/completed', { ...params, item: { id: 'q', type: 'userMessage', content: [{ type: 'text', text: 'Hi' }] } })
  agent.event('item/agentMessage/delta', { ...params, itemId: 'a', delta: 'Hello' })
  agent.event('turn/completed', { threadId: chatId, turn: { id: params.turnId, status: 'completed' } })
  assert.equal((await chat.act('fork', { itemId: 'a' })).chat, 'provider-turn')
  const latest = chat.snapshot().items.at(-1).id
  t.mock.method(agent, 'revert', async () => { throw new Error('Rejected') })
  await assert.rejects(chat.act('edit', { itemId: 'q', latest, text: 'New' }), { code: 'UTR-337' })
  assert.deepEqual(agent.revert.mock.calls[0].arguments, ['provider-turn'])
  assert.equal(chat.snapshot().items.find(item => item.id === 'q').text, 'Hi')
})

test('nonblocking Codex questions survive completion until answered without starting a fake turn', async t => {
  const { child, calls } = fixture('codex')
  const chats = new WebChats({ shared: { projects: '/projects' }, spawnCli: () => child }, { markChatRead() {} })
  t.after(() => chats.close())
  const info = await chats.start({ id: 'a', provider: 'codex' }, { project: 'fixture', mode: 'resume', chat: chatId })
  const chat = chats.get(info.id)
  chat.working()
  chat.agent.request('item/tool/requestUserInput', { threadId: chatId, isBlocking: false,
    questions: [{ id: 'choice', question: 'Continue?', options: [{ label: 'Yes', description: 'Proceed' }] }] }, 100)
  chat.finish(true)
  await chat.act('answer', { request: '100', answer: { choice: 'Yes' } })
  assert.equal(chat.info.status, 'idle')
  assert.deepEqual(calls.at(-1).result, { answers: { choice: { answers: ['Yes'] } } })
})

test('Antigravity ACP advertises form elicitation and handles structured questions, multi-select, and cancel', async t => {
  const { child, calls } = fixture('antigravity')
  const chats = new WebChats({ shared: { projects: '/projects' }, spawnCli: () => child }, { markChatRead() {} })
  t.after(() => chats.close())
  const info = await chats.start({ id: 'a', provider: 'antigravity' }, { project: 'fixture', mode: 'resume', chat: chatId })
  const chat = chats.get(info.id)
  const initCall = calls.find(c => c.method === 'initialize')
  assert.deepEqual(initCall.params.clientCapabilities.elicitation, { form: {} })

  chat.working()
  chat.agent.request('elicitation/create', {
    sessionId: chatId,
    mode: 'form',
    message: 'Pick deployment options',
    requestedSchema: {
      type: 'object',
      properties: {
        env: { type: 'string', title: 'Environment', oneOf: [{ const: 'prod', title: 'Production', description: 'Live' }, { const: 'dev', title: 'Dev' }] },
        features: { type: 'array', title: 'Features', items: { enum: ['metrics', 'traces'] } },
        confirm: { type: 'boolean', title: 'Proceed?' },
        note: { type: 'string', title: 'Optional note' },
      },
      required: ['env', 'features', 'confirm'],
    },
  }, 201)
  await chat.act('answer', { request: '201', answer: { env: 'prod', features: ['metrics', 'traces'], confirm: 'true', note: '' } })
  assert.deepEqual(calls.at(-1).result, { action: 'accept', content: { env: 'prod', features: ['metrics', 'traces'], confirm: true } })

  chat.agent.request('elicitation/create', {
    sessionId: chatId,
    mode: 'form',
    message: 'Pick one',
    requestedSchema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] },
  }, 202)
  await chat.act('answer', { request: '202', answer: '__cancel__' })
  assert.deepEqual(calls.at(-1).result, { action: 'cancel' })
})

test('only explicit quota failures identify exhausted usage in task alerts', async t => {
  const { child } = fixture('codex')
  const events = []
  const chats = new WebChats({ shared: { projects: '/projects' }, spawnCli: () => child },
    { onChatNotification: event => events.push(event) })
  t.after(() => chats.close())
  const info = await chats.start({ id: 'a', provider: 'codex' }, { project: 'fixture', mode: 'resume', chat: chatId })
  const chat = chats.get(info.id)
  for (const [message, codexErrorInfo, expected] of [
    ['You have hit your weekly usage limit', undefined, '1w'],
    ['Please try later', 'usageLimitExceeded', null],
    ['HTTP 429 Too Many Requests', undefined, undefined],
  ]) {
    chat.working()
    chat.agent.event('turn/completed', { threadId: chatId, turn: { status: 'failed', error: { message, codexErrorInfo } } })
    assert.equal(events.at(-1).exhausted?.label, expected)
    assert.equal(events.at(-1).event, 'failed')
  }
})

test('selected skills must be shared and reach Codex as native skill inputs', async t => {
  const { child, calls } = fixture('codex')
  const skill = { name: 'review', path: '/skills/shared/SKILL.md' }
  const shared = { projects: '/projects', skillIndex: { list: async () => [skill] } }
  const chats = new WebChats({ shared, spawnCli: () => child }, { markChatRead() {} })
  t.after(() => chats.close())
  const info = await chats.start({ id: 'a', provider: 'codex' }, { project: 'fixture', mode: 'resume', chat: chatId })
  const chat = chats.get(info.id)
  await assert.rejects(chat.act('prompt', { text: '', skills: ['/other/SKILL.md'] }), { code: 'UTR-339' })
  await chat.act('prompt', { text: 'Read this', skills: [skill.path, skill.path] })
  await until(() => chat.info.status === 'waiting')
  assert.deepEqual(calls.find(c => c.method === 'turn/start').params.input, [
    { type: 'text', text: '$review\nRead this', text_elements: [] }, { type: 'skill', ...skill },
  ])
})

test('terminal completion forwards quota failures without exposing provider messages or matching ordinary replies', t => {
  const dir = mkdtempSync(join(tmpdir(), 'utaru-hooks-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  function stop(payload) {
    execFileSync('python3', ['scripts/session-hook.py', 'event', 'Stop'], {
      env: { ...process.env, XDG_RUNTIME_DIR: dir, UTARU_SESSION_ID: chatId },
      input: JSON.stringify({ session_id: chatId, ...payload }),
    })
    return JSON.parse(readFileSync(join(dir, chatId + '.completed'), 'utf8'))
  }
  assert.equal(stop({ last_assistant_message: 'quota exceeded' }).quota, undefined)
  const failure = stop({ error: { code: 'usage_limit_exceeded', message: 'weekly quota, private detail' } })
  assert.equal(failure.quota, '1w')
  assert.doesNotMatch(JSON.stringify(failure), /private detail/)
})

test('Codex keeps every answer image and renders attachment metadata separately from user prose', async () => {
  const { CodexChat, userPresentation } = await import('../scripts/chat-providers.mjs')
  const item = input => CodexChat.prototype.item.call({ context: { info: { project: 'alpha' } } }, { id: 'm', ...input })
  const message = item({ type: 'agentMessage', content: [
    { type: 'text', text: 'Result' }, { type: 'image', url: 'data:image/png;base64,AAAA' },
    { type: 'localImage', path: '/projects/alpha/a b.png' },
    { type: 'localImage', path: '/shared/public/a b.png' },
  ] })
  assert.equal(message.text, 'Result')
  assert.deepEqual(message.files.map(file => file.url), ['data:image/png;base64,AAAA', '/projects/alpha/a%20b.png', '/shared/public/a%20b.png'])
  const manifest = '"debug.txt" → "/uploads/alpha/debug (1).txt"\n\n' + 'debug.txt:\n' + 'long contents\n'.repeat(7000)
  const user = item({ type: 'userMessage', content: [
    { type: 'text', text: '$review\nRead\n\n' + manifest }, { type: 'skill', name: 'review', path: '/skills/review/SKILL.md' },
  ] })
  assert.deepEqual(user, { role: 'user', text: 'Read', files: [
    { type: 'file', name: 'debug.txt', url: '/uploads/alpha/debug%20(1).txt' },
  ], skills: ['review'] })
  assert.deepEqual(userPresentation('alpha', 'Use skill "review" from "/skills/review/SKILL.md"\nRead\n\n' + manifest), user)
  assert.equal(userPresentation('beta', manifest).text, manifest)
  assert.equal(userPresentation('alpha', 'debug.txt:\nDo not hide me').text, 'debug.txt:\nDo not hide me')
})

function packetsFor(chat) {
  const packets = []
  chat.attach(new class extends EventEmitter {
    readyState = 1
    send(value) { packets.push(JSON.parse(value)) }
    close() { this.readyState = 3; this.emit('close') }
  }())
  return packets
}

test('editing a queued turn keeps its order, skills and range, and restart waits for manual resume', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-queue-'))
  let rpc = fixture('codex')
  const skill = { name: 'review', path: '/skills/review/SKILL.md' }
  const saved = []
  const sandbox = { shared: { projects: root, skillIndex: { list: async () => [skill] },
    uploads: { save(project, files) {
      saved.push(...files.map(f => f.name))
      return files.map(f => '/uploads/' + project + '/' + f.name)
    } } }, spawnCli: () => rpc.child }
  const sessions = new Sessions(sandbox)
  let state = new State(root, root, sandbox, sessions)
  const owner = state.addProfile('codex', 'Test')
  state.create('fixture', owner.id)
  let chats = new WebChats(sandbox, state)
  t.after(() => {
    chats.close()
    sessions.close()
    state.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const open = async () => chats.get((await chats.start(owner, { project: 'fixture', mode: 'resume', chat: chatId })).id)
  let chat = await open()
  await chat.act('prompt', { text: 'first' })
  await until(() => chat.info.status === 'waiting')
  const file = { name: 'sample.ods', kind: 'file', range: 'Data!A1:C3', data: 'YWJj' }
  await chat.act('prompt', { text: 'second', queue: true, files: [file], skills: [skill.path] })
  await chat.act('prompt', { text: 'third', queue: true })
  const [first, third] = state.readQueue(chat.info)
  const draft = await chat.act('get-queued', { itemId: first.id })
  assert.equal(draft.resume, true)
  assert.equal(draft.skills[0].name, 'review')
  await chat.act('answer', { request: 'approval', answer: 'accept' })
  await until(() => chat.info.status === 'idle')
  await chat.act('edit-queued', { itemId: first.id, files: draft.files, skills: [skill.path], text: 'changed' })
  await assert.rejects(chat.act('send-queued', { itemId: first.id }), { code: 'UTR-659' })
  assert.deepEqual(state.readQueue(chat.info).map(item => item.text), ['changed', 'third'])
  assert.deepEqual(state.readQueue({ ...chat.info, project: 'other' }), [])
  assert.deepEqual(saved, [])
  chats.close()
  state.db.close()
  state = new State(root, root, sandbox, sessions)
  chats = new WebChats(sandbox, state)
  rpc = fixture('codex')
  chat = await open()
  assert.equal(packetsFor(chat)[0].queuePaused, true)
  assert.deepEqual(saved, [])
  await chat.act('resume-queue', {})
  await until(() => chat.info.status === 'waiting')
  assert.deepEqual(saved, [file.name])
  const input = rpc.calls.find(c => c.method === 'turn/start').params.input
  assert.ok(input.some(block => block.type === 'skill' && block.path === skill.path))
  const presented = userPresentation('fixture', input[0].text, [], [skill])
  assert.equal(presented.text, 'changed')
  assert.equal(presented.files[0].range, file.range)
  assert.equal(presented.files[0].url, '/uploads/fixture/sample.ods')
  await chat.act('send-queued', { itemId: third.id })
  assert.equal(rpc.calls.filter(c => c.method === 'turn/steer').length, 1)
  assert.deepEqual(state.readQueue(chat.info), [])
})

test('AGY urgent sends require the current turn, skip the line and retain other messages on stop', async t => {
  const rpc = fixture('antigravity')
  const chats = new WebChats({ shared: { projects: '/projects' }, spawnCli: () => rpc.child }, {})
  t.after(() => chats.close())
  const info = await chats.start({ id: 'a', provider: 'antigravity' }, { project: 'p', mode: 'resume', chat: chatId })
  const chat = chats.get(info.id)
  const packets = packetsFor(chat)
  await chat.act('prompt', { text: 'original' })
  await until(() => info.status === 'waiting')
  await chat.act('prompt', { text: 'later' })
  await chat.act('prompt', { text: 'urgent' })
  await until(() => packets.at(-1).queued?.length === 2)
  const { turnId, queued } = packets.at(-1)
  assert.equal(queued[1].interrupt, true)
  const itemId = queued[1].id
  await assert.rejects(chat.act('send-queued', { itemId, interrupt: true, turnId: 'stale' }), { code: 'UTR-659' })
  await chat.act('send-queued', { itemId, interrupt: true, turnId })
  await until(() => rpc.calls.filter(c => c.method === 'session/prompt').length === 2)
  assert.equal(rpc.calls.findLast(c => c.method === 'session/prompt').params.prompt[0].text, 'urgent')
  const editing = queued[0].id
  const draft = await chat.act('get-queued', { itemId: editing })
  assert.equal(draft.resume, true)
  await chat.act('cancel', {})
  await until(() => info.status === 'idle')
  await chat.act('resume-queue', { itemId: editing })
  await chat.act('edit-queued', { itemId: editing, text: draft.text, resume: true })
  await until(() => packets.at(-1).queuePaused && packets.at(-1).queued[0]?.id !== editing)
  assert.equal(info.status, 'idle')
  assert.deepEqual(packets.at(-1).queued.map(item => item.text), ['later'])
})

for (const provider of ['antigravity', 'codex']) {
  test(provider + ' keeps the command and its timer while waiting for a quiet build', async t => {
    const rpc = fixture(provider)
    const chats = new WebChats({ shared: { projects: '/projects' }, spawnCli: () => rpc.child }, {})
    t.after(() => chats.close())
    const info = await chats.start({ id: 'owner', provider }, { project: 'p', mode: 'resume', chat: chatId })
    const chat = chats.get(info.id)
    const phase = () => chat.statusSummary().phase
    const command = 'gh run watch 123'
    const probes = []
    chat.agent.rpc.request = async (method, params) => {
      probes.push({ method, params })
      if (probes.length === 1) throw Object.assign(new Error('Delayed response'), { code: 'ETIMEDOUT' })
      if (method === 'session/list') return { sessions: [{ sessionId: chatId }] }
      return { thread: { status: { type: 'active' }, turns: [{ id: 'turn1', status: 'inProgress' }] } }
    }
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() })
    const wait = async () => {
      t.mock.timers.tick(45_000)
      await new Promise(resolve => setImmediate(resolve))
    }
    const action = started => provider === 'codex'
      ? chat.agent.event(started ? 'item/started' : 'item/completed', {
        threadId: chatId, item: { id: 'exec', type: 'commandExecution', command },
      })
      : chat.agent.event('session/update', { sessionId: chatId, update: {
        sessionUpdate: started ? 'tool_call' : 'tool_call_update', toolCallId: 'exec',
        kind: 'execute', title: command, status: started ? 'in_progress' : 'completed',
      } })
    if (provider === 'codex') chat.agent.event('turn/started', { threadId: chatId, turn: { id: 'turn1' } })
    else chat.working()
    action(true)
    const original = phase()
    assert.equal(original.kind, 'command')
    for (let i = 0; i < 22; i++) {
      await wait()
      assert.equal(info.status, 'working')
      assert.deepEqual(phase(), original)
    }
    assert.ok(probes.length > 1)
    assert.deepEqual(probes[0], provider === 'codex'
      ? { method: 'thread/read', params: { threadId: chatId, includeTurns: true } }
      : { method: 'session/list', params: { cwd: '/projects/p' } })
    action(false)
    assert.equal(phase().kind, 'thinking')
    const count = probes.length
    await wait()
    assert.equal(phase().kind, 'silent')
    if (provider === 'antigravity') assert.equal(probes.length, count)
    chat.touch()
    assert.equal(phase().kind, 'thinking')
    chat.finish(true)
    assert.equal(phase(), null)
  })

  test(provider + ' still stops an unresponsive command when no probe confirms the session', async t => {
    const rpc = fixture(provider)
    const chats = new WebChats({ shared: { projects: '/projects' }, spawnCli: () => rpc.child }, {})
    t.after(() => chats.close())
    const info = await chats.start({ id: 'owner', provider }, { project: 'p', mode: 'resume', chat: chatId })
    const chat = chats.get(info.id)
    chat.agent.rpc.request = async () => {
      if (provider === 'antigravity') return { sessions: [{ sessionId: 'other' }] }
      throw Object.assign(new Error('No response'), { code: 'ETIMEDOUT' })
    }
    let recoveries = 0
    chat.agent.recoverAfterHang = async () => { recoveries++; return true }
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() })
    chat.working()
    chat.setPhase('command', 'gh run watch 123')
    for (let i = 0; i < 20; i++) {
      assert.equal(info.status, 'working')
      t.mock.timers.tick(45_000)
      await new Promise(resolve => setImmediate(resolve))
    }
    assert.equal(info.status, 'idle')
    assert.equal(chat.statusSummary().phase.kind, 'error')
    assert.equal(recoveries, 1)
  })
}

test('a late Codex health reply cannot finish the next turn', async t => {
  const rpc = fixture('codex')
  const chats = new WebChats({ shared: { projects: '/projects' }, spawnCli: () => rpc.child }, {})
  t.after(() => chats.close())
  const info = await chats.start({ id: 'owner', provider: 'codex' }, { project: 'p', mode: 'resume', chat: chatId })
  const { agent } = chats.get(info.id)
  const reply = Promise.withResolvers()
  agent.rpc.request = () => reply.promise
  agent.event('turn/started', { threadId: chatId, turn: { id: 'first' } })
  const probe = agent.checkTurnHealth()
  agent.event('turn/completed', { threadId: chatId, turn: { id: 'first', status: 'completed' } })
  agent.event('turn/started', { threadId: chatId, turn: { id: 'next' } })
  reply.resolve({ thread: { status: { type: 'idle' } } })
  await probe
  assert.equal(info.status, 'working')
  assert.equal(agent.turn, 'next')
})

test('live subagent events, provider silence, retries and quota remain distinct', async t => {
  const rpc = fixture('codex')
  const chats = new WebChats({ shared: { projects: '/projects' }, spawnCli: () => rpc.child }, {})
  t.after(() => chats.close())
  const info = await chats.start({ id: 'owner', provider: 'codex' },
    { project: 'p', mode: 'resume', chat: chatId, healthCheckIntervalMs: 50 })
  const chat = chats.get(info.id)
  const event = (method, params) => chat.agent.event(method, { threadId: chatId, ...params })
  event('turn/started', { turn: { id: 'turn1' } })
  event('item/started', { item: { id: 'exec', type: 'commandExecution', command: 'pwd' } })
  assert.equal(chat.statusSummary().phase.kind, 'command')
  event('item/started', { item: { id: 'tool', type: 'collabAgentToolCall', tool: 'spawnAgent',
    prompt: 'Check the tests', receiverThreadIds: ['child'], agentsStates: { child: { status: 'running' } } } })
  assert.equal(chat.statusSummary().agents[0].task, 'Check the tests')
  event('thread/status/changed', { threadId: 'child', status: { type: 'active', activeFlags: ['waitingOnApproval'] } })
  assert.equal(chat.statusSummary().agents[0].status, 'waiting')
  event('item/completed', { item: { id: 'wait', type: 'collabAgentToolCall', tool: 'wait',
    agentsStates: { child: { status: 'completed', message: 'All passed' } } } })
  assert.equal(chat.statusSummary().agents[0].result, 'All passed')
  chat.agent.checkTurnHealth = () => chat.providerAlive()
  await until(() => chat.statusSummary().phase?.kind === 'silent')
  event('error', { willRetry: true })
  assert.equal(chat.statusSummary().phase.kind, 'retry')
  event('error', { willRetry: false, error: { message: 'quota_exhausted' } })
  assert.equal(chat.statusSummary().phase.kind, 'quota')
  assert.equal(info.status, 'idle')
})

test('attachment ranges reject control characters and unsupported types', () => {
  for (const [name, range] of [['doc.pdf', '1\n2'], ['sample.zip', '3'], ['text.odt', 'a'.repeat(121)]]) {
    assert.throws(() => promptInput({ files: [{ name, kind: 'file', data: 'YWJj', range }] }, { text: true }), { code: 'UTR-660' })
  }
})

test('AGY child activity stays with its root and tool updates preserve subagent metadata', async t => {
  const rpc = fixture('antigravity')
  const chats = new WebChats({ shared: { projects: '/projects' }, spawnCli: () => rpc.child }, {})
  t.after(() => chats.close())
  const info = await chats.start({ id: 'a', provider: 'antigravity' }, { project: 'p', mode: 'resume', chat: chatId })
  const chat = chats.get(info.id)
  const id = '224ca936-cfed-4756-81fb-254024d2a713'
  chat.childStatus({ parent: 'other', id, status: 'working' })
  assert.equal(chat.statusSummary().agents.length, 0)
  chat.childStatus({ parent: chatId, id, status: 'working' })
  const update = value => chat.agent.event('session/update', { sessionId: chatId,
    update: { toolCallId: 'call', ...value } })
  update({ sessionUpdate: 'tool_call', title: 'delegate', status: 'in_progress',
    _meta: { antigravity: { subagent: { id, name: 'Lin', role: 'reviewer', task: 'Review' } } } })
  update({ sessionUpdate: 'tool_call_update', status: 'completed', rawOutput: { result: 'Done' } })
  const { agents } = chat.statusSummary()
  assert.equal(agents.length, 1)
  assert.deepEqual([agents[0].title, agents[0].role, agents[0].result, agents[0].status], ['Lin', 'reviewer', 'Done', 'completed'])
})

function previewSocket() {
  const socket = new EventEmitter()
  socket.readyState = 1
  socket.packets = []
  socket.send = packet => socket.packets.push(JSON.parse(packet))
  socket.close = () => { socket.readyState = 3; socket.emit('close') }
  return socket
}

for (const provider of ['codex', 'antigravity']) {
  test(provider + ' shows a scoped preview after reopening the database and dispatches new input once on readiness', async t => {
    const root = mkdtempSync(join(tmpdir(), 'utaru-preview-'))
    let connection = fixture(provider)
    const sandbox = { shared: { projects: root }, spawnCli: () => connection.child }
    const sessions = new Sessions(sandbox)
    let state = new State(root, root, sandbox, sessions)
    const profile = state.addProfile(provider, 'Preview account')
    state.create('fixture', profile.id)
    const options = { project: 'fixture', mode: 'resume', view: 'utaru', chat: chatId, writable: true }
    t.after(() => {
      sessions.close()
      state.db.close()
      rmSync(root, { force: true, recursive: true })
    })
    sessions.web = new WebChats(sandbox, state)
    const first = await sessions.openChat(profile, options)
    await sessions.stopAndWait(first.id)
    state.db.close()
    state = new State(root, root, sandbox, sessions)
    const preview = state.readPreview(first)
    assert.deepEqual(preview.map(item => item.text), ['Previous question', 'Previous reply'])
    assert.deepEqual(state.readPreview({ ...first, project: 'another' }), [])
    assert.deepEqual(state.readPreview({ ...first, profile: 'another' }), [])
    assert.deepEqual(state.readPreview({ ...first, chat: 'another' }), [])
    const gate = Promise.withResolvers()
    connection = fixture(provider, { initializeGate: gate.promise })
    sessions.web = new WebChats(sandbox, state)
    const [info, otherTab] = await Promise.all([sessions.openChat(profile, { ...options, preview: true }),
      sessions.openChat(profile, { ...options, preview: true })])
    assert.equal(info.id, otherTab.id)
    assert.equal(sessions.web.list().length, 1)
    assert.equal(info.connecting, true)
    const chat = sessions.web.get(info.id)
    const socket = previewSocket()
    chat.attach(socket)
    const initial = socket.packets[0]
    const schema = operations.find(op => op.path === 'chat/snapshot').output
    schema.parse(initial)
    assert.deepEqual(initial, JSON.parse(JSON.stringify(chat.snapshot())))
    assert.equal(initial.phase.kind, 'connecting')
    assert.deepEqual(initial.items, preview)
    assert.equal((await sessions.openChat(profile, { ...options, preview: true })).id, info.id)
    await chat.act('prompt', { text: 'while opening', skills: [] })
    assert.equal(state.readQueue(info).length, 1)
    const method = provider === 'codex' ? 'turn/start' : 'session/prompt'
    assert.ok(!connection.calls.some(call => call.method === method))
    gate.resolve()
    await chat.ready
    await until(() => socket.packets.some(packet => packet.full && !packet.info.connecting && packet.items.length))
    assert.equal(connection.calls.filter(call => call.method === method).length, 1)
    assert.deepEqual(state.readQueue(info), [])
    schema.parse(chat.snapshot())
    assert.equal(socket.packets.at(-1).items.filter(item => item.text === 'Previous reply').length, 1)
    assert.equal(chat.loaded, true)
    await sessions.stopAndWait(info.id)
  })
}

test('failed resume keeps the pending message paused across a new connection', async t => {
  const gate = Promise.withResolvers()
  let connection = fixture('codex', { initializeGate: gate.promise, resumeError: { code: -32600, message: 'private' } })
  let saved = []
  const chats = new WebChats({ shared: { projects: '/projects' }, spawnCli: () => connection.child }, {
    readQueue: () => saved, saveQueue: (_, items) => { saved = items },
  })
  t.after(() => chats.close())
  t.mock.method(console, 'warn', () => {})
  const profile = { id: 'one', provider: 'codex' }
  const opts = { project: 'fixture', mode: 'resume', chat: chatId, preview: true }
  const chat = chats.get((await chats.start(profile, opts)).id)
  const socket = previewSocket()
  chat.attach(socket)
  await chat.act('prompt', { text: 'pending', files: [{ name: 'file.txt', text: 'attachment' }] })
  gate.resolve()
  await assert.rejects(chat.ready, { code: 'UTR-247' })
  assert.equal(socket.packets.at(-1).error, 'UTR-247')
  assert.equal(saved[0].files[0].text, 'attachment')
  connection = fixture('codex')
  const retry = chats.get((await chats.start(profile, opts)).id)
  await retry.ready
  const next = previewSocket()
  retry.attach(next)
  assert.equal(next.packets[0].queuePaused, true)
  assert.equal(next.packets[0].queued[0].text, 'pending')
  assert.ok(!connection.calls.some(call => call.method === 'turn/start'))
  await retry.act('cancel-queued', { itemId: saved[0].id })
  assert.equal(saved.length, 0)
})

test('Antigravity sends the latest 25 turns first and adds older turns on demand', async t => {
  const { child } = fixture('antigravity', { previousTurns: 52 })
  const chats = new WebChats({ shared: { projects: '/projects' }, spawnCli: () => child }, {})
  t.after(() => chats.close())
  const info = await chats.start({ id: 'one', provider: 'antigravity' }, { project: 'fixture', mode: 'resume', chat: chatId })
  const chat = chats.get(info.id)
  const socket = previewSocket()
  chat.attach(socket)
  const latest = () => socket.packets.at(-1)
  assert.equal(latest().items.length, 50)
  assert.equal(latest().items[0].text, 'user 28')
  assert.ok(latest().settings.history)
  await chat.act('history', {})
  await until(() => latest().items.length === 100)
  assert.equal(latest().items[0].text, 'user 3')
  await chat.act('history', {})
  await until(() => latest().items.length === 106)
  assert.equal(latest().items[0].text, 'user 0')
  assert.equal(latest().items.at(-1).text, 'Previous reply')
  assert.equal(latest().settings.history, null)
})

test('WebChats evicts oldest idle chats beyond cap and after 1h timeout while keeping attached chats', async t => {
  const chats = new WebChats(
    { shared: { projects: '/projects' }, spawnCli: () => fixture('codex').child },
    {},
    { idleTimeout: 60 * 60_000, maxIdleSessions: 3 },
  )
  t.after(() => chats.close())
  const profile = { id: 'one', provider: 'codex' }
  const open = async (n, activity) => {
    const info = await chats.start(profile, { project: `p${n}`, mode: 'resume', chat: chatId })
    const chat = chats.get(info.id)
    chat.lastActivity = activity
    return chat
  }

  const c1 = await open(1, 1000)
  const c2 = await open(2, 2000)
  const c3 = await open(3, 3000)
  // Attached chat must never be evicted even with the oldest timestamp.
  const pinned = await open(4, 500)
  const socket = previewSocket()
  pinned.attach(socket)

  // Opening a 5th chat triggers immediate LRU eviction of the oldest idle chat once 4 idle exist.
  const c5 = await open(5, 5000)
  chats.reap(5500)
  await c1.ended
  assert.equal(chats.get(c1.info.id), undefined)
  assert.ok(chats.get(pinned.info.id))
  assert.ok(chats.get(c2.info.id))
  assert.ok(chats.get(c3.info.id))
  assert.ok(chats.get(c5.info.id))

  // Reaping after 1 hour closes the remaining idle chats, but keeps the attached chat alive.
  chats.reap(5000 + 60 * 60_000)
  await Promise.all([c2.ended, c3.ended, c5.ended])
  assert.equal(chats.get(c2.info.id), undefined)
  assert.equal(chats.get(c3.info.id), undefined)
  assert.equal(chats.get(c5.info.id), undefined)
  assert.ok(chats.get(pinned.info.id))
})

test('overlapping prompt requests reserve one turn and a failed send stays paused, including after idle eviction', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-turn-'))
  const sandbox = { shared: { projects: root }, spawnCli: () => fixture('codex').child }
  const sessions = new Sessions(sandbox)
  const state = new State(root, root, sandbox, sessions)
  const profile = state.addProfile('codex', 'Retry')
  state.create('fixture', profile.id)
  const chats = sessions.web = new WebChats(sandbox, state)
  t.after(() => { sessions.close(); state.db.close(); rmSync(root, { recursive: true, force: true }) })
  const open = async () => chats.get((await chats.start(profile, { project: 'fixture', mode: 'resume', chat: chatId })).id)
  const chat = await open()
  const gate = Promise.withResolvers()
  const starts = []
  chat.agent.prompt = text => { starts.push(text); return gate.promise }
  await Promise.all(['one', 'two'].map(text => chat.act('prompt', { text, queue: true })))
  assert.deepEqual(starts, ['one'])
  assert.deepEqual(chat.snapshot().queued.map(row => row.text), ['two'])
  assert.deepEqual(state.readQueue(chat.info).map(row => row.text), ['one', 'two'])
  gate.reject(new Error('Provider refused to start'))
  await until(() => chat.snapshot().queuePaused)
  assert.deepEqual(chat.snapshot().queued.map(row => row.text), ['one', 'two'])
  assert.equal(sessions.isBusy(chat.info), false)
  chats.reap(Date.now() + 3_700_000)
  await until(() => !chats.get(chat.info.id))
  const reopened = await open()
  assert.equal(reopened.snapshot().queuePaused, true)
  assert.deepEqual(reopened.snapshot().queued.map(row => row.text), ['one', 'two'])
})

test('timer hands a durable copy to the queue before the provider can reject it', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-outbox-'))
  const sandbox = { shared: { projects: root }, spawnCli: () => fixture('codex').child }
  const sessions = new Sessions(sandbox)
  const state = new State(root, root, sandbox, sessions)
  const profile = state.addProfile('codex', 'Timers')
  state.create('fixture', profile.id)
  const chats = sessions.web = new WebChats(sandbox, state)
  t.after(() => { sessions.close(); state.db.close(); rmSync(root, { recursive: true, force: true }) })
  const info = await chats.start(profile, { project: 'fixture', mode: 'resume', chat: chatId })
  const chat = chats.get(info.id)
  chat.agent.prompt = async () => false
  const timer = state.addScheduled({ ...info, text: 'keep me', runAt: Date.now() + 10_000 })
  const claim = state.claimDueScheduled(timer.runAt)
  await chat.enqueueScheduled(claim, claim.id)
  await until(() => chat.snapshot().queuePaused)
  assert.equal(state.getScheduled(timer.id), null)
  assert.deepEqual(state.readQueue(info).map(x => x.text), ['keep me'])
  chat.agent.prompt = async () => true
  await chat.act('resume-queue', {})
  await until(() => !state.readQueue(info).length)
})
