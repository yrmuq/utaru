import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { AccountAuth } from '../scripts/account-auth.mjs'
import { botModels } from '../scripts/bot-tasks.mjs'
import { Bots, quotaScore } from '../scripts/bots.mjs'
import { GrokChat } from '../scripts/chat-providers.mjs'
import { commandFor, runHeadless } from '../scripts/headless.mjs'
import { history } from '../scripts/history.mjs'
import { accountLoginMethod, loginChallenge } from '../scripts/login-output.mjs'
import { Sessions } from '../scripts/sessions.mjs'
import { quotaWindows, Usage } from '../scripts/usage.mjs'
import { grokCatalog, resolveWebhookModel } from '../scripts/webhook-models.mjs'

const profile = { id: 'one', label: 'Grok', provider: 'grok' }

test('Grok device sign-in only accepts an official device link and strips unrelated parameters', () => {
  const url = 'https://accounts.x.ai/oauth2/device'
  assert.equal(accountLoginMethod('grok', 'web', 'oauth'), 'code')
  for (const link of [url + '?user_code=ABCD-1234&next=other', url + ' ABCD-1234']) {
    assert.deepEqual(loginChallenge('grok', 'code', '', link), {
      authUrl: url + '?user_code=ABCD-1234', deviceCode: 'ABCD-1234',
    })
  }
  for (const host of ['accounts.x.ai.invalid', 'accounts.x.ai@invalid', 'user@accounts.x.ai', 'accounts.x.ai:8000']) {
    assert.deepEqual(loginChallenge('grok', 'code', 'https://' + host + '/oauth2/device?user_code=ABCD-1234', ''), {})
  }
})

test('Grok selects the requested CLI menu entry and only accepts the matching browser callback', () => {
  const menu = 'Choose a sign-in method\r\n\x1b[32m▶ Sign in with Grok Build\x1b[0m\r\n  Sign in with Grok\r\nSelect ↑/↓ | Continue Enter | Cancel Esc'
  for (const method of ['code','oauth']) {
    const build = method === 'oauth'
    assert.equal(accountLoginMethod('grok', 'utaru', method), method)
    const parse = output => loginChallenge('grok', method, null, output)
    assert.deepEqual(parse(menu.split('Continue')[0]), {})
    assert.deepEqual(parse(menu), { selectGrok: build ? '\r' : '\x1b[B\r' })
    const target = new URLSearchParams({
      challenge: 'a'.repeat(43), uuid: randomUUID(), mode:'login', redirectTarget:'cli',
      surface:'grok-build', supportsSelectedTeamLogin:'true',
    })
    const direct = 'https://cursor.com/loginDeepControl?' + target
    assert.deepEqual(parse(direct), { authUrl: direct })
    assert.deepEqual(parse(direct + '&redirect_uri=https://example.invalid'), {})
    assert.deepEqual(parse(direct.replace('grok-build','other')), {})
    target.set('signInStarted','1')
    if (!build) target.set('unified_login','1')
    const url = new URL('https://cursor.com/api/auth/login')
    url.searchParams.set('redirect_uri', '/loginDeepControl?' + target)
    url.searchParams.set(build ? 'force_authkit' : 'force_login', build ? '1' : 'true')
    assert.deepEqual(parse(menu + '\r\n' + url.href + '\x1b[0m\r\n'), { authUrl: url.href })
    assert.deepEqual(loginChallenge('grok', method, url.href, ''), { authUrl: url.href })
    assert.deepEqual(loginChallenge('grok', build ? 'code' : 'oauth', url.href, ''), {})
    for (const invalid of [
      url.href.replace('cursor.com','cursor.com.invalid'), url.href.replace('cursor.com','user@cursor.com'),
      url.href.replace('https:', 'http:'), url.href.replace('grok-build', 'other'),
      url.href.replace('loginDeepControl', 'other'), url.href + '&redirect_uri=https://example.invalid',
      url.href.replace('a'.repeat(43), 'bad'), url.href + '&next=other',
    ]) assert.deepEqual(parse(invalid), {})
  }
})

test('Grok account status is independent of quota, usage separates accounts and billing periods', async () => {
  const sandbox = {
    binary: () => process.execPath, bus: async () => {},
    async runCli(owner, args) {
      if (args[0] === 'whoami') {
        assert.deepEqual(args, ['whoami', '--format', 'json'])
        return { stdout: JSON.stringify({ isAuthenticated: owner.id !== 'three' }) }
      }
      assert.deepEqual(args, ['usage', '--json'])
      if (owner.id === 'denied') throw new Error('HTTP 403 Forbidden')
      return { stdout: JSON.stringify(owner.id === 'one' ? {
        status: 'ok', usedPercent: 42, period: 'weekly', resetsAt: '2027-01-03T00:00:00Z',
        payAsYouGo: { mode: 'limited', usedCents: 250, limitCents: 1000 },
      } : { status: 'no-billing' }) }
    },
  }
  const usage = new Usage(sandbox)
  const auth = new AccountAuth(sandbox, usage)
  const second = { ...profile, id: 'two' }
  const result = await usage.read(profile)
  assert.deepEqual(result.windows, [{ label: '1w', remaining: 58, resetAt: Date.UTC(2027, 0, 3) }])
  assert.equal(result.spend.percent, 25)
  assert.deepEqual(quotaWindows('grok', { period: 'monthly', status: 'ok', usedPercent: 100 }),
    [{ label: 'monthly', remaining: 0, resetAt: null }])
  assert.deepEqual(quotaWindows('grok', { period: 'monthly', status: 'ok', usedPercent: null }), [])
  assert.equal((await usage.read(second)).issue, 'no-quota')
  assert.equal(await auth.verify(second), true)
  const denied = { ...profile, id: 'denied' }
  assert.equal((await usage.read(denied)).issue, 'no-quota')
  assert.equal(await auth.verify(denied), true)
  assert.equal(await auth.verify({ ...profile, id: 'three' }), false)
})

test('monthly plans use the bot threshold for both owner and backup accounts', async () => {
  const owner = { ...profile, id: 'first' }
  const backup = { ...profile, id: 'second' }
  const bot = { project: 'demo', accounts: [backup.id], weekly: 10, five: 15 }
  const balance = remaining => ({ signedIn: true, windows: quotaWindows('grok', {
    period: 'monthly', status: 'ok', usedPercent: 100 - remaining,
  }) })
  const usage = { first: balance(100), second: balance(10) }
  const ctx = {
    state: { binding: () => owner.id, profiles: () => [owner, backup] },
    sessions: { prepare() {} }, usage: { read: p => Promise.resolve(usage[p.id]) },
  }
  const select = () => Bots.prototype.select.call(ctx, bot, new Set())
  assert.equal((await select()).profile, owner)
  usage.first = balance(9)
  assert.equal((await select()).profile, backup)
  usage.second = { ...balance(100), unavailable: true }
  assert.deepEqual(await select(), {})
  assert.equal(quotaScore({ ...bot, weekly: 0 }, balance(0)), null)
})

test('Grok history respects account and project boundaries and preserves native transcripts', t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'grok-history-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const id = randomUUID()
  const root = join(home, '.grok/agent-host/sessions')
  const dir = join(root, id)
  const meta = join(dir, 'meta.json')
  const call = (action, data) => history('grok', action, data, home)
  mkdirSync(dir, { recursive: true })
  symlinkSync(dir, join(root, randomUUID()))
  writeFileSync(meta, JSON.stringify({ sessionId: id, schemaVersion: 1, title: 'chat', workspacePaths: ['/projects/demo'],
    updatedAtMs: 1798771703863, isArchived: false }))
  writeFileSync(join(dir, 'session.sqlite'), 'native content')
  assert.deepEqual(call('list'), [{ id, title: 'chat', updated: 1798771703863, project: 'demo', archived: false }])
  assert.throws(() => call('recover-delete', { id: '../' + id }))
  assert.throws(() => call('recover-delete', { id: [id] }))
  assert.equal(call('chat-delete', { id, oldName: 'other' }), 0)
  assert.equal(call('chat-title', { id, oldName: 'demo', title: 'new title' }), 1)
  assert.equal(call('chat-archive', { id, oldName: 'demo', archived: true }), 1)
  assert.equal(call('rename', { oldName: 'demo', newName: 'moved' }), 1)
  const [row] = call('storage').items
  assert.equal(row.project, 'moved')
  assert.equal(row.title, 'new title')
  assert.equal(row.status, 'archived')
  assert.equal(call('diagnose', { projects: [] })[0].previousProject, 'moved')
  assert.equal(call('recover', { id, project: 'restored' }), 1)
  assert.equal(call('list', { id })[0].project, 'restored')
  assert.equal(readFileSync(join(dir, 'session.sqlite'), 'utf8'), 'native content')
  assert.equal(call('chat-delete', { id, oldName: 'restored' }), 1)
  assert.equal(existsSync(dir), false)
})

test('Grok diagnoses empty workspaces and preserves additional project paths on recovery and rename', t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'grok-recovery-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const call = (action, data) => history('grok', action, data, home)
  const root = join(home, '.grok/agent-host/sessions')
  const meta = id => join(root, id, 'meta.json')
  const paths = id => JSON.parse(readFileSync(meta(id), 'utf8')).workspacePaths
  const add = workspacePaths => {
    const id = randomUUID()
    mkdirSync(join(root, id), { recursive: true })
    writeFileSync(meta(id), JSON.stringify({ schemaVersion: 1, sessionId: id, workspacePaths,
      updatedAtMs: 1e17, createdAtMs: 1798771703863 }))
    return id
  }
  const empty = add([])
  const multi = add(['/projects/lost', '/projects/second/sub', '/projects/lost/src', '/projects/lost/../bad', '/tmp/else'])
  const issues = call('diagnose', { projects: ['second'] })
  assert.equal(issues.find(row => row.id === empty).reason, 'empty-workspace')
  assert.equal(issues.find(row => row.id === multi).reason, 'missing-project')
  assert.equal(call('storage').count, 2)
  assert.equal(call('list')[0].updated, 1798771703863)
  assert.equal(call('recover', { id: empty, project: 'demo' }), 1)
  assert.deepEqual(paths(empty), ['/projects/demo'])
  assert.equal(call('recover', { id: multi, project: 'demo' }), 1)
  assert.deepEqual(paths(multi), ['/projects/demo', '/projects/second/sub', '/projects/demo/src'])
  assert.equal(call('rename', { oldName: 'second', newName: 'moved' }), 1)
  assert.equal(paths(multi)[1], '/projects/moved/sub')
  assert.equal(call('chat-delete', { oldName: 'moved', id: multi }), 0)
  assert.equal(call('delete', { oldName: 'moved' }), 1)
  assert.deepEqual(paths(multi), ['/projects/demo', '/projects/demo/src'])
})

test('Grok keeps native model IDs, uses account-specific choices and independent bot settings', async () => {
  const stdout = 'Default model: grok-test\n\nAvailable models:\n  * grok-test (default)\n    grok-test-high\n'
  const sandbox = { runCli: async () => ({ stdout }) }
  assert.deepEqual(grokCatalog(stdout).map(row => row.id), ['grok-test', 'grok-test-high'])
  assert.deepEqual(grokCatalog('You are not authenticated.'), [])
  await assert.rejects(resolveWebhookModel(sandbox, profile, { model: 'grok-unavailable', effort: null }))
  const chat = Object.assign(Object.create(GrokChat.prototype), { grok: true, context: { options() {} } })
  chat.configure({ models: { currentModelId: 'grok-test-high', availableModels: [
    { modelId: 'grok-test' }, { modelId: 'grok-test-high' },
  ] } })
  assert.equal(chat.options.model.current, 'grok-test-high')
  assert.equal(chat.options.model.values.length, 2)
  const models = { grok: 'grok-test', grokEffort: 'high', codex: 'other', codexEffort: 'low' }
  assert.deepEqual(botModels(models, assert.fail, true), models)
})

test('Grok terminal lifecycle protects active work and plugin snapshots stay local to the launch', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'grok-sessions-')))
  const account = { ...profile, uid: process.getuid() }
  const runtimePath = join(home, 'run')
  const runtime = join(runtimePath, profile.id)
  mkdirSync(runtime, { recursive: true })
  mkdirSync(join(home, '.grok', 'skills'), { recursive: true })
  const accountConfig = join(home, '.grok', 'config.toml')
  const baseline = '[mcp_servers.common]\ncommand = "echo"\n'
  writeFileSync(accountConfig, baseline)
  const pluginIndex = {
    snapshotBundle(project) {
      const extPath = join(runtimePath, randomUUID() + '.json')
      writeFileSync(extPath, JSON.stringify({ mcp: { [project]: { command: 'echo', args: [project] } } }))
      return { extPath }
    },
  }
  const launches = []
  const sandbox = {
    runtimePath, shared: { pluginIndex },
    terminalArguments(_, { grokHome, pluginExtensions }, command) {
      const [, , , mode, chat, session] = command
      const env = { HOME: home, XDG_RUNTIME_DIR: runtime, GROK_HOME: grokHome, UTARU_SESSION_ID: session,
        UTARU_GROK_CONVERSATION: chat, UTARU_PLUGIN_EXTENSIONS: pluginExtensions, UTARU_SHARED_AUTH_DIR: runtime }
      execFileSync('/usr/bin/python3', ['-B', 'scripts/session-hook.py', 'prepare', 'grok'], { env })
      const config = readFileSync(join(grokHome, 'config.toml'), 'utf8')
      launches.push({ env, config, mode, chat })
      if (mode !== 'headless') return ['--', '/usr/bin/cat']
      return ['--', process.execPath, '-e',
        "process.stdin.resume().on('end', () => console.log(JSON.stringify({text:'ok',stopReason:'end_turn'})))"]
    },
  }
  const sessions = new Sessions(sandbox)
  t.after(async () => {
    for (const s of sessions.list()) await sessions.stopAndWait(s.id)
    sessions.close()
    rmSync(home, { recursive: true, force: true })
  })
  const active = sessions.start(account, { project: 'terminalPlugin', mode: 'new', view: 'cli' })
  const first = launches[0]
  assert.ok(sessions.isBusy(active))
  const hook = (event, id = first.chat, launch = first) => execFileSync('/usr/bin/python3',
    ['-B', 'scripts/session-hook.py', 'grok-event', event],
    { env: launch.env, input: JSON.stringify({ session_id: id }) })
  assert.match(first.config, /hooks\.UserPromptSubmit/)
  assert.match(first.config, /hooks\.Stop/)
  hook('SessionStart')
  assert.equal(sessions.isBusy(active), false)
  assert.equal(active.chat, first.chat)
  hook('UserPromptSubmit')
  hook('Stop', randomUUID())
  assert.ok(sessions.isBusy(active))
  sessions.policyChanged('terminalPlugin', [], true)
  const result = await runHeadless(sandbox, account, { project: 'webhookPlugin', message: 'test' },
    { signal: new AbortController().signal, timeout: 5000 })
  assert.equal(result.response, 'ok')
  assert.equal(launches.length, 2)
  const webhook = launches[1]
  assert.match(first.config, /terminalPlugin/)
  assert.doesNotMatch(first.config, /webhookPlugin/)
  assert.match(webhook.config, /webhookPlugin/)
  assert.doesNotMatch(webhook.config, /terminalPlugin|grok-event/)
  assert.equal(existsSync(webhook.env.GROK_HOME), false)
  assert.equal(readFileSync(accountConfig, 'utf8'), baseline)
  assert.equal(realpathSync(join(first.env.GROK_HOME, 'agent-host')), join(home, '.grok/agent-host'))
  hook('Stop')
  sessions.list()
  for (let i = 0; launches.length < 3 && i < 200; i++) await delay(10)
  assert.equal(launches[2]?.mode, 'resume')
  assert.equal(launches[2].chat, first.chat)
  assert.equal(existsSync(first.env.GROK_HOME), false)
  assert.ok(sessions.isBusy(active))
  hook('SessionStart', first.chat, launches[2])
  assert.equal(sessions.isBusy(active), false)
})

test('Grok headless turns use stdin, continue the right session and reject incomplete replies', async () => {
  const id = randomUUID()
  const options = { message: 'private prompt', mode: 'read-only', webSearch: false }
  const { args, input } = commandFor('grok', { ...options, conversation: id })
  assert.equal(input, options.message)
  assert.ok(!args.includes(input) && args.includes('plan') && args.includes(id) && args.includes('--disable-web-search'))
  assert.ok(!args.includes('--always-approve'))
  const rules = commandFor('grok', { ...options, allowMcp: ['mcp(demo/list)'], allowCommands: ['command(git status)'] })
  assert.ok(rules.args.includes('MCPTool(demo__list)') && rules.args.includes('Bash(git status:*)'))
  assert.ok(!rules.args.includes('--always-approve'))
  const sandbox = {
    terminalArguments: () => ['--', process.execPath, '-e',
      "process.stdin.resume().on('end', () => console.log(JSON.stringify(" + JSON.stringify(output) + ", null, 2)))"],
  }
  let conversation
  const run = () => runHeadless(sandbox, profile, options, { signal: new AbortController().signal,
    timeout: 5000, onConversation: value => { conversation = value }, onEvent() {} })
  let output = { sessionId: id, text: 'ready', stopReason: 'end_turn', num_turns: 2 }
  assert.equal((await run()).response, 'ready')
  assert.equal(conversation, id)
  output = { text: 'incomplete', stopReason: 'cancelled' }
  assert.match((await run()).error, /UTR-701/)
  conversation = undefined
  options.chat = 'named'
  output = { type: 'error', sessionId: id, message: 'provider failed' }
  assert.equal((await run()).error, 'provider failed')
  assert.equal(conversation, undefined)
  for (const result of [{ text: 'ok' }, { text: '', sessionId: id }, { text: '  ', sessionId: id }]) {
    output = { stopReason: 'end_turn', ...result }
    assert.match((await run()).error, /UTR-701/)
    assert.equal(conversation, undefined)
  }
  options.schema = '{}'
  output = { stopReason: 'end_turn', structuredOutput: { ok: true }, sessionId: id }
  assert.deepEqual((await run()).structuredOutput, { ok: true })
  assert.equal(conversation, id)
  options.conversation = id
  output.sessionId = randomUUID()
  assert.match((await run()).error, /UTR-701/)
  assert.equal(conversation, id)
})
