import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { botConfig } from '../scripts/bots.mjs'
import { Plugins, withPluginRules } from '../scripts/plugins.mjs'
import { filesystemArgs } from '../scripts/sandbox.mjs'
import { State } from '../scripts/state.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'utaru-plugins-'))
  const directory = join(root, 'plugins')
  const projects = join(root, 'projects')
  mkdirSync(directory)
  mkdirSync(projects)
  const state = new State(root, projects, { metadata: async () => [] }, { list: () => [], forProject: () => false })
  state.create('one', null)
  const index = new Plugins(state, directory, root)
  function add(id, text) {
    const path = join(directory, id)
    mkdirSync(join(path, 'rules'), { recursive: true })
    writeFileSync(join(path, 'plugin.json'), JSON.stringify({ name: id, hooks: { ignored: true } }))
    writeFileSync(join(path, 'rules', 'AGENTS.md'), text)
    return path
  }
  t.after(() => {
    state.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  return { root, directory, index, state, add }
}

test('plugins read ordered nested Markdown, report bad folders and never follow links', async t => {
  const { directory, index, add } = fixture(t)
  const path = add('good', 'First')
  mkdirSync(join(path, 'rules', 'more'))
  writeFileSync(join(path, 'rules', 'more', 'guide.MD'), 'Second')
  writeFileSync(join(path, 'rules', 'ignore.sh'), 'ignore')
  const bad = add('broken', 'ignored')
  writeFileSync(join(bad, 'plugin.json'), '{}')
  symlinkSync(path, join(directory, 'link'))
  symlinkSync(join(path, 'plugin.json'), join(add('unsafe', 'skip'), 'rules', 'link.md'))
  add('oversize', 'a'.repeat(1048577))
  const list = await index.api({ action: 'list' })
  assert.deepEqual(list.map(p => p.error), ['UTR-620', null, 'UTR-622', 'UTR-621'])
  assert.equal(list[1].count, 2)
  assert.equal(list[1].bytes, 11)
  assert.equal(list[1].active, true)
  assert.equal(list[1].files, undefined)
  const preview = await index.api({ action: 'preview', id: 'good' })
  assert.deepEqual(preview.files.map(f => f.text), ['First', 'Second'])
  await assert.rejects(index.api({ action: 'preview', id: '../good' }), { code: 'UTR-623' })
})

test('global order and project choices survive restart and rename, bots override either level', async t => {
  const { root, directory, index, state, add } = fixture(t)
  add('a', 'First')
  add('b', 'Second')
  await index.api({ action: 'order', order: ['b', 'a'] })
  await assert.rejects(index.api({ action: 'order', order: ['a', 'a'] }), { code: 'UTR-623' })
  await index.api({ action: 'set', id: 'a', value: false })
  await index.api({ action: 'set', id: 'a', project: 'one', value: true })
  await index.api({ action: 'set', id: 'b', project: 'one', value: false })
  await state.mutate('rename', 'one', 'renamed')
  const restarted = new Plugins(state, directory, root)
  const list = await restarted.api({ action: 'list', project: 'renamed' })
  assert.deepEqual(list.map(p => [p.id, p.active]), [['b', false], ['a', true]])
  const bot = botConfig({ name: 'Test', alias: 'test', plugins: { b: true, a: false } })
  assert.deepEqual(restarted.resolve('renamed', bot.plugins).map(p => p.active), [true, false])
  assert.throws(() => botConfig({ ...bot, plugins: { a: 'true' } }), { code: 'UTR-623' })
  await restarted.api({ action: 'set', id: 'a', project: 'renamed', value: null })
  assert.equal(restarted.snapshot('renamed'), undefined)
  await state.mutate('delete', 'renamed', 'renamed')
  assert.deepEqual(restarted.settings('renamed').overrides, {})
})

test('plugin snapshots stay isolated during edits and are removed on exit or a failed spawn', async t => {
  const { index, add, root } = fixture(t)
  const shared = { pluginIndex: index, plugins: '/plugins', projects: '/projects' }
  add('b', 'Second')
  add('a', 'First')
  await index.refresh()
  let path
  const started = withPluginRules({ shared }, { project: 'one' }, options => {
    path = options.pluginRules
    const args = filesystemArgs({ shared, home: root, runtime: root, ...options })
    for (const file of [shared.plugins, path]) assert.equal(args[args.indexOf(file) - 1], '--read')
    return new EventEmitter()
  })
  add('a', 'Updated')
  await index.refresh()
  assert.match(readFileSync(path, 'utf8'), /First.*Second/s)
  let failed
  assert.throws(() => withPluginRules({ shared }, { project: 'one', pluginOverrides: { b: false } }, opts => {
    failed = opts.pluginRules
    assert.match(readFileSync(failed, 'utf8'), /Updated/)
    assert.doesNotMatch(readFileSync(failed, 'utf8'), /Second/)
    throw Error('fake spawn failure')
  }), /fake spawn/)
  assert.equal(existsSync(failed), false)
  started.emit('close')
  assert.equal(existsSync(path), false)
})

test('Codex and Antigravity hooks receive rules without a terminal, with no repeat on tool calls', async t => {
  const { root, index, add } = fixture(t)
  add('chat', 'Speak Russian')
  await index.refresh()
  const env = { XDG_RUNTIME_DIR: root, HOME: root, UTARU_PLUGIN_RULES: index.snapshot('one') }
  const id = randomUUID()
  const event = (type, input) => JSON.parse(execFileSync('/usr/bin/python3',
    ['scripts/session-hook.py', 'event', type], { env, input: JSON.stringify(input), encoding: 'utf8' }) || '{}')
  const codexId = randomUUID()
  const codex = event('SessionStart', { session_id: codexId, source: 'startup' })
  assert.match(codex.hookSpecificOutput.additionalContext, /Speak Russian/)
  const agy = () => event('PreInvocation', { conversationId: id, hookEventName: 'PreInvocation' })
  assert.match(agy().injectSteps[0].systemMessage.systemMessage, /Speak Russian/)
  assert.deepEqual(agy(), {})
  env.UTARU_PLUGIN_RULES = index.snapshot('one')
  const resume = () => event('SessionStart', { session_id: codexId, source: 'resume' })
  assert.deepEqual(resume(), {})
  assert.deepEqual(agy(), {})
  assert.match(event('SessionStart', { session_id: codexId, source: 'compact' }).hookSpecificOutput.additionalContext,
    /Speak Russian/)
  add('chat', 'Speak English')
  await index.refresh()
  env.UTARU_PLUGIN_RULES = index.snapshot('one')
  assert.match(resume().hookSpecificOutput.additionalContext, /Speak English/)
  assert.match(agy().injectSteps[0].systemMessage.systemMessage, /Speak English/)
  delete env.UTARU_PLUGIN_RULES
  assert.match(resume().hookSpecificOutput.additionalContext, /disabled/)
  assert.match(agy().injectSteps[0].systemMessage.systemMessage, /disabled/)
  assert.deepEqual(agy(), {})
})

test('portable hooks use project snapshots, separate arguments and provider-specific lifecycle outputs', async t => {
  const { root, index, state, add } = fixture(t)
  const plugin = add('portable', 'Project instructions')
  const schema = 'https://agent-plugins.org/schemas/1.1.0/hooks.schema.json'
  const handler = { command: '/usr/bin/python3', args: ['check.py', 'two words'] }
  const hooks = Object.fromEntries(['SessionStart', 'PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'Stop']
    .map(event => [event, [handler]]))
  writeFileSync(join(plugin, 'hooks.json'), JSON.stringify({ $schema: schema, hooks }))
  writeFileSync(join(plugin, 'check.py'), [
    'import json, sys, os',
    'event = json.load(sys.stdin)',
    'assert os.getcwd() == os.environ["PLUGIN_ROOT"] and sys.argv[1:] == ["two words"]',
    'name = event["hook_event_name"]',
    'if name == "PreToolUse": print(json.dumps({"decision":"deny","reason":event["tool_name"]}))',
    'elif name == "Stop": print(json.dumps({"decision":"continue","reason":"more work"}))',
    'else: print(json.dumps({"additional_context":event.get("prompt") or name}))',
  ].join('\n'))
  await index.refresh()
  state.policy = { instructions: () => '', read: project => ({ plugins: project === 'one' ? ['portable'] : [] }) }
  const bundle = index.snapshotBundle('one')
  assert.equal(index.snapshotBundle('other'), null)
  assert.equal(index.snapshotBundle('one', { portable: false }), null)
  assert.deepEqual(JSON.parse(readFileSync(bundle.extPath)).hooks, {})
  const env = { XDG_RUNTIME_DIR: root, HOME: root, UTARU_PLUGIN_EXTENSIONS: bundle.extPath, UTARU_PLUGIN_RULES: bundle.rulesPath }
  const event = (type, input) => JSON.parse(execFileSync('/usr/bin/python3', ['scripts/session-hook.py', 'event', type],
    { env, input: JSON.stringify(input), encoding: 'utf8' }) || '{}')
  const codex = { session_id: randomUUID(), cwd: '/projects/one' }
  const agy = { conversationId: randomUUID(), cwd: '/projects/one', hookEventName: 'PreInvocation' }
  const output = event('SessionStart', codex).hookSpecificOutput.additionalContext
  assert.match(output, /Project instructions/)
  assert.match(output, /SessionStart/)
  assert.equal(event('UserPromptSubmit', { ...codex, prompt: 'hello' }).hookSpecificOutput.additionalContext, 'hello')
  assert.equal(event('PreToolUse', { ...codex, tool_name: 'exec' }).hookSpecificOutput.permissionDecision, 'deny')
  assert.equal(event('PreInvocation', { ...agy, lastUserInput: 'test' }).injectSteps.at(-1).systemMessage.systemMessage, 'test')
  assert.deepEqual(event('PreInvocation', { ...agy, invocationNum: 2 }), {})
  assert.deepEqual(event('PreToolUse', { ...agy, toolCall: { name: 'shell' } }), { decision: 'deny', reason: 'shell' })
  assert.equal(event('PostToolUse', { ...agy, result: 'ok' }).overwriteResult, 'ok\nPostToolUse')
  assert.equal(event('Stop', agy).decision, 'continue')
  assert.deepEqual(event('Stop', { ...agy, continuationActive: true }), {})
  assert.deepEqual(event('Stop', { ...agy, terminationReason: 'USER_CANCELED' }), {})
  writeFileSync(join(plugin, 'hooks.json'), JSON.stringify({ $schema: schema, hooks: { Stop: [{ command: 'cmd', args: 'invalid' }] } }))
  await index.refresh()
  assert.equal(index.entries[0].error, 'UTR-661')
  assert.equal(index.snapshotBundle('one'), null)
})
