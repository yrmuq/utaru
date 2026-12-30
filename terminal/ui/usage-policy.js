const retryInterval = 10 * 60_000
const maxAttempts = 5

export function usageFailure(previous, issue, at = Date.now()) {
  if (issue === 'setup') return { at, issue, unavailable: true, retryAt: at + retryInterval }
  if (issue === 'unknown') return { at, issue, unavailable: true, manualOnly: true, retryAt: at + retryInterval }
  const transient = ['network', 'service', 'invalid-response', 'no-quota', 'cli-empty']
  if (!transient.includes(issue)) return { at, issue, unavailable: true, retryAt: null }

  const prior = transient.includes(previous?.issue) ? previous : null
  const attempts = Math.min((prior?.attempts ?? 0) + 1, maxAttempts)
  const manualOnly = attempts === maxAttempts
  const manualFailures = prior?.manualOnly ? Math.min((prior.manualFailures ?? 0) + 1, 2) : 0
  const wait = manualOnly
    ? manualFailures === 0 ? 0 : manualFailures === 1 ? retryInterval : 3 * retryInterval
    : retryInterval + Math.floor(Math.random() * 30_000)
  return { at, issue, unavailable: true, attempts, manualOnly, manualFailures, retryAt: at + wait }
}
