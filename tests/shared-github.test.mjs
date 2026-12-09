import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { SharedGitHub } from '../scripts/shared-github.mjs'

test('shared GitHub shows the colorized device code and waits for authorization', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'utaru-shared-github-'))
  const gh = join(directory, 'gh')
  const github = new SharedGitHub(directory, {
    gh, pty: fileURLToPath(new URL('../scripts/pty-bridge.py', import.meta.url)),
  })
  github.env.PYTHONDONTWRITEBYTECODE = '1'
  t.after(async () => {
    github.close()
    await rm(directory, { recursive: true, force: true })
  })
  await writeFile(gh, String.raw`#!/bin/sh
if [ "$2" = token ]; then
    cat "$GH_CONFIG_DIR/token"
    exit
fi
test "$NO_COLOR" = 1 || exit 1
case " $* " in *" --scopes workflow "*) ;; *) exit 1 ;; esac
printf '! First copy your one-time code: \033[0;1;39mAB12'
sleep 0.05
printf '%b' '-CD34\033[0m\nPress Enter to open GitHub in your browser...'
read -r line || exit 1
while ! [ -f "$GH_CONFIG_DIR/approved" ]; do sleep 0.05; done
printf 'fixture-token' > "$GH_CONFIG_DIR/token"
`, { mode: 0o700 })
  const until = async predicate => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const status = await github.status()
      if (predicate(status)) return status
      await delay(25)
    }
    assert.fail('GitHub sign-in did not reach the expected state')
  }
  github.login()
  assert.deepEqual(await until(status => status.code), {
    connected: false, state: 'pending', code: 'AB12-CD34', url: 'https://github.com/login/device',
  })
  assert.equal(github.cancel(), true)
  assert.deepEqual(await until(status => status.state === 'idle'), { connected: false, state: 'idle' })

  github.login()
  assert.deepEqual(await until(status => status.code), {
    connected: false, state: 'pending', code: 'AB12-CD34', url: 'https://github.com/login/device',
  })
  await writeFile(join(directory, 'approved'), '')
  assert.deepEqual(await until(status => status.state === 'idle'), { connected: true, state: 'idle' })
})
