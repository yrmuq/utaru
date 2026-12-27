import { Fault } from './fault.mjs'
import { PROVIDERS } from './paths.mjs'

const releaseRepository = 'yrmuq/utaru'
const stableTag = /^v?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/
const releaseInterval = 24 * 60 * 60 * 1000
const checkLease = 60_000

function isNewer(latest, current) {
  if (!latest || !current) return false
  const previous = current.split('.').map(Number)
  const difference = latest.split('.').map((part, index) => Number(part) - previous[index]).find(value => value)
  return difference > 0
}

export class AppRelease {
  constructor(db, current, fetchLatest = fetch) {
    this.current = current
    this.fetchLatest = fetchLatest
    db.exec(`CREATE TABLE IF NOT EXISTS app_release(
      slot INTEGER PRIMARY KEY CHECK(slot = 1), checked_at INTEGER NOT NULL, latest_tag TEXT,
      check_failed INTEGER NOT NULL DEFAULT 0, pending INTEGER NOT NULL DEFAULT 0
    )`)
    const columns = db.prepare('PRAGMA table_info(app_release)').all().map(col => col.name)
    if (!columns.includes('check_failed')) {
      db.exec('ALTER TABLE app_release ADD COLUMN check_failed INTEGER NOT NULL DEFAULT 0')
    }
    if (!columns.includes('pending')) db.exec('ALTER TABLE app_release ADD COLUMN pending INTEGER NOT NULL DEFAULT 0')
    this.read = db.prepare('SELECT latest_tag, check_failed FROM app_release WHERE slot = 1')
    this.failed = db.prepare('UPDATE app_release SET check_failed = 1, pending = 0 WHERE slot = 1 AND checked_at = ?')
    // Only a completed check counts toward the daily limit. Interrupted writes expire on the next poll.
    this.claim = db.prepare(`INSERT INTO app_release(slot, checked_at, pending) VALUES (1, ?, 1)
      ON CONFLICT(slot) DO UPDATE SET checked_at = excluded.checked_at, pending = 1
      WHERE app_release.checked_at <= excluded.checked_at - CASE WHEN app_release.pending THEN ? ELSE ? END
      RETURNING slot`)
    this.save = db.prepare('UPDATE app_release SET latest_tag = ?, check_failed = 0, pending = 0 WHERE slot = 1 AND checked_at = ?')
  }

  status() {
    const status = this.read.get()
    const tag = status?.latest_tag
    const latest = tag && stableTag.exec(tag)?.[1]
    const current = stableTag.exec(this.current)?.[1]
    const update = isNewer(latest, current) ? { version: latest, url: `https://github.com/${releaseRepository}/releases/tag/${tag}` } : null
    return { current: this.current, update, ...(status?.check_failed && { checkFailed: true }) }
  }

  async check(now = Date.now()) {
    try {
      if (!this.claim.get(now, checkLease, releaseInterval)) return
      const tag = await this.#latestTag()
      if (tag === undefined) this.failed.run(now)
      else this.save.run(tag, now)
    } catch (error) {
      if (error.code !== 'ERR_SQLITE_ERROR') throw error
      console.warn('UTR-689: Could not store the Utaru update check. Retrying shortly.')
    }
  }

  async #latestTag() {
    try {
      const response = await this.fetchLatest(`https://api.github.com/repos/${releaseRepository}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Utaru' }, signal: AbortSignal.timeout(8000),
      })
      if (response.status === 404) return null
      if (response.ok) {
        const release = await response.json()
        if (typeof release.tag_name === 'string' && stableTag.test(release.tag_name) && !release.draft && !release.prerelease) {
          return release.tag_name
        }
      }
    } catch { return undefined }
  }
}

export class Releases {
  updating = new Map()
  #status = new Map()

  constructor(state, sandbox, sessions, remote) {
    this.state = state
    this.sandbox = sandbox
    this.sessions = sessions
    this.remote = remote
  }

  busy(provider) {
    if (this.state.bots && [...this.state.bots.active.values()].some(job =>
      this.state.profile(job.profile, true).provider === provider)) return true
    if (this.remote.forProvider(provider) ||
        this.sessions.list().some(item => (item.status !== 'idle' || item.mode === 'login') &&
          this.state.profile(item.profile, true).provider === provider)) return true
    return Boolean(this.state.db.prepare(`SELECT 1 FROM webhook_jobs
      WHERE status IN ('queued', 'running') AND json_extract(result, '$.provider') = ?`).get(provider))
  }

  list() {
    return Array.from(PROVIDERS, provider => {
      const row = this.#status.get(provider) ?? {}
      const progress = this.updating.get(provider)
      return { provider, ...row, available: isNewer(row.latest, row.current), busy: this.busy(provider),
        updating: progress !== undefined,
        updatePercent: progress === undefined ? null : Math.max(progress, this.sandbox.installProgress(provider)?.percent ?? 0) }
    })
  }

  async check(provider) {
    try {
      const info = await this.sandbox.versions(provider)
      this.#status.set(provider, info)
      this.onChange?.()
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
    this.updating.set(provider, 0)
    const idle = this.sessions.list().filter(item => item.mode !== 'shell' && this.state.profile(item.profile).provider === provider)
    void Promise.all(idle.map(item => this.sessions.stopAndWait(item.id)))
      .then(() => this.sandbox.install(provider, { update: true })).then(async () => {
        this.updating.set(provider, 98)
        await this.check(provider)
        if (this.#status.get(provider)?.current === row.current) {
          this.#status.set(provider, { ...this.#status.get(provider), error: 'UTR-071' })
        }
      }).catch(() => this.#status.set(provider, { ...row, error: 'UTR-071' }))
      .finally(() => {
        this.updating.delete(provider)
        this.onChange?.()
      })
  }
}
