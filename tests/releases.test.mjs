import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { AppRelease, Releases } from '../scripts/releases.mjs'

test('shares the stable release check across restarts and compares versions numerically', async () => {
  const db = new DatabaseSync(':memory:')
  let requests = 0
  const fetchLatest = async url => {
    assert.equal(url, 'https://api.github.com/repos/yrmuq/utaru/releases/latest')
    requests++
    return Response.json({ tag_name: 'v0.10.0', html_url: 'https://example.test/ignored' })
  }
  try {
    const first = new AppRelease(db, '0.9.9', fetchLatest)
    await Promise.all([first.check(100), first.check(100)])
    const restarted = new AppRelease(db, '0.9.9', fetchLatest)
    await restarted.check(86_400_099)
    assert.equal(requests, 1)
    assert.deepEqual(restarted.status(), { current: '0.9.9', update: {
      version: '0.10.0', url: 'https://github.com/yrmuq/utaru/releases/tag/v0.10.0',
    } })
    const upgraded = new AppRelease(db, '0.10.0', fetchLatest)
    assert.equal(upgraded.status().update, null)
    await upgraded.check(86_400_100)
    assert.equal(requests, 2)
  } finally { db.close() }
})

test('reports installer progress through version verification and clears it when the update ends', async () => {
  const installation = Promise.withResolvers()
  const verification = Promise.withResolvers()
  const initialVersion = { current: '1.0.0', latest: '1.1.0' }
  let downloadPercent = 0
  let installed = false
  const sandbox = {
    versions: () => installed ? verification.promise : initialVersion,
    install: () => installation.promise,
    installProgress: () => installed ? undefined : { percent: downloadPercent },
  }
  const state = { db: { prepare: () => ({ get: () => undefined }) } }
  const releases = new Releases(state, sandbox, { list: () => [] }, { forProvider: () => undefined })
  const codex = () => releases.list().find(row => row.provider === 'codex')

  await releases.check('codex')
  assert.equal(codex().updatePercent, null)
  releases.update('codex')
  assert.equal(codex().updating, true)
  assert.equal(codex().updatePercent, 0)
  downloadPercent = 46
  assert.equal(codex().updatePercent, 46)

  installed = true
  installation.resolve()
  await setImmediate()
  assert.equal(codex().updatePercent, 98)
  assert.equal(codex().current, '1.0.0')

  verification.resolve({ ...initialVersion, current: '1.1.0' })
  await setImmediate()
  assert.equal(codex().updating, false)
  assert.equal(codex().updatePercent, null)
  assert.equal(codex().current, '1.1.0')
})
