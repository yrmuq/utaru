import { existsSync } from 'node:fs'

function explicitlySignedOut(error) {
  return /\bnot (?:logged in|signed in|authenticated)\b|\b(?:authentication|sign.in) required\b|\bplease (?:log|sign) in\b/i
    .test(error.stderr || error.stdout || error.message)
}

export class AccountAuth {
  #entries = new Map()
  #checks = new Map()

  constructor(sandbox) {
    this.sandbox = sandbox
  }

  status(profile, signingIn) {
    if (profile.deleting || !existsSync(this.sandbox.binary(profile.provider))) return false
    const saved = this.#entries.get(profile.id)
    const interval = signingIn && !saved?.signedIn ? 4000 : saved?.signedIn ? 60_000 : 25_000
    if ((!saved || Date.now() - saved.at >= interval) && !this.#checks.has(profile.id)) {
      const probe = this.#read(profile).then(signedIn => {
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

  async #read(profile) {
    try {
      await this.sandbox.bus(profile)
      if (profile.provider === 'codex') {
        await this.sandbox.runCli(profile, ['login', 'status'])
        return true
      }
      if (await this.sandbox.hasAntigravityKeyring(profile).catch(() => false)) return true
      const { stdout } = await this.sandbox.runCli(profile, ['usage', '--json'])
      const result = JSON.parse(stdout)
      return Array.isArray(result?.command?.data?.groups) ? true : undefined
    } catch (error) {
      return explicitlySignedOut(error) ? false : undefined
    }
  }
}
