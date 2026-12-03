import { Fault } from './fault.mjs'
import { PROVIDERS } from './paths.mjs'

function isNewer(latest, current) {
  if (!latest || !current) return false
  const previous = current.split('.').map(Number)
  const difference = latest.split('.').map((part, index) => Number(part) - previous[index]).find(value => value)
  return difference > 0
}

export class Releases {
  updating = new Set()
  #status = new Map()

  constructor(state, sandbox, sessions, remote) {
    this.state = state
    this.sandbox = sandbox
    this.sessions = sessions
    this.remote = remote
  }

  busy(provider) {
    if (this.remote.forProvider(provider) ||
        this.sessions.list().some(item => (item.status !== 'idle' || item.mode === 'login') &&
          this.state.profile(item.profile, true).provider === provider)) return true
    return Boolean(this.state.db.prepare(`SELECT 1 FROM webhook_jobs
      WHERE status IN ('queued', 'running') AND json_extract(result, '$.provider') = ?`).get(provider))
  }

  list() {
    return Array.from(PROVIDERS, provider => {
      const row = this.#status.get(provider) ?? {}
      return { provider, ...row, available: isNewer(row.latest, row.current), busy: this.busy(provider),
        updating: this.updating.has(provider) }
    })
  }

  async check(provider) {
    try {
      const info = await this.sandbox.versions(provider)
      this.#status.set(provider, info)
    } catch (error) {
      this.#status.set(provider, { ...this.#status.get(provider), error: 'UTR-067' })
      console.error('UTR-067', provider, error.message)
    }
  }

  update(provider) {
    if (!PROVIDERS.has(provider)) throw new Fault('UTR-068', 'Choose a supported CLI.')
    const row = this.#status.get(provider)
    if (!isNewer(row?.latest, row?.current)) throw new Fault('UTR-069', 'No update is available for this CLI.', 409)
    if (this.busy(provider) || this.updating.has(provider)) throw new Fault('UTR-070', 'Close the provider terminals and wait for its jobs before updating.', 409)
    this.updating.add(provider)
    const idle = this.sessions.list().filter(item => item.mode !== 'shell' && this.state.profile(item.profile).provider === provider)
    void Promise.all(idle.map(item => this.sessions.stopAndWait(item.id))).then(() => this.sandbox.install(provider)).then(async () => {
      await this.check(provider)
      if (this.#status.get(provider)?.current === row.current) {
        this.#status.set(provider, { ...this.#status.get(provider), error: 'UTR-071' })
      }
    }).catch(() => this.#status.set(provider, { ...row, error: 'UTR-071' }))
      .finally(() => this.updating.delete(provider))
  }
}
