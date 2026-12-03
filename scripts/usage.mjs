import { existsSync } from 'node:fs'
import { CodexRPC } from './codex-rpc.mjs'

const cacheTime = 5 * 60 * 1000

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

  async read(profile, force = false) {
    const cached = this.#entries.get(profile.id)
    const now = Date.now()
    const resets = cached?.windows?.some(window => window.resetAt && cached.at < window.resetAt && window.resetAt <= now)
    if (cached && !force && !resets && now - cached.at < cacheTime) return cached
    if (cached && force && now - cached.at < 10_000) return cached
    if (this.#inFlight.has(profile.id)) return this.#inFlight.get(profile.id)
    const pending = this.#query(profile).then(windows => {
      const result = { at: Date.now(), windows, unavailable: !windows.length }
      if (this.#inFlight.get(profile.id) === pending) this.#entries.set(profile.id, result)
      return result
    }).catch(() => {
      const result = { at: Date.now(), windows: cached?.windows ?? [], unavailable: true }
      if (this.#inFlight.get(profile.id) === pending) this.#entries.set(profile.id, result)
      return result
    }).finally(() => {
      if (this.#inFlight.get(profile.id) === pending) this.#inFlight.delete(profile.id)
    })
    this.#inFlight.set(profile.id, pending)
    return pending
  }

  async #query(profile) {
    if (!existsSync(this.sandbox.binary(profile.provider))) return []
    if (profile.provider === 'antigravity') {
      await this.sandbox.bus(profile)
      const result = await this.sandbox.runCli(profile, ['usage', '--json'])
      return quotaWindows(profile.provider, JSON.parse(result.stdout))
    }
    const server = new CodexRPC(this.sandbox, profile)
    try {
      await server.ready
      const result = await server.request('account/rateLimits/read')
      return quotaWindows(profile.provider, result)
    } finally {
      await server.close()
    }
  }
}
