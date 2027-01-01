import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { AccountAuth } from '../scripts/account-auth.mjs'
import { botModels } from '../scripts/bot-tasks.mjs'
import { GrokChat } from '../scripts/chat-providers.mjs'
import { commandFor, runHeadless } from '../scripts/headless.mjs'
import { history } from '../scripts/history.mjs'
import { accountLoginMethod, loginChallenge } from '../scripts/login-output.mjs'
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
})
