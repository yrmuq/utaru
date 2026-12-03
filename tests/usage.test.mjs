import assert from 'node:assert/strict'
import { test } from 'node:test'
import { quotaWindows } from '../scripts/usage.mjs'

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
