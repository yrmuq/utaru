import { Fault } from './fault.mjs'
import { PROVIDERS } from './paths.mjs'

const releaseRepository = 'yrmuq/utaru'
const stableTag = /^v?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/
const devTag = /^v?(\d+\.\d+\.\d+-dev\.\d+)$/
const releaseInterval = 24 * 60 * 60 * 1000
const checkLease = 60_000

function isNewer(latest, current) {
  if (!latest || !current) return false
  const previous = current.split(/-dev\.|\./).map(Number)
  const difference = latest.split(/-dev\.|\./).map((part, index) => Number(part) - previous[index]).find(value => value)
  return difference > 0
}

export class AppRelease {
  constructor(db, current, fetchLatest = fetch) {
    this.current = current
    this.fetchLatest = fetchLatest
    this.dev = devTag.test(current)
    const table = this.dev ? 'app_release_dev' : 'app_release'
    db.exec(`CREATE TABLE IF NOT EXISTS ${table}(
      slot INTEGER PRIMARY KEY CHECK(slot = 1), checked_at INTEGER NOT NULL, latest_tag TEXT,
      check_failed INTEGER NOT NULL DEFAULT 0, pending INTEGER NOT NULL DEFAULT 0
    )`)
    const columns = db.prepare(`PRAGMA table_info(${table})`).all().map(col => col.name)
    if (!columns.includes('check_failed')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN check_failed INTEGER NOT NULL DEFAULT 0`)
    }
    if (!columns.includes('pending')) db.exec(`ALTER TABLE ${table} ADD COLUMN pending INTEGER NOT NULL DEFAULT 0`)
    this.read = db.prepare(`SELECT latest_tag, check_failed FROM ${table} WHERE slot = 1`)
    this.failed = db.prepare(`UPDATE ${table} SET check_failed = 1, pending = 0 WHERE slot = 1 AND checked_at = ?`)
    // Only a completed check counts toward the daily limit. Interrupted writes expire on the next poll.
    this.claim = db.prepare(`INSERT INTO ${table}(slot, checked_at, pending) VALUES (1, ?, 1)
      ON CONFLICT(slot) DO UPDATE SET checked_at = excluded.checked_at, pending = 1
      WHERE ${table}.checked_at <= excluded.checked_at - CASE WHEN ${table}.pending THEN ? ELSE ? END
      RETURNING slot`)
    this.save = db.prepare(`UPDATE ${table} SET latest_tag = ?, check_failed = 0, pending = 0 WHERE slot = 1 AND checked_at = ?`)
  }

  status() {
    const status = this.read.get()
    const tag = status?.latest_tag
    const pattern = this.dev ? devTag : stableTag
    const latest = tag && pattern.exec(tag)?.[1]
    const current = pattern.exec(this.current)?.[1]
    const url = this.dev ? 'https://github.com/yrmuq/utaru/pkgs/container/utaru'
      : `https://github.com/${releaseRepository}/releases/tag/${tag}`
    const update = isNewer(latest, current) ? { version: latest, url } : null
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

  // Draft releases are private. Read the version label on the same public dev image that Compose pulls.
  async #devVersion() {
    const signal = AbortSignal.timeout(12_000)
    const registry = 'https://ghcr.io'
    const auth = await this.fetchLatest(`${registry}/token?scope=repository:${releaseRepository}:pull&service=ghcr.io`, { signal })
    if (!auth.ok) return
    const { token } = await auth.json()
    if (!token || typeof token !== 'string') return
    const headers = {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, ' +
        'application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json',
    }
    const read = async (group, ref) => {
      if (ref !== 'dev' && !/^sha256:[a-f0-9]{64}$/.test(ref)) return
      const response = await this.fetchLatest(`${registry}/v2/${releaseRepository}/${group}/${ref}`, { headers, signal })
      if (response.ok) return response.json()
    }
    let manifest = await read('manifests', 'dev')
    if (manifest?.manifests) {
      const arch = process.arch === 'arm64' ? 'arm64' : 'amd64'
      const image = manifest.manifests.find(m => m.platform?.os === 'linux' && m.platform.architecture === arch)
      manifest = await read('manifests', image?.digest)
    }
    const blob = await read('blobs', manifest?.config?.digest)
    return devTag.exec(blob?.config?.Labels?.['org.opencontainers.image.version'])?.[1]
  }

  async #latestTag() {
    try {
      if (this.dev) return await this.#devVersion()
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
      const previous = this.#status.get(provider)?.current
      this.#status.set(provider, info)
      if (previous && info.current && previous !== info.current) this.onVersionChanged?.(provider)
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
