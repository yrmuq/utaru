import { randomUUID } from 'node:crypto'
import { dirname, join, relative } from 'node:path'
import { existsSync, lstatSync, readdirSync } from 'node:fs'
import { Fault } from './fault.mjs'
import { privateAccess } from './exchange.mjs'
import { validProject } from './paths.mjs'

const defaults = { retention: 90, notify: false, stop: false, attempts: 3, minutes: 10 }
const invalid = () => { throw new Fault('UTR-646', 'Check the project access list and security settings.') }
const names = (items, prefix) => items.map(({ name }) => ({ key: prefix + ':' + name, name }))
const empty = () => ({ tools: [], skills: [], plugins: [] })
const minute = 60000

export function vaultKey({ kind, title }) {
  if (kind === 'vault:github') return 'github'
  return kind.slice(6) + ':' + title.split(' · ').slice(1).join(' · ')
}

// Never record command arguments, secret values, targets, URLs or request bodies.
function operation(key, signature) {
  if (key === 'github') {
    const [group, verb] = signature.split(' ')
    if (!/^(pr|issue|repo|run|release|workflow|auth|api|git|gist|label|project|search|secret|variable)$/.test(group)) return 'gh'
    return group + (/^(get|list|create|edit|delete|view|merge|close|checkout|comment|download|upload|clone|push|pull|status|login|token|run|watch|fork|diff|checks|review|rerun|cancel)$/.test(verb) ? ' ' + verb : '')
  }
  const name = key.slice(key.indexOf(':') + 1)
  const value = signature.slice(name.length + 1).split(' ')[0]
  if (key.startsWith('ssh:')) return /^(ls|git|docker|systemctl|cat|uptime|pwd|df|ps|whoami|journalctl)$/.test(value) ? value : 'exec'
  return /^[a-z0-9._-]{1,96}$/i.test(value) ? value : ''
}

export class ProjectPolicy {
  scopes = new Map()
  constructor(state, integrations, skills, plugins, notifications) {
    Object.assign(this,{state, integrations, skills, plugins, notifications, db:state.db})
    this.db.exec(`CREATE TABLE IF NOT EXISTS security_events(
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, profile TEXT, account TEXT, project TEXT,
      chat TEXT, title TEXT, bot TEXT, task TEXT, tool TEXT, operation TEXT, stopped INTEGER, unread INTEGER DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS security_time ON security_events(at);
    CREATE INDEX IF NOT EXISTS security_chat ON security_events(project,chat,at);`)
    state.policy = this
  }

  settings() { return { ...defaults, ...this.state.preferences().security } }

  configure(patch) {
    const settings = { ...this.settings() }
    for (const [key, max] of Object.entries({ retention:3650, attempts:100, minutes:1440 })) {
      if (!(key in patch)) continue
      if (!Number.isInteger(patch[key]) || patch[key] < 1 || patch[key] > max) invalid()
      settings[key] = patch[key]
    }
    for (const key of ['notify','stop']) if (typeof patch[key] === 'boolean') settings[key] = patch[key]
    this.db.prepare("INSERT OR REPLACE INTO preferences VALUES('security',?)").run(JSON.stringify(settings))
    this.prune()
    return settings
  }

  async catalog() {
    const [vault, skills] = await Promise.all([this.integrations.status(), this.skills.list(), this.plugins.refresh()])
    return {
      tools: [...(vault.github.connected ? [{ key:'github', name:'GitHub' }] : []),
        ...names(vault.mcp,'mcp'), ...names(vault.ssh,'ssh'), ...names(vault.secrets,'secret')],
      skills: skills.map(({name,path}) => ({key:path,name})),
      plugins: this.plugins.resolve().filter(p => !p.error).map(p => ({
        key: p.id, name: p.name || p.id, hasHooks: Boolean(p.hasHooks), hasMcp: Boolean(p.hasMcp), mcpNames: p.mcpNames || [],
      })),
    }
  }

  async initialize() {
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='project_policy'").get()) {
      const catalog = await this.catalog()
      this.db.exec('BEGIN IMMEDIATE')
      try {
        this.db.exec('CREATE TABLE project_policy(project TEXT PRIMARY KEY, policy TEXT NOT NULL)')
        for (const dir of readdirSync(this.state.projects,{withFileTypes:true})) {
          if (!dir.isDirectory() || !validProject(dir.name)) continue
          this.write(dir.name, { tools:catalog.tools.map(t => t.key), skills:catalog.skills.map(s => s.key),
            plugins:catalog.plugins.map(p => p.key) })
        }
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    }
    this.prune()
  }

  paths(project) {
    const policy = this.read(project)
    const result = []
    const root = this.plugins.directory
    // Grant only complete, currently indexed packages. Never traverse a symlink.
    const safe = (base, path) => {
      const parts = relative(base,path).split('/')
      if (!parts.length || parts.some(p => !p || p === '..')) return false
      let file = base
      for (const part of parts) {
        file = join(file,part)
        if (!existsSync(file) || lstatSync(file).isSymbolicLink()) return false
      }
      return true
    }
    const base = this.state.sandbox.shared.skills
    const addSkill = dir => {
      for (const child of readdirSync(dir,{withFileTypes:true})) {
        if (child.name.startsWith('.utaru-')) continue
        const path = join(dir,child.name)
        if (child.isFile()) result.push('--exec',path)
        if (child.isDirectory() && !existsSync(join(path,'SKILL.md'))) addSkill(path)
      }
    }
    for (const path of policy.skills) if (safe(base,path) && lstatSync(path).isFile()) addSkill(dirname(path))
    for (const id of policy.plugins) {
      const path = join(root,id)
      if (safe(root,path) && lstatSync(path).isDirectory()) result.push('--read',path)
    }
    return result
  }

  instructions(project, session = {}) {
    const policy = this.read(project)
    const blocked = this.integrations.keys().filter(key => !policy.tools.includes(key))
    const skills = this.skills.current().filter(s => policy.skills.includes(s.path))
    return [
      'Use /shared/public for non-sensitive files shared with all projects and bots. Link results as [filename](/shared/public/filename) with URL-encoded paths.',
      privateAccess(session)
        ? 'Use ' + JSON.stringify('/shared/private/' + project) + ' for private files exchanged with the user, including keys, certificates, tokens and configuration. Give the user the filesystem path only. Never publish secrets in chat or public files. Keep handed-off files readable/movable by host UID 1000 (e.g., avoid chmod 600 or run setfacl -m u:1000:rw).'
        : 'Private project files are disabled for this bot. Never place secrets in public files or chat.',
      blocked.length ? 'Project policy: never request these Vault integrations: ' + JSON.stringify(blocked) : '',
      skills.length ? 'Available shared skills (name and SKILL.md path): ' + JSON.stringify(skills) : '',
    ].filter(Boolean).join('\n')
  }

  read(project) {
    return JSON.parse(this.db.prepare('SELECT policy FROM project_policy WHERE project=?').get(project || '')?.policy || 'null') || empty()
  }

  async validate(value = {}) {
    const result = empty()
    const catalog = await this.catalog()
    for (const key of Object.keys(result)) {
      const allowed = new Set(catalog[key].map(item => item.key))
      const selection = value[key] ?? []
      if (!Array.isArray(selection) || selection.some(k => !allowed.has(k))) invalid()
      result[key] = [...new Set(selection)]
    }
    return result
  }

  write(project, policy) {
    this.db.prepare('INSERT OR REPLACE INTO project_policy VALUES(?,?)').run(project,JSON.stringify(policy))
  }

  change(project, policy) {
    this.state.project(project)
    this.state.ensureAvailable(project)
    const previous = this.read(project)
    this.write(project,policy)
    const removed = previous.tools.filter(key => !policy.tools.includes(key))
    for (const key of removed) {
      this.db.prepare("DELETE FROM project_permissions WHERE project=? AND kind LIKE 'bot:%' AND signature=?").run(project,key)
      const type = key.split(':')[0]
      const name = key.slice(type.length + 1)
      const title = type === 'github' ? 'GitHub' : (type === 'secret' ? 'Secret' : type.toUpperCase()) + ' · ' + name
      this.db.prepare('DELETE FROM project_permissions WHERE project=? AND kind=? AND title=?').run(project,'vault:' + type,title)
    }
    const changed = ['tools','skills','plugins'].some(k => JSON.stringify(previous[k]) !== JSON.stringify(policy[k]))
    this.onChange?.(project, removed, changed)
  }

  revoke(key) {
    for (const row of this.db.prepare('SELECT * FROM project_policy').all()) {
      const policy = JSON.parse(row.policy)
      if (!policy.tools.includes(key)) continue
      policy.tools = policy.tools.filter(k => k !== key)
      if (existsSync(join(this.state.projects,row.project))) this.change(row.project, policy)
      else this.db.prepare('DELETE FROM project_policy WHERE project=?').run(row.project)
    }
  }

  scope(info, stop) {
    const id = randomUUID()
    const socket = this.integrations.openBoundSocket(id)
    this.scopes.set(id,{ info,stop })
    return { authSocketDir:socket.dir, authSocketPath:socket.socketPath, release:() => {
      this.scopes.delete(id)
      this.integrations.closeChatSocket(id)
    } }
  }

  allowed(info,key) {
    return !!info && !info.stopped && this.read(info.project).tools.includes(key) &&
      (!info.restrictions || info.restrictions.includes(key))
  }

  async authorize(scope, request) {
    if (!scope) return false
    const { info, stop, ask } = scope
    const key = vaultKey(request)
    if (!this.allowed(info,key)) {
      if (!info.stopped) this.reject(info,key,operation(key,request.signature),stop)
      return false
    }
    if (ask && !await ask(request)) return false
    return this.allowed(info,key)
  }

  reject(info, tool, action, stop) {
    const { profile, project, bot, task } = info
    const chat = task || info.chat || info.id
    const account = this.state.profile(profile).label
    const title = info.title || info.chat || info.mode || chat
    const now = Date.now()
    const cfg = this.settings()
    const scope = [project,chat,task ? '' : profile]
    const match = "project=? AND chat=? AND (CASE WHEN task IS NULL THEN profile ELSE '' END)=?"
    const counts = this.db.prepare(`SELECT count(*) AS n FROM security_events WHERE ${match} AND stopped=0 AND at>=?
      AND id>coalesce((SELECT max(id) FROM security_events WHERE ${match} AND stopped=1),0)`)
      .get(...scope,now-cfg.minutes*minute,...scope)
    const halt = cfg.stop && counts.n + 1 >= cfg.attempts
    const recent = cfg.notify && this.db.prepare(`SELECT 1 FROM security_events WHERE ${match}
      AND tool=? AND operation=? AND at>=? LIMIT 1`).get(...scope,tool,action,now-5*minute)
    const insert = this.db.prepare(`INSERT INTO security_events(at,profile,account,project,chat,title,bot,task,tool,operation,stopped)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
    const log = stopped => insert.run(now,profile,account,project,chat,title,bot || null,task || null,tool,action,stopped)
    log(0)
    if (halt) {
      log(1)
      info.stopped = true
      stop()
    }
    if (cfg.notify && (!recent || halt)) void this.notifications.notify({
      event:'security', profile, project, chat, tool, stopped:halt, accountLabel:account,
    }).catch(() => {})
    this.state.onStatusChanged?.()
  }

  unread() { return this.db.prepare('SELECT count(*) AS n FROM security_events WHERE unread=1').get().n }
  prune() { this.db.prepare('DELETE FROM security_events WHERE at<?').run(Date.now()-this.settings().retention*86400000) }

  journal({ action, before, profile, project, tool, through }) {
    if (action === 'clear' || action === 'read') {
      if (!Number.isSafeInteger(through)) invalid()
      this.db.prepare((action === 'clear' ? 'DELETE FROM security_events' : 'UPDATE security_events SET unread=0') + ' WHERE id<=?').run(through)
    }
    const events = this.db.prepare(`SELECT * FROM security_events WHERE id<? AND (?='' OR profile=?)
      AND (?='' OR project=?) AND (?='' OR tool=?) ORDER BY id DESC LIMIT 200`)
      .all(before || Number.MAX_SAFE_INTEGER,profile || '',profile || '',project || '',project || '',tool || '',tool || '')
    const filter = column => this.db.prepare(`SELECT DISTINCT ${column} FROM security_events ORDER BY 1`).all()
    return { events, profiles:filter('account,profile'), projects:filter('project'), tools:filter('tool'),
      unread:this.unread(), latest:this.db.prepare('SELECT max(id) AS id FROM security_events').get().id || 0 }
  }
}
