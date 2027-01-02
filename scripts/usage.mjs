import { existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { CodexRPC } from './codex-rpc.mjs'
import { Fault } from './fault.mjs'
import { usageFailure } from '../terminal/ui/usage-policy.js'

const cacheTime = 5 * 60 * 1000
// The web request expires at 35 s. Reserve 5 s for process shutdown and 2 s for transport.
const codexReadBudget = 28_000
const codexReadMethod = 'account/rateLimits/read'

export function explicitlySignedOut(error) {
  return /\bnot (?:logged in|signed in|authenticated)\b|\b(?:authentication|sign.in) required\b|\bplease (?:log|sign) in\b/i
    .test([error.message, error.stderr, error.stdout].filter(Boolean).join('\n'))
}

function quotaIssue(error) {
  if (error.emptyAgyUsage) return 'cli-empty'
  const details = [error.code, error.message, error.stderr, error.stdout, error.rpcData].filter(Boolean).join('\n')
  if (/\b(?:(?:(?:unexpected|unrecogni[sz]ed|unknown|unsupported) (?:option|flag|argument)|no such option|flag provided but not defined)[^\n]*-[\w-]+|invalid value[^\n]*for[^\n]*--[\w-]+|(?:required arguments were not provided|required arguments are missing):\s*\n\s*<?--[\w-]+)/i.test(details)) return 'flags'
  if (error.code === 'ETIMEDOUT' || (error.killed && error.signal === 'SIGTERM' && error.code == null) ||
      /authentication failed or timed out/i.test(details)) return 'network'
  if (explicitlySignedOut(error) || /\b(?:HTTP(?: status)?\s+40[13]|401 Unauthorized|403 Forbidden|token (?:has )?expired|invalid_grant|invalid_token|unauthenticated|permission_denied|permission denied|failed to refresh(?: \w+)? token|no credentials|credentials not found|re-?authenticate|account not authorized)\b/i.test(details)) return 'auth'
  if (/\b(?:HTTP(?: status)?\s+429|429 Too Many Requests|rate limit exceeded|rate.limited|resource_exhausted|quota exceeded|too many requests)\b/i.test(details)) return 'rate-limit'
  if (/\b(?:HTTP(?: status)?\s+5\d{2}|50[0234] (?:Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout)|code\s*=\s*(?:Unavailable|Internal)\b|\b(?:UNAVAILABLE|INTERNAL)\b)/i.test(details)) return 'service'
  if (/\b(?:EAI_AGAIN|ENOTFOUND|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ENETDOWN|network is unreachable|no route to host|DNS (?:lookup|resolution)|(?:could not|failed to) resolve host|no such host|(?:connection|request) timed out|connection (?:reset|refused|closed)|(?:error|failed) (?:trying )?to connect|error sending request|temporary failure in name resolution|context deadline exceeded|deadline_exceeded|i\/o timeout|tls handshake timeout|dial tcp|proxyconnect|unexpected eof|broken pipe|x509:)\b/i.test(details)) return 'network'
  return error instanceof SyntaxError ? 'invalid-response' : 'unknown'
}

function scrubDetail(text) {
  return String(text)
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[email]')
    .replace(/(["']?(?:access_token|refresh_token|id_token|api[_-]?key|token|secret|password|cookie)["']?\s*[:=]\s*)["'][^"']*["']/gi, '$1[redacted]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\b(?:ya29|gho|ghp|ghu|ghs|sk|xoxb|xoxp)[._-][A-Za-z0-9._-]{8,}\b/g, '[redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[redacted]')
    .replace(/\b(access_token|refresh_token|id_token|api[_-]?key|token|secret|password|cookie)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
}

export function usageErrorDetail(error) {
  if (!error) return ''
  if (error.code === 'ETIMEDOUT' || (error.killed && error.signal === 'SIGTERM' && error.code == null)) {
    if (error.rpcMethod === 'initialize') return 'Codex startup timed out'
    if (error.rpcMethod === codexReadMethod) return 'Codex timed out waiting for account limits'
    return 'CLI timed out'
  }
  // A Codex request can fail after unrelated startup warnings on stderr.
  const sources = error.rpcMethod && error.code < 0
    ? [error.message, error.rpcData, error.stderr]
    : [error.stderr, error.message, error.stdout, error.rpcData]
  const candidates = sources
    .filter(value => typeof value === 'string' && value.trim())
    .flatMap(value => value.split(/\r?\n/))
    .map(line => scrubDetail(line))
    .filter(line => line && !/^Command failed:\s*\//i.test(line))
  let line = candidates[0] || ''
  if (!line && error.code != null) {
    line = typeof error.code === 'number' ? `exit ${error.code}` : String(error.code)
  } else if (line && typeof error.code === 'number' && error.code !== 0 && !line.startsWith(`exit ${error.code}`)) {
    line = `${error.rpcMethod && error.code < 0 ? 'RPC' : 'exit'} ${error.code}: ${line}`
  }
  if (line.length > 180) line = line.slice(0, 179).trimEnd() + '…'
  return line
}

function parseUsageJson(stdout) {
  const raw = typeof stdout === 'string' ? stdout.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').trim() : ''
  if (!raw) return
  const start = raw.indexOf('{'), end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return
  // Ignore startup notices and unrelated stream events, including the final "done".
  const payload = raw.slice(start, end + 1)
  for (const candidate of [payload, ...payload.split(/\r?\n/).reverse()]) {
    if (!candidate.trimStart().startsWith('{')) continue
    try {
      const event = JSON.parse(candidate)
      const value = event?.event === 'result' ? event.result : event
      if (value?.command || value?.error || /^(ERROR|CANCELED|INTERRUPTED)$/i.test(value?.status)) return value
    } catch { /* Skip non-JSON diagnostics. */ }
  }
}

function resetAt(value) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value)
  if (typeof value === 'string') return Date.parse(value) || null
  return Number.isFinite(value) && value > 0 ? (value < 1e12 ? value * 1000 : value) : null
}

function windowLabel(mins) {
  if (!Number.isFinite(mins) || mins <= 0) return null
  if (mins % 10080 === 0) return mins / 10080 + 'w'
  if (mins % 1440 === 0) return mins / 1440 + 'd'
  if (mins % 60 === 0) return mins / 60 + 'h'
  return mins + 'm'
}

export function quotaWindows(provider, data) {
  if (provider === 'grok') {
    const { usedPercent, status, period, resetsAt } = data ?? {}
    if (status !== 'ok' || !Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100 ||
        !['weekly', 'monthly'].includes(period)) return []
    return [{ remaining: Math.round(100 - usedPercent), label: period === 'weekly' ? '1w' : 'monthly', resetAt: resetAt(resetsAt) }]
  }
  if (provider === 'codex') {
    const snapshot = data?.rateLimitsByLimitId?.codex ?? data?.rateLimits
    return [snapshot?.primary, snapshot?.secondary].filter(bucket => bucket && Number.isFinite(bucket.usedPercent))
      .map(bucket => ({
        remaining: Math.round(Math.max(0, Math.min(100, 100 - bucket.usedPercent))),
        label: windowLabel(bucket.windowDurationMins), resetAt: resetAt(bucket.resetsAt),
      }))
  }

  const windows = new Map()
  const groups = data?.command?.data?.groups
  if (!Array.isArray(groups)) return []
  for (const group of groups) {
    if (!Array.isArray(group?.buckets)) continue
    for (const bucket of group.buckets) {
      if (!bucket || !['string', 'number'].includes(typeof bucket.remaining_fraction) ||
          String(bucket.remaining_fraction).trim() === '') continue
      if (!['5h', 'weekly'].includes(bucket.window)) continue
      const fraction = Number(bucket.remaining_fraction)
      if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1) continue
      const previous = windows.get(bucket.window)
      if (previous && fraction >= previous.fraction) continue
      windows.set(bucket.window, { fraction, remaining: Math.round(Math.max(0, Math.min(1, fraction)) * 100),
        label: bucket.window === 'weekly' ? '1w' : bucket.window, resetAt: resetAt(bucket.reset_time) })
    }
  }
  return ['5h', 'weekly'].flatMap(label => windows.has(label) ? [windows.get(label)] : [])
}

export function extractCodexSpend(data) {
  if (!data || typeof data !== 'object') return null
  const snap = data.rateLimitsByLimitId?.codex ?? data.rateLimits ?? data
  const rawSpend = data.monthlySpend ?? data.monthly_spend ?? snap?.monthlySpend ?? snap?.monthly_spend ??
    data.spend ?? snap?.spend ?? data.spending ?? snap?.spending ?? data.budget ?? snap?.budget
  const rawCredits = data.credits ?? snap?.credits
  if (rawSpend && typeof rawSpend === 'object') {
    const usedCents = Number(rawSpend.usedCents ?? rawSpend.used_cents ?? rawSpend.spentCents ?? rawSpend.spent_cents)
    const limitCents = Number(rawSpend.limitCents ?? rawSpend.limit_cents ?? rawSpend.capCents ?? rawSpend.cap_cents)
    const usedRaw = Number(rawSpend.used ?? rawSpend.spent ?? rawSpend.amount ?? rawSpend.current)
    const limitRaw = Number(rawSpend.limit ?? rawSpend.cap ?? rawSpend.max ?? rawSpend.budget)
    const used = Number.isFinite(usedCents) ? usedCents / 100 : (Number.isFinite(usedRaw) ? usedRaw : null)
    const limit = Number.isFinite(limitCents) ? limitCents / 100 : (Number.isFinite(limitRaw) ? limitRaw : null)
    const rawPct = Number(rawSpend.usedPercent ?? rawSpend.used_percent ?? rawSpend.percent)
    const percent = Number.isFinite(rawPct)
      ? Math.round(Math.max(0, Math.min(100, rawPct)))
      : (used != null && limit != null && limit > 0 ? Math.round(Math.max(0, Math.min(100, (used / limit) * 100))) : null)
    if (used != null || limit != null || percent != null) {
      const currency = typeof rawSpend.currency === 'string' && rawSpend.currency.trim() ? rawSpend.currency.trim().toUpperCase() : 'USD'
      const level = percent != null ? (percent >= 85 ? 'danger' : percent >= 70 ? 'warn' : 'ok') : 'ok'
      return {
        used,
        limit,
        currency,
        percent,
        level,
        resetAt: resetAt(rawSpend.resetsAt ?? rawSpend.resets_at ?? rawSpend.resetAt),
      }
    }
  }
  if (rawCredits && typeof rawCredits === 'object' && (rawCredits.hasCredits || rawCredits.balance != null || rawCredits.unlimited)) {
    const balance = rawCredits.balance != null ? String(rawCredits.balance) : null
    return {
      balance,
      hasCredits: Boolean(rawCredits.hasCredits),
      unlimited: Boolean(rawCredits.unlimited),
      currency: 'USD',
      level: 'ok',
    }
  }
  return null
}

export class Usage {
  #entries = new Map()
  #inFlight = new Map()
  #generations = new Map()
  #flags = new Map()

  constructor(sandbox, onSnapshot) {
    this.sandbox = sandbox
    this.onSnapshot = onSnapshot
  }

  #generation(id) {
    return this.#generations.get(id) ?? 0
  }

  #bump(id) {
    this.#generations.set(id, this.#generation(id) + 1)
  }

  forget(id) {
    this.#bump(id)
    this.#entries.delete(id)
    this.#inFlight.delete(id)
  }

  antigravityUpdated(profiles) {
    this.providerUpdated('antigravity', profiles)
  }

  providerUpdated(target, profiles) {
    this.#flags.delete(target)
    for (const { id, provider } of profiles) {
      if (provider !== target) continue
      // Discard pending reads from the old CLI, but keep server-imposed rate limits.
      this.#bump(id)
      this.#inFlight.delete(id)
      const cached = this.#entries.get(id)
      if (cached?.unavailable && ['flags', 'setup', 'auth', 'cli-empty', 'invalid-response', 'no-quota', 'unknown'].includes(cached.issue)) {
        this.#entries.set(id, { ...cached, retryAt: 0, manualOnly: false, attempts: 0 })
      }
    }
  }

  refresh(id, { afterLogin = false } = {}) {
    const cached = this.#entries.get(id)
    if (afterLogin || !cached?.unavailable || cached.issue === 'setup') {
      this.#bump(id)
      this.#entries.delete(id)
      this.#inFlight.delete(id)
    }
  }

  async read(profile, { force = false, checkingSignIn = false } = {}) {
    if (this.#flags.has(profile.provider)) return this.#flags.get(profile.provider)
    const cached = this.#entries.get(profile.id)
    const now = Date.now()
    const signedInSinceSetup = !checkingSignIn && cached?.issue === 'setup'
    if (!signedInSinceSetup && cached?.unavailable && (cached.retryAt === null || now < cached.retryAt || (cached.manualOnly && !force))) return cached
    if (this.#inFlight.has(profile.id)) return this.#inFlight.get(profile.id)
    const resets = cached?.windows?.some(window => window.resetAt && cached.at < window.resetAt && window.resetAt <= now)
    if (cached && !cached.unavailable && (force ? now - cached.at < 10_000 : !resets && now - cached.at < cacheTime)) return cached
    const generation = this.#generation(profile.id)
    let previous = cached
    let agyVerified = false
    const deadline = now + codexReadBudget
    const pending = this.#query(profile, deadline, cached?.issue === 'cli-empty' && cached.attempts % 2 === 1)
      .catch(async error => {
        if (this.#generation(profile.id) !== generation) throw error
        if (profile.provider === 'antigravity' && explicitlySignedOut(error) && quotaIssue(error) === 'auth') {
          // A usage prompt alone cannot establish that the account session has expired.
          try {
            await this.sandbox.runCli(profile, ['login', '--status'])
            agyVerified = true
          } catch (statusError) {
            if (['network', 'service', 'rate-limit'].includes(quotaIssue(statusError))) throw statusError
            throw error
          }
          if (this.#generation(profile.id) !== generation || (cached?.unavailable && !signedInSinceSetup) ||
              Date.now() - now >= 5000) throw error
          previous = usageFailure(cached, 'no-quota')
          return this.#query(profile, deadline, true)
        }
        if (error.emptyAgyUsage && !cached && Date.now() - now < 5000) {
          previous = usageFailure(cached, 'cli-empty')
          await delay(750)
          if (this.#generation(profile.id) !== generation) throw error
          return this.#query(profile, deadline, true)
        }
        // Give a fresh Codex login one short retry within the five-attempt budget.
        if ((cached && !signedInSinceSetup) || error.rpcMethod !== codexReadMethod ||
            error.code !== -32603 || quotaIssue(error) !== 'network' || Date.now() - now > 5000) throw error
        await delay(1000)
        if (this.#generation(profile.id) !== generation) throw error
        previous = usageFailure(cached, 'network')
        return this.#query(profile, deadline)
      })
      .catch(error => {
        const issue = quotaIssue(error)
        if (agyVerified && issue === 'auth' && explicitlySignedOut(error)) {
          return { windows: [], issue: 'no-quota', signedIn: true, detail: 'Antigravity login confirmed, but usage requested sign-in' }
        }
        const detail = error.emptyAgyUsage ? (error.code ? 'exit ' + error.code : '') :
          error instanceof SyntaxError ? 'Invalid CLI JSON' : usageErrorDetail(error)
        if (issue === 'unknown') {
          const code = error.code == null || /^[\w-]{1,40}$/.test(error.code) ? error.code : undefined
          console.warn('UTR-183', profile.id, profile.provider, 'Unclassified usage failure.', { code, signal: error.signal })
        }
        const signedOut = issue === 'auth' && (profile.provider === 'codex' || explicitlySignedOut(error) ||
          /\b(?:invalid_grant|invalid_token|unauthenticated|401 Unauthorized|token (?:has )?expired)\b/i.test(detail))
        const setup = signedOut && checkingSignIn && cached?.signedIn !== true
        return { windows: [], issue: setup ? 'setup' : issue, signedIn: signedOut ? false : agyVerified || undefined,
          timedOut: profile.provider === 'codex' && error.code === 'ETIMEDOUT',
          loginPrompt: profile.provider === 'antigravity' && signedOut && explicitlySignedOut(error),
          detail: detail || undefined }
      })
      .then(({ windows, issue, signedIn, availableResets, spend, detail, missingCli, timedOut, loginPrompt }) => {
        if (this.#flags.has(profile.provider)) return this.#flags.get(profile.provider)
        const at = Date.now()
        const result = windows.length
          ? { at, windows, unavailable: false, retryAt: null, signedIn: true,
            ...(availableResets !== undefined && { availableResets }),
            ...(spend && { spend }) }
          : { ...usageFailure(previous, issue ?? 'no-quota', at), windows: cached?.windows ?? [], signedIn: signedIn ?? cached?.signedIn,
            ...(cached?.windows?.length && { lastSuccessAt: cached.lastSuccessAt ?? cached.at }),
            ...(spend && { spend }),
            ...(detail && { detail }) }
        if (timedOut && result.attempts === 1) result.retryAt = at + 30_000
        if (loginPrompt && issue === 'auth') result.retryAt = at + 60_000
        if (this.#generation(profile.id) === generation && this.#inFlight.get(profile.id) === pending) {
          if (issue === 'flags') this.#flags.set(profile.provider, { ...result, windows: [], signedIn: undefined })
          // A background poll can run before the first installation. There was no provider
          // request to throttle, and the next read may already have a working CLI.
          if (missingCli) this.#entries.delete(profile.id)
          else this.#entries.set(profile.id, result)
          if (windows.length) this.onSnapshot?.(profile, result)
          else if (profile.provider === 'antigravity' && ['service', 'network', 'invalid-response', 'no-quota', 'cli-empty'].includes(result.issue)) {
            console.warn('UTR-184', profile.id, result.issue, { attempt: result.attempts, manualOnly: result.manualOnly })
          }
        }
        return result
      }).finally(() => {
        if (this.#inFlight.get(profile.id) === pending) this.#inFlight.delete(profile.id)
      })
    this.#inFlight.set(profile.id, pending)
    return pending
  }

  async redeemReset(profile, idempotencyKey) {
    if (profile.provider !== 'codex' || !existsSync(this.sandbox.binary(profile.provider))) {
      throw new Fault('UTR-180', 'This account does not support manual resets.', 409)
    }

    let outcome
    try {
      const result = await this.#codexRequest(profile, 'account/rateLimitResetCredit/consume', { idempotencyKey })
      outcome = result?.outcome
      if (!['reset', 'alreadyRedeemed', 'nothingToReset', 'noCredit'].includes(outcome)) throw new Error('Unknown reset outcome')
    } catch {
      throw new Fault('UTR-182', 'Could not confirm the reset result. You can retry the same confirmation.', 502)
    }
    this.forget(profile.id)
    return { outcome, usage: await this.read(profile) }
  }

  async #query(profile, deadline, stream = false) {
    if (!existsSync(this.sandbox.binary(profile.provider))) return { windows: [], issue: 'setup', signedIn: false, missingCli: true }
    if (profile.provider === 'grok') {
      let data
      try {
        const { stdout } = await this.sandbox.runCli(profile, ['usage', '--json'])
        data = JSON.parse(stdout)
      } catch (error) {
        // A plan can deny access to billing data even when the device is signed in.
        if (quotaIssue(error) === 'auth' && !explicitlySignedOut(error) && /\b403\b/.test(error.stderr || error.message)) {
          return { windows: [], issue: 'no-quota', detail: usageErrorDetail(error) }
        }
        throw error
      }
      const windows = quotaWindows('grok', data)
      const spend = data?.payAsYouGo?.mode === 'limited' ? extractCodexSpend({ spend: data.payAsYouGo }) : null
      return { windows, signedIn: true, ...(spend && { spend }), ...(!windows.length && { issue: 'no-quota' }) }
    }
    if (profile.provider === 'antigravity') {
      const keyringUnavailable = await this.sandbox.bus(profile).then(() => false, () => true)
      const args = stream ? ['usage', '--output-format', 'stream-json'] : ['usage', '--json']
      let result, failure
      try {
        result = await this.sandbox.runCli(profile, args)
      } catch (error) {
        // Keep structured output even when the CLI exits with a nonzero code.
        if (error.code !== 1) throw error
        failure = result = error
      }
      const data = parseUsageJson(result.stdout) ?? parseUsageJson(result.stderr)
      if (!data) {
        if (failure && keyringUnavailable && explicitlySignedOut(failure) && !this.sandbox.antigravityToken?.(profile)?.present) {
          throw Object.assign(new Error('Antigravity account keyring unavailable'), { code: 'UNAVAILABLE' })
        }
        if (failure && (usageErrorDetail(failure) !== 'exit 1' || quotaIssue(failure) !== 'unknown')) throw failure
        if (!failure && (result.stdout?.trim() || result.stderr?.trim())) throw new SyntaxError('Invalid usage response')
        throw Object.assign(new Error('Antigravity CLI returned no quota output'), {
          code: failure?.code, emptyAgyUsage: true,
        })
      }
      if ((typeof data?.status === 'string' && data.status.toUpperCase() !== 'SUCCESS') || data?.error) {
        const message = typeof data.error === 'string' ? data.error
          : data.error?.message || data.response || data.message || `status=${data.status}`
        const code = data.error?.code
        const label = /^[45]\d\d$/.test(code) ? 'HTTP ' + code : code
        throw new Error([label, message].filter(Boolean).join(': '))
      }
      if (!Array.isArray(data?.command?.data?.groups)) return { windows: [], issue: 'invalid-response' }
      return { windows: quotaWindows(profile.provider, data), signedIn: true }
    }
    const data = await this.#codexRequest(profile, codexReadMethod, undefined, deadline)
    const count = data?.rateLimitResetCredits?.availableCount
    const spend = extractCodexSpend(data)
    return { windows: quotaWindows(profile.provider, data),
      ...(spend && { spend }),
      availableResets: Number.isSafeInteger(count) && count >= 0 ? count : undefined }
  }

  async #codexRequest(profile, method, params, deadline) {
    const remaining = () => deadline === undefined ? undefined : Math.max(1, deadline - Date.now())
    const server = new CodexRPC(this.sandbox, profile, { captureStderr: true, initializeTimeout: remaining() })
    try {
      await server.ready
      return await server.request(method, params, remaining())
    } finally {
      await server.close()
    }
  }
}
