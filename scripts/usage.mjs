import { existsSync } from 'node:fs'
import { CodexRPC } from './codex-rpc.mjs'
import { Fault } from './fault.mjs'
import { usageFailure } from '../terminal/ui/usage-policy.js'

const cacheTime = 5 * 60 * 1000

export function explicitlySignedOut(error) {
  return /\bnot (?:logged in|signed in|authenticated)\b|\b(?:authentication|sign.in) required\b|\bplease (?:log|sign) in\b/i
    .test(error.stderr || error.stdout || error.message)
}

function quotaIssue(error) {
  const details = [error.code, error.message, error.stderr, error.stdout, error.rpcData].filter(Boolean).join('\n')
  if (/\b(?:(?:(?:unexpected|unrecogni[sz]ed|unknown|unsupported) (?:option|flag|argument)|no such option|flag provided but not defined)[^\n]*-[\w-]+|invalid value[^\n]*for[^\n]*--[\w-]+|(?:required arguments were not provided|required arguments are missing):\s*\n\s*<?--[\w-]+)/i.test(details)) return 'flags'
  if (error.code === 'ETIMEDOUT' || (error.killed && error.signal === 'SIGTERM' && error.code == null)) return 'network'
  if (explicitlySignedOut(error) || /\b(?:HTTP(?: status)?\s+401|401 Unauthorized|token (?:has )?expired|invalid_grant)\b/i.test(details)) return 'auth'
  if (/\b(?:HTTP(?: status)?\s+429|429 Too Many Requests|rate limit exceeded|rate.limited)\b/i.test(details)) return 'rate-limit'
  if (/\b(?:HTTP(?: status)?\s+5\d{2}|50[0234] (?:Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout))\b/i.test(details)) return 'service'
  if (/\b(?:EAI_AGAIN|ENOTFOUND|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ENETDOWN|network is unreachable|no route to host|DNS (?:lookup|resolution)|(?:could not|failed to) resolve host|(?:connection|request) timed out|connection (?:reset|refused)|(?:error|failed) (?:trying )?to connect|error sending request|temporary failure in name resolution)\b/i.test(details)) return 'network'
  return error instanceof SyntaxError ? 'invalid-response' : 'unknown'
}

function resetAt(value) {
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
  if (provider === 'codex') {
    const snapshot = data?.rateLimitsByLimitId?.codex ?? data?.rateLimits
    return [snapshot?.primary, snapshot?.secondary].filter(bucket => bucket && Number.isFinite(bucket.usedPercent))
      .map(bucket => ({
        remaining: Math.round(Math.max(0, Math.min(100, 100 - bucket.usedPercent))),
        label: windowLabel(bucket.windowDurationMins), resetAt: resetAt(bucket.resetsAt),
      }))
  }

  const windows = new Map()
  for (const group of data?.command?.data?.groups ?? []) {
    for (const bucket of group.buckets ?? []) {
      if (!['5h', 'weekly'].includes(bucket.window) || bucket.remaining_fraction == null) continue
      const fraction = Number(bucket.remaining_fraction)
      if (!Number.isFinite(fraction)) continue
      const previous = windows.get(bucket.window)
      if (previous && fraction >= previous.fraction) continue
      windows.set(bucket.window, { fraction, remaining: Math.round(Math.max(0, Math.min(1, fraction)) * 100),
        label: bucket.window === 'weekly' ? '1w' : bucket.window, resetAt: resetAt(bucket.reset_time) })
    }
  }
  return ['5h', 'weekly'].flatMap(label => windows.has(label) ? [windows.get(label)] : [])
}

export class Usage {
  #entries = new Map()
  #inFlight = new Map()
  #generations = new Map()
  #flags = new Map()

  constructor(sandbox) {
    this.sandbox = sandbox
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
    if (cached?.unavailable && (cached.retryAt === null || now < cached.retryAt || (cached.manualOnly && !force))) return cached
    if (this.#inFlight.has(profile.id)) return this.#inFlight.get(profile.id)
    const resets = cached?.windows?.some(window => window.resetAt && cached.at < window.resetAt && window.resetAt <= now)
    if (cached && !cached.unavailable && (force ? now - cached.at < 10_000 : !resets && now - cached.at < cacheTime)) return cached
    const generation = this.#generation(profile.id)
    const pending = this.#query(profile)
      .catch(error => {
        const issue = quotaIssue(error)
        if (issue === 'unknown') {
          const code = error.code == null || /^[\w-]{1,40}$/.test(error.code) ? error.code : undefined
          console.warn('UTR-183', profile.id, profile.provider, 'Unclassified usage failure.', { code, signal: error.signal })
        }
        const setup = issue === 'auth' && checkingSignIn && cached?.signedIn !== true
        return { windows: [], issue: setup ? 'setup' : issue, signedIn: issue === 'auth' ? false : undefined }
      })
      .then(({ windows, issue, signedIn, availableResets }) => {
        if (this.#flags.has(profile.provider)) return this.#flags.get(profile.provider)
        const at = Date.now()
        const result = windows.length
          ? { at, windows, unavailable: false, retryAt: null, signedIn: true,
            ...(availableResets !== undefined && { availableResets }) }
          : { ...usageFailure(cached, issue ?? 'no-quota', at), windows: cached?.windows ?? [], signedIn: signedIn ?? cached?.signedIn }
        if (this.#generation(profile.id) === generation && this.#inFlight.get(profile.id) === pending) {
          if (issue === 'flags') this.#flags.set(profile.provider, { ...result, windows: [], signedIn: undefined })
          this.#entries.set(profile.id, result)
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

  async #query(profile) {
    if (!existsSync(this.sandbox.binary(profile.provider))) return { windows: [], issue: 'setup', signedIn: false }
    if (profile.provider === 'antigravity') {
      await this.sandbox.bus(profile).catch(() => {})
      const result = await this.sandbox.runCli(profile, ['usage', '--json'])
      const data = JSON.parse(result.stdout)
      return { windows: quotaWindows(profile.provider, data),
        signedIn: Array.isArray(data?.command?.data?.groups) ? true : undefined }
    }
    const data = await this.#codexRequest(profile, 'account/rateLimits/read')
    const count = data?.rateLimitResetCredits?.availableCount
    return { windows: quotaWindows(profile.provider, data),
      availableResets: Number.isSafeInteger(count) && count >= 0 ? count : undefined }
  }

  async #codexRequest(profile, method, params) {
    const server = new CodexRPC(this.sandbox, profile, { captureStderr: true })
    try {
      await server.ready
      return await server.request(method, params)
    } finally {
      await server.close()
    }
  }
}
