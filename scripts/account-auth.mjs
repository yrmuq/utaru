import { existsSync } from 'node:fs'
import { explicitlySignedOut } from './usage.mjs'

export class AccountAuth {
  #entries = new Map()
  #checks = new Map()

  constructor(sandbox, usage) {
    this.sandbox = sandbox
    this.usage = usage
  }

  status(profile, signingIn) {
    if (profile.deleting || !existsSync(this.sandbox.binary(profile.provider))) return false
    const saved = this.#entries.get(profile.id)
    const interval = signingIn && !saved?.signedIn ? 4000 : saved?.signedIn ? 60_000 : 25_000
    if ((!saved || Date.now() - saved.at >= interval) && !this.#checks.has(profile.id)) {
      const probe = this.#read(profile, !saved?.signedIn).then(signedIn => {
        if (this.#checks.get(profile.id) === probe) {
          this.#entries.set(profile.id, { at: Date.now(), signedIn: signedIn ?? saved?.signedIn ?? false })
        }
      }).finally(() => {
        if (this.#checks.get(profile.id) === probe) this.#checks.delete(profile.id)
      })
      this.#checks.set(profile.id, probe)
    }
    return saved?.signedIn ?? false
  }

  forget(id) {
    this.#entries.delete(id)
    this.#checks.delete(id)
  }

  refresh(id) {
    const prior = this.#entries.get(id)
    if (prior) prior.at = 0
  }

  async #read(profile, checkingSignIn) {
    try {
      await this.sandbox.bus(profile)
      if (profile.provider === 'codex') {
        await this.sandbox.runCli(profile, ['login', 'status'])
        return true
      }
      if (await this.sandbox.hasAntigravityKeyring(profile).catch(() => false)) return true
      return (await this.usage.read(profile, { checkingSignIn })).signedIn
    } catch (error) {
      return explicitlySignedOut(error) ? false : undefined
    }
  }
}
