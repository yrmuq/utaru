import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import { State } from '../scripts/state.mjs'
import { botCancelled, commandFor, runHeadless } from '../scripts/headless.mjs'

test('only side questions use a temporary Codex session', () => {
  const options = { message: 'question', mode: 'read-only' }
  assert.ok(commandFor('codex', { ...options, sideQuestion:true }).args.includes('--ephemeral'))
  assert.ok(!commandFor('codex', options).args.includes('--ephemeral'))
  assert.ok(!commandFor('codex', { ...options, conversation:'existing' }).args.includes('--ephemeral'))
})
import { Webhook } from '../scripts/webhook.mjs'

const first = 'ce1256e5-306e-493a-b770-d552be5e31c3'
const second = '15d2203d-f62b-406a-84d2-08331ffe8840'

function runAgy(source, controller = new AbortController(), onConversation = () => {}) {
  const sandbox = { terminalArguments: () => ['--', process.execPath, '-e', source] }
  return runHeadless(sandbox, { provider: 'antigravity' }, { message: 'test' },
    { onConversation, timeout: 5000, signal: controller.signal })
}

test('Antigravity uses the final result, ignoring partial replies and interrupted answers', async () => {
  const initial = { event: 'step_update', step_update: { state: 'ACTIVE', text_delta: 'unfinished' } }
  const start = 'console.log(' + JSON.stringify(JSON.stringify(initial)) + ');'
  const run = result => runAgy(start + 'console.log(' + JSON.stringify(JSON.stringify({ event: 'result', result })) + ')')
  const success = await run({ status: 'SUCCESS', response: 'done', duration_seconds: 1.75, num_turns: 1 })
  assert.equal(success.error, null)
  assert.equal(success.durationSeconds, 1.75)
  assert.equal(success.response, 'done')
  for (const status of ['INTERRUPTED', 'CANCELED']) {
    const result = await run({ status, response: 'partial', structured_output: { partial: true }, duration_seconds: 0.53 })
    assert.equal(result.cancelled, true)
    assert.equal(result.error, status)
    assert.equal(result.durationSeconds, 0.53)
    assert.equal(result.response, null)
    assert.equal(result.structuredOutput, null)
  }
  const failure = await run({ status: 'ERROR', error: { message: 'service unavailable' }, duration_seconds: 0 })
  assert.equal(failure.error, 'service unavailable')
  assert.ok(failure.durationSeconds > 0)
  assert.match((await runAgy(start)).error, /without a final result/)
})

test('Antigravity receives a user interrupt, but an aborted job never starts or publishes late output', async () => {
  const controller = new AbortController()
  const seen = []
  const result = await runAgy(`
    process.on('SIGINT', () => {
      console.log(JSON.stringify({ event: 'result', result: {
        status: 'INTERRUPTED', conversation_id: '${second}', duration_seconds: 0.75, response: 'too late',
      } }))
      process.exitCode = 1
      clearInterval(timer)
    })
    const timer = setInterval(() => {}, 250)
    console.log(JSON.stringify({event: 'init', conversation_id: '${first}'}))
  `, controller, id => { seen.push(id); controller.abort(botCancelled) })
  assert.deepEqual(seen, [first])
  assert.equal(result.response, null)
  assert.equal(result.cancelled, true)
  assert.equal(result.durationSeconds, 0.75)
  let started = false
  await assert.rejects(runHeadless({ terminalArguments() { started = true } }, { provider: 'antigravity' },
    { message: 'test' }, { signal: AbortSignal.abort(), timeout: 1000 }), { name: 'AbortError' })
  assert.equal(started, false)
})

test('a CLI ignoring the interrupt cannot keep a cancelled bot alive', { timeout: 8000 }, async () => {
  const controller = new AbortController()
  const result = await runAgy(`
    process.on('SIGINT', () => {})
    setInterval(() => {}, 250)
    console.log(JSON.stringify({ event: 'init', conversation_id: '${first}' }))
  `, controller, () => controller.abort(botCancelled))
  assert.equal(controller.signal.aborted, true)
  assert.equal(result.response, null)
  assert.match(result.error, /stopped/)
})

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

test('webhook supports Antigravity turbo mode and allowMcp/allow_mcp per-request rules', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-webhook-mcp-'))
  const projects = join(root, 'projects')
  mkdirSync(projects)
  const sandbox = { metadata: async () => [] }
  const sessions = { forProject: () => false, prepare: async () => {}, list: () => [], isViewingChat: () => false }
  const state = new State(root, projects, sandbox, sessions)
  const agy = state.addProfile('antigravity', 'Google')
  const codex = state.addProfile('codex', 'Codex')
  state.create('n8n-errors', agy.id)
  state.create('codex-proj', codex.id)
  const started = []
  const runner = async (_, profile, options, { onConversation }) => {
    started.push({ provider: profile.provider, ...options })
    onConversation(first)
    return { response: 'ok' }
  }
  const webhook = new Webhook(state, sandbox, sessions, { token: 'secret', runner })
  t.after(() => {
    webhook.close()
    state.db.close()
    rmSync(root, { force: true, recursive: true })
  })

  const submit = (body, headers = {}) => webhook.accept(headers, body)
  const finished = async id => {
    for (let n = 0; n < 100; n++) {
      const job = webhook.get(id)
      if (job.status === 'succeeded' || job.status === 'failed') return job
      await sleep(20)
    }
    assert.fail('Job did not finish')
  }

  // Validation errors.
  await assert.rejects(submit({ project: 'codex-proj', message: 'hi', mode: 'turbo' }), { code: 'UTR-051' })
  await assert.rejects(submit({ project: 'n8n-errors', message: 'hi', allowMcp: [] }), { code: 'UTR-053' })
  await assert.rejects(submit({ project: 'n8n-errors', message: 'hi', allowMcp: ['bad server'] }), { code: 'UTR-053' })
  await assert.rejects(submit({ project: 'n8n-errors', message: 'hi', allowMcp: ['utaru-n8n/)'] }), { code: 'UTR-053' })
  await assert.rejects(
    submit({ project: 'n8n-errors', message: 'hi', allowMcp: ['utaru-n8n'], allow_mcp: true }),
    { code: 'UTR-053' },
  )

  // Plan mode with allowMcp (read-only project + scoped MCP tools).
  const planJob = await submit({
    project: 'n8n-errors',
    message: 'analyze error',
    mode: 'plan',
    allowMcp: ['utaru-n8n/get_workflow_details', 'utaru-n8n/get_*', 'utaru-n8n/get_workflow_details'],
  })
  await finished(planJob.body.jobId)
  const planRun = started.find(item => item.message === 'analyze error')
  assert.equal(planRun.writable, false)
  assert.deepEqual(planRun.allowMcp, ['mcp(utaru-n8n/get_workflow_details)', 'mcp(utaru-n8n/get_*)'])

  // allow_mcp alias with server name and idempotency equivalence with allowMcp.
  const aliasJob = await submit(
    { project: 'n8n-errors', message: 'check n8n', mode: 'plan', allow_mcp: 'utaru-n8n' },
    { 'idempotency-key': 'mcp-alias' },
  )
  const dedup = await submit(
    { project: 'n8n-errors', message: 'check n8n', mode: 'plan', allowMcp: ['mcp(utaru-n8n/*)'] },
    { 'idempotency-key': 'mcp-alias' },
  )
  assert.equal(dedup.body.deduplicated, true)
  assert.equal(dedup.body.jobId, aliasJob.body.jobId)
  await finished(aliasJob.body.jobId)
  assert.deepEqual(started.find(item => item.message === 'check n8n').allowMcp, ['mcp(utaru-n8n/*)'])

  // Turbo mode for Antigravity (writable + --dangerously-skip-permissions).
  const turboJob = await submit({ project: 'n8n-errors', message: 'apply fix', mode: 'turbo' })
  await finished(turboJob.body.jobId)
  const turboRun = started.find(item => item.message === 'apply fix')
  assert.equal(turboRun.writable, true)
  assert.equal(turboRun.mode, 'turbo')

  // Verify exact CLI flags generated by commandFor().
  const defaultCmd = commandFor('antigravity', { message: 'hello', mode: 'plan' })
  assert.ok(defaultCmd.args.includes('--settings'))
  assert.deepEqual(
    JSON.parse(defaultCmd.args[defaultCmd.args.indexOf('--settings') + 1]),
    {
      enableTerminalSandbox: false,
      permissions: { allow: ['read_file(/skills)', 'read_file(/opt/utaru/scripts/agent-skills)'] },
    },
  )

  const planCmd = commandFor('antigravity', {
    message: 'analyze',
    mode: 'plan',
    allowMcp: ['mcp(utaru-n8n/*)'],
    allowCommands: ['command(git status)', 'command(ls)'],
  })
  assert.ok(planCmd.args.includes('--mode'))
  assert.equal(planCmd.args[planCmd.args.indexOf('--mode') + 1], 'plan')
  assert.ok(!planCmd.args.includes('--dangerously-skip-permissions'))
  assert.ok(planCmd.args.includes('--settings'))
  assert.deepEqual(
    JSON.parse(planCmd.args[planCmd.args.indexOf('--settings') + 1]),
    {
      enableTerminalSandbox: false,
      permissions: {
        allow: [
          'read_file(/skills)',
          'read_file(/opt/utaru/scripts/agent-skills)',
          'mcp(utaru-n8n/*)',
          'command(git status)',
          'command(ls)',
        ],
      },
    },
  )

  // allowCommands / allow_commands validation, preset, and alias deduplication.
  await assert.rejects(submit({ project: 'n8n-errors', message: 'hi', allowCommands: [] }), { code: 'UTR-053' })
  await assert.rejects(submit({ project: 'n8n-errors', message: 'hi', allowCommands: ['*'] }), { code: 'UTR-053' })
  await assert.rejects(submit({ project: 'n8n-errors', message: 'hi', allowCommands: ['regex:.*'] }), { code: 'UTR-053' })
  await assert.rejects(submit({ project: 'n8n-errors', message: 'hi', allowCommands: ['ls; rm -rf /'] }), { code: 'UTR-053' })
  await assert.rejects(
    submit({ project: 'n8n-errors', message: 'hi', allowCommands: ['ls'], allow_commands: ['pwd'] }),
    { code: 'UTR-053' },
  )

  const cmdJob = await submit(
    { project: 'n8n-errors', message: 'inspect repo', mode: 'plan', allow_commands: ['read-only', 'npm   test'] },
    { 'idempotency-key': 'cmd-alias' },
  )
  const cmdDedup = await submit(
    {
      project: 'n8n-errors',
      message: 'inspect repo',
      mode: 'plan',
      allowCommands: ['read-only', 'command(npm test)'],
    },
    { 'idempotency-key': 'cmd-alias' },
  )
  assert.equal(cmdDedup.body.deduplicated, true)
  assert.equal(cmdDedup.body.jobId, cmdJob.body.jobId)
  await finished(cmdJob.body.jobId)
  const cmdRun = started.find(item => item.message === 'inspect repo')
  assert.equal(cmdRun.writable, false)
  assert.deepEqual(cmdRun.allowCommands, [
    'command(ls)',
    'command(pwd)',
    'command(stat)',
    'command(which)',
    'command(wc)',
    'command(git status)',
    'command(git diff)',
    'command(git log)',
    'command(npm test)',
  ])

  const turboCmd = commandFor('antigravity', {
    message: 'fix', mode: 'turbo', allowMcp: ['mcp(utaru-n8n/*)'], allowCommands: ['command(ls)'],
  })
  assert.ok(turboCmd.args.includes('--dangerously-skip-permissions'))
  assert.ok(!turboCmd.args.includes('--mode'))
  assert.ok(!turboCmd.args.includes('--settings'))
})
