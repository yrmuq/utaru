import { execFile } from 'node:child_process'
import { statfs } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { promisify } from 'node:util'
import { recoveryId } from './builds.mjs'

const run = promisify(execFile)
const large = ['core', 'projects', 'builds']
const other = ['terminal', 'shared', 'uploads', 'skills', 'plugins']
const folders = [...large, 'utilities', ...other]
// Show the large folders first, but start with smaller ones so sizes appear early.
const order = [...other, 'utilities', ...large]

function report(profiles, projects, root, values, unavailable) {
  const sizes = Object.fromEntries(folders.map(name => [name, values.get(name) ?? null]))
  const apps = values.get('builds/apps') ?? null
  const cache = values.get('builds/cache') ?? null
  const accounts = new Map(profiles.filter(p => !p.deleting).map(p => [String(p.uid),
    { id: p.id, home: values.get('core/' + p.folder) ?? null,
      builds: apps === null ? null : 0, cache: cache === null ? null : 0 }]))
  for (const [path, bytes] of values) {
    const match = /^builds\/(apps|cache)\/[^/]+\/(\d+)$/.exec(path)
    const account = match && accounts.get(match[2])
    if (account) {
      const field = match[1] === 'apps' ? 'builds' : 'cache'
      if (account[field] !== null) account[field] += bytes
    }
  }
  const missing = new Set(unavailable)
  const projectSizes = projects.map(name => {
    const folder = values.get('projects/' + name) ?? null
    if (apps === null) return { name, folder, builds: null }
    try {
      const id = recoveryId(join(root, 'builds/apps'), name)
      const recovered = id ? values.get('builds/apps/.recovered/' + id) ?? 0 : 0
      return { name, folder, builds: (values.get('builds/apps/' + name) ?? 0) + recovered }
    } catch {
      // A project may disappear or change permissions while its recovery marker is read.
      missing.add('builds')
      return { name, folder, builds: null }
    }
  })
  return {
    sizes, apps, cache, partial: missing.size > 0, unavailable: [...missing],
    accounts: [...accounts.values()], projects: projectSizes,
  }
}

// Only fixed roots and aggregate sizes leave the server. Never forward du diagnostics or private paths.
async function readFolder(root, name, signal) {
  const depth = name === 'builds' ? 3 : ['core', 'projects'].includes(name) ? 1 : 0
  const args = ['-0', '-B1', '--max-depth=' + depth,
    '--exclude=*.[eE][nN][vV]', '--exclude=*.[eE][nN][vV].*', '--', join(root, name)]
  return run('/usr/bin/du', args, { signal, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024 })
}

export async function measureStorage(profiles, projects, root = '/', {
  onProgress = () => {}, signal = new AbortController().signal, read = readFolder,
  budgetMs = 240_000,
} = {}) {
  const values = new Map(), unavailable = []
  const started = Date.now()
  let disk = null
  const snapshot = () => ({ ...report(profiles, projects, root, values, unavailable), disk })
  const progress = (name, completed) => onProgress({ ...snapshot(),
    progress: { name, completed, total: order.length, started } })
  progress(order[0], 0)
  // Free space is available before a single directory has finished scanning.
  const space = statfs(join(root, 'core')).then(s => ({
    available: s.bavail * s.bsize, total: s.blocks * s.bsize,
  })).catch(() => null)
  let timer
  disk = await Promise.race([space, new Promise(resolve => { timer = setTimeout(resolve, 1000, null) })])
  clearTimeout(timer)
  for (const [completed, name] of order.entries()) {
    signal.throwIfAborted()
    const remaining = budgetMs - (Date.now() - started)
    if (remaining <= 0) {
      unavailable.push(...order.slice(completed))
      break
    }
    progress(name, completed)
    const limit = name === 'builds' ? 150_000 : ['core', 'projects'].includes(name) ? 90_000 : 25_000
    const timeout = AbortSignal.timeout(Math.min(limit, remaining))
    // du can finish other subtrees even after a file disappears. Only accept complete records.
    const result = await read(root, name, AbortSignal.any([signal, timeout])).catch(error => ({
      stdout: error.stdout || '', partial: true,
    }))
    signal.throwIfAborted()
    const records = result.stdout.split('\0')
    records.pop()
    for (const record of records) {
      const match = /^(\d+)\t(.+)$/s.exec(record)
      if (match) values.set(relative(root, match[2]), Number(match[1]))
    }
    if (result.partial || !values.has(name)) unavailable.push(name)
    if (timeout.aborted && remaining <= limit) {
      unavailable.push(...order.slice(completed + 1))
      break
    }
  }
  return snapshot()
}

// Keep a single scan across tabs. Polls only read the latest snapshot, including the final one.
export class StorageMeter {
  constructor(scan) {
    this.scan = scan
  }

  read(mode) {
    if (!this.pending && mode !== 'poll') {
      this.controller = new AbortController()
      this.latest = null
      this.pending = this.scan({
        signal: this.controller.signal,
        onProgress: data => { this.latest = data },
      }).then(data => {
        this.latest = data
        return data
      }).catch(() => {
        this.latest = null
        return null
      }).finally(() => { this.pending = null })
    }
    if (mode !== 'start' && mode !== 'poll') return this.pending
    const progress = this.latest?.progress
    if (!progress) return this.latest ?? null
    const seconds = Math.max(0, Math.floor((Date.now() - progress.started) / 1000))
    return { ...this.latest, progress: { ...progress, seconds } }
  }

  close() {
    this.controller?.abort()
  }
}
