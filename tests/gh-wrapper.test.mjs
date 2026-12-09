import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const run = promisify(execFile)
const wrapperPath = fileURLToPath(new URL('../scripts/gh-wrapper.py', import.meta.url))

test('gh wrapper emulates PTY cursor responses and defaults for non-TTY auth login', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'utaru-gh-wrapper-'))
  const mockGh = join(directory, 'mock-gh.py')
  t.after(() => rm(directory, { recursive: true, force: true }))

  await writeFile(mockGh, `#!/usr/bin/env python3
import os, sys, tty, termios

fd = sys.stdin.fileno()
assert os.isatty(fd)
assert os.isatty(sys.stdout.fileno())
assert '--git-protocol' in sys.argv and 'https' in sys.argv
assert os.environ.get('BROWSER') == '/bin/false'

old = termios.tcgetattr(fd)
try:
    tty.setraw(fd)
    sys.stdout.write('? Authenticate Git with your GitHub credentials? (Y/n) \\x1b[6n')
    sys.stdout.flush()
    reply = ''
    while not reply.endswith('R'):
        reply += sys.stdin.read(1)
    assert reply.startswith('\\x1b[')
    answer = ''
    while not answer.endswith('\\r') and not answer.endswith('\\n'):
        answer += sys.stdin.read(1)
    assert answer.lower().startswith('y')
    sys.stdout.write('\\r\\n! First copy your one-time code: AB12-CD34\\r\\nPress Enter to open github.com in your browser... ')
    sys.stdout.flush()
    enter = sys.stdin.read(1)
    assert enter in ('\\r', '\\n')
    sys.stdout.write('\\r\\n! Failed opening a web browser at https://github.com/login/device\\r\\n')
    sys.stdout.flush()
finally:
    termios.tcsetattr(fd, termios.TCSADRAIN, old)
`, { mode: 0o700 })

  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }
  delete env.BROWSER
  const { stdout } = await run('python3', ['-c', `
import importlib.util, sys
spec = importlib.util.spec_from_file_location('gh_wrapper', sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
raise SystemExit(mod.main(['auth', 'login', '--hostname', 'github.com', '--web'], real_gh=sys.argv[2]))
`, wrapperPath, mockGh], { env, timeout: 10_000 })

  assert.match(stdout, /AB12-CD34/)
  assert.match(stdout, /https:\/\/github\.com\/login\/device/)

  const { stdout: passthrough } = await run('python3', ['-c', `
import importlib.util, sys
spec = importlib.util.spec_from_file_location('gh_wrapper', sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
assert not mod.is_interactive_login(['auth', 'status'], stdin_tty=False, stdout_tty=False, env={})
assert not mod.is_interactive_login(['auth', 'login', '--with-token'], stdin_tty=False, stdout_tty=False, env={})
assert not mod.is_interactive_login(['auth', 'login', '--help'], stdin_tty=False, stdout_tty=False, env={})
assert not mod.is_interactive_login(['auth', 'login', '--web'], stdin_tty=True, stdout_tty=True, env={})
assert mod.is_interactive_login(['auth', 'login', '--web'], stdin_tty=True, stdout_tty=True, env={'ANTIGRAVITY_SOURCE_METADATA': '{}'})
assert mod.is_interactive_login(['auth', 'login', '--web'], stdin_tty=False, stdout_tty=False, env={})
assert mod.login_args(['auth', 'login', '--web']) == ['auth', 'login', '--web', '--git-protocol', 'https']
assert mod.login_args(['auth', 'login', '-p', 'ssh']) == ['auth', 'login', '-p', 'ssh']
print('ok')
`, wrapperPath], { env, timeout: 10_000 })

  assert.equal(passthrough.trim(), 'ok')
})
