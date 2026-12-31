import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { quotaWindows, Usage, usageErrorDetail } from '../scripts/usage.mjs'
import { AccountAuth } from '../scripts/account-auth.mjs'
import { StdioRPC } from '../scripts/stdio-rpc.mjs'

test('a background check before installation cannot hide the first Antigravity quota for ten minutes', async () => {
  const profile = { id: 'reviewer', provider: 'antigravity' }
  let installed = false, calls = 0
  const usage = new Usage({
    binary: () => installed ? process.execPath : process.execPath + '-not-installed',
    bus: async () => {},
    runCli: async () => {
      calls++
      return { stdout: '{"command":{"data":{"groups":[{"buckets":[{"window":"5h","remaining_fraction":0.62}]}]}}}' }
    },
  })
  const read = () => usage.read(profile, { checkingSignIn: true })
  assert.equal((await read()).issue, 'setup')
  assert.equal(calls, 0)
  installed = true
  const [first, second] = await Promise.all([read(), read()])
  assert.equal(first.windows[0].remaining, 62)
  assert.equal(second, first)
  assert.equal(await read(), first)
  assert.equal(calls, 1)
})

test('Antigravity 1.6.5 reads the final result and keeps the two account windows without an email', async () => {
  const account = { id: 'agy', provider: 'antigravity' }
  const groups = [{ buckets: [{ window: 'weekly', remaining_fraction: 0.83 }] },
    { buckets: [{ window: '5h', remaining_fraction: 0.71 }, { window: 'weekly', remaining_fraction: 0.63 }] }]
  let result = { status: 'SUCCESS', command: { data: { groups } } }
  const sandbox = { binary: () => process.execPath, bus: async () => {}, runCli: async () => ({
    stdout: ['{"event":"init"}', JSON.stringify({ event: 'result', result }), '{"event":"done"}'].join('\n'),
  }) }
  const usage = new Usage(sandbox)
  const data = await usage.read(account, { checkingSignIn: true })
  assert.equal(data.signedIn, true)
  assert.deepEqual(data.windows.map(w => [w.label, w.remaining]), [['5h', 71], ['1w', 63]])
  result = { status: 'ERROR', error: { code: 503, message: 'Backend failed' } }
  usage.forget(account.id)
  assert.equal((await usage.read(account)).issue, 'service')
  result = { status: 'ERROR', error: 'authentication failed or timed out' }
  usage.forget(account.id)
  const network = await usage.read(account, { checkingSignIn: true })
  assert.equal(network.issue, 'network')
  assert.equal(network.signedIn, undefined)
})

test('a silent quota failure falls back to native login status without requiring an email', async () => {
  const account = { id: 'keyless', provider: 'antigravity' }
  const sandbox = { binary: () => process.execPath, bus: async () => {}, runCli: async (_, args) => {
    assert.deepEqual(args, ['login', '--status'])
    return { stdout: '' }
  } }
  const auth = new AccountAuth(sandbox, { read: async () => ({ unavailable: true, issue: 'cli-empty' }) })
  assert.equal(auth.status(account), false)
  await setImmediate()
  assert.equal(auth.status(account), true)
})

test('quota denial and a sign-in timeout do not sign out a verified Antigravity account', async () => {
  const account = { id: 'agy', provider: 'antigravity' }
  let status = async () => ({ stdout: 'Signed in' })
  const sandbox = { binary: () => process.execPath, bus: async () => {}, runCli: async (_, args) => {
    if (args[0] === 'usage') throw new Error('HTTP 403 Forbidden')
    assert.deepEqual(args, ['login', '--status'])
    return status()
  } }
  const usage = new Usage(sandbox)
  const auth = new AccountAuth(sandbox, usage)
  assert.equal(await auth.verify(account), true)
  assert.equal((await usage.read(account)).issue, 'auth')
  status = async () => { throw new Error('connection timed out') }
  assert.equal(await auth.verify(account), undefined)
  assert.equal(auth.status(account), true)
  status = async () => { throw Object.assign(new Error('Error: not signed in; run agy login to sign in'), { code: 1 }) }
  assert.equal(await auth.verify(account), false)
  assert.equal(auth.status(account), false)
})

test('a late sign-in check from an old CLI cannot discard the current session', async () => {
  const account = { id: 'agy', provider: 'antigravity' }
  const late = Promise.withResolvers()
  let check = async () => ({ signedIn: true })
  const auth = new AccountAuth({ binary: () => process.execPath, bus: async () => {},
    runCli: async () => { throw new Error('not signed in') } }, { read: () => check() })
  assert.equal(await auth.verify(account), true)
  check = () => late.promise
  const old = auth.verify(account)
  await setImmediate()
  auth.invalidateCheck(account.id)
  check = async () => ({ signedIn: true })
  assert.equal(auth.status(account), true)
  assert.equal(auth.checking(account.id), true)
  late.resolve({ issue: 'setup', unavailable: true, signedIn: false })
  await old
  await setImmediate()
  assert.equal(auth.status(account), true)
})

test('upgrading Antigravity releases stale CLI failures without retrying a server rate limit', async () => {
  const profiles = ['old', 'limited', 'delayed'].map(id => ({ id, provider: 'antigravity' }))
  const [old, limited, delayed] = profiles
  const pending = Promise.withResolvers()
  let installed = false
  const usage = new Usage({ binary: () => process.execPath, bus: async () => {}, runCli: async profile => {
    if (profile === limited) throw new Error('HTTP 429 Too Many Requests')
    if (!installed && profile === delayed) return pending.promise
    if (!installed) throw new Error('unknown flag: --json')
    return { stdout: '{"command":{"data":{"groups":[{"buckets":[{"window":"5h","remaining_fraction":0.45}]}]}}}' }
  } })
  const limit = await usage.read(limited)
  const stale = usage.read(delayed)
  await setImmediate()
  assert.equal((await usage.read(old)).issue, 'flags')
  installed = true
  usage.antigravityUpdated(profiles)
  const fresh = await usage.read(delayed)
  pending.reject(new Error('unknown flag: --json'))
  await stale
  assert.equal((await usage.read(delayed)), fresh)
  assert.equal((await usage.read(old)).windows[0].remaining, 45)
  assert.equal(await usage.read(limited), limit)
})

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

test('makes five connection attempts, then requires a manual check and enforces its cooldown', async t => {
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
      if (failing) throw new Error('connection reset by peer')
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
  const force = { force: true }
  let failed = await usage.read(profile, force)
  for (let attempt = 1; attempt <= 5; attempt++) {
    assert.equal(failed.unavailable, true)
    assert.equal(failed.issue, 'network')
    assert.equal(failed.windows[0].remaining, 60)
    assert.equal(failed.attempts, attempt)
    assert.equal(failed.manualOnly, attempt === 5)
    assert.equal(failed.retryAt - failed.at, attempt === 5 ? 0 : 615_000)
    if (attempt === 5) break

    now = failed.retryAt - 1
    const before = attempts
    auth.status(profile, false)
    assert.deepEqual(await Promise.all([usage.read(profile), usage.read(profile, force)]), [failed, failed])
    await setImmediate()
    assert.equal(attempts, before)
    now++
    const [automatic, manual] = await Promise.all([usage.read(profile), usage.read(profile, force)])
    assert.equal(automatic, manual)
    assert.equal(attempts, before + 1)
    failed = automatic
  }
  now += 60 * 60_000
  auth.status(profile, false)
  assert.equal(await usage.read(profile), failed)
  await setImmediate()
  assert.equal(attempts, 6)
  for (const wait of [600_000, 1_800_000, 1_800_000]) {
    const cooldown = await usage.read(profile, force)
    assert.equal(cooldown.retryAt, now + wait)
    now = cooldown.retryAt - 1
    const before = attempts
    await Promise.all(Array.from({ length: 100 }, () => usage.read(profile, force)))
    assert.equal(attempts, before)
    now++
    assert.equal(await usage.read(profile), cooldown)
  }
  failing = false
  const fresh = await usage.read(profile, force)
  assert.equal(fresh.windows[0].remaining, 45)
  assert.equal(fresh.unavailable, false)
  assert.equal(fresh.retryAt, null)
  assert.equal(fresh.signedIn, true)

  now += 11_000
  failing = true
  const restartedBackoff = await usage.read(profile, force)
  assert.equal(restartedBackoff.attempts, 1)
  assert.equal(restartedBackoff.retryAt - restartedBackoff.at, 615_000)
})

test('stops quota checks for incompatible CLI flags and rate limits until the service restarts', async t => {
  let now = 100_000
  let codexStarts = 0
  let agyStarts = 0
  let failure = 'HTTP 429 Too Many Requests'
  t.mock.method(Date, 'now', () => now)
  const sandbox = {
    binary: () => process.execPath,
    bus: async () => {},
    spawnCli(_profile, _args, options) {
      codexStarts++
      assert.equal(options.captureStderr, true)
      return spawn(process.execPath, ['-e', `
        process.stderr.write('error: the following required arguments were not provided:\\n  <--startup-oauth|--print-startup-config>\\n')
        process.exitCode = 2
      `], { stdio: ['pipe', 'pipe', 'pipe'] })
    },
    runCli: async (_, args) => {
      if (args[0] === 'usage') agyStarts++
      throw new Error(failure)
    },
  }
  const usage = new Usage(sandbox)
  const codex = { id: 'one', provider: 'codex' }
  const agy = { id: 'two', provider: 'antigravity' }
  assert.equal((await usage.read(codex)).issue, 'flags')
  assert.equal((await usage.read(agy)).issue, 'rate-limit')
  now += 3 * 60 * 60_000
  usage.refresh(codex.id)
  usage.refresh(agy.id)
  assert.equal((await usage.read(codex, { force: true })).issue, 'flags')
  assert.equal((await usage.read({ ...codex, id: 'three' })).issue, 'flags')
  assert.equal((await usage.read(agy, { force: true })).issue, 'rate-limit')
  assert.equal(codexStarts, 1)
  assert.equal(agyStarts, 1)

  failure = 'Please sign in to view account usage.'
  const restarted = new Usage(sandbox)
  assert.equal((await restarted.read(agy, { checkingSignIn: true })).issue, 'setup')
  assert.equal(agyStarts, 2)
  restarted.refresh(agy.id)
  failure = 'HTTP 503 Service Unavailable'
  assert.equal((await restarted.read(agy)).issue, 'service')
})

test('recovers from silent CLI timeouts and throttles manual retries of unclassified failures', async t => {
  let now = 100_000
  let calls = 0
  let failure = Object.assign(new Error('Command failed'), { killed: true, signal: 'SIGTERM', code: null })
  t.mock.method(Date, 'now', () => now)
  t.mock.method(Math, 'random', () => 0)
  const usage = new Usage({
    binary: () => process.execPath,
    bus: async () => {},
    runCli: async () => {
      calls++
      if (failure) throw failure
      return { stdout: '{"command":{"data":{"groups":[{"buckets":[{"window":"5h","remaining_fraction":0.6}]}]}}}' }
    },
  })
  const profile = { id: 'one', provider: 'antigravity' }
  const timedOut = await usage.read(profile)
  assert.equal(timedOut.issue, 'network')
  assert.equal(timedOut.attempts, 1)
  now = timedOut.retryAt - 1
  assert.equal(await usage.read(profile, { force: true }), timedOut)
  now++
  failure = new Error('Empty error output')
  const unknown = await usage.read(profile)
  assert.equal(unknown.issue, 'unknown')
  assert.equal(unknown.manualOnly, true)
  assert.equal(unknown.retryAt - now, 600_000)
  assert.equal(await usage.read(profile, { force: true }), unknown)
  now = unknown.retryAt + 3_600_000
  assert.equal(await usage.read(profile), unknown)
  assert.equal(calls, 2)
  failure = null
  const recovered = await Promise.all([usage.read(profile, { force: true }), usage.read(profile, { force: true })])
  assert.equal(calls, 3)
  assert.equal(recovered[0], recovered[1])
  assert.equal(recovered[0].windows[0].remaining, 60)
})

test('verifies Antigravity sign-in without GNOME Keyring and drops stale pre-login quota cache', async () => {
  let resolvePreLogin
  let token = { present: true, mtimeMs: 1000 }
  let usageResponse = () => Promise.reject(new Error('Please sign in to view account usage.'))
  const sandbox = {
    binary: () => process.execPath,
    bus: async () => { throw new Error('UTR-031: No gnome-keyring available') },
    antigravityToken: () => token,
    hasAntigravityKeyring: async () => false,
    runCli: () => usageResponse(),
  }
  const usage = new Usage(sandbox)
  const auth = new AccountAuth(sandbox, usage)
  const profile = { id: 'agy-test', provider: 'antigravity' }

  // Old token rejected by CLI -> explicitly signed out even without keyring.
  assert.equal(await auth.verify(profile, { afterLogin: false }), false)
  // Simulate expired-token auth error cached before sign-in, plus slow in-flight read racing login completion.
  usageResponse = () => new Promise(resolve => { resolvePreLogin = resolve })
  usage.forget(profile.id)
  const staleRead = usage.read(profile, { checkingSignIn: false })
  await setImmediate()
  const startedAt = 5000
  token = { present: true, mtimeMs: 5500 }
  usage.forget(profile.id)
  usageResponse = async () => { throw new Error('HTTP 429 Too Many Requests') }
  assert.equal(await auth.verify(profile, { afterLogin: true, startedAt }), true)
  resolvePreLogin({ stdout: '' })
  await staleRead
  assert.equal(auth.status(profile, false), true)

  // With working quota response and no token file on disk, login still verifies cleanly.
  token = null
  usageResponse = async () => ({ stdout: '{"command":{"data":{"groups":[{"buckets":[{"window":"5h","remaining_fraction":0.8}]}]}}}' })
  usage.refresh(profile.id, { afterLogin: true })
  assert.equal(await auth.verify(profile, { afterLogin: true, startedAt: 6000 }), true)
})

test('classifies Go/gRPC Antigravity errors, parses noisy JSON output, and scrubs usage error details', async () => {
  let behavior = null
  const sandbox = {
    binary: () => process.execPath,
    bus: async () => {},
    runCli: async () => behavior(),
  }
  const usage = new Usage(sandbox)
  const profile = { id: 'agy-diag', provider: 'antigravity' }

  const cases = [
    [Object.assign(new Error('Command failed: /usr/bin/setpriv ...'), { code: 1, stderr: 'Get "https://daily-cloudcode-pa.googleapis.com": dial tcp 1.2.3.4:443: i/o timeout' }), 'network'],
    [Object.assign(new Error('Command failed: /usr/bin/setpriv ...'), { code: 1, stderr: 'rpc error: code = Unauthenticated desc = Bearer ya29.secret_token_123456' }), 'auth'],
    [Object.assign(new Error('Command failed: /usr/bin/setpriv ...'), { code: 1, stderr: 'rpc error: code = ResourceExhausted desc = quota exceeded' }), 'rate-limit'],
    [Object.assign(new Error('Command failed: /usr/bin/setpriv ...'), { code: 1, stderr: 'rpc error: code = Unavailable desc = upstream unavailable' }), 'service'],
  ]
  for (const [err, expected] of cases) {
    usage.forget(profile.id)
    behavior = async () => { throw err }
    const res = await usage.read(profile)
    assert.equal(res.issue, expected)
    assert.ok(res.detail)
    assert.doesNotMatch(res.detail, /setpriv|ya29\.secret_token_123456/)
  }

  // Leading non-JSON warning line before JSON output still parses cleanly.
  usage.forget(profile.id)
  behavior = async () => ({ stdout: 'WARNING: telemetry disabled\n{"status":"SUCCESS","command":{"data":{"groups":[{"buckets":[{"window":"5h","remaining_fraction":0.75}]}]}}}\n' })
  const ok = await usage.read(profile)
  assert.equal(ok.unavailable, false)
  assert.equal(ok.windows[0].remaining, 75)

  // Exit 0 with status ERROR classifies the payload instead of returning no-quota.
  usage.forget(profile.id)
  behavior = async () => ({ stdout: JSON.stringify({ status: 'ERROR', error: 'HTTP 403 Forbidden: account not authorized' }) })
  const payloadErr = await usage.read(profile)
  assert.equal(payloadErr.issue, 'auth')
  assert.match(payloadErr.detail, /403 Forbidden/)

  // Detail scrubbing hides bearer tokens, JWTs, and key=value secrets.
  const scrubbed = usageErrorDetail(Object.assign(new Error('Command failed: /usr/bin/setpriv /bin/agy'), {
    code: 1,
    stderr: 'Error: Authorization Bearer secret123 access_token=tok999 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijkl',
  }))
  assert.match(scrubbed, /^exit 1:/)
  assert.doesNotMatch(scrubbed, /secret123|tok999|eyJhbGci|setpriv/)
})

test('Antigravity recovers from service failures, malformed and empty results without losing the last reading', async t => {
  let now = 1_800_000_000_000
  t.mock.method(Date, 'now', () => now)
  const account = { id: 'temporary', provider: 'antigravity' }
  const snapshots = []
  const success = 'warning\n{\n"command":{"data":{"groups":[null,{"buckets":[null,{"window":"weekly","remaining_fraction":"0.62","reset_time":"1800000100"}]}]}}\n}\n'
  const replies = [success, '{"status":"ERROR","error":"HTTP 503"}', 'not json', '{"command":{"data":{"groups":[]}}}', success]
  const usage = new Usage({ binary: () => process.execPath, bus: async () => {},
    runCli: async () => ({ stdout: replies.shift() }) }, (_, value) => snapshots.push(value))
  const initial = await usage.read(account)
  assert.equal(initial.windows[0].resetAt, 1800000100000)
  now += 300001
  for (const issue of ['service', 'invalid-response', 'no-quota']) {
    const failed = await usage.read(account)
    assert.equal(failed.issue, issue)
    assert.equal(failed.windows[0].remaining, 62)
    assert.ok(failed.retryAt > now)
    assert.equal(await usage.read(account, { force: true }), failed)
    now = failed.retryAt
  }
  assert.equal((await usage.read(account)).unavailable, false)
  assert.equal(snapshots.length, 2)
  assert.doesNotMatch(usageErrorDetail({ message: 'user@example.org "access_token":"sensitive secret"' }), /example|sensitive|secret/)
})

test('Antigravity keeps an account signed in during transient or unknown quota errors when a local token exists', async t => {
  let now = 200_000
  let error = new Error('unexpected eof')
  let token = { present: true, mtimeMs: 1000 }
  let calls = 0
  t.mock.method(Date, 'now', () => now)
  const sandbox = {
    binary: () => process.execPath,
    bus: async () => {},
    antigravityToken: () => token,
    hasAntigravityKeyring: async () => false,
    runCli: async () => { calls++; throw error },
  }
  const usage = new Usage(sandbox)
  const auth = new AccountAuth(sandbox, usage)
  const profile = { id: 'agy-eof', provider: 'antigravity' }

  // Cold start with EOF/network failure and local token: stays signed in without extra CLI calls.
  assert.equal(auth.status(profile, false), false)
  await setImmediate()
  await setImmediate()
  assert.equal(auth.status(profile, false), true)
  assert.equal(calls, 1)

  // Unclassified 404 failure with local token also preserves signedIn.
  usage.forget(profile.id)
  auth.forget(profile.id)
  error = new Error('HTTP 404 Not Found')
  auth.status(profile, false)
  await setImmediate()
  await setImmediate()
  assert.equal(auth.status(profile, false), true)
  assert.equal(calls, 2)

  // Without a local token, unknown/network errors still leave signedIn false.
  usage.forget(profile.id)
  auth.forget(profile.id)
  token = null
  error = new Error('unexpected eof')
  auth.status(profile, false)
  await setImmediate()
  await setImmediate()
  assert.equal(auth.status(profile, false), false)
  assert.equal(calls, 3)

  // A previously confirmed signed-out state is not overridden by a token file during a transient failure.
  usage.forget(profile.id)
  auth.forget(profile.id)
  token = { present: true, mtimeMs: 1000 }
  const signedOutAuth = new AccountAuth(sandbox, { read: async () => ({ unavailable: true, issue: 'network', signedIn: false }) })
  signedOutAuth.status(profile, false)
  await setImmediate()
  await setImmediate()
  assert.equal(signedOutAuth.status(profile, false), false)
})

test('Codex uses the actual quota response after startup noise and releases the sign-in cache', async () => {
  const profile = { id: 'login', provider: 'codex' }
  const success = { result: { rateLimits: { primary: { usedPercent: 27, windowDurationMins: 300 } } } }
  const network = { error: { code: -32603, message: 'error sending request: connection reset Bearer private-token' } }
  const replies = [
    { error: { code: -32600, message: 'codex account authentication required to read rate limits' } },
    network, success, network, network,
    { error: { code: -32603, message: 'HTTP 429 Too Many Requests' } },
  ]
  let starts = 0
  const usage = new Usage({
    binary: () => process.execPath,
    spawnCli() {
      starts++
      const reply = replies.shift()
      return spawn(process.execPath, ['-e', `
        console.error("ERROR codex_app_server: Codex's Linux sandbox uses bubblewrap and needs access to create user namespaces.")
        require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
          const { id, method } = JSON.parse(line)
          if (id === undefined) return
          const response = method === 'initialize' ? { result: {} } : ${JSON.stringify(reply)}
          console.log(JSON.stringify({ id, ...response }))
        })
      `])
    },
  })
  const setup = await usage.read(profile, { checkingSignIn: true })
  assert.equal(setup.issue, 'setup')
  assert.match(setup.detail, /authentication required/)
  assert.equal(await usage.read(profile, { checkingSignIn: true, force: true }), setup)
  const [fresh, shared] = await Promise.all([usage.read(profile), usage.read(profile, { force: true })])
  assert.equal(fresh, shared)
  assert.equal(fresh.windows[0].remaining, 73)
  assert.equal(starts, 3)

  usage.forget(profile.id)
  const failed = await usage.read(profile)
  assert.equal(failed.issue, 'network')
  assert.equal(failed.attempts, 2)
  assert.match(failed.detail, /-32603: error sending request/)
  assert.doesNotMatch(failed.detail, /bubblewrap|private-token/)
  assert.equal(await usage.read(profile, { force: true }), failed)
  assert.equal(starts, 5)

  usage.forget(profile.id)
  assert.equal((await usage.read(profile)).issue, 'rate-limit')
  assert.equal(starts, 6)
})

test('native clients get a state change when a background Codex sign-in check finishes', async () => {
  const account = { id: 'login', provider: 'codex' }
  let changes = 0
  let loggedIn = true
  const auth = new AccountAuth({
    binary: () => process.execPath,
    bus: async () => {},
    runCli: async () => { if (!loggedIn) throw new Error('Not logged in') },
  }, null, () => { changes++ })
  assert.equal(auth.status(account), false)
  await setImmediate()
  assert.equal(auth.status(account), true)
  assert.equal(changes, 1)
  await auth.verify(account)
  assert.equal(changes, 1)
  loggedIn = false
  await auth.verify(account)
  assert.equal(changes, 2)
})

test('Antigravity retries a silent exit and reads structured output even on exit 1', async t => {
  let now = 1_800_000_000_000
  t.mock.method(Date, 'now', () => now)
  const calls = []
  const account = { id: 'silent', provider: 'antigravity' }
  const success = '{"command":{"data":{"groups":[{"buckets":[{"window":"weekly","remaining_fraction":0.65}]}]}}}'
  const usage = new Usage({ binary: () => process.execPath, bus: async () => {},
    runCli: async (_, args) => {
      calls.push(args)
      throw Object.assign(new Error('Command failed: /usr/bin/setpriv'), { code: 1, stderr: '',
        stdout: calls.length === 2 ? '{"event":"started"}\n' + success + '\n{"event":"done"}' : '' })
    },
  })
  const result = await usage.read(account)
  assert.deepEqual(calls, [['usage', '--json'], ['usage', '--output-format', 'stream-json']])
  assert.equal(result.windows[0].remaining, 65)
  now += 300001
  const stale = await usage.read(account)
  assert.equal(stale.issue, 'cli-empty')
  assert.equal(stale.windows[0].remaining, 65)
  assert.equal(stale.lastSuccessAt, result.at)
  assert.ok(stale.retryAt > now)
  assert.equal(await usage.read(account, { force: true }), stale)
  assert.equal(calls.length, 3)
})

const usagePrompt = () => Object.assign(new Error('Command failed'), {
  code: 1, stderr: 'Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.',
})
const agySuccess = { stdout: '{"command":{"data":{"groups":[{"buckets":[{"window":"5h","remaining_fraction":0.74}]}]}}}' }

test('a sign-in prompt from usage is rechecked once against the actual Antigravity login', async () => {
  const calls = []
  const profile = { id: 'agy', provider: 'antigravity' }
  const sandbox = { binary: () => process.execPath, bus: async () => {}, runCli: async (_, args) => {
    calls.push(args)
    if (args[0] === 'login') return { stdout: 'Signed in' }
    if (args.includes('stream-json')) return agySuccess
    throw usagePrompt()
  } }
  const usage = new Usage(sandbox)
  const [a, b] = await Promise.all([usage.read(profile), usage.read(profile, { force: true })])
  assert.equal(a, b)
  assert.equal(a.windows[0].remaining, 74)
  assert.deepEqual(calls, [['usage', '--json'], ['login', '--status'], ['usage', '--output-format', 'stream-json']])
})

test('verified Antigravity accounts recover from repeated usage prompts without losing the last limits', async t => {
  let now = 100_000, down = false, reads = 0
  t.mock.method(Date, 'now', () => now)
  const profile = { id: 'agy', provider: 'antigravity' }
  const sandbox = { binary: () => process.execPath, bus: async () => {}, runCli: async (_, args) => {
    if (args[0] === 'login') return { stdout: 'Signed in' }
    reads++
    if (down) throw usagePrompt()
    return agySuccess
  } }
  const usage = new Usage(sandbox)
  const auth = new AccountAuth(sandbox, usage)
  assert.equal(await auth.verify(profile), true)
  now += 11_000
  down = true
  const failed = await usage.read(profile, { force: true })
  assert.equal(failed.issue, 'no-quota')
  assert.equal(failed.signedIn, true)
  assert.equal(failed.lastSuccessAt, 100_000)
  assert.equal(failed.windows[0].remaining, 74)
  assert.equal(failed.attempts, 2)
  assert.equal(await auth.verify(profile), true)
  assert.equal(reads, 3)
  now = failed.retryAt
  down = false
  assert.equal((await usage.read(profile)).unavailable, false)
  assert.equal(reads, 4)
})

test('an expired Antigravity login is not hidden by a stale keyring or cached across a new sign-in', async t => {
  let now = 100_000, expired = true
  t.mock.method(Date, 'now', () => now)
  const profile = { id: 'agy', provider: 'antigravity' }
  const sandbox = { binary: () => process.execPath, bus: async () => {}, hasAntigravityKeyring: async () => true,
    runCli: async (_, args) => {
      if (args[0] === 'login') {
        if (expired) throw new Error('Error: not signed in; run agy login to sign in')
        return { stdout: 'Signed in' }
      }
      if (expired) throw usagePrompt()
      return agySuccess
    },
  }
  const usage = new Usage(sandbox)
  const auth = new AccountAuth(sandbox, usage)
  assert.equal(await auth.verify(profile), false)
  assert.equal((await usage.read(profile, { checkingSignIn: true })).issue, 'setup')
  now += 4000
  expired = false
  assert.equal(await auth.verify(profile), true)
  assert.equal((await usage.read(profile)).windows[0].remaining, 74)
  usage.forget(profile.id)
  expired = true
  const out = await usage.read(profile)
  assert.equal(out.issue, 'auth')
  assert.equal(out.signedIn, false)
  assert.ok(out.retryAt > now)
})

test('Codex shares one bounded deadline across startup and quota and retries a timeout after 30 seconds', async t => {
  let now = 100_000, failing = false
  t.mock.method(Date, 'now', () => now)
  const profile = { id: 'codex', provider: 'codex' }
  const seen = []
  t.mock.method(StdioRPC.prototype, 'request', async (method, _, timeout) => {
    seen.push([method, timeout])
    if (method === 'initialize') { now += 2000; return {} }
    if (failing) throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT', rpcMethod: method })
    now += 18_000
    return { rateLimits: { primary: { usedPercent: 23, windowDurationMins: 300 } } }
  })
  const usage = new Usage({ binary: () => process.execPath, spawnCli: () => spawn(process.execPath, ['-e', 'process.stdin.resume()']) })
  assert.equal((await usage.read(profile)).windows[0].remaining, 77)
  assert.deepEqual(seen, [['initialize', 28000], ['account/rateLimits/read', 26000]])
  failing = true
  now += 11_000
  const failed = await usage.read(profile, { force: true })
  assert.equal(failed.issue, 'network')
  assert.match(failed.detail, /account limits/)
  assert.equal(failed.windows[0].remaining, 77)
  assert.equal(failed.retryAt, now + 30_000)
  now = failed.retryAt - 1
  assert.equal(await usage.read(profile, { force: true }), failed)
  now++
  const second = await usage.read(profile)
  assert.equal(second.attempts, 2)
  assert.ok(second.retryAt >= now + 600_000)
  now = second.retryAt
  failing = false
  assert.equal((await usage.read(profile)).unavailable, false)
  assert.match(usageErrorDetail({ code: 'ETIMEDOUT', rpcMethod: 'initialize' }), /startup/)
})

test('an unavailable Antigravity keyring does not expire the session or hide valid file-based usage', async t => {
  let now = 100_000, down = false
  t.mock.method(Date, 'now', () => now)
  const profile = { id: 'keyring', provider: 'antigravity' }
  const sandbox = { binary: () => process.execPath, bus: async () => { throw new Error('UTR-031') }, runCli: async () => {
    if (down) throw usagePrompt()
    return agySuccess
  } }
  const usage = new Usage(sandbox)
  assert.equal((await usage.read(profile)).signedIn, true)
  down = true
  now += 11_000
  const refused = await usage.read(profile, { force: true })
  assert.equal(refused.issue, 'service')
  assert.match(refused.detail, /keyring/)
  assert.equal(refused.signedIn, true)
  assert.equal(refused.windows[0].remaining, 74)
  now = refused.retryAt
  down = false
  assert.equal((await usage.read(profile)).unavailable, false)
})
