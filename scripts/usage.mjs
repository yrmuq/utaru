import { existsSync } from 'node:fs'
import { CodexRPC } from './codex-rpc.mjs'

const cacheTime = 5 * 60 * 1000
const maxRetryTime = 60 * 60 * 1000

export function explicitlySignedOut(error) {
  return /\bnot (?:logged in|signed in|authenticated)\b|\b(?:authentication|sign.in) required\b|\bplease (?:log|sign) in\b/i
    .test(error.stderr || error.stdout || error.message)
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

  constructor(sandbox) {
    this.sandbox = sandbox
  }

  forget(id) {
    this.#entries.delete(id)
    this.#inFlight.delete(id)
  }

  refresh(id) {
    this.#entries.delete(id)
  }

  async read(profile, force = false) {
    const entry = this.#entries.get(profile.id)
    const cached = entry?.result
    const now = Date.now()
    if (cached?.unavailable && now < cached.retryAt) return cached
    if (this.#inFlight.has(profile.id)) return this.#inFlight.get(profile.id)
    const resets = cached?.windows?.some(window => window.resetAt && cached.at < window.resetAt && window.resetAt <= now)
    if (cached && !cached.unavailable && (force ? now - cached.at < 10_000 : !resets && now - cached.at < cacheTime)) return cached
    const pending = this.#query(profile)
      .catch(error => ({ windows: [], signedIn: explicitlySignedOut(error) ? false : undefined }))
      .then(({ windows, signedIn }) => {
        const at = Date.now()
        const unavailable = !windows.length
        const failures = unavailable ? Math.min((entry?.failures ?? 0) + 1, 5) : 0
        const delay = Math.min(cacheTime * 2 ** (failures - 1), maxRetryTime / 1.1)
        const retryAt = unavailable ? at + Math.round(delay * (1 + Math.random() / 10)) : null
        const result = { at, windows: unavailable ? cached?.windows ?? [] : windows, unavailable, retryAt, signedIn }
        if (this.#inFlight.get(profile.id) === pending) this.#entries.set(profile.id, { result, failures })
        return result
      }).finally(() => {
        if (this.#inFlight.get(profile.id) === pending) this.#inFlight.delete(profile.id)
      })
    this.#inFlight.set(profile.id, pending)
    return pending
  }

  async #query(profile) {
    if (!existsSync(this.sandbox.binary(profile.provider))) return { windows: [], signedIn: false }
    if (profile.provider === 'antigravity') {
      await this.sandbox.bus(profile)
      const result = await this.sandbox.runCli(profile, ['usage', '--json'])
      const data = JSON.parse(result.stdout)
      return { windows: quotaWindows(profile.provider, data),
        signedIn: Array.isArray(data?.command?.data?.groups) ? true : undefined }
    }
    const server = new CodexRPC(this.sandbox, profile)
    try {
      await server.ready
      const result = await server.request('account/rateLimits/read')
      return { windows: quotaWindows(profile.provider, result) }
    } finally {
      await server.close()
    }
  }
}
