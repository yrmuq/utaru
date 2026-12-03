import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { AppRelease } from '../scripts/releases.mjs'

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
