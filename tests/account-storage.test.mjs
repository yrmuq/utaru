import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

test('old personal skills and notes are removed without archiving, changing shared files or losing history', () => {
  execFileSync('python3', ['-B', 'tests/account-storage.py'], { env: { ...process.env, PYTHONPATH: process.cwd() } })
})

test('provider memory is disabled independently of shared skills and prior user settings', t => {
  const home = mkdtempSync(join(tmpdir(), 'utaru-account-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const env = { HOME: home, XDG_RUNTIME_DIR: home, UTARU_SHARED_AUTH_DIR: home, UTARU_SHARED_AUTH_SOCK: join(home, 'test.sock') }
  writeFileSync(join(home, 'mcp.json'), '[]')
  const config = join(home, '.gemini', 'config')
  mkdirSync(config, { recursive: true })
  const file = join(config, 'skills.json')
  writeFileSync(file, JSON.stringify({ entries: [{ path: '/personal' }], other: true }))
  execFileSync('/usr/bin/python3', ['-B', 'scripts/session-hook.py', 'skills', 'antigravity'], { env })
  assert.deepEqual(JSON.parse(readFileSync(file)), {
    entries: [{ path: '/skills' }, { path: '/opt/utaru/scripts/agent-skills' }], other: true,
  })
  for (const command of ['app-server', 'exec', 'resume']) {
    const args = execFileSync(process.execPath, ['scripts/shared-cli.mjs', 'codex', '/usr/bin/echo', command],
      { env, encoding: 'utf8' }).trim().split(' ')
    for (const key of ['features.memories', 'features.external_agent_memory_import',
      'memories.generate_memories', 'memories.use_memories']) {
      assert.equal(args[args.indexOf(key + '=false') - 1], '-c')
    }
    assert.equal(command === 'app-server' ? args[0] : args.at(-1), command)
  }
})

test('Antigravity checks the installed version without consuming the request from stdin', t => {
  const temp = mkdtempSync(join(tmpdir(), 'utaru-agy-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const wrapper = readFileSync('scripts/shared-bin/agy', 'utf8')
    .replace('/usr/bin/python3 /opt/utaru/scripts/session-hook.py mcp antigravity', ':')
    .replace('/core/cli/antigravity/.local/bin/agy', join(temp, 'agy'))
  writeFileSync(join(temp, 'agy'), [
    '#!/bin/sh',
    'if [ "$2" = "--version" ]; then cat >/dev/null; exit "$VERSION_STATUS"; fi',
    'echo "$*"',
    'cat',
  ].join('\n'), { mode: 0o755 })
  for (const [status, args] of [['0', '--disable-memory acp'], ['1', 'acp']]) {
    const output = execFileSync('/usr/bin/bash', ['-c', wrapper, 'agy', 'acp'],
      { env: { VERSION_STATUS: status }, input: 'request', encoding: 'utf8' })
    assert.equal(output, args + '\nrequest')
  }
})
