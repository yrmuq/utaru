import { createServer } from 'node:net'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { execFile, spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { rmSync, chmodSync, chownSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { ensureDirectory, ProjectDirectories } from './uploads.mjs'
import { realDirectory, validProject } from './paths.mjs'
import { Fault } from './fault.mjs'

const run = promisify(execFile)
const caches = {
  npm: 'NPM_CONFIG_CACHE', pip: 'PIP_CACHE_DIR', uv: 'UV_CACHE_DIR', cargo: 'CARGO_HOME',
  gradle: 'GRADLE_USER_HOME', go: 'GOCACHE', modules: 'GOMODCACHE', xdg: 'XDG_CACHE_HOME',
  projects: null, // Private, linked project caches keep their existing paths.
}
function privateDir(parent, uid, key) {
  const path = join(parent, key)
  if (mkdirSync(path, { mode: 0o700, recursive: true })) {
    if (process.getuid() === 0) chownSync(path, uid, 1000)
    chmodSync(path, 0o700)
  }
  const stat = lstatSync(path)
  if (!stat.isDirectory() || stat.uid !== uid) throw new Error('Invalid build directory')
  return path
}

export function recoveryId(apps, project) {
  if (!validProject(project) || !realDirectory(join(apps, project))) return
  const path = join(apps, project, '.recovery-id')
  const meta = lstatSync(path, { throwIfNoEntry: false })
  if (!meta?.isFile() || meta.size !== 32) return
  const id = readFileSync(path, 'utf8')
  return /^[a-f0-9]{32}$/.test(id) ? id : undefined
}

export class Builds extends ProjectDirectories {
  constructor(root, utilities) {
    super(join(ensureDirectory(root), 'apps'))
    this.versions = utilities && join(utilities, 'versions')
    this.cache = ensureDirectory(join(root, 'cache'))
    this.trash = ensureDirectory(join(root, '.retired'), 0o700)
    for (const key of Object.keys(caches)) ensureDirectory(join(this.cache, key), 0o711)
  }

  recovered(project, includeTools = true) {
    const id = recoveryId(this.root, project)
    if (!id) return []
    const bases = [this.root, join(this.cache, 'projects')]
    if (includeTools && this.versions) bases.push(this.versions)
    return bases.filter(base => realDirectory(base) && realDirectory(join(base, '.recovered')))
      .map(base => join(base, '.recovered', id)).filter(realDirectory)
  }

  prepare(project, uid, bot = false, writableProject = false) {
    const key = (bot ? 'bot-' : '') + uid
    try {
      if (!Number.isSafeInteger(uid) || uid < 0) throw new Error('Invalid build owner')
      const parent = ensureDirectory(this.path(project), 0o711)
      const dir = privateDir(parent, uid, key)
      // Only the server can create or renew a lease in the parent directory.
      const lease = join(parent, '.active-' + key)
      if (!lstatSync(lease, { throwIfNoEntry: false })) writeFileSync(lease, '', { flag: 'wx' })
      if (!lstatSync(lease).isFile()) throw new Error('Invalid lease')
      const now = new Date()
      utimesSync(lease, now, now)
      const writable = [dir]
      if (writableProject && !bot) writable.push(...this.recovered(project, false))
      const env = ['UTARU_BUILD_DIR=' + dir, 'CARGO_TARGET_DIR=' + join(dir, 'cargo', '_root'),
        'UTARU_PROJECT=' + project, 'TMPDIR=' + dir, 'TMPPREFIX=' + join(dir, 'zsh')]
      for (const [tool, name] of Object.entries(caches)) {
        const path = privateDir(join(this.cache, tool), uid, key)
        writable.push(path)
        if (name) env.push(name + '=' + path)
      }
      return { dir, writable, env }
    } catch {
      throw new Fault('UTR-681', 'Could not open build storage. Check its location and permissions.', 503)
    }
  }

  async prune(getDays, busy, now = Date.now()) {
    const days = getDays()
    if (![1, 2, 3, 7, 14, 30].includes(days)) return
    for (const id of await readdir(this.trash)) {
      if (/^[a-f0-9-]{36}$/.test(id)) await rm(join(this.trash, id), { recursive: true, force: true })
    }
    const cutoff = now - days * 86_400_000
    for (const project of await readdir(this.root)) {
      if (!validProject(project)) continue
      const parent = this.path(project)
      if (!realDirectory(parent)) continue
      for (const name of await readdir(parent)) {
        const id = /^\.active-((?:bot-)?\d+)$/.exec(name)?.[1]
        if (!id) continue
        const lease = join(parent, name)
        const path = join(parent, id)
        const stat = lstatSync(lease, { throwIfNoEntry: false })
        if (!stat?.isFile() || !realDirectory(path)) continue
        const renew = () => utimesSync(lease, now / 1000, now / 1000)
        if (busy(project)) { renew(); continue }
        if (stat.mtimeMs > cutoff) continue
        // Reads and changes deep in a build count. Directory reads by this scan do not.
        const since = '@' + (cutoff / 1000)
        const { stdout } = await run('/usr/bin/find', [path, '-xdev', '(', '-newermt', since, '-o',
          '(', '-type', 'f', '-newerat', since, ')', ')', '-printf', '1', '-quit'])
        if (getDays() !== days) return
        const current = lstatSync(lease, { throwIfNoEntry: false })
        if (stdout || !current || current.ino !== stat.ino || current.mtimeMs !== stat.mtimeMs || !realDirectory(path)) continue
        // No await between the final check and detaching the directory. All managed
        // processes take a shared lock, including terminals and background workers.
        if (busy(project) || spawnSync('/usr/bin/flock', ['-nx', path, '/usr/bin/true']).status !== 0) {
          renew()
          continue
        }
        const target = join(this.trash, randomUUID())
        renameSync(path, target)
        unlinkSync(lease)
        await rm(target, { recursive: true })
      }
    }
  }
}

// A dedicated unprivileged receiver can write only the managed tool store.
// Installers always run inside the calling agent's existing sandbox.
export async function startToolPublisher(utilities, runtime) {
  const versions = join(utilities, 'versions')
  const socket = join(runtime, 'tools.sock')
  let server
  try {
    const uid = process.getuid() === 0 ? 65534 : process.getuid()
    if (mkdirSync(versions, { recursive: true })) {
      if (process.getuid() === 0) chownSync(versions, uid, 1000)
      chmodSync(versions, 0o755)
    }
    const meta = lstatSync(versions)
    if (!meta.isDirectory() || meta.uid !== uid) throw new Error('Unmanaged tool directory')
    server = createServer({ pauseOnConnect: true }, client => {
      client.on('error', () => client.destroy())
      const worker = spawn('/usr/bin/python3', ['-I', new URL('./utaru-tool.py', import.meta.url).pathname, '--receive'], {
        ...(process.getuid() === 0 ? { uid, gid: 65534 } : {}), cwd: versions,
        env: { PATH: '/usr/bin:/bin' }, stdio: [client, 'ignore', 'ignore'], timeout: 3600_000,
      })
      worker.on('error', () => client.destroy())
      worker.once('close', () => client.destroy())
    })
    server.maxConnections = 16
    rmSync(socket, { force: true })
    server.listen(socket)
    await once(server, 'listening')
    server.on('error', () => console.warn('UTR-684: Shared tool installation unavailable.'))
    if (process.getuid() === 0) chownSync(socket, 0, 1000)
    chmodSync(socket, 0o660)
    return server.unref()
  } catch {
    if (server?.listening) server.close()
    throw new Fault('UTR-684', 'Could not open the shared tool store.', 503)
  }
}

const counts = ['sources', 'scanned', 'total', 'completed', 'skipped', 'failed', 'currentBytes', 'totalBytes', 'processedBytes', 'movedBytes']

function counters(data) {
  return Object.fromEntries(counts.map(k => [k, Number.isSafeInteger(data[k]) && data[k] >= 0 ? data[k] : 0]))
}

export function importStatus(progress, now = Date.now()) {
  const { phase, started, transferring, ...stats } = progress
  const bytes = Math.min(stats.totalBytes, stats.processedBytes + stats.currentBytes)
  const percent = phase === 'scan' ? (stats.sources ? Math.floor(100 * stats.scanned / stats.sources) : null) :
    phase === 'done' ? 100 :
    Math.min(99, Math.floor(100 * bytes / Math.max(1, stats.totalBytes)))
  const elapsed = Math.max(0, Math.floor((now - started) / 1000))
  const eta = transferring && bytes > 0 && bytes < stats.totalBytes ?
    Math.ceil((now - transferring) / 1000 * (stats.totalBytes - bytes) / bytes) : null
  return { ...stats, phase, percent, elapsed, bytes, eta }
}

function logImport(progress) {
  const p = importStatus(progress)
  const mib = n => (n / 1048576).toFixed(1)
  const current = p.phase === 'scan' ?
    (p.percent === null ? 'starting' : p.percent + '% · ' + p.scanned + '/' + p.sources + ' scanned, found ' + p.total) :
    p.percent + '% · ' + mib(p.bytes) + '/' + mib(p.totalBytes) + ' MiB processed'
  console.log('Build storage:', p.phase, p.kind, current, '· moved', p.completed, '(' + mib(p.movedBytes) + ' MiB)',
    '· skipped', p.skipped, '· errors', p.failed, '· elapsed', p.elapsed + 's', p.eta ? '· ETA ~' + p.eta + 's' : '')
}

export async function importBuilds(state, script = new URL('../migration/builds.py', import.meta.url).pathname, report = () => {}) {
  const profiles = state.profiles().filter(p => !p.deleting).map(({ uid, folder }) => ({ uid, folder }))
  const assigned = new Map(state.db.prepare(
    'SELECT projects.name, profiles.uid FROM projects JOIN profiles ON projects.profile = profiles.id'
  ).all().map(row => [row.name, row.uid]))
  const assignments = Object.fromEntries(state.projectNames().map(name => [name, assigned.get(name) ?? null]))
  const payload = JSON.stringify({ profiles, assignments })
  const child = spawn('/usr/bin/python3', ['-IB', script], {
    env: { PATH: '/usr/bin:/bin' }, stdio: ['pipe', 'pipe', 'ignore'],
  })
  const closed = once(child, 'close')
  let failed = false
  child.stdin.on('error', () => { failed = true })
  child.stdin.end(payload)
  const output = createInterface({ input: child.stdout, crlfDelay: Infinity })
  for await (const line of output) {
    try { report(JSON.parse(line)) } catch { failed = true }
  }
  const [code] = await closed
  if (code !== 0 || failed) throw new Error('Build import incomplete')
}

// Keep the importer offline while allowing the HTTP listener to answer startup probes.
export async function initializeBuildStorage(shared, runtime, state, {
  root = '/builds', readMounts = () => readFileSync('/proc/self/mountinfo', 'utf8'), migrate = importBuilds,
} = {}) {
  let mounts
  try {
    mounts = new Map(readMounts().trim().split('\n').map(line => [line.split(' ')[4], line]))
    if (!mounts.has(root)) return
    shared.builds = new Builds(root, shared.utilities)
  } catch {
    shared.buildsUnavailable = true
    console.warn('UTR-681: Build storage unavailable. Check the mount and permissions before moving projects.')
    return
  }
  try {
    shared.toolPublisher = await startToolPublisher(shared.utilities, runtime)
  } catch {
    console.warn('UTR-684: Shared tool installation unavailable. Skipping import.')
    return
  }
  const persistent = path => mounts.has(path) && !/ - (?:tmpfs|ramfs) /.test(mounts.get(path))
  shared.persistentBuilds = persistent(root) && persistent(shared.utilities)
  if (!shared.persistentBuilds) return
  const marker = join(root, '.imported-v3')
  if (['.imported-v1', '.imported-v2', '.imported-v3'].every(file =>
    lstatSync(join(root, file), { throwIfNoEntry: false })?.isFile())) {
    try { shared.buildSummary = counters(JSON.parse(readFileSync(marker, 'utf8'))) } catch { /* Optional report. */ }
    return
  }
  const progress = shared.buildProgress = { started: Date.now(), phase: 'scan', kind: '', ...counters({}) }
  logImport(progress)
  const timer = setInterval(() => logImport(progress), 10_000)
  try {
    await migrate(state, undefined, event => {
      if (!['scan', 'copy', 'verify', 'error', 'failed', 'done'].includes(event.phase)) return
      const changed = progress.phase !== event.phase
      if (event.phase === 'copy') progress.transferring ??= Date.now()
      const kind = ['cargo', 'gradle', 'appimage', 'tools', 'cache'].includes(event.kind) ? event.kind : ''
      Object.assign(progress, counters(event), { phase: event.phase, kind })
      if (changed || event.phase === 'error') logImport(progress)
    })
    shared.buildSummary = counters(progress)
  } catch {
    shared.buildSummary = { ...counters(progress), failed: Math.max(1, progress.failed) }
    console.warn('UTR-682: Build import incomplete. Retrying on restart.')
  } finally {
    clearInterval(timer)
    delete shared.buildProgress
  }
}
