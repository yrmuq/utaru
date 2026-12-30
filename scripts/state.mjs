import { DatabaseSync } from 'node:sqlite'
import { randomInt, randomUUID } from 'node:crypto'
import { chownSync, lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Fault } from './fault.mjs'
import { validChatTheme, validChatThemeChoice, validSoundChoice } from './chat-appearance.mjs'
import { LEGACY_ANIMAL_AVATARS, PROVIDERS, UUID, realDirectory, validEmoji, validProject } from './paths.mjs'

function exists(path) {
  try {
    lstatSync(path)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

function chatKey(profile, project, conversation) {
  return JSON.stringify([profile, project, conversation])
}

export class State {
  #tail = Promise.resolve()
  recovery = { scannedAt: 0, issues: [] }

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
        id TEXT PRIMARY KEY, label TEXT NOT NULL, provider TEXT NOT NULL, folder TEXT NOT NULL, uid INTEGER NOT NULL, avatar TEXT, accent TEXT, position INTEGER
      );
      CREATE TABLE IF NOT EXISTS project_lists(
        id TEXT PRIMARY KEY, name TEXT NOT NULL, position INTEGER, emoji TEXT
      );
      CREATE TABLE IF NOT EXISTS projects(name TEXT PRIMARY KEY, profile TEXT REFERENCES profiles(id), position INTEGER, note TEXT, list TEXT REFERENCES project_lists(id) ON DELETE SET NULL);
      CREATE TABLE IF NOT EXISTS plugin_settings(project TEXT PRIMARY KEY, config TEXT NOT NULL);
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
      CREATE TABLE IF NOT EXISTS unread_chats(
        profile TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
        project TEXT NOT NULL, conversation TEXT NOT NULL, PRIMARY KEY (profile, project, conversation)
      );
      CREATE TABLE IF NOT EXISTS web_chat_timings(
        profile TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
        project TEXT NOT NULL, conversation TEXT NOT NULL, ordinal INTEGER NOT NULL,
        digest TEXT NOT NULL, sentAt INTEGER NOT NULL, durationMs INTEGER, completed INTEGER,
        PRIMARY KEY (profile, conversation, ordinal)
      );
      CREATE TABLE IF NOT EXISTS chat_auto_titles(
        profile TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
        conversation TEXT NOT NULL, title TEXT NOT NULL, PRIMARY KEY(profile, conversation)
      );
      CREATE TABLE IF NOT EXISTS web_chat_modes(
        profile TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
        project TEXT NOT NULL, conversation TEXT NOT NULL, mode TEXT NOT NULL,
        PRIMARY KEY (profile, conversation)
      );
      CREATE TABLE IF NOT EXISTS project_permissions(
        project TEXT NOT NULL, kind TEXT NOT NULL, signature TEXT NOT NULL,
        title TEXT NOT NULL, createdAt INTEGER NOT NULL,
        PRIMARY KEY (project, kind, signature)
      );
      CREATE TABLE IF NOT EXISTS chat_preview(
        profile TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
        project TEXT NOT NULL, conversation TEXT NOT NULL, items TEXT NOT NULL,
        PRIMARY KEY (profile, project, conversation)
      );
      CREATE TABLE IF NOT EXISTS chat_queue(
        profile TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
        project TEXT NOT NULL, conversation TEXT NOT NULL, items TEXT NOT NULL,
        PRIMARY KEY (profile, project, conversation)
      );
      CREATE TABLE IF NOT EXISTS chat_drafts(
        profile TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
        project TEXT NOT NULL, conversation TEXT NOT NULL,
        text TEXT NOT NULL DEFAULT '', skills TEXT NOT NULL DEFAULT '[]',
        updated_at INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (profile, project, conversation)
      );
      CREATE TABLE IF NOT EXISTS retired_project_names(name TEXT PRIMARY KEY, retired_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS retired_drafts(
        profile TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
        project TEXT NOT NULL, conversation TEXT NOT NULL, text TEXT NOT NULL, skills TEXT NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS scheduled_messages(
        id TEXT PRIMARY KEY,
        profile TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
        project TEXT NOT NULL,
        conversation TEXT NOT NULL,
        text TEXT NOT NULL,
        mode TEXT,
        run_at INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS scheduled_messages_due ON scheduled_messages(status, run_at);
      CREATE INDEX IF NOT EXISTS scheduled_messages_chat ON scheduled_messages(profile, project, conversation);
      CREATE TABLE IF NOT EXISTS preferences(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS profile_deletions(profile TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS profile_uid_sequence(slot INTEGER PRIMARY KEY CHECK(slot = 1), last_uid INTEGER NOT NULL);
    `)
    const scheduledColumns = this.db.prepare('PRAGMA table_info(scheduled_messages)').all().map(col => col.name)
    if (!scheduledColumns.includes('assets')) {
      this.db.exec("ALTER TABLE scheduled_messages ADD COLUMN assets TEXT NOT NULL DEFAULT '{}'")
    }
    if (!scheduledColumns.includes('model')) this.db.exec('ALTER TABLE scheduled_messages ADD COLUMN model TEXT')
    if (!scheduledColumns.includes('effort')) this.db.exec('ALTER TABLE scheduled_messages ADD COLUMN effort TEXT')
    this.db.exec('CREATE TABLE IF NOT EXISTS private_settings(key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    this.#migrateProfiles()
    const projectListColumns = this.db.prepare('PRAGMA table_info(project_lists)').all().map(column => column.name)
    if (!projectListColumns.includes('emoji')) this.db.exec('ALTER TABLE project_lists ADD COLUMN emoji TEXT')
    const projectColumns = this.db.prepare('PRAGMA table_info(projects)').all().map(column => column.name)
    if (!projectColumns.includes('position')) this.db.exec('ALTER TABLE projects ADD COLUMN position INTEGER')
    if (!projectColumns.includes('note')) this.db.exec('ALTER TABLE projects ADD COLUMN note TEXT')
    if (!projectColumns.includes('list')) this.db.exec('ALTER TABLE projects ADD COLUMN list TEXT REFERENCES project_lists(id) ON DELETE SET NULL')
    const chatModeColumns = this.db.prepare('PRAGMA table_info(web_chat_modes)').all().map(column => column.name)
    if (!chatModeColumns.includes('model')) this.db.exec('ALTER TABLE web_chat_modes ADD COLUMN model TEXT')
    if (!chatModeColumns.includes('effort')) this.db.exec('ALTER TABLE web_chat_modes ADD COLUMN effort TEXT')
    if (!chatModeColumns.includes('summary')) this.db.exec('ALTER TABLE web_chat_modes ADD COLUMN summary TEXT')
  }

  #migrateProfiles() {
    const columns = this.db.prepare('PRAGMA table_info(profiles)').all().map(column => column.name)
    if (!columns.includes('folder')) {
      this.db.exec('ALTER TABLE profiles ADD COLUMN folder TEXT')
    }
    if (!columns.includes('uid')) this.db.exec('ALTER TABLE profiles ADD COLUMN uid INTEGER')
    if (!columns.includes('avatar')) this.db.exec('ALTER TABLE profiles ADD COLUMN avatar TEXT')
    if (!columns.includes('accent')) this.db.exec('ALTER TABLE profiles ADD COLUMN accent TEXT')
    if (!columns.includes('position')) {
      this.db.exec(`
        BEGIN;
        ALTER TABLE profiles ADD COLUMN position INTEGER;
        WITH ordered AS (SELECT id, row_number() OVER (ORDER BY label, id) AS position FROM profiles)
        UPDATE profiles SET position = (SELECT position FROM ordered WHERE ordered.id = profiles.id);
        COMMIT;
      `)
    }
    this.db.exec('UPDATE profiles SET uid = 20000 + rowid WHERE uid IS NULL')
    this.db.exec('INSERT OR IGNORE INTO profile_uid_sequence SELECT 1, COALESCE(MAX(uid), 20000) FROM profiles')
    const rows = this.db.prepare('SELECT id, provider FROM profiles WHERE folder IS NULL ORDER BY rowid').all()
    const setFolder = this.db.prepare('UPDATE profiles SET folder = ? WHERE id = ?')
    for (const profile of rows) {
      const folder = this.#nextFolder(profile.provider)
      setFolder.run(folder, profile.id)
    }
    const legacyPlaceholders = LEGACY_ANIMAL_AVATARS.map(() => '?').join(', ')
    this.db.prepare(`UPDATE profiles SET avatar = '🐹' WHERE avatar IN (${legacyPlaceholders})`).run(...LEGACY_ANIMAL_AVATARS)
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
    return this.db.prepare(`SELECT id, label, provider, folder, uid, avatar, accent,
      EXISTS (SELECT 1 FROM profile_deletions WHERE profile = profiles.id) AS deleting
      FROM profiles ORDER BY position, id`).all()
  }

  #accountLabel(rawLabel, id) {
    const label = typeof rawLabel === 'string' && rawLabel.trim()
    if (!label || label.length > 64 || /\p{Cc}/u.test(label)) {
      throw new Fault('UTR-072', 'Enter an account name of up to 64 characters.')
    }
    if (this.profiles().some(profile => profile.label === label && profile.id !== id)) {
      throw new Fault('UTR-011', 'That account name is already in use.', 409)
    }
    return label
  }

  #accountAvatar(avatar) {
    if (avatar === null || avatar === undefined) return null
    if (typeof avatar !== 'string') throw new Fault('UTR-081', 'Choose an emoji avatar.')
    const clean = avatar.trim()
    if (!clean) return null
    if (!validEmoji(clean)) throw new Fault('UTR-081', 'Choose an emoji avatar.')
    return clean
  }

  #accountAccent(accent) {
    if (accent === null) return null
    if (typeof accent !== 'string' || !/^#[0-9a-f]{6}$/i.test(accent)) {
      throw new Fault('UTR-174', 'Choose a valid accent color.')
    }
    return accent.toLowerCase()
  }

  addProfile(provider, rawLabel, { avatar = null, accent = null } = {}) {
    if (!PROVIDERS.has(provider)) throw new Fault('UTR-010', 'Choose a supported CLI.')
    const label = this.#accountLabel(rawLabel)
    avatar = this.#accountAvatar(avatar)
    accent = this.#accountAccent(accent)
    const id = randomUUID()
    const folder = this.#nextFolder(provider)
    const allocation = this.db.prepare('UPDATE profile_uid_sequence SET last_uid = last_uid + 1 WHERE slot = 1 AND last_uid < 59999 RETURNING last_uid AS uid').get()
    if (!allocation) throw new Fault('UTR-023', 'The account limit was reached.', 409)
    this.db.prepare('INSERT INTO profiles (id, label, provider, folder, uid, avatar, accent, position) VALUES (?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM profiles))')
      .run(id, label, provider, folder, allocation.uid, avatar, accent)
    const profile = this.profile(id)
    try {
      this.sandbox.createProfile?.(profile)
    } catch (error) {
      this.db.prepare('DELETE FROM profiles WHERE id = ?').run(id)
      throw error
    }
    return profile
  }

  profile(id, allowDeleting = false) {
    const profile = this.db.prepare(`SELECT id, label, provider, folder, uid, avatar, accent,
      EXISTS (SELECT 1 FROM profile_deletions WHERE profile = profiles.id) AS deleting
      FROM profiles WHERE id = ?`).get(String(id ?? ''))
    if (!profile) throw new Fault('UTR-012', 'The account could not be found.', 404)
    if (profile.deleting && !allowDeleting) throw new Fault('UTR-075', 'Account deletion is in progress. Retry it from the account menu.', 409)
    return profile
  }

  renameProfile(id, label) {
    return this.updateProfile(id, { label })
  }

  changeAvatar(id, avatar) {
    return this.updateProfile(id, { avatar })
  }

  updateProfile(id, patch) {
    const profile = this.profile(id)
    const label = Object.hasOwn(patch, 'label') ? this.#accountLabel(patch.label, id) : profile.label
    const avatar = Object.hasOwn(patch, 'avatar') ? this.#accountAvatar(patch.avatar) : profile.avatar
    const accent = Object.hasOwn(patch, 'accent') ? this.#accountAccent(patch.accent) : profile.accent
    this.db.prepare('UPDATE profiles SET label = ?, avatar = ?, accent = ? WHERE id = ?').run(label, avatar, accent, profile.id)
    return this.profile(profile.id)
  }

  reorderProfile(id, before) {
    const profile = this.profile(id)
    const target = before === null ? null : this.profile(before, true)
    const order = this.profiles().map(account => account.id)
    const from = order.indexOf(profile.id)
    const to = target ? order.indexOf(target.id) : order.length
    if (to === from || to === from + 1) return
    order.splice(from, 1)
    order.splice(to > from ? to - 1 : to, 0, profile.id)
    const save = this.db.prepare('UPDATE profiles SET position = ? WHERE id = ?')
    this.db.exec('BEGIN')
    try {
      order.forEach((profileId, index) => save.run(index + 1, profileId))
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  async deleteProfile(id, confirm) {
    const profile = this.profile(id, true)
    if (confirm !== profile.label) throw new Fault('UTR-073', 'Type the account’s exact name to confirm deletion.')
    const terminals = this.sessions.list().filter(session => session.profile === id)
    const remotes = this.remote?.list().filter(entry => entry.profile === id) ?? []
    const jobs = this.db.prepare(`SELECT 1 FROM webhook_jobs WHERE json_extract(result, '$.profile') = ?
      AND (status IN ('queued', 'running') OR json_extract(result, '$.callbackStatus') = 'pending')`).get(id)
    const activeBot = this.bots && [...this.bots.active.values()].some(job => job.profile === id || job.owner === id)
    if (jobs || activeBot || terminals.some(session => session.status !== 'idle') || remotes.some(entry => entry.activity !== 'idle')) {
      throw new Fault('UTR-074', 'Wait for this account’s tasks before deleting it.', 409)
    }
    const projects = this.db.prepare('SELECT name FROM projects WHERE profile = ?').all(id)
    for (const { name } of projects) this.ensureAvailable(name)
    for (const entry of remotes) {
      await this.remote.toggle(entry.project, false)
      if (this.remote.forProject(entry.project)) throw new Fault('UTR-074', 'Wait for this account’s tasks before deleting it.', 409)
    }
    this.db.prepare('INSERT OR IGNORE INTO profile_deletions VALUES (?)').run(id)
    this.sandbox.retireProfile?.(profile)
    await Promise.all(terminals.map(session => this.sessions.stopAndWait(session.id)))
    await this.#finishProfileDeletion(profile, projects)
  }

  async #finishProfileDeletion(profile, projects) {
    const { id } = profile
    try {
      for (const { name } of projects) {
        const path = join(this.projects, name)
        if (realDirectory(path)) this.sandbox.assignAccess?.(path, profile, null)
        for (const dir of this.sandbox.shared?.builds?.recovered?.(name) ?? []) {
          this.sandbox.assignAccess?.(dir, profile, null)
        }
      }
      await this.sandbox.deleteProfile(profile)
      this.db.exec('BEGIN')
      try {
        this.db.prepare('UPDATE projects SET profile = NULL, list = NULL, position = NULL WHERE profile = ?').run(id)
        this.db.prepare('DELETE FROM webhook_chats WHERE profile = ?').run(id)
        this.db.prepare(`DELETE FROM webhook_jobs WHERE json_extract(result, '$.profile') = ?`).run(id)
        this.db.prepare('DELETE FROM profiles WHERE id = ?').run(id)
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    } catch (error) {
      console.error('UTR-076', id, error.message)
      throw new Fault('UTR-076', 'Account deletion is incomplete. Retry it from the account menu.', 503)
    }
  }

  binding(name) {
    return this.db.prepare('SELECT profile FROM projects WHERE name = ?').get(name)?.profile ?? null
  }

  project(name) {
    if (!validProject(name)) throw new Fault('UTR-013', 'Enter a valid project folder name.')
    if (!realDirectory(join(this.projects, name))) throw new Fault('UTR-014', 'The project folder could not be found.', 404)
    return name
  }

  preferences() {
    return Object.fromEntries(this.db.prepare('SELECT key, value FROM preferences').all().map(row => [row.key, JSON.parse(row.value)]))
  }

  savePreferences(patch) {
    const values = {}
    const cleared = []
    if (typeof patch.sidebarOpen === 'boolean') values.sidebarOpen = patch.sidebarOpen
    if ([0, 1, 2, 3, 7, 14, 30].includes(patch.buildDays)) values.buildDays = patch.buildDays
    if ([0, 1, 2, 3, 7, 14, 30].includes(patch.cacheDays)) values.cacheDays = patch.cacheDays
    if ([0, 1, 2, 3, 7, 14, 30].includes(patch.subagentDays)) values.subagentDays = patch.subagentDays
    if (typeof patch.showAllChats === 'boolean') values.showAllChats = patch.showAllChats
    if (['horizontal','vertical'].includes(patch.botLayout)) values.botLayout = patch.botLayout
    if (Number.isFinite(patch.sidebarWidth)) values.sidebarWidth = Math.max(200, Math.min(560, Math.round(patch.sidebarWidth)))
    if (Array.isArray(patch.expanded)) values.expanded = [...new Set(patch.expanded.filter(validProject))].slice(0, 1000)
    if (['cli', 'utaru'].includes(patch.chatView)) values.chatView = patch.chatView
    if (validChatTheme(patch.chatTheme)) values.chatTheme = patch.chatTheme
    if (validChatThemeChoice(patch.chatThemeLight)) values.chatThemeLight = patch.chatThemeLight
    if (validChatThemeChoice(patch.chatThemeDark)) values.chatThemeDark = patch.chatThemeDark
    if (['full', 'compact', 'minimal'].includes(patch.chatDensity)) values.chatDensity = patch.chatDensity
    for (const key of ['sidebarShowAddButtons']) {
      if (patch[key] === null) cleared.push(key)
      else if (typeof patch[key] === 'boolean') values[key] = patch[key]
    }
    for (const key of ['soundWorkDone', 'soundNeedsInput', 'soundTaskError']) {
      if (validSoundChoice(patch[key])) values[key] = patch[key]
    }
    for (const [key, min, max] of [
      ['headerHeightPx', 34, 160], ['brandLogoSize', 16, 64], ['chatWorkRowHeight', 22, 100],
      ['chatUserWidth', 1, 100], ['chatAgentWidth', 1, 100],
      ['chatUserPaddingTop', 0, 80], ['chatUserPaddingBottom', 0, 80],
      ['chatUserPaddingLeft', 0, 80], ['chatUserPaddingRight', 0, 80],
      ['chatAgentPaddingTop', 0, 80], ['chatAgentPaddingBottom', 0, 80],
      ['chatAgentPaddingLeft', 0, 80], ['chatAgentPaddingRight', 0, 80],
      ['chatInputRadius', 0, 48], ['chatInputBottomMargin', 0, 120],
      ['chatInputTopGap', 0, 80], ['chatInputToolbarGap', 0, 80], ['chatInputSideGap', 0, 120],
      ['soundWorkDoneVolume', 0, 100], ['soundNeedsInputVolume', 0, 100], ['soundTaskErrorVolume', 0, 100],
      ['chatWorkTitleOffset', Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
      ['chatWorkCodeOffset', Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
    ]) {
      if (patch[key] === null) cleared.push(key)
      else if (Number.isFinite(patch[key])) values[key] = Math.round(Math.max(min, Math.min(max, patch[key])))
    }
    if (cleared.length) {
      const placeholders = cleared.map(() => '?').join(', ')
      this.db.prepare(`DELETE FROM preferences WHERE key IN (${placeholders})`).run(...cleared)
    }
    const entries = Object.entries(values)
    if (entries.length) {
      const placeholders = entries.map(() => '(?, ?)').join(', ')
      this.db.prepare(`INSERT INTO preferences VALUES ${placeholders} ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
        .run(...entries.flatMap(([key, value]) => [key, JSON.stringify(value)]))
    }
    return this.preferences()
  }

  chatTimings({ profile, chat }) {
    const rows = this.db.prepare('SELECT ordinal, digest, sentAt, durationMs, completed FROM web_chat_timings WHERE profile = ? AND conversation = ?')
      .all(profile, chat)
    return new Map(rows.map(row => [row.ordinal, row]))
  }

  saveChatTiming({ profile, project, chat }, ordinal, digest, sentAt, durationMs, completed) {
    this.db.prepare(`INSERT INTO web_chat_timings VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(profile, conversation, ordinal) DO UPDATE SET
      project = excluded.project, digest = excluded.digest, sentAt = excluded.sentAt,
      durationMs = excluded.durationMs, completed = excluded.completed`)
      .run(profile, project, chat, ordinal, digest, sentAt, durationMs ?? null, completed === undefined ? null : Number(completed))
  }

  chatSettings({ profile, chat }) {
    if (!profile || !chat) return null
    const row = this.db.prepare('SELECT mode, model, effort, summary FROM web_chat_modes WHERE profile = ? AND conversation = ?').get(profile, chat)
    if (!row) return null
    return {
      mode: row.mode || null,
      model: row.model || null,
      effort: row.effort || null,
      ...(row.summary ? { summary: row.summary } : {}),
    }
  }

  saveChatSettings({ profile, project, chat }, patch = {}) {
    if (!profile || !project || !chat || !patch || typeof patch !== 'object') return
    const current = this.chatSettings({ profile, chat }) ?? { mode: null, model: null, effort: null, summary: null }
    const next = { ...current }
    for (const key of ['mode', 'model', 'effort', 'summary']) {
      if (!Object.hasOwn(patch, key)) continue
      const value = patch[key]
      next[key] = typeof value === 'string' && value ? value : null
    }
    if (!next.mode && !next.model && !next.effort && !next.summary) {
      this.db.prepare('DELETE FROM web_chat_modes WHERE profile = ? AND conversation = ?').run(profile, chat)
      return
    }
    this.db.prepare(`INSERT INTO web_chat_modes(profile, project, conversation, mode, model, effort, summary) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(profile, conversation) DO UPDATE SET
      project = excluded.project, mode = excluded.mode, model = excluded.model, effort = excluded.effort, summary = excluded.summary`)
      .run(profile, project, chat, next.mode ?? '', next.model ?? null, next.effort ?? null, next.summary ?? null)
  }

  chatMode(chat) {
    return this.chatSettings(chat)?.mode ?? null
  }

  saveChatMode(chat, mode) {
    this.saveChatSettings(chat, { mode })
  }

  hasProjectPermission(project, kind, signature) {
    if (!validProject(project) || typeof kind !== 'string' || typeof signature !== 'string' || !signature) return false
    return Boolean(this.db.prepare('SELECT 1 FROM project_permissions WHERE project = ? AND kind = ? AND signature = ?')
      .get(project, kind, signature))
  }

  addProjectPermission(project, kind, signature, title = '') {
    if (!validProject(project) || typeof kind !== 'string' || !kind || typeof signature !== 'string' || !signature) return
    this.db.prepare(`INSERT OR REPLACE INTO project_permissions(project, kind, signature, title, createdAt)
      VALUES (?, ?, ?, ?, ?)`).run(project, kind, signature, String(title || '').slice(0, 240), Date.now())
  }

  listPermissionProjects() {
    return this.db.prepare('SELECT project, count(*) AS count FROM project_permissions GROUP BY project ORDER BY project').all()
      .map(row => ({ project: row.project, count: row.count }))
  }

  listProjectPermissions(project) {
    if (!validProject(project)) return []
    return this.db.prepare('SELECT kind, signature, title, createdAt FROM project_permissions WHERE project = ? ORDER BY createdAt DESC').all(project)
  }

  voiceConfig({ includeSecret = false } = {}) {
    const prefs = this.preferences()
    const keyRow = this.db.prepare("SELECT value FROM private_settings WHERE key = 'voiceApiKey'").get()
    const apiKey = keyRow?.value || ''
    return {
      engine: prefs.voiceEngine === 'custom' ? 'custom' : 'browser',
      url: typeof prefs.voiceUrl === 'string' ? prefs.voiceUrl : '',
      model: typeof prefs.voiceModel === 'string' && prefs.voiceModel ? prefs.voiceModel : 'whisper-1',
      language: typeof prefs.voiceLanguage === 'string' ? prefs.voiceLanguage : '',
      hasApiKey: Boolean(apiKey),
      ...(includeSecret ? { apiKey } : {}),
    }
  }

  saveVoiceConfig({ engine, url, model, language, apiKey } = {}) {
    const cleanEngine = engine === 'custom' ? 'custom' : 'browser'
    const cleanUrl = typeof url === 'string' ? url.trim() : ''
    if (cleanEngine === 'custom' && cleanUrl) {
      let parsed
      try { parsed = new URL(cleanUrl) } catch { throw new Fault('UTR-652', 'Enter a valid HTTP or HTTPS transcription URL.') }
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Fault('UTR-652', 'Enter a valid HTTP or HTTPS transcription URL.')
    }
    const cleanModel = typeof model === 'string' && model.trim() ? model.trim().slice(0, 120) : 'whisper-1'
    const cleanLang = typeof language === 'string' ? language.trim().slice(0, 16) : ''
    const save = this.db.prepare('INSERT OR REPLACE INTO preferences(key, value) VALUES (?, ?)')
    save.run('voiceEngine', JSON.stringify(cleanEngine))
    save.run('voiceUrl', JSON.stringify(cleanUrl))
    save.run('voiceModel', JSON.stringify(cleanModel))
    save.run('voiceLanguage', JSON.stringify(cleanLang))
    if (typeof apiKey === 'string') {
      const trimmedKey = apiKey.trim()
      if (trimmedKey) this.db.prepare("INSERT OR REPLACE INTO private_settings(key, value) VALUES ('voiceApiKey', ?)").run(trimmedKey)
      else if (apiKey === '') this.db.prepare("DELETE FROM private_settings WHERE key = 'voiceApiKey'").run()
    }
    return this.voiceConfig()
  }

  readPreview({ profile, project, chat }) {
    try {
      const row = this.db.prepare('SELECT items FROM chat_preview WHERE profile=? AND project=? AND conversation=?').get(profile,project,chat)
      return row ? JSON.parse(row.items) : []
    } catch {
      console.warn('UTR-673: Could not read the chat preview.')
      return []
    }
  }

  savePreview({ profile, project, chat }, items) {
    if (!chat || !project) return
    try {
      if (!items.length) {
        this.db.prepare('DELETE FROM chat_preview WHERE profile=? AND project=? AND conversation=?').run(profile,project,chat)
        return
      }
      this.db.prepare('INSERT OR REPLACE INTO chat_preview VALUES(?,?,?,?)').run(profile,project,chat,JSON.stringify(items))
      this.db.exec('DELETE FROM chat_preview WHERE rowid IN (SELECT rowid FROM chat_preview ORDER BY rowid DESC LIMIT -1 OFFSET 128)')
    } catch {
      console.warn('UTR-674: Could not update the chat preview.')
    }
  }

  readQueue({ profile, project, chat }) {
    const row = this.db.prepare('SELECT items FROM chat_queue WHERE profile=? AND project=? AND conversation=?').get(profile,project,chat)
    return row ? JSON.parse(row.items) : []
  }

  #normalizeDraftKey({ profile, project, chat }) {
    if (!UUID.test(profile) || !validProject(project)) throw new Fault('UTR-036', 'The chat ID is invalid.')
    this.profile(profile)
    const conv = !chat || chat === 'new' ? 'new' : String(chat)
    if (conv !== 'new' && !UUID.test(conv)) throw new Fault('UTR-036', 'The chat ID is invalid.')
    return { profile, project, conversation: conv }
  }

  readDraft(target) {
    const { profile, project, conversation } = this.#normalizeDraftKey(target)
    const row = this.db.prepare(
      'SELECT text, skills, updated_at FROM chat_drafts WHERE profile = ? AND project = ? AND conversation = ?'
    ).get(profile, project, conversation)
    if (!row) return { text: '', skills: [], updatedAt: 0 }
    let skills = []
    try {
      const parsed = JSON.parse(row.skills)
      if (Array.isArray(parsed)) skills = parsed.filter(s => typeof s === 'string' && s)
    } catch {}
    return { text: row.text || '', skills, updatedAt: Number(row.updated_at) || 0 }
  }

  saveDraft({ profile, project, chat, text = '', skills = [], updatedAt } = {}) {
    const { profile: profId, project: projName, conversation } = this.#normalizeDraftKey({ profile, project, chat })
    this.ensureAvailable(projName)
    this.project(projName)
    if (typeof text !== 'string' || text.includes('\0') || text.length > 200_000) {
      throw new Fault('UTR-245', 'Enter a message or attach a supported file.')
    }
    const cleanSkills = Array.isArray(skills)
      ? [...new Set(skills.filter(s => typeof s === 'string' && s.trim() && s.length <= 512).map(s => s.trim()))].slice(0, 32)
      : []
    const now = Date.now()
    const ts = Number.isFinite(updatedAt) && updatedAt > 0 ? Math.min(Math.trunc(updatedAt), now + 60_000) : now
    const existing = this.db.prepare(
      'SELECT text, skills, updated_at FROM chat_drafts WHERE profile = ? AND project = ? AND conversation = ?'
    ).get(profId, projName, conversation)
    const retired = this.db.prepare('SELECT retired_at FROM retired_project_names WHERE name = ?').get(projName)
    if (retired && ts <= retired.retired_at) return this.readDraft({ profile, project, chat })
    if (existing && Number(existing.updated_at) >= ts) {
      let existingSkills = []
      try {
        const parsed = JSON.parse(existing.skills)
        if (Array.isArray(parsed)) existingSkills = parsed.filter(s => typeof s === 'string' && s)
      } catch {}
      return { text: existing.text || '', skills: existingSkills, updatedAt: Number(existing.updated_at) || 0 }
    }
    this.db.prepare(
      'INSERT OR REPLACE INTO chat_drafts(profile, project, conversation, text, skills, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(profId, projName, conversation, text, JSON.stringify(cleanSkills), ts)
    // Only confirmed clears expire. An unsent draft may be the user’s only copy.
    this.db.prepare("DELETE FROM chat_drafts WHERE text = '' AND skills = '[]' AND updated_at < ?").run(now - 7 * 86_400_000)
    this.onNativeChange?.('drafts')
    return { text, skills: cleanSkills, updatedAt: ts }
  }

  clearDraft({ profile, project, chat }, sentAt, sentText) {
    if (!profile || !UUID.test(profile) || !validProject(project)) return
    const conversation = chat || 'new'
    if (conversation !== 'new' && !UUID.test(conversation)) return
    const now = Date.now()
    const existing = this.db.prepare(
      'SELECT text, updated_at FROM chat_drafts WHERE profile = ? AND project = ? AND conversation = ?'
    ).get(profile, project, conversation)
    const previous = existing?.updated_at ?? 0
    const version = sentAt === undefined ? Math.max(now, previous) : Math.min(sentAt, now + 60_000)
    if (!Number.isSafeInteger(version) || previous > version) return
    if (existing && previous === version && sentText !== undefined && existing.text.trim() !== sentText.trim()) return
    // A delayed acknowledgement must not outrank a newer edit still on its way.
    this.db.prepare(
      "INSERT OR REPLACE INTO chat_drafts(profile, project, conversation, text, skills, updated_at) VALUES (?, ?, ?, '', '[]', ?)"
    ).run(profile, project, conversation, version ? version + 1 : now)
    this.onNativeChange?.('drafts')
  }

  saveQueue({ profile, project, chat }, items, scheduledId) {
    if (!items.length) {
      this.db.prepare('DELETE FROM chat_queue WHERE profile=? AND project=? AND conversation=?').run(profile,project,chat)
      return
    }
    const data = JSON.stringify(items)
    if (Buffer.byteLength(data) > 64 * 1024 * 1024) throw new Fault('UTR-658', 'The chat queue exceeds 64 MiB.', 413)
    const save = this.db.prepare('INSERT OR REPLACE INTO chat_queue VALUES(?,?,?,?)')
    if (!scheduledId) return save.run(profile, project, chat, data)
    // Transfer ownership in one commit so a restart cannot offer two copies.
    this.db.exec('SAVEPOINT schedule_to_queue')
    try {
      const match = this.db.prepare(`DELETE FROM scheduled_messages WHERE id=? AND profile=? AND project=?
        AND conversation=? AND status='dispatching'`).run(scheduledId, profile, project, chat)
      if (!match.changes) throw new Fault('UTR-257', 'This scheduled message was not found.', 404)
      save.run(profile, project, chat, data)
      this.db.exec('RELEASE schedule_to_queue')
    } catch (error) {
      this.db.exec('ROLLBACK TO schedule_to_queue; RELEASE schedule_to_queue')
      throw error
    }
  }

  resetProjectPermissions(project) {
    if (!validProject(project)) throw new Fault('UTR-013', 'Enter a valid project folder name.')
    this.db.prepare('DELETE FROM project_permissions WHERE project = ?').run(project)
  }

  async pruneSubagents(now = Date.now()) {
    const days = this.preferences().subagentDays ?? 2
    if (!days) return
    const cutoff = now - days * 86_400_000
    const { projects } = await this.list()
    for (const { chats } of projects) {
      for (const chat of chats) {
        if (!chat.subagent || !(chat.updated > 0 && chat.updated <= cutoff)) continue
        if ((this.preferences().subagentDays ?? 2) !== days) return
        if (this.sessions.list().some(item => item.project === chat.project &&
            (item.chat === chat.id || item.status !== 'idle' || item.mode === 'shell')) ||
            this.bots?.running(chat.project) || this.remote?.forProject(chat.project)) continue
        if (this.db.prepare('SELECT 1 FROM chat_queue WHERE profile = ? AND conversation = ?').get(chat.profile, chat.id)) continue
        if (this.db.prepare('SELECT 1 FROM scheduled_messages WHERE profile = ? AND conversation = ?')
          .get(chat.profile, chat.id)) continue
        try {
          await this.editChat('chat-delete', { ...chat, confirm: true }, cutoff)
        } catch (error) {
          if (!['UTR-058', 'UTR-039'].includes(error.code)) throw error
        }
      }
    }
  }

  saveAutomaticTitle({ profile, chat }, text) {
    if (!chat || !text) return
    const line = text.replace(/[\s\p{Cc}]+/gu, ' ').trim()
    let title = '', count = 0
    for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(line)) {
      if (++count > 15 || title.length + segment.length > 120) break
      title += segment
    }
    if (!title) return
    this.db.prepare('INSERT OR IGNORE INTO chat_auto_titles VALUES (?, ?, ?)').run(profile, chat, title.trimEnd())
  }

  async editChat(action, { project, profile, id, title, archived, confirm }, expiredBefore) {
    this.project(project)
    this.ensureAvailable(project)
    if (typeof id !== 'string' || !UUID.test(id)) throw new Fault('UTR-054', 'Invalid chat ID.')
    const owner = this.profile(profile)
    const value = typeof title === 'string' ? title.trim() : ''
    if (action === 'chat-title' && (!value || value.length > 120 || /\p{Cc}/u.test(value))) {
      throw new Fault('UTR-055', 'Enter a single-line chat title of up to 120 characters.')
    }
    if (action === 'chat-archive' && typeof archived !== 'boolean') throw new Fault('UTR-056', 'Invalid archive setting.')
    if (action === 'chat-delete' && confirm !== true) throw new Fault('UTR-057', 'Confirm permanent deletion of the chat.')
    if (this.db.prepare(`SELECT 1 FROM webhook_jobs WHERE project = ? AND status IN ('queued', 'running')`).get(project)) {
      throw new Fault('UTR-058', 'Wait for the project’s jobs before editing its chats.', 409)
    }
    if (this.remote?.forProject(project)) throw new Fault('UTR-058', 'Disable project Remote Control before editing its chats.', 409)
    const sessions = this.sessions.list().filter(session => session.profile === owner.id && session.chat === id)
    if (sessions.some(session => session.status !== 'idle')) throw new Fault('UTR-058', 'Wait for the chat to finish its work.', 409)
    await Promise.all(sessions.map(session => this.sessions.stopAndWait(session.id)))
    const count = await this.sandbox.metadata(owner, action, { oldName: project, id, title: value, archived, ...(expiredBefore && { expiredBefore }) })
    if (!count) throw new Fault('UTR-039', 'This chat does not belong to the selected account and project.', 404)
    if (action === 'chat-title' || action === 'chat-delete') {
      this.db.prepare('DELETE FROM chat_auto_titles WHERE profile = ? AND conversation = ?').run(owner.id, id)
    }
    if (action === 'chat-delete') {
      this.db.prepare('DELETE FROM webhook_chats WHERE profile = ? AND conversation = ?').run(owner.id, id)
      this.db.prepare('DELETE FROM web_chat_timings WHERE profile = ? AND conversation = ?').run(owner.id, id)
      this.db.prepare('DELETE FROM web_chat_modes WHERE profile = ? AND conversation = ?').run(owner.id, id)
      this.db.prepare('DELETE FROM scheduled_messages WHERE profile = ? AND conversation = ?').run(owner.id, id)
      this.db.prepare('DELETE FROM chat_queue WHERE profile = ? AND conversation = ?').run(owner.id, id)
      this.db.prepare('DELETE FROM chat_preview WHERE profile = ? AND conversation = ?').run(owner.id, id)
      this.db.prepare('DELETE FROM chat_drafts WHERE profile = ? AND conversation = ?').run(owner.id, id)
      this.markChatRead({ profile: owner.id, project, chat: id })
    }
  }

  markChatRead({ profile, project, chat }) {
    if (!project || !chat) return
    const result = this.db.prepare('DELETE FROM unread_chats WHERE profile = ? AND project = ? AND conversation = ?').run(profile, project, chat)
    if (result.changes) this.onNativeChange?.('state')
  }

  completeChat({ profile, project, chat }) {
    this.sandbox.invalidateHistory?.(profile)
    if (!project || typeof chat !== 'string' || !UUID.test(chat) || this.sessions.isViewingChat?.(profile, project, chat)) return
    this.db.prepare(`INSERT OR IGNORE INTO unread_chats(profile, project, conversation)
      SELECT id, ?, ? FROM profiles WHERE id = ?`).run(project, chat, profile)
  }

  async #ensureFree(name, { closeIdleChats = false } = {}) {
    if (this.db.prepare("SELECT 1 FROM scheduled_messages WHERE project=? AND status='dispatching'").get(name)) {
      throw new Fault('UTR-015', 'Wait for scheduled messages to finish dispatching.', 409)
    }
    if (this.bots?.running(name)) throw new Fault('UTR-602', 'Wait for the bot to finish its work.', 409)
    if (this.db.prepare(`SELECT 1 FROM webhook_jobs WHERE project = ? AND status IN ('queued', 'running')`).get(name)) {
      throw new Fault('UTR-015', 'Wait for the project’s webhook jobs to finish.', 409)
    }
    if (this.remote?.forProject(name)) throw new Fault('UTR-059', 'Disable Remote Control for this project first.', 409)
    if (closeIdleChats) {
      const open = this.sessions.list().filter(session => session.project === name)
      const isBusy = session => !['new', 'resume', 'shell'].includes(session.mode) || (this.sessions.isBusy?.(session) ?? session.status !== 'idle')
      if (open.some(isBusy)) {
        throw new Fault('UTR-015', 'Close the project’s active terminals after their work finishes.', 409)
      }
      if (open.length) await Promise.all(open.map(session => this.sessions.stopAndWait(session.id)))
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

  projectLists() {
    return this.db.prepare('SELECT id, name, position, emoji FROM project_lists ORDER BY COALESCE(position, 9223372036854775807), name, id').all()
  }

  projectList(id) {
    const list = typeof id === 'string' ? this.db.prepare('SELECT id, name, position, emoji FROM project_lists WHERE id = ?').get(id) : null
    if (!list) throw new Fault('UTR-649', 'The project list could not be found.', 404)
    return list
  }

  #validateListName(name, ignoreId = null) {
    const clean = typeof name === 'string' ? name.trim() : ''
    if (!clean || clean.length > 64 || /[\r\n]/.test(clean)) {
      throw new Fault('UTR-650', 'Enter a list name of up to 64 characters.')
    }
    const existing = this.projectLists().find(item => item.id !== ignoreId && item.name.toLowerCase() === clean.toLowerCase())
    if (existing) throw new Fault('UTR-651', 'That list name is already in use.', 409)
    return clean
  }

  #normalizeListEmoji(emoji) {
    if (emoji == null) return null
    const clean = typeof emoji === 'string' ? emoji.trim() : ''
    if (!clean) return null
    if (clean.length > 32 || /[\r\n]/.test(clean)) {
      throw new Fault('UTR-650', 'Choose a valid emoji.')
    }
    return clean
  }

  addProjectList(name, emoji = null) {
    const clean = this.#validateListName(name)
    const cleanEmoji = this.#normalizeListEmoji(emoji)
    const id = randomUUID()
    const position = (this.db.prepare('SELECT MAX(position) AS max FROM project_lists').get()?.max ?? 0) + 1
    this.db.prepare('INSERT INTO project_lists(id, name, position, emoji) VALUES (?, ?, ?, ?)').run(id, clean, position, cleanEmoji)
    return { id, name: clean, position, emoji: cleanEmoji }
  }

  renameProjectList(id, name, emoji = undefined) {
    const current = this.projectList(id)
    const clean = this.#validateListName(name, id)
    const nextEmoji = emoji === undefined ? (current.emoji ?? null) : this.#normalizeListEmoji(emoji)
    this.db.prepare('UPDATE project_lists SET name = ?, emoji = ? WHERE id = ?').run(clean, nextEmoji, id)
    return this.projectList(id)
  }

  reorderProjectList(id, before = null) {
    this.projectList(id)
    if (before !== null) this.projectList(before)
    const order = this.projectLists().map(item => item.id)
    const from = order.indexOf(id)
    const to = before === null ? order.length : order.indexOf(before)
    if (from < 0 || to < 0 || to === from || to === from + 1) return
    order.splice(from, 1)
    order.splice(to > from ? to - 1 : to, 0, id)
    const save = this.db.prepare('UPDATE project_lists SET position = ? WHERE id = ?')
    this.db.exec('BEGIN')
    try {
      order.forEach((listId, index) => save.run(index + 1, listId))
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  deleteProjectList(id) {
    this.projectList(id)
    this.db.exec('BEGIN')
    try {
      this.db.prepare('UPDATE projects SET list = NULL, position = NULL WHERE list = ?').run(id)
      this.db.prepare('DELETE FROM project_lists WHERE id = ?').run(id)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  async bind(name, profile, list = null) {
    this.project(name)
    this.ensureAvailable(name)
    const next = profile === null ? null : this.profile(profile)
    const targetList = profile === null && list ? this.projectList(list).id : null
    const existing = this.db.prepare('SELECT profile, list FROM projects WHERE name = ?').get(name)
    const current = existing?.profile ?? null
    const currentList = current ? null : (existing?.list ?? null)
    if (current === profile && currentList === targetList) return
    if (current !== profile) {
      await this.#ensureFree(name, { closeIdleChats: true })
      this.#applyBind(name, current, next, profile, targetList)
      return
    }
    this.db.prepare(`INSERT INTO projects(name, profile, list, position) VALUES (?, NULL, ?, NULL)
      ON CONFLICT(name) DO UPDATE SET profile = NULL, list = excluded.list, position = NULL`).run(name, targetList)
  }

  #applyBind(name, current, next, profile, list = null) {
    const previous = current === null ? null : this.profile(current)
    const paths = [join(this.projects, name), ...(this.sandbox.shared?.builds?.recovered?.(name) ?? [])]
    const touched = []
    try {
      for (const path of paths) {
        touched.push(path)
        this.sandbox.assignAccess?.(path, previous, next)
      }
    } catch (error) {
      for (const path of touched.reverse()) {
        try { this.sandbox.assignAccess?.(path, next, previous) } catch (rollback) {
          console.error('UTR-022', 'Could not restore project ACLs:', rollback.message)
        }
      }
      throw error
    }
    this.db.prepare(`INSERT INTO projects(name, profile, list, position) VALUES (?, ?, ?, NULL)
      ON CONFLICT(name) DO UPDATE SET profile = excluded.profile, list = excluded.list, position = NULL`).run(name, profile, list)
  }

  setProjectNote(name, note) {
    this.project(name)
    this.ensureAvailable(name)
    if (note !== null && note !== undefined && typeof note !== 'string') {
      throw new Fault('UTR-648', 'Enter a project note of up to 160 characters.')
    }
    const cleaned = typeof note === 'string' ? note.replace(/[\r\n]+/g, ' ').trim() : ''
    if (cleaned.length > 160) throw new Fault('UTR-648', 'Enter a project note of up to 160 characters.')
    const stored = cleaned || null
    this.db.prepare(`INSERT INTO projects(name, profile, note) VALUES (?, NULL, ?)
      ON CONFLICT(name) DO UPDATE SET note = excluded.note`).run(name, stored)
    return stored ?? ''
  }

  reorderProject(name, profile, before, list = null) {
    this.project(name)
    this.ensureAvailable(name)
    if (before !== null) {
      this.project(before)
      this.ensureAvailable(before)
    }
    const targetList = profile === null && list ? this.projectList(list).id : null
    const containerOf = project => {
      const row = this.db.prepare('SELECT profile, list FROM projects WHERE name = ?').get(project)
      const owner = row?.profile ?? null
      return { profile: owner, list: owner ? null : (row?.list ?? null) }
    }
    const first = containerOf(name)
    const second = before === null ? null : containerOf(before)
    if (first.profile !== profile || first.list !== targetList ||
      (second !== null && (second.profile !== profile || second.list !== targetList))) {
      throw new Fault('UTR-119', 'The projects are no longer in the same account.', 409)
    }
    if (profile !== null) this.profile(profile)
    const order = this.#workspaceProjects(this.#operations())
      .filter(project => project.profile === profile && project.list === targetList)
      .map(project => project.name)
    const from = order.indexOf(name)
    const to = before === null ? order.length : order.indexOf(before)
    if (from < 0 || to < 0) throw new Fault('UTR-014', 'The project folder could not be found.', 404)
    if (to === from || to === from + 1) return
    order.splice(from, 1)
    order.splice(to > from ? to - 1 : to, 0, name)

    const save = this.db.prepare(`INSERT INTO projects(name, profile, list, position) VALUES (?, ?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET position = excluded.position`)
    this.db.exec('BEGIN')
    try {
      order.forEach((project, index) => save.run(project, profile, targetList, index + 1))
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  create(name, profile, list = null) {
    if (!validProject(name)) throw new Fault('UTR-013', 'Enter a valid project folder name.')
    this.ensureAvailable(name)
    if (profile !== null) this.profile(profile)
    const targetList = profile === null && list ? this.projectList(list).id : null
    const target = join(this.projects, name)
    if (exists(target)) throw new Fault('UTR-017', 'A file or folder already uses that project name.', 409)
    this.#retireDrafts(name)
    mkdirSync(target, { mode: 0o755 })
    if (process.getuid() === 0) chownSync(target, 1000, 1000)
    try {
      this.sandbox.shared?.publicFiles?.ensure(name)
      this.sandbox.shared?.privateFiles?.ensure(name)
      if (profile === null) {
        this.sandbox.assignAccess?.(target, null, null)
        if (targetList) {
          this.db.prepare(`INSERT INTO projects(name, profile, list) VALUES (?, NULL, ?)
            ON CONFLICT(name) DO UPDATE SET profile = NULL, list = excluded.list, position = NULL`).run(name, targetList)
        }
      } else this.#applyBind(name, null, this.profile(profile), profile, null)
    } catch (error) {
      rmdirSync(target)
      throw error
    }
  }

  async initializeAccounts() {
    const publicFiles = this.sandbox.shared?.publicFiles
    const privateFiles = this.sandbox.shared?.privateFiles
    if (publicFiles || privateFiles) {
      for (const { name } of this.#workspaceProjects(this.#operations())) {
        // A conflicting entry blocks its own grant. Sessions still validate each path before use.
        for (const store of [publicFiles, privateFiles]) {
          try { store?.ensure(name) }
          catch (error) {
            if (!(error instanceof Fault) || !['UTR-655', 'UTR-656'].includes(error.code)) throw error
            console.warn(error.code, error.message)
          }
        }
      }
    }
    for (const profile of this.profiles()) {
      if (!profile.deleting) this.sandbox.createProfile?.(profile)
      else {
        this.sandbox.retireProfile?.(profile)
        try {
          const projects = this.db.prepare('SELECT name FROM projects WHERE profile = ?').all(profile.id)
          await this.#finishProfileDeletion(profile, projects)
        } catch { /* Leave the account visible so deletion can be retried. */ }
      }
    }
    const version = this.db.prepare('PRAGMA user_version').get().user_version
    if (version < 1) this.#initializeProjectAccess()
    if (version < 2) {
      for (const profile of this.profiles().filter(profile => profile.provider === 'codex' && !profile.deleting)) {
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
      const owner = this.profile(profile, true)
      if (!owner.deleting && realDirectory(path)) this.sandbox.assignAccess?.(path, null, owner)
    }
    this.db.exec('PRAGMA user_version = 1')
  }

  #workspaceProjects(operations) {
    const rows = this.db.prepare('SELECT name, profile, position, note, list FROM projects').all()
    const bindings = new Map(rows.map(row => [row.name, row]))
    const pending = new Set(operations.flatMap(operation => [operation.oldName, operation.newName]))
    return readdirSync(this.projects, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && validProject(entry.name) && !pending.has(entry.name))
      .map(({ name }) => {
        const row = bindings.get(name)
        const profile = row?.profile ?? null
        return { name, profile, note: row?.note ?? '', list: profile ? null : (row?.list ?? null) }
      })
      .sort((a, b) => (bindings.get(a.name)?.position ?? Number.MAX_SAFE_INTEGER) -
        (bindings.get(b.name)?.position ?? Number.MAX_SAFE_INTEGER) ||
        a.name.localeCompare(b.name))
  }

  projectNames() {
    return this.#workspaceProjects(this.#operations()).map(project => project.name)
  }

  async scanRecovery() {
    const profiles = this.profiles().filter(profile => !profile.deleting)
    const workspaceProjects = this.#workspaceProjects(this.#operations())
    const projects = workspaceProjects.map(project => project.name)
    const profileById = new Map(profiles.map(profile => [profile.id, profile]))
    const projectList = workspaceProjects.map(project => {
      const owner = project.profile ? profileById.get(project.profile) : null
      return {
        name: project.name,
        profile: project.profile ?? null,
        profileLabel: owner?.label ?? null,
        provider: owner?.provider ?? null,
      }
    })
    const results = await Promise.allSettled(profiles.map(async profile => this.sandbox.metadata(profile, 'diagnose', { projects })))
    const unavailable = []
    const issues = []
    results.forEach((result, index) => {
      const profile = profiles[index]
      if (result.status !== 'fulfilled' || !Array.isArray(result.value)) {
        unavailable.push(profile.id)
        return
      }
      for (const issue of result.value) {
        issues.push({
          ...issue,
          profile: profile.id,
          profileLabel: profile.label,
          provider: profile.provider,
        })
      }
    })
    issues.sort((a, b) => (b.updated || 0) - (a.updated || 0))
    this.recovery = { scannedAt: Date.now(), count: issues.length, issues, unavailable }
    return { ...this.recovery, projects, projectList }
  }

  #moveChatData(profile, id, project, preflight) {
    this.db.exec('SAVEPOINT move_chat')
    try {
      for (const table of ['chat_drafts', 'chat_queue', 'scheduled_messages', 'web_chat_modes', 'web_chat_timings', 'webhook_chats']) {
        this.db.prepare(`UPDATE ${table} SET project=? WHERE profile=? AND conversation=? AND project<>?`).run(project, profile, id, project)
      }
      for (const table of ['unread_chats', 'chat_preview']) {
        this.db.prepare(`UPDATE OR IGNORE ${table} SET project=? WHERE profile=? AND conversation=?`).run(project, profile, id)
        this.db.prepare(`DELETE FROM ${table} WHERE profile=? AND conversation=? AND project<>?`).run(profile, id, project)
      }
      if (preflight) this.db.exec('ROLLBACK TO move_chat')
      this.db.exec('RELEASE move_chat')
    } catch (error) {
      this.db.exec('ROLLBACK TO move_chat; RELEASE move_chat')
      if (error.errcode === 1555 || error.errcode === 2067) throw new Fault('UTR-017', 'The destination already contains chat data.', 409)
      throw error
    }
  }

  async #recoverOne({ profile, id, project, kind = 'chat' }) {
    const owner = this.profile(profile)
    if (kind !== 'corrupt-ui-json') {
      this.project(project)
      this.ensureAvailable(project)
      if (typeof id !== 'string' || !UUID.test(id)) throw new Fault('UTR-054', 'Invalid chat ID.')
      if (this.sessions.list().some(session => session.profile === profile && session.chat === id) ||
          this.db.prepare("SELECT 1 FROM scheduled_messages WHERE profile=? AND conversation=? AND status='dispatching'").get(profile, id)) {
        throw new Fault('UTR-035', 'Close this chat before moving it.', 409)
      }
      this.#moveChatData(profile, id, project, true)
    }
    await this.sandbox.metadata(owner, 'recover', { id, project, kind })
    if (kind !== 'corrupt-ui-json') {
      this.#moveChatData(profile, id, project, false)
      this.onNativeChange?.('drafts')
      this.onNativeChange?.('schedule')
    }
  }

  async recoverChat(payload) {
    await this.#recoverOne(payload)
    return this.scanRecovery()
  }

  async recoverAll(items) {
    const failures = []
    for (const item of items) {
      try { await this.#recoverOne(item) }
      catch (error) {
        failures.push({ profile: item?.profile, id: item?.id, code: error instanceof Fault ? error.code : 'UTR-018' })
      }
    }
    return { ...await this.scanRecovery(), failures }
  }

  async deleteRecoveryChat({ profile, id }) {
    const owner = this.profile(profile)
    if (typeof id !== 'string' || !UUID.test(id)) throw new Fault('UTR-054', 'Invalid chat ID.')
    if (this.sessions.list().some(session => session.profile === owner.id && session.chat === id)) {
      throw new Fault('UTR-035', 'Close this chat before deleting it.', 409)
    }
    await this.sandbox.metadata(owner, 'recover-delete', { id })
    this.db.prepare('DELETE FROM unread_chats WHERE profile = ? AND conversation = ?').run(owner.id, id)
    this.db.prepare('DELETE FROM web_chat_modes WHERE profile = ? AND conversation = ?').run(owner.id, id)
    this.db.prepare('DELETE FROM web_chat_timings WHERE profile = ? AND conversation = ?').run(owner.id, id)
    this.db.prepare('DELETE FROM webhook_chats WHERE profile = ? AND conversation = ?').run(owner.id, id)
    this.db.prepare('DELETE FROM scheduled_messages WHERE profile = ? AND conversation = ?').run(owner.id, id)
    this.db.prepare('DELETE FROM chat_queue WHERE profile = ? AND conversation = ?').run(owner.id, id)
    this.db.prepare('DELETE FROM chat_preview WHERE profile = ? AND conversation = ?').run(owner.id, id)
    this.db.prepare('DELETE FROM chat_drafts WHERE profile = ? AND conversation = ?').run(owner.id, id)
    return this.scanRecovery()
  }

  markOverdueScheduled(now = Date.now()) {
    return this.db.prepare(`UPDATE scheduled_messages SET status = 'missed' WHERE status IN ('pending', 'dispatching') AND run_at <= ?`).run(now).changes
  }

  listScheduled({ profile, project, chat }) {
    if (!profile || !project || !chat) return []
    return this.db.prepare(`
      SELECT id, profile, project, conversation AS chat, text, mode, model, effort, run_at AS runAt, status, created_at AS createdAt,
        json_extract(assets, '$.labels') AS labels
      FROM scheduled_messages
      WHERE profile = ? AND project = ? AND conversation = ? AND status IN ('pending', 'missed')
      ORDER BY CASE WHEN status = 'missed' THEN 0 ELSE 1 END, run_at ASC, created_at ASC
    `).all(profile, project, chat).map(({ labels, ...item }) => ({ ...item, labels: JSON.parse(labels || '[]') }))
  }

  scheduledAssets(id) {
    const row = this.db.prepare('SELECT assets FROM scheduled_messages WHERE id = ?').get(id)
    if (!row) throw new Fault('UTR-257', 'This scheduled message was not found.', 404)
    return JSON.parse(row.assets)
  }

  scheduledSummary({ profile, project, chat }) {
    if (!profile || !project || !chat) return { pending: 0, missed: 0 }
    const row = this.db.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending,
        COALESCE(SUM(CASE WHEN status = 'missed' THEN 1 ELSE 0 END), 0) AS missed
      FROM scheduled_messages
      WHERE profile = ? AND project = ? AND conversation = ?
    `).get(profile, project, chat)
    return { pending: Number(row?.pending || 0), missed: Number(row?.missed || 0) }
  }

  getScheduled(id) {
    if (typeof id !== 'string' || !UUID.test(id)) return null
    return this.db.prepare(`
      SELECT id, profile, project, conversation AS chat, text, mode, model, effort, run_at AS runAt, status, created_at AS createdAt
      FROM scheduled_messages WHERE id = ?
    `).get(id) ?? null
  }

  scheduledForChange({ id, profile, project, chat }) {
    const item = this.getScheduled(id)
    if (!item || item.profile !== profile || item.project !== project || item.chat !== chat) {
      throw new Fault('UTR-257', 'This scheduled message was not found.', 404)
    }
    this.ensureAvailable(project)
    if (item.status === 'dispatching') throw new Fault('UTR-688', 'This scheduled message is already sending.', 409)
    return item
  }

  addScheduled({ profile, project, chat, text, mode, model, effort, runAt, assets = {} }) {
    this.profile(profile)
    this.project(project)
    this.ensureAvailable(project)
    if (typeof chat !== 'string' || !UUID.test(chat)) throw new Fault('UTR-036', 'The chat ID is invalid.')
    const cleanText = typeof text === 'string' ? text.trim() : ''
    if ((!cleanText && !assets.files?.length && !assets.skills?.length) || cleanText.length > 200_000) throw new Fault('UTR-245', 'Enter a message or attach a supported file.')
    const cleanMode = typeof mode === 'string' && mode.trim() && mode.length <= 64 ? mode.trim() : null
    const cleanModel = typeof model === 'string' && model.trim() && model.length <= 120 ? model.trim() : null
    const cleanEffort = cleanModel && typeof effort === 'string' && effort.trim() && effort.length <= 32 ? effort.trim() : null
    if (!Number.isSafeInteger(runAt) || runAt <= Date.now()) {
      throw new Fault('UTR-255', 'Enter a valid 24-hour time or timer duration.')
    }
    const existingCount = this.db.prepare(
      `SELECT COUNT(*) AS count FROM scheduled_messages WHERE profile = ? AND project = ? AND conversation = ?`
    ).get(profile, project, chat)?.count ?? 0
    if (existingCount >= 50) throw new Fault('UTR-256', 'Too many scheduled messages in this chat.', 409)
    const id = randomUUID()
    const createdAt = Date.now()
    this.db.prepare(`
      INSERT INTO scheduled_messages(id, profile, project, conversation, text, mode, model, effort, run_at, status, created_at, assets)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
    `).run(id, profile, project, chat, cleanText, cleanMode, cleanModel, cleanEffort, runAt, createdAt, JSON.stringify(assets))
    return this.getScheduled(id)
  }

  updateScheduled({ id, text, mode, model, effort, runAt, assets, originalRunAt }) {
    const existing = this.getScheduled(id)
    if (!existing || (originalRunAt !== undefined && originalRunAt !== existing.runAt)) throw new Fault('UTR-257', 'This scheduled message was not found.', 404)
    if (existing.status === 'dispatching') throw new Fault('UTR-688', 'This scheduled message is already sending.', 409)
    if (originalRunAt !== undefined) runAt = existing.runAt
    assets ??= this.scheduledAssets(id)
    const cleanText = typeof text === 'string' ? text.trim() : ''
    if ((!cleanText && !assets.files?.length && !assets.skills?.length) || cleanText.length > 200_000) throw new Fault('UTR-245', 'Enter a message or attach a supported file.')
    const cleanMode = typeof mode === 'string' && mode.trim() && mode.length <= 64 ? mode.trim() : null
    const cleanModel = typeof model === 'string' && model.trim() && model.length <= 120 ? model.trim() : null
    const cleanEffort = cleanModel && typeof effort === 'string' && effort.trim() && effort.length <= 32 ? effort.trim() : null
    if (!Number.isSafeInteger(runAt) || runAt <= Date.now()) {
      throw new Fault('UTR-255', 'Enter a valid 24-hour time or timer duration.')
    }
    this.db.prepare(`
      UPDATE scheduled_messages SET text = ?, mode = ?, model = ?, effort = ?, run_at = ?, assets = ?, status = 'pending' WHERE id = ?
    `).run(cleanText, cleanMode, cleanModel, cleanEffort, runAt, JSON.stringify(assets), id)
    return this.getScheduled(id)
  }

  deleteScheduled(id) {
    const existing = this.getScheduled(id)
    if (!existing) throw new Fault('UTR-257', 'This scheduled message was not found.', 404)
    if (existing.status === 'dispatching') throw new Fault('UTR-688', 'This scheduled message is already sending.', 409)
    this.db.prepare('DELETE FROM scheduled_messages WHERE id = ?').run(id)
    return existing
  }

  claimDueScheduled(now = Date.now()) {
    // One claim per worker. Later timers remain editable while a chat is opening.
    return this.db.prepare(`
      UPDATE scheduled_messages SET status = 'dispatching' WHERE id = (
        SELECT id FROM scheduled_messages AS m
        WHERE m.status = 'pending' AND m.run_at <= ?
          AND NOT EXISTS (SELECT 1 FROM operations WHERE oldName=m.project OR newName=m.project)
          AND NOT EXISTS (
            SELECT 1 FROM scheduled_messages AS busy
            WHERE busy.profile=m.profile AND busy.project=m.project AND busy.conversation=m.conversation
              AND busy.status = 'dispatching'
          )
        ORDER BY run_at, created_at, rowid LIMIT 1
      )
      RETURNING id, profile, project, conversation AS chat, text, mode, model, effort, run_at AS runAt
    `).get(now)
  }

  completeScheduled(id) {
    this.db.prepare('DELETE FROM scheduled_messages WHERE id = ?').run(id)
  }

  failScheduled(id) {
    this.db.prepare(`UPDATE scheduled_messages SET status = 'missed' WHERE id = ?`).run(id)
  }

  async list() {
    const profiles = this.profiles()
    const readable = profiles.filter(profile => !profile.deleting)
    const operations = this.#operations()
    const projects = this.#workspaceProjects(operations).map(project => ({ ...project, chats: [] }))
    const byName = new Map(projects.map(project => [project.name, project]))
    const results = await Promise.allSettled(readable.map(profile => this.sandbox.metadata(profile, 'list', { sidebar: true })))
    const sessions = this.sessions.list()
    const unread = new Set(this.db.prepare('SELECT profile, project, conversation FROM unread_chats').all()
      .map(row => chatKey(row.profile, row.project, row.conversation)))
    const isUnread = (profile, project, chat) => unread.has(chatKey(profile, project, chat))
    const unavailable = []
    results.forEach((result, index) => {
      const profile = readable[index]
      if (result.status === 'rejected') {
        console.error('UTR-018', profile.id, result.reason.stderr || result.reason.message)
        unavailable.push(profile.id)
        return
      }
      const titles = new Map(this.db.prepare('SELECT conversation, title FROM chat_auto_titles WHERE profile = ?')
        .all(profile.id).map(row => [row.conversation, row.title]))
      for (const chat of result.value) byName.get(chat.project)?.chats.push({
        ...chat, title: titles.get(chat.id) ?? chat.title, profile: profile.id, unread: isUnread(profile.id, chat.project, chat.id),
      })
    })
    for (const project of projects) project.chats.sort((a, b) => b.updated - a.updated)
    const jobs = this.db.prepare(`SELECT project, json_extract(result, '$.profile') AS profile FROM webhook_jobs WHERE status = 'running'`).all()
    return { profiles, projects, projectLists: this.projectLists(), pending: operations, unavailable, recovery: this.recovery,
      sessions: sessions.map(session => ({ ...session, unread: isUnread(session.profile, session.project, session.chat) })), jobs,
      remote: this.remote?.list() ?? [], preferences: this.preferences() }
  }

  #retireDrafts(name) {
    // Older versions accepted late saves for a folder that no longer existed.
    this.db.prepare(`INSERT INTO retired_drafts SELECT profile, project, conversation, text, skills, updated_at
      FROM chat_drafts WHERE project = ? AND (text <> '' OR skills <> '[]')`).run(name)
    this.db.prepare('DELETE FROM chat_drafts WHERE project = ?').run(name)
  }

  #ensureBuildStorage() {
    if (this.sandbox.shared?.buildsUnavailable) {
      throw new Fault('UTR-681', 'Could not open build storage. Check its location and permissions.', 503)
    }
  }

  async mutate(action, oldName, newName) {
    this.project(oldName)
    this.ensureAvailable(oldName)
    this.#ensureBuildStorage()
    await this.#ensureFree(oldName, { closeIdleChats: action === 'rename' })
    if (action === 'rename') {
      if (!validProject(newName)) throw new Fault('UTR-013', 'Enter a valid project folder name.')
      if (newName === oldName) return
      this.ensureAvailable(newName)
      if (exists(join(this.projects, newName)) || this.sandbox.shared?.uploads?.exists(newName) ||
          this.sandbox.shared?.publicFiles?.exists(newName) ||
          this.sandbox.shared?.privateFiles?.exists(newName) ||
          this.sandbox.shared?.builds?.exists(newName)) {
        throw new Fault('UTR-017', 'A file or folder already uses that project name.', 409)
      }
    } else {
      if (oldName !== newName) throw new Fault('UTR-019', 'Type the project’s exact name to confirm deletion.')
      newName = null
    }
    try {
      await Promise.all(this.profiles().filter(profile => !profile.deleting).map(profile => this.sandbox.metadata(profile, 'list')))
    } catch (error) {
      console.error('UTR-018', error.stderr || error.message)
      throw new Fault('UTR-018', 'Account history could not be loaded.', 503)
    }
    const operation = { id: randomUUID(), action, oldName, newName }
    this.db.prepare('INSERT INTO operations VALUES (?, ?, ?, ?)').run(operation.id, action, oldName, newName)
    await this.finish(operation)
  }

  async finish(operation) {
    this.#ensureBuildStorage()
    const { id, action, oldName, newName } = operation
    const source = join(this.projects, oldName)
    const target = join(this.projects, newName || `.utaru-deleting-${id}`)
    try {
      if (realDirectory(source) && !exists(target)) renameSync(source, target)
      else if (exists(source) || (action === 'rename' && !realDirectory(target))) throw new Error('The project path changed outside Utaru.')
      this.sandbox.shared?.builds?.move(operation)
      this.sandbox.shared?.uploads?.move(operation)
      this.sandbox.shared?.publicFiles?.move(operation)
      this.sandbox.shared?.privateFiles?.move(operation)
      for (const profile of this.profiles().filter(profile => !profile.deleting)) {
        await this.sandbox.metadata(profile, action, { oldName, newName })
      }
      if (action === 'delete') rmSync(target, { recursive: true, force: true })
      this.db.exec('BEGIN')
      try {
        this.db.prepare('INSERT OR REPLACE INTO retired_project_names VALUES (?, ?)').run(oldName, Date.now())
        if (newName) {
          this.#retireDrafts(newName)
          const previous = this.db.prepare('SELECT profile, position, note, list FROM projects WHERE name = ?').get(oldName)
          this.db.prepare('INSERT OR REPLACE INTO projects(name, profile, position, note, list) VALUES (?, ?, ?, ?, ?)')
            .run(newName, previous?.profile ?? null, previous?.position ?? null, previous?.note ?? null, previous?.list ?? null)
          this.db.prepare('UPDATE webhook_chats SET project = ? WHERE project = ?').run(newName, oldName)
          this.db.prepare('UPDATE plugin_settings SET project=? WHERE project=?').run(newName,oldName)
          if (this.policy) this.db.prepare('UPDATE project_policy SET project=? WHERE project=?').run(newName,oldName)
          if (this.bots) this.db.prepare('UPDATE bot_tasks SET project=? WHERE project=? AND archived=0').run(newName,oldName)
          this.db.prepare('UPDATE web_chat_timings SET project = ? WHERE project = ?').run(newName, oldName)
          this.db.prepare('UPDATE web_chat_modes SET project = ? WHERE project = ?').run(newName, oldName)
          this.db.prepare('UPDATE project_permissions SET project = ? WHERE project = ?').run(newName, oldName)
          this.db.prepare('UPDATE scheduled_messages SET project = ? WHERE project = ?').run(newName, oldName)
          this.db.prepare('UPDATE chat_queue SET project = ? WHERE project = ?').run(newName, oldName)
          this.db.prepare('UPDATE chat_preview SET project = ? WHERE project = ?').run(newName, oldName)
          this.db.prepare('UPDATE chat_drafts SET project = ? WHERE project = ?').run(newName, oldName)
          this.db.prepare(`INSERT OR IGNORE INTO unread_chats(profile, project, conversation)
            SELECT profile, ?, conversation FROM unread_chats WHERE project = ?`).run(newName, oldName)
        } else {
          this.db.prepare('DELETE FROM webhook_chats WHERE project = ?').run(oldName)
          this.db.prepare('DELETE FROM plugin_settings WHERE project=?').run(oldName)
          if (this.policy) this.db.prepare('DELETE FROM project_policy WHERE project=?').run(oldName)
          this.bots?.detach(oldName)
          this.db.prepare('DELETE FROM web_chat_timings WHERE project = ?').run(oldName)
          this.db.prepare('DELETE FROM web_chat_modes WHERE project = ?').run(oldName)
          this.db.prepare('DELETE FROM project_permissions WHERE project = ?').run(oldName)
          this.db.prepare('DELETE FROM scheduled_messages WHERE project = ?').run(oldName)
          this.db.prepare('DELETE FROM chat_queue WHERE project = ?').run(oldName)
          this.db.prepare('DELETE FROM chat_preview WHERE project = ?').run(oldName)
          this.db.prepare('DELETE FROM chat_drafts WHERE project = ?').run(oldName)
        }
        this.db.prepare('DELETE FROM unread_chats WHERE project = ?').run(oldName)
        this.db.prepare('DELETE FROM projects WHERE name = ?').run(oldName)
        this.db.prepare('DELETE FROM operations WHERE id = ?').run(id)
        this.db.exec('COMMIT')
        void this.scanRecovery().catch(() => {})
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
