import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import { State } from '../scripts/state.mjs'
import { Webhook } from '../scripts/webhook.mjs'

const first = 'ce1256e5-306e-493a-b770-d552be5e31c3'
const second = '15d2203d-f62b-406a-84d2-08331ffe8840'

test('webhook queues per project, keeps aliases and retry keys, and respects project ownership', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-webhook-'))
  const projects = join(root, 'projects')
  mkdirSync(projects)
  const chats = new Map()
  const sandbox = { metadata: async (account, action, changes) => {
    const rows = chats.get(account.id) ?? []
    if (action === 'rename') {
      for (const chat of rows) if (chat.project === changes.oldName) chat.project = changes.newName
    }
    return rows
  } }
  let viewed = null
  const sessions = { forProject: () => false, prepare: async () => {}, list: () => [],
    isViewingChat: (profile, project, chat) => viewed?.profile === profile && viewed.project === project && viewed.chat === chat }
  let state = new State(root, projects, sandbox, sessions)
  const agy = state.addProfile('antigravity', 'Google')
  const codex = state.addProfile('codex', 'Codex')
  chats.set(agy.id, [{ project: 'one', id: first }])
  state.create('one', agy.id)
  state.create('two', codex.id)
  const unread = async project => (await state.list()).projects.find(row => row.name === project).chats[0].unread

  const callbacks = []
  const receiver = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    callbacks.push(JSON.parse(body))
    res.writeHead(204).end()
  })
  await new Promise(resolve => receiver.listen(0, '127.0.0.1', resolve))
  const callback = 'http://127.0.0.1:' + receiver.address().port
  const started = []
  let release
  const gate = new Promise(resolve => { release = resolve })
  const runner = async (_, profile, options, { onConversation }) => {
    started.push({ profile: profile.provider, ...options })
    onConversation(options.conversation || (profile.provider === 'antigravity' ? first : second))
    if (options.message === 'hold') await gate
    return { response: options.message, usage: { tokens: 2 } }
  }
  let webhook = new Webhook(state, sandbox, sessions, { token: 'test-secret', runner })
  t.after(() => {
    release()
    webhook.close()
    receiver.close()
    state.db.close()
    rmSync(root, { force: true, recursive: true })
  })
  assert.throws(() => new Webhook(state, sandbox, sessions).authorize({}), { status: 503 })
  assert.throws(() => webhook.authorize({ authorization: 'Basic bogus' }), { status: 401 })
  webhook.authorize({ 'x-webhook-token': 'test-secret' })
  webhook.authorize({ authorization: 'Bearer test-secret' })

  const submit = (body, headers = {}) => webhook.accept(headers, body)
  await assert.rejects(submit({ project: 'one', message: 'invalid', model: [] }), { code: 'UTR-048' })
  await assert.rejects(submit({ project: 'one', message: 'invalid', effort: 'high' }), { code: 'UTR-052' })
  const finished = async (id, status, callbackStatus) => {
    for (let n = 0; n < 100; n++) {
      const job = webhook.get(id)
      if (job.status === status && (callbackStatus === undefined || job.callbackStatus === callbackStatus)) return job
      await sleep(20)
    }
    assert.fail('Job did not reach ' + status)
  }
  const input = { project: 'one', message: 'hold', chat: 'errors', callbackUrl: callback }
  const queued = await submit(input, { 'idempotency-key': 'one' })
  assert.equal(queued.status, 202)
  const queuedId = queued.body.jobId
  assert.equal((await submit(input, { 'idempotency-key': 'one' })).body.jobId, queuedId)
  await assert.rejects(submit({ ...input, message: 'changed' }, { 'idempotency-key': 'one' }), { status: 409 })
  const followup = await submit({ project: 'one', message: 'continue', chat: 'errors' })
  await assert.rejects(state.bind('one', codex.id), { status: 409 })
  const parallel = await submit({ project: 'two', message: 'independent', mode: 'read-only' })
  await finished(parallel.body.jobId, 'succeeded')
  assert.equal(webhook.get(followup.body.jobId).status, 'queued')
  assert.equal(started.find(item => item.profile === 'codex').writable, false)
  release()
  await finished(queuedId, 'succeeded', 'sent')
  assert.equal(callbacks[0].jobId, queuedId)
  await finished(followup.body.jobId, 'succeeded')
  assert.equal(started.find(item => item.message === 'continue').conversation, first)
  assert.equal(await unread('one'), true)

  webhook.close()
  state.db.close()
  state = new State(root, projects, sandbox, sessions)
  webhook = new Webhook(state, sandbox, sessions, { token: 'test-secret', runner })
  assert.equal(await unread('one'), true)
  assert.equal((await submit(input, { 'idempotency-key': 'one' })).body.deduplicated, true)
  await state.mutate('rename', 'one', 'renamed')
  assert.equal(await unread('renamed'), true)
  const renamed = await submit({ project: 'renamed', message: 'renamed', chat: 'errors' })
  await finished(renamed.body.jobId, 'succeeded')
  assert.equal(started.find(item => item.message === 'renamed').conversation, first)
  await state.bind('renamed', codex.id)
  viewed = { profile: agy.id, project: 'renamed', chat: first }
  state.markChatRead(viewed)
  assert.equal(await unread('renamed'), false)
  const oldChat = await submit({ project: 'renamed', message: 'old chat', chat: first })
  await finished(oldChat.body.jobId, 'succeeded')
  assert.equal(await unread('renamed'), false)
  const oldRun = started.find(item => item.message === 'old chat')
  assert.equal(oldRun.profile, 'antigravity')
  assert.equal(oldRun.writable, false)
})
