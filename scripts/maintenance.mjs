import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { statfs } from 'node:fs/promises'
import { mkdirSync, chmodSync, chownSync, renameSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { Fault } from './fault.mjs'

const worker = new URL('./maintenance.py', import.meta.url).pathname
const days = value => [0, 1, 2, 3, 7, 14, 30].includes(value) ? value : 7
const stale = () => new Fault('UTR-697', 'Refresh the disk cleanup preview and try again.', 409)

export function activeBuilds(profiles, sessions, jobs) {
  const owners = new Map(profiles.map(({ id, uid }) => [id, uid]))
  const busy = new Set()
  function add({ project, profile }, prefix) {
    if (!project) return
    const uid = owners.get(profile)
    // An unresolved owner protects the entire project.
    busy.add(Number.isSafeInteger(uid) && uid >= 0 ? project + '/' + prefix + uid : project)
  }
  for (const session of sessions) add(session, '')
  for (const job of jobs) add(job, 'bot-')
  return [...busy]
}

export function maintain(input) {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/python3', ['-IB', worker], {
      env: { PATH: '/usr/bin:/bin' }, stdio: ['pipe', 'pipe', 'ignore'], timeout: 600_000,
    })
    let output = ''
    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify(input))
    child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk })
    child.on('error', reject)
    child.on('close', code => {
      if (!code) {
        try { return resolve(JSON.parse(output)) } catch {}
      }
      reject(new Fault('UTR-683', 'Could not finish storage maintenance.', 503))
    })
  })
}

export function pressure(free) {
  return free <= 10e9 ? 'critical' : free <= 20e9 ? 'low' : null
}

export async function diskWarning(paths, read = statfs) {
  const available = await Promise.all([...new Set(paths)].map(async path => {
    const disk = await read(path)
    return disk.bavail * disk.bsize
  }))
  const free = Math.min(...available)
  const level = pressure(free)
  return level ? { level, free: Math.floor(free / 1e8) * 1e8 } : null
}

export class StorageCare {
  constructor(root, utilities) {
    this.root = root
    this.utilities = utilities
    this.tmp = join(root, '.utaru-tmp')
    this.live = new Map()
    this.busy = () => false
    this.preferences = () => ({})
    this.projects = '/projects'
    this.previews = new Map()
    this.jobs = new Map()
    this.generation = 0
  }

  async startup() {
    // Take the snapshot before accepting sessions. Never wait for a long copy check at boot.
    const ids = readdirSync(this.tmp)
    return maintain({ root: this.root, utilities: this.utilities, action: 'startup', ids })
  }

  begin(uid) {
    const base = join(this.tmp, randomUUID())
    mkdirSync(base, { mode: 0o700 })
    // The server runs with umask 077. Allow traversal to the account-owned children only.
    chmodSync(base, 0o711)
    for (const leaf of ['process', 'task']) {
      const path = join(base, leaf)
      mkdirSync(path, { mode: 0o700 })
      if (process.getuid() === 0) chownSync(path, uid, 1000)
    }
    return base
  }

  watch(args, child, session) {
    const base = args.find(arg => arg.startsWith('UTARU_SCRATCH='))?.slice('UTARU_SCRATCH='.length)
    if (!base || !base.startsWith(this.tmp + '/')) return child
    const id = base.slice(this.tmp.length + 1)
    if (!/^[a-f0-9-]{36}$/.test(id)) return child
    this.live.set(id, session)
    child.once('close', () => {
      this.live.delete(id)
      this.release(id)
    })
    return child
  }

  finish(session, uid) {
    if (!session) return
    for (const [id, owner] of this.live) {
      if (owner !== session) continue
      const next = join(this.tmp, id, 'next')
      const task = join(this.tmp, id, 'task')
      const old = randomUUID()
      try {
        mkdirSync(next, { mode: 0o700 })
        if (process.getuid() === 0) chownSync(next, uid, 1000)
        renameSync(task, join(this.tmp, old))
        renameSync(next, task)
        this.release(old)
      } catch { console.warn('UTR-698: Temporary workspace retained.') }
    }
  }

  release(id) {
    void maintain({ root: this.root, action: 'scratch', id }).catch(() => {
      console.warn('UTR-698: Temporary cleanup deferred.')
    })
  }

  options(action, options = {}) {
    const prefs = this.preferences()
    const tools = action === 'tools' || action === 'drop'
    const active = this.activeBuilds?.() ??
      readdirSync(join(this.root, 'apps')).filter(project => !project.toLowerCase().includes('.env') && this.busy(project))
    const busy = tools ? [...new Set(active.map(key => key.split('/')[0]))] : active
    const busyAccounts = tools ? active.map(key => key.split('/')[1]?.replace(/^bot-/, '') ?? '*') : undefined
    return { root: this.root, utilities: this.utilities, projects: this.projects, core: this.core, busy, now: Date.now(),
      accounts: tools ? this.toolAccounts?.() : undefined, busyAccounts,
      days: { builds: days(prefs.buildDays), cache: days(prefs.cacheDays) }, action, ...options }
  }

  async checkDisk(now = Date.now(), read = statfs) {
    this.warning = await diskWarning([this.root, this.core || '/core'], read)
    if (this.warning?.level !== 'critical') this.lastEmergency = undefined
    else if (!this.running && (this.lastEmergency == null || now - this.lastEmergency >= 15 * 60_000)) {
      this.lastEmergency = now
      await this.automatic()
    }
  }

  async automatic() {
    if (this.running) return
    this.running = maintain(this.options('auto')).finally(() => { this.running = null })
    const result = await this.running
    if (Object.keys(result.sizes).length) this.generation++
    return result
  }

  start(data) {
    if (!['preview', 'tools', 'drop', 'apply'].includes(data.action) || this.jobs.size >= 32) throw stale()
    const id = randomUUID()
    const job = { pending: true }
    this.jobs.set(id, job)
    this.enqueue(data).then(result => {
      if (['apply', 'drop'].includes(data.action)) this.generation++
      job.result = result
    }, error => { job.error = error instanceof Fault ? error : stale() }).finally(() => {
      job.pending = false
      setTimeout(() => this.jobs.delete(id), 60_000).unref()
    })
    return { id }
  }

  async enqueue(data) {
    while (this.running) await this.running.catch(() => {})
    return this.request(data.action, data)
  }

  poll(id) {
    const job = this.jobs.get(id)
    if (!job) throw stale()
    if (job.error) throw job.error
    return job.pending ? { pending: true } : job.result
  }

  async request(action, data = {}) {
    if (this.running) throw stale()
    const input = this.options(action)
    const now = Date.now()
    for (const [key, plan] of this.previews) if (plan.expires < now) this.previews.delete(key)
    if (action === 'apply' || action === 'drop') {
      const plan = this.previews.get(data.token)
      if (!plan || plan.action !== (action === 'apply' ? 'preview' : 'tools')) throw stale()
      if (action === 'apply') {
        if (!Array.isArray(data.groups) || !data.groups.length || data.groups.some(k => !['builds', 'cache'].includes(k))) throw stale()
        if (JSON.stringify(input.days) !== plan.days) throw stale()
        input.plans = Object.fromEntries(Object.entries(plan.entries).filter(([, p]) => data.groups.includes(p.group)))
      } else {
        const tool = plan.entries[data.id]
        if (!Object.hasOwn(plan.entries, data.id) || !tool || !tool.removable) throw stale()
        input.tool = tool
      }
      this.previews.delete(data.token)
    }
    this.running = maintain(input).finally(() => { this.running = null })
    const { entries, ...result } = await this.running
    if (action === 'preview' || action === 'tools') {
      const token = randomUUID()
      if (this.previews.size >= 16) this.previews.delete(this.previews.keys().next().value)
      this.previews.set(token, { action, entries, expires: Date.now() + 300_000, days: JSON.stringify(input.days) })
      return { ...result, token }
    }
    if (action === 'drop' && !result.removed) throw stale()
    return result
  }
}
