import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { quotaWindows, Usage } from '../scripts/usage.mjs'
import { AccountAuth } from '../scripts/account-auth.mjs'

test('normalizes each provider’s remaining usage and reset times', () => {
  const agy = quotaWindows('antigravity', { command: { data: { groups: [
    { buckets: [{ window: '5h', remaining_fraction: 0.5 }, { window: 'weekly', remaining_fraction: 0.25 }] },
    { buckets: [{ window: '5h', remaining_fraction: 0.16, reset_time: '2026-12-03T22:00:00Z' }] },
  ] } } })
  assert.deepEqual(agy.map(window => [window.label, window.remaining]), [['5h', 16], ['1w', 25]])
  assert.equal(agy[0].resetAt, Date.parse('2026-12-03T22:00:00Z'))
  const codex = quotaWindows('codex', { rateLimitsByLimitId: { codex: {
    primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1796335200 },
  } } })
  assert.deepEqual(codex, [{ label: '5h', remaining: 58, resetAt: 1796335200000 }])
  assert.deepEqual(quotaWindows('codex', {}), [])
})

test('backs off per account across automatic and manual quota requests and resets after recovery', async t => {
  let now = 100_000
  let attempts = 0
  let failing = false
  t.mock.method(Date, 'now', () => now)
  t.mock.method(Math, 'random', () => 0.5)
  const sandbox = {
    binary: () => process.execPath,
    bus: async () => {},
    hasAntigravityKeyring: async () => false,
    runCli: async () => {
      attempts++
      if (failing) throw new Error('Temporary provider error')
      return { stdout: JSON.stringify({ command: { data: { groups: [
        { buckets: [{ window: 'weekly', remaining_fraction: attempts === 1 ? 0.6 : 0.45 }] },
      ] } } }) }
    },
  }
  const usage = new Usage(sandbox)
  const auth = new AccountAuth(sandbox, usage)
  const profile = { id: 'one', provider: 'antigravity' }
  assert.equal((await usage.read(profile)).windows[0].remaining, 60)
  now += 11_000
  failing = true
  let failed = await usage.read(profile, true)
  let previousDelay = 0
  for (let failure = 0; failure < 6; failure++) {
    assert.equal(failed.unavailable, true)
    assert.equal(failed.windows[0].remaining, 60)
    const delay = failed.retryAt - failed.at
    assert.ok(delay >= 300_000 && delay <= 3_600_000)
    assert.ok(failure < 5 ? delay > previousDelay : delay === previousDelay)
    if (failure === 0) assert.equal(delay, 315_000)
    previousDelay = delay

    now = failed.retryAt - 1
    const before = attempts
    auth.status(profile, false)
    assert.deepEqual(await Promise.all([usage.read(profile), usage.read(profile, true)]), [failed, failed])
    await setImmediate()
    assert.equal(attempts, before)
    now++
    if (failure === 5) break
    const [automatic, manual] = await Promise.all([usage.read(profile), usage.read(profile, true)])
    assert.equal(automatic, manual)
    assert.equal(attempts, before + 1)
    failed = automatic
  }
  failing = false
  const fresh = await usage.read(profile, true)
  assert.equal(fresh.windows[0].remaining, 45)
  assert.equal(fresh.unavailable, false)
  assert.equal(fresh.retryAt, null)
  assert.equal(fresh.signedIn, true)

  now += 11_000
  failing = true
  const restartedBackoff = await usage.read(profile, true)
  assert.equal(restartedBackoff.retryAt - restartedBackoff.at, 315_000)
})
