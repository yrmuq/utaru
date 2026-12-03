import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { chownSync, lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Fault } from './fault.mjs'
import { PROVIDERS, realDirectory, validProject } from './paths.mjs'

function exists(path) {
  try {
    lstatSync(path)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

export class State {
  #tail = Promise.resolve()

  constructor(data, projects, sandbox, sessions) {
    this.data = data
    this.projects = projects
    this.sandbox = sandbox
    this.sessions = sessions
    this.db = new DatabaseSync(join(data, 'utaru.sqlite'))
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS profiles(
        id TEXT PRIMARY KEY, label TEXT NOT NULL, provider TEXT NOT NULL, folder TEXT NOT NULL, uid INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS projects(name TEXT PRIMARY KEY, profile TEXT REFERENCES profiles(id));
      CREATE TABLE IF NOT EXISTS operations(
        id TEXT PRIMARY KEY, action TEXT NOT NULL, oldName TEXT NOT NULL, newName TEXT
      );
      CREATE TABLE IF NOT EXISTS webhook_jobs(
        id TEXT PRIMARY KEY, project TEXT NOT NULL, status TEXT NOT NULL,
        idempotency_key TEXT UNIQUE, request_hash TEXT, result TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS webhook_project_status ON webhook_jobs(project, status);
      CREATE TABLE IF NOT EXISTS webhook_chats(
        profile TEXT REFERENCES profiles(id), project TEXT NOT NULL, alias TEXT NOT NULL,
        conversation TEXT NOT NULL, PRIMARY KEY (profile, project, alias)
      );
    `)
    this.#migrateProfiles()
  }

  #migrateProfiles() {
    const columns = this.db.prepare('PRAGMA table_info(profiles)').all().map(column => column.name)
    if (!columns.includes('folder')) {
      this.db.exec('ALTER TABLE profiles ADD COLUMN folder TEXT')
    }
    if (!columns.includes('uid')) this.db.exec('ALTER TABLE profiles ADD COLUMN uid INTEGER')
    this.db.exec('UPDATE profiles SET uid = 20000 + rowid WHERE uid IS NULL')
    const rows = this.db.prepare('SELECT id, provider FROM profiles WHERE folder IS NULL ORDER BY rowid').all()
    const setFolder = this.db.prepare('UPDATE profiles SET folder = ? WHERE id = ?')
    for (const profile of rows) {
      const folder = this.#nextFolder(profile.provider)
      setFolder.run(folder, profile.id)
    }
    this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS profile_folders ON profiles(folder)')
    this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS profile_uids ON profiles(uid)')
    for (const profile of this.profiles()) {
      const legacy = join(this.data, 'accounts', profile.id)
      const target = join(this.data, profile.folder)
      if (!realDirectory(legacy)) continue
      if (exists(target)) throw new Fault('UTR-025', 'The legacy and numbered account directories both exist.', 500)
      renameSync(legacy, target)
    }
  }

  #nextFolder(provider) {
    const prefix = provider === 'antigravity' ? 'agy' : 'codex'
    const assigned = new Set(this.db.prepare('SELECT folder FROM profiles').all().map(row => row.folder))
    let number = 1
    while (assigned.has(`${prefix}-${number}`) || exists(join(this.data, `${prefix}-${number}`))) number++
    return `${prefix}-${number}`
  }

  serial(callback) {
    const result = this.#tail.then(callback)
    this.#tail = result.catch(() => {})
    return result
  }

  profiles() {
    return this.db.prepare('SELECT id, label, provider, folder, uid FROM profiles ORDER BY label, id').all()
  }

  addProfile(provider, rawLabel) {
    const label = typeof rawLabel === 'string' && rawLabel.trim()
    if (!PROVIDERS.has(provider) || !label || label.length > 64 || /\p{Cc}/u.test(label)) {
      throw new Fault('UTR-010', 'Choose a CLI and enter an account name of up to 64 characters.')
    }
    if (this.profiles().some(profile => profile.label === label)) {
      throw new Fault('UTR-011', 'That account name is already in use.', 409)
    }
    const id = randomUUID()
    const folder = this.#nextFolder(provider)
    const { uid } = this.db.prepare('SELECT COALESCE(MAX(uid), 20000) + 1 AS uid FROM profiles').get()
    if (uid >= 60000) throw new Fault('UTR-023', 'The account limit was reached.', 409)
    this.db.prepare('INSERT INTO profiles (id, label, provider, folder, uid) VALUES (?, ?, ?, ?, ?)').run(id, label, provider, folder, uid)
    const profile = this.profile(id)
    try {
      this.sandbox.createProfile?.(profile)
    } catch (error) {
      this.db.prepare('DELETE FROM profiles WHERE id = ?').run(id)
      throw error
    }
    return profile
  }

  profile(id) {
    const profile = this.db.prepare('SELECT id, label, provider, folder, uid FROM profiles WHERE id = ?').get(String(id ?? ''))
    if (!profile) throw new Fault('UTR-012', 'The account could not be found.', 404)
    return profile
  }

  binding(name) {
    return this.db.prepare('SELECT profile FROM projects WHERE name = ?').get(name)?.profile ?? null
  }

  project(name) {
    if (!validProject(name)) throw new Fault('UTR-013', 'Enter a valid project folder name.')
    if (!realDirectory(join(this.projects, name))) throw new Fault('UTR-014', 'The project folder could not be found.', 404)
    return name
  }

  #ensureFree(name) {
    if (this.db.prepare(`SELECT 1 FROM webhook_jobs WHERE project = ? AND status IN ('queued', 'running')`).get(name)) {
      throw new Fault('UTR-015', 'Wait for the project’s webhook jobs to finish.', 409)
    }
    if (this.sessions.forProject(name)) {
      throw new Fault('UTR-015', 'Close the project’s active terminals after their work finishes.', 409)
    }
  }

  #operations() {
    return this.db.prepare('SELECT id, action, oldName, newName FROM operations ORDER BY rowid').all()
  }

  ensureAvailable(name) {
    if (this.#operations().some(op => op.oldName === name || op.newName === name)) {
      throw new Fault('UTR-016', 'This project has an unfinished operation.', 409)
    }
  }

  bind(name, profile) {
    this.project(name)
    this.ensureAvailable(name)
    const next = profile === null ? null : this.profile(profile)
    const current = this.binding(name)
    if (current === profile) return
    this.#ensureFree(name)
    const previous = current === null ? null : this.profile(current)
    const path = join(this.projects, name)
    try {
      this.sandbox.assignAccess?.(path, previous, next)
    } catch (error) {
      try { this.sandbox.assignAccess?.(path, next, previous) } catch (rollback) {
        console.error('UTR-022', 'Could not restore project ACLs:', rollback.message)
      }
      throw error
    }
    this.db.prepare('INSERT INTO projects VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET profile = excluded.profile').run(name, profile)
  }

  create(name, profile) {
    if (!validProject(name)) throw new Fault('UTR-013', 'Enter a valid project folder name.')
    this.ensureAvailable(name)
    if (profile !== null) this.profile(profile)
    const target = join(this.projects, name)
    if (exists(target)) throw new Fault('UTR-017', 'A file or folder already uses that project name.', 409)
    mkdirSync(target, { mode: 0o755 })
    if (process.getuid() === 0) chownSync(target, 1000, 1000)
    try {
      if (profile === null) this.sandbox.assignAccess?.(target, null, null)
      else this.bind(name, profile)
    } catch (error) {
      rmdirSync(target)
      throw error
    }
  }

  async initializeAccounts() {
    for (const profile of this.profiles()) this.sandbox.createProfile?.(profile)
    const version = this.db.prepare('PRAGMA user_version').get().user_version
    if (version < 1) this.#initializeProjectAccess()
    if (version < 2) {
      for (const profile of this.profiles().filter(profile => profile.provider === 'codex')) {
        await this.sandbox.metadata(profile, 'relocate-home')
      }
      this.db.exec('PRAGMA user_version = 2')
    }
  }

  #initializeProjectAccess() {
    const operations = this.#operations()
    for (const { name, profile } of this.db.prepare('SELECT name, profile FROM projects WHERE profile IS NOT NULL').all()) {
      const current = join(this.projects, name)
      const pending = operations.find(entry => entry.oldName === name)
      const target = pending ? join(this.projects, pending.newName ?? `.utaru-deleting-${pending.id}`) : current
      const path = realDirectory(current) ? current : target
      if (realDirectory(path)) this.sandbox.assignAccess?.(path, null, this.profile(profile))
    }
    this.db.exec('PRAGMA user_version = 1')
  }

  async list() {
    const profiles = this.profiles()
    const operations = this.#operations()
    const rows = this.db.prepare('SELECT name, profile FROM projects').all()
    const bindings = new Map(rows.map(row => [row.name, row.profile]))
    const pending = new Set(operations.flatMap(operation => [operation.oldName, operation.newName]))
    const projects = readdirSync(this.projects, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && validProject(entry.name) && !pending.has(entry.name))
      .map(entry => ({ name: entry.name, profile: bindings.get(entry.name) ?? null, chats: [] }))
    const byName = new Map(projects.map(project => [project.name, project]))
    const results = await Promise.allSettled(profiles.map(profile => this.sandbox.metadata(profile, 'list')))
    const unavailable = []
    results.forEach((result, index) => {
      const profile = profiles[index]
      if (result.status === 'rejected') {
        console.error('UTR-018', profile.id, result.reason.stderr || result.reason.message)
        unavailable.push(profile.id)
        return
      }
      for (const chat of result.value) byName.get(chat.project)?.chats.push({ ...chat, profile: profile.id })
    })
    for (const project of projects) project.chats.sort((a, b) => b.updated - a.updated)
    projects.sort((a, b) => a.name.localeCompare(b.name))
    return { profiles, projects, pending: operations, unavailable, sessions: this.sessions.list() }
  }

  async mutate(action, oldName, newName) {
    this.project(oldName)
    this.ensureAvailable(oldName)
    this.#ensureFree(oldName)
    if (action === 'rename') {
      if (!validProject(newName)) throw new Fault('UTR-013', 'Enter a valid project folder name.')
      if (newName === oldName) return
      this.ensureAvailable(newName)
      if (exists(join(this.projects, newName))) throw new Fault('UTR-017', 'A file or folder already uses that project name.', 409)
    } else {
      if (oldName !== newName) throw new Fault('UTR-019', 'Type the project’s exact name to confirm deletion.')
      newName = null
    }
    try {
      await Promise.all(this.profiles().map(profile => this.sandbox.metadata(profile, 'list')))
    } catch (error) {
      console.error('UTR-018', error.stderr || error.message)
      throw new Fault('UTR-018', 'Account history could not be loaded.', 503)
    }
    const operation = { id: randomUUID(), action, oldName, newName }
    this.db.prepare('INSERT INTO operations VALUES (?, ?, ?, ?)').run(operation.id, action, oldName, newName)
    await this.finish(operation)
  }

  async finish(operation) {
    const { id, action, oldName, newName } = operation
    const source = join(this.projects, oldName)
    const target = join(this.projects, newName || `.utaru-deleting-${id}`)
    try {
      if (realDirectory(source) && !exists(target)) renameSync(source, target)
      else if (exists(source) || (action === 'rename' && !realDirectory(target))) throw new Error('The project path changed outside Utaru.')
      for (const profile of this.profiles()) await this.sandbox.metadata(profile, action, { oldName, newName })
      if (action === 'delete') rmSync(target, { recursive: true, force: true })
      this.db.exec('BEGIN')
      try {
        const profile = this.binding(oldName)
        if (newName) {
          this.db.prepare('INSERT OR REPLACE INTO projects VALUES (?, ?)').run(newName, profile)
          this.db.prepare('UPDATE webhook_chats SET project = ? WHERE project = ?').run(newName, oldName)
        } else {
          this.db.prepare('DELETE FROM webhook_chats WHERE project = ?').run(oldName)
        }
        this.db.prepare('DELETE FROM projects WHERE name = ?').run(oldName)
        this.db.prepare('DELETE FROM operations WHERE id = ?').run(id)
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    } catch (error) {
      console.error('UTR-020', id, error.stderr || error.message)
      throw new Fault('UTR-020', 'The project operation is incomplete. Retry it from the sidebar.', 503)
    }
  }

  async retry(id) {
    const operation = this.#operations().find(entry => entry.id === id)
    if (!operation) throw new Fault('UTR-021', 'The requested operation is already complete.', 404)
    await this.finish(operation)
  }
}
