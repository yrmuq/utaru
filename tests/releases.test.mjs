import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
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

test('a failed release check preserves the last known release and reports the failure after restart', async () => {
  const db = new DatabaseSync(':memory:')
  try {
    let response = Response.json({ tag_name: 'v0.7.0' })
    const releases = new AppRelease(db, '0.6.0', async () => response)
    await releases.check(1)
    response = new Response('', { status: 500 })
    await releases.check(86_400_001)
    const status = new AppRelease(db, '0.6.0').status()
    assert.equal(status.update.version, '0.7.0')
    assert.equal(status.checkFailed, true)
    response = Response.json({ tag_name: 'v0.6.0' })
    await releases.check(172_800_001)
    assert.deepEqual(releases.status(), { current: '0.6.0', update: null })
  } finally { db.close() }
})

test('release checks survive locked storage before and after the network request and recover after restart', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-release-lock-'))
  const path = join(root, 'state.sqlite')
  let db = new DatabaseSync(path)
  const writer = new DatabaseSync(path)
  t.after(() => {
    writer.close()
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const warnings = t.mock.method(console, 'warn', () => {})
  db.exec(`CREATE TABLE app_release(slot INTEGER PRIMARY KEY, checked_at INTEGER NOT NULL, latest_tag TEXT);
    INSERT INTO app_release VALUES(1, 0, 'v0.7.0')`)
  let calls = 0
  const fetchLatest = async () => {
    calls++
    if (calls <= 2) writer.exec('BEGIN IMMEDIATE')
    if (calls === 2) throw new Error('test network error')
    return Response.json({ tag_name: 'v0.8.0' })
  }
  const check = new AppRelease(db, '0.6.0', fetchLatest)
  const now = 86_400_000
  writer.exec('BEGIN IMMEDIATE')
  await check.check(now)
  writer.exec('ROLLBACK')
  assert.equal(calls, 0)
  await check.check(now)
  writer.exec('ROLLBACK')
  assert.equal(calls, 1)
  assert.equal(check.status().update.version, '0.7.0')
  db.close()
  db = new DatabaseSync(path)
  const restarted = new AppRelease(db, '0.6.0', fetchLatest)
  await restarted.check(now + 59_999)
  assert.equal(calls, 1)
  await restarted.check(now + 60_000)
  writer.exec('ROLLBACK')
  assert.equal(calls, 2)
  assert.equal(restarted.status().update.version, '0.7.0')
  await restarted.check(now + 120_000)
  await restarted.check(now + 180_000)
  assert.equal(calls, 3)
  assert.equal(restarted.status().update.version, '0.8.0')
  assert.equal(warnings.mock.callCount(), 3)
  for (const call of warnings.mock.calls) assert.match(call.arguments.join(' '), /^UTR-689: [^/]+$/)
})

test('only an actual CLI version change invalidates usage from the old version', async () => {
  let current = '1.6.4'
  const changed = []
  const releases = new Releases({}, { versions: async () => ({ current, latest: '1.6.5' }) })
  releases.onVersionChanged = provider => changed.push(provider)
  await releases.check('antigravity')
  await releases.check('antigravity')
  current = '1.6.5'
  await releases.check('antigravity')
  await releases.check('antigravity')
  assert.deepEqual(changed, ['antigravity'])
})

test('reports installer progress through version verification and clears it when the update ends', async () => {
  const installation = Promise.withResolvers()
  const verification = Promise.withResolvers()
  const initialVersion = { current: '1.0.0', latest: '1.1.0' }
  let downloadPercent = 0
  let installed = false
  const sandbox = {
    versions: () => installed ? verification.promise : initialVersion,
    install: (provider, options) => {
      assert.equal(provider, 'codex')
      assert.deepEqual(options, { update: true })
      return installation.promise
    },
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

test('the first-use installer leaves an installed CLI alone before checking upstream', t => {
  const directory = mkdtempSync(join(tmpdir(), 'utaru-install-only-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const installer = fileURLToPath(new URL('../scripts/install-cli.sh', import.meta.url))
  for (const [provider, bin] of [['antigravity', 'agy'], ['codex', 'codex']]) {
    const target = join(directory, provider, '.local', 'bin')
    mkdirSync(target, { recursive: true })
    writeFileSync(join(target, bin), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const result = spawnSync('/usr/bin/bash', ['-x', installer, provider, 'install'], {
      env: { HOME: directory, PATH: '/usr/bin:/bin' }, timeout: 5000, encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.doesNotMatch(result.stderr, /\+\s+(agy_version|codex_tag)\b/)
  }
})

test('dev and stable updates use separate caches and compare only builds on their own channel', async () => {
  const db = new DatabaseSync(':memory:')
  const digest = 'sha256:' + 'a'.repeat(64)
  const configDigest = 'sha256:' + 'b'.repeat(64)
  let version = '0.6.0-dev.10'
  const fetchImage = async url => {
    if (url.startsWith('https://ghcr.io/token?')) return Response.json({ token: 'test' })
    if (url.endsWith('manifests/dev')) return Response.json({ manifests: [
      { digest, platform: { os: 'linux', architecture: process.arch === 'arm64' ? 'arm64' : 'amd64' } },
    ] })
    if (url.endsWith('manifests/' + digest)) return Response.json({ config: { digest: configDigest } })
    if (url.endsWith('blobs/' + configDigest)) {
      return Response.json({ config: { Labels: { 'org.opencontainers.image.version': version } } })
    }
    throw new Error('unexpected URL')
  }
  try {
    const stable = new AppRelease(db, '0.6.0', async () => Response.json({ tag_name: '0.7.0' }))
    const dev = new AppRelease(db, '0.6.0-dev.9', fetchImage)
    await stable.check(1)
    await dev.check(1)
    assert.equal(dev.status().update.version, version)
    assert.equal(new AppRelease(db, version).status().update, null)
    version = '0.9.0'
    await dev.check(86_400_001)
    assert.equal(dev.status().checkFailed, true)
    assert.equal(dev.status().update.version, '0.6.0-dev.10')
    assert.equal(stable.status().update.version, '0.7.0')
  } finally { db.close() }
})
