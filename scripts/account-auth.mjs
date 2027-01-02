import { existsSync } from 'node:fs'
import { explicitlySignedOut } from './usage.mjs'

export class AccountAuth {
  #entries = new Map()
  #checks = new Map()
  #epochs = new Map()

  constructor(sandbox, usage, onChange) {
    this.sandbox = sandbox
    this.usage = usage
    this.onChange = onChange
  }

  #epoch(id) {
    return this.#epochs.get(id) ?? 0
  }

  #bump(id) {
    this.#epochs.set(id, this.#epoch(id) + 1)
  }

  checking(id) {
    return this.#checks.has(id)
  }

  recentCheck(id, since) {
    const saved = this.#entries.get(id)
    return saved && saved.checkedAt >= since ? saved : null
  }

  status(profile, signingIn) {
    if (profile.deleting || !existsSync(this.sandbox.binary(profile.provider))) return false
    const saved = this.#entries.get(profile.id)
    const interval = signingIn && !saved?.signedIn ? 4000 : saved?.signedIn ? 60_000 : 25_000
    if ((!saved || Date.now() - saved.at >= interval) && !this.#checks.has(profile.id)) {
      void this.#startProbe(profile, { checkingSignIn: !saved?.signedIn })
    }
    return saved?.signedIn ?? false
  }

  verify(profile, options = {}) {
    if (profile.deleting || !existsSync(this.sandbox.binary(profile.provider))) return Promise.resolve(false)
    this.#bump(profile.id)
    this.#checks.delete(profile.id)
    return this.#startProbe(profile, { checkingSignIn: true, force: true, ...options })
  }

  forget(id) {
    this.#bump(id)
    this.#entries.delete(id)
    this.#checks.delete(id)
  }

  invalidateCheck(id) {
    this.#bump(id)
    this.#checks.delete(id)
    const saved = this.#entries.get(id)
    if (saved) this.#entries.set(id, { at: 0, checkedAt: 0, signedIn: saved.signedIn, conclusive: false })
  }

  refresh(id) {
    this.#bump(id)
    this.#checks.delete(id)
    const prior = this.#entries.get(id)
    if (prior) {
      prior.at = 0
      prior.checkedAt = 0
    }
  }

  #startProbe(profile, options) {
    const saved = this.#entries.get(profile.id)
    const epoch = this.#epoch(profile.id)
    const checkedAt = Date.now()
    const probe = this.#read(profile, options).then(signedIn => {
      if (this.#epoch(profile.id) === epoch && this.#checks.get(profile.id) === probe) {
        this.#entries.set(profile.id, {
          at: Date.now(),
          checkedAt,
          signedIn: signedIn ?? saved?.signedIn ?? false,
          conclusive: signedIn !== undefined,
        })
        if (signedIn !== undefined && signedIn !== (saved?.signedIn ?? false)) this.onChange?.()
      }
      return signedIn
    }).finally(() => {
      if (this.#checks.get(profile.id) === probe) this.#checks.delete(profile.id)
    })
    this.#checks.set(profile.id, probe)
    return probe
  }

  async #read(profile, { checkingSignIn = true, force = false, afterLogin = false, startedAt = 0 } = {}) {
    try {
      await this.sandbox.bus(profile).catch(() => {})
      if (profile.provider === 'grok') {
        const { stdout } = await this.sandbox.runCli(profile, ['whoami', '--format', 'json'])
        const { isAuthenticated } = JSON.parse(stdout)
        return typeof isAuthenticated === 'boolean' ? isAuthenticated : undefined
      }
      if (profile.provider === 'codex') {
        await this.sandbox.runCli(profile, ['login', 'status'])
        return true
      }
      const token = this.sandbox.antigravityToken?.(profile) ?? null
      const keyring = token?.present ? false : await this.sandbox.hasAntigravityKeyring?.(profile).catch(() => false)
      const started = Date.now()
      const quota = await this.usage.read(profile, { checkingSignIn, force })
      if (quota.signedIn === false && quota.at >= started && explicitlySignedOut({ message: quota.detail })) return false
      if (quota.signedIn === true && quota.issue !== 'auth') return true
      const needsStatus = ['setup', 'auth', 'no-quota'].includes(quota.issue) ||
        (quota.issue === 'cli-empty' && !token?.present && quota.signedIn == null)
      if (!force && !afterLogin && quota.unavailable && !needsStatus) {
        return quota.signedIn ?? (token?.present || keyring ? true : undefined)
      }
      try {
        await this.sandbox.runCli(profile, ['login', '--status'])
        return true
      } catch (statusError) {
        const msg = [statusError?.stderr, statusError?.stdout, statusError?.message].filter(Boolean).join('\n')
        const unsupportedFlag = /unknown flag|unrecognized (?:flag|option)|invalid flag|flag provided|unexpected argument/i.test(msg)
        if (!unsupportedFlag && explicitlySignedOut(statusError)) return false
      }
      if (quota.issue === 'setup' || quota.signedIn === false) return false
      // Quota access may be denied even when the session itself is still valid.
      if (quota.issue === 'auth') return undefined
      if (keyring) return true
      if (token?.present) {
        return !afterLogin || !startedAt || token.mtimeMs >= startedAt - 2000
      }
      return quota.signedIn
    } catch (error) {
      return explicitlySignedOut(error) ? false : undefined
    }
  }
}
