import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { PROJECTS, UUID, projectPath, validProject } from './paths.mjs'

const filename = /^rollout-.*-([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.jsonl$/i

function files(path) {
  try {
    return readdirSync(path, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

function regular(path) {
  try {
    return lstatSync(path).isFile()
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

function withDatabase(path, action, callback) {
  if (!path || !regular(path)) return null
  let db
  if (action === 'list') {
    try {
      db = new DatabaseSync(path, { readOnly: true })
    } catch {
      // WAL recovery after an abrupt restart can require read-write open even for SELECT-only reads.
      db = new DatabaseSync(path)
    }
  } else {
    db = new DatabaseSync(path)
  }
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    return callback(db)
  } finally {
    db.close()
  }
}

function atomicWrite(path, text) {
  const temp = `${path}.utaru-${randomUUID()}`
  writeFileSync(temp, text, { flag: 'wx', mode: 0o600 })
  try {
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}

function pathFromUri(value) {
  if (typeof value !== 'string' || !value) return null
  if (value.startsWith('/')) return value
  try {
    return fileURLToPath(value)
  } catch {
    return null
  }
}

function readFirstLine(path) {
  let fd
  try {
    fd = openSync(path, 'r')
    const stat = fstatSync(fd)
    const buffer = Buffer.alloc(16_384)
    let text = ''
    let offset = 0
    while (offset < 65_536) {
      const read = readSync(fd, buffer, 0, buffer.length, offset)
      if (read <= 0) break
      const chunk = buffer.toString('utf8', 0, read)
      const nl = chunk.indexOf('\n')
      if (nl >= 0) {
        text += chunk.slice(0, nl)
        break
      }
      text += chunk
      offset += read
    }
    return { line: text, mtimeMs: stat.mtimeMs }
  } catch {
    return { line: '', mtimeMs: 0 }
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function timestamp(value) {
  const numeric = Number(value)
  if (value && Number.isFinite(numeric)) return numeric < 1e12 ? numeric * 1000 : numeric
  return Date.parse(value) || 0
}

function projectOf(path) {
  const name = typeof path === 'string' && path.startsWith(PROJECTS + '/') && path.slice(PROJECTS.length + 1).split('/')[0]
  return validProject(name) ? name : null
}

function array(value) {
  if (Array.isArray(value)) return value
  if (typeof value !== 'string' || !value.trim()) return []
  try {
    const parsed = JSON.parse(value)
    if (Array.isArray(parsed)) return parsed
    return typeof parsed === 'string' ? [parsed] : []
  } catch {
    return value.startsWith('file://') || value.startsWith('/') ? [value.trim()] : []
  }
}

function agyHistory(home, action, oldRoot, newRoot, chat) {
  const dir = join(home, '.gemini', 'antigravity-cli')
  const uiPath = join(dir, 'terminal-ui.json')
  let archive = {}
  if (regular(uiPath)) {
    try { archive = JSON.parse(readFileSync(uiPath, 'utf8')) || {} } catch { archive = {} }
  }
  const archived = new Set(Array.isArray(archive.archivedChats) ? archive.archivedChats : [])
  return withDatabase(join(dir, 'conversation_summaries.db'), action, db => {
    const rows = db.prepare('SELECT conversation_id, title, workspace_uris, last_modified_time FROM conversation_summaries').all()
      .filter(row => UUID.test(row.conversation_id))
    if (action === 'list') {
      let ftsWorkspaces = null
      const lookupFtsWorkspace = conversationId => {
        if (ftsWorkspaces === null) {
          ftsWorkspaces = new Map()
          const hasFts = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'conversations_fts'").get()
          if (hasFts) {
            try {
              for (const row of db.prepare("SELECT DISTINCT conversation_id, workspace FROM conversations_fts WHERE workspace != ''").all()) {
                const candidate = row.workspace.startsWith('/') || row.workspace.startsWith('file://')
                  ? projectOf(pathFromUri(row.workspace))
                  : (validProject(row.workspace) ? row.workspace : null)
                if (!candidate) continue
                if (!ftsWorkspaces.has(row.conversation_id)) ftsWorkspaces.set(row.conversation_id, new Set())
                ftsWorkspaces.get(row.conversation_id).add(candidate)
              }
            } catch { /* Ignore if FTS schema differs. */ }
          }
        }
        return ftsWorkspaces.get(conversationId) ?? new Set()
      }
      return rows.flatMap(row => {
        const projects = new Set(array(row.workspace_uris).map(uri => projectOf(pathFromUri(uri))).filter(Boolean))
        if (!projects.size) {
          for (const fallback of lookupFtsWorkspace(row.conversation_id)) projects.add(fallback)
        }
        return Array.from(projects, project => ({
          id: row.conversation_id, title: row.title || '', updated: timestamp(row.last_modified_time),
          project, archived: archived.has(row.conversation_id),
        }))
      })
    }

    if (chat && !rows.some(row => row.conversation_id === chat.id &&
        array(row.workspace_uris).some(uri => projectPath(pathFromUri(uri), oldRoot)))) return 0
    if (action === 'chat-title') {
      const path = join(dir, 'annotations', chat.id + '.pbtxt')
      const current = regular(path) ? readFileSync(path, 'utf8') : ''
      const title = 'title:' + JSON.stringify(chat.title)
      const field = /\btitle:\s*"(?:\\.|[^"\\])*"/
      mkdirSync(dirname(path), { recursive: true })
      atomicWrite(path, field.test(current) ? current.replace(field, () => title) : `${title} ${current}`.trimEnd() + '\n')
      db.prepare('UPDATE conversation_summaries SET title = ? WHERE conversation_id = ?').run(chat.title, chat.id)
      return 1
    }
    if (action === 'chat-archive') {
      if (chat.archived) archived.add(chat.id)
      else archived.delete(chat.id)
      atomicWrite(uiPath, JSON.stringify({ ...archive, archivedChats: Array.from(archived) }) + '\n')
      return 1
    }

    const update = db.prepare('UPDATE conversation_summaries SET workspace_uris = ? WHERE conversation_id = ?')
    const remove = db.prepare('DELETE FROM conversation_summaries WHERE conversation_id = ?')
    const matching = rows.filter(row => (!chat || row.conversation_id === chat.id) &&
      array(row.workspace_uris).some(uri => projectPath(pathFromUri(uri), oldRoot)))
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const row of matching) {
        const id = row.conversation_id
        if (action === 'rename') {
          const uris = array(row.workspace_uris).map(uri => {
            const path = pathFromUri(uri)
            return projectPath(path, oldRoot) ? pathToFileURL(newRoot + path.slice(oldRoot.length)).href : uri
          })
          update.run(JSON.stringify(uris), id)
        } else {
          rmSync(join(dir, 'conversations', id + '.db'), { force: true })
          rmSync(join(dir, 'conversations', id + '.db-wal'), { force: true })
          rmSync(join(dir, 'conversations', id + '.db-shm'), { force: true })
          rmSync(join(dir, 'annotations', id + '.pbtxt'), { force: true })
          archived.delete(id)
          remove.run(id)
        }
      }
      if (action !== 'rename' && matching.length && regular(uiPath)) {
        atomicWrite(uiPath, JSON.stringify({ ...archive, archivedChats: Array.from(archived) }) + '\n')
      }
      db.exec('COMMIT')
      return matching.length
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }) ?? (action === 'list' ? [] : 0)
}

function codexRolloutPaths(dir) {
  return files(dir).flatMap(entry => {
    if (entry.isDirectory()) return codexRolloutPaths(join(dir, entry.name))
    return entry.isFile() && filename.test(entry.name) ? [join(dir, entry.name)] : []
  })
}

function readCodexIndex(path) {
  if (!regular(path)) return []
  return readFileSync(path, 'utf8').trimEnd().split('\n').filter(Boolean)
}

function parseLine(text) {
  try { return JSON.parse(text) } catch { return null }
}

function rolloutPath(path, home) {
  if (typeof path !== 'string' || !regular(path)) return null
  const actual = realpathSync(path)
  return ['sessions', 'archived_sessions'].some(dir => projectPath(actual, join(home, dir))) &&
    filename.test(basename(actual)) ? actual : null
}

function rewriteCodexRollout(path, oldRoot, newRoot) {
  const raw = readFileSync(path, 'utf8')
  let changed = false
  const next = raw.split('\n').map(line => {
    const item = parseLine(line)
    if (!item || !['session_meta', 'turn_context'].includes(item.type) ||
        !projectPath(item.payload?.cwd, oldRoot)) return line
    item.payload.cwd = newRoot + item.payload.cwd.slice(oldRoot.length)
    changed = true
    return JSON.stringify(item)
  })
  if (changed) atomicWrite(path, next.join('\n'))
}

function moveCodexRollout(dir, path, archived) {
  const name = basename(path)
  const date = /^rollout-(\d{4})-(\d{2})-(\d{2})T/.exec(name)
  const directory = archived ? join(dir, 'archived_sessions') : join(dir, 'sessions', ...(date?.slice(1) ?? []))
  const target = join(directory, name)
  if (target === path) return target
  if (files(directory).some(entry => entry.name === name)) throw new Error('A conversation log already exists at the archive destination.')
  mkdirSync(directory, { recursive: true })
  renameSync(path, target)
  return target
}

function codexHistory(home, action, oldRoot, newRoot, chat) {
  const dir = join(home, '.codex')
  const indexPath = join(dir, 'session_index.jsonl')
  const dbPath = files(dir).filter(entry => entry.isFile() && /^state_\d+\.sqlite$/.test(entry.name))
    .sort((a, b) => Number(b.name.match(/\d+/)[0]) - Number(a.name.match(/\d+/)[0]))[0]?.name
  const index = readCodexIndex(indexPath)
  const names = new Map(index.map(parseLine).filter(entry => entry && UUID.test(entry.id))
    .map(entry => [entry.id, entry.thread_name]))
  const apply = db => {
    const fields = db ? new Set(db.prepare('PRAGMA table_info(threads)').all().map(row => row.name)) : new Set()
    if (db && (!fields.has('id') || !fields.has('cwd'))) throw new Error('Unsupported Codex thread schema')
    const optional = ['rollout_path', 'title', 'name', 'updated_at_ms', 'updated_at', 'archived']
      .filter(field => fields.has(field))
    const rows = db ? db.prepare(`SELECT id, cwd, ${optional.join(', ') || 'id AS thread_id'} FROM threads`).all() : []
    const byId = new Map(rows.filter(row => UUID.test(row.id)).map(row => [row.id, row]))
    const paths = new Map()
    for (const section of ['sessions', 'archived_sessions']) {
      for (const path of codexRolloutPaths(join(dir, section))) {
        const id = basename(path).match(filename)[1]
        if (!paths.has(id)) paths.set(id, [])
        paths.get(id).push(path)
        const existing = byId.get(id)
        if (existing?.cwd) continue
        const { line: firstLine, mtimeMs } = readFirstLine(path)
        const meta = parseLine(firstLine)
        if (meta?.type !== 'session_meta' || meta.payload?.id !== id) continue
        byId.set(id, {
          ...(existing ?? {}),
          id,
          cwd: meta.payload.cwd,
          archived: existing?.archived ?? (section === 'archived_sessions'),
          updated_at: existing?.updated_at_ms || existing?.updated_at || meta.timestamp || mtimeMs,
        })
      }
    }
    if (action === 'list') return Array.from(byId.values()).filter(row => projectOf(row.cwd)).map(row => ({
      id: row.id, project: projectOf(row.cwd), title: names.get(row.id) || row.name || row.title || '',
      archived: Boolean(row.archived), updated: timestamp(row.updated_at_ms || row.updated_at),
    }))

    const matches = Array.from(byId.values()).filter(row => (!chat || row.id === chat.id) && projectPath(row.cwd, oldRoot))
    if (chat && !matches.length) return 0
    if (action === 'chat-title') {
      const entry = JSON.stringify({ id: chat.id, thread_name: chat.title, updated_at: new Date().toISOString() })
      atomicWrite(indexPath, [...index.filter(line => parseLine(line)?.id !== chat.id), entry].join('\n') + '\n')
      for (const column of ['title', 'name'].filter(field => fields.has(field))) {
        db.prepare(`UPDATE threads SET ${column} = ? WHERE id = ?`).run(chat.title, chat.id)
      }
      return 1
    }
    if (action === 'chat-archive') {
      const row = matches[0]
      const stored = rolloutPath(row.rollout_path, dir)
      const rollouts = new Set(paths.get(row.id) || [])
      if (stored) rollouts.add(stored)
      if (!rollouts.size && !fields.has('archived')) return 0
      let updatedPath
      for (const path of rollouts) {
        const target = moveCodexRollout(dir, path, chat.archived)
        if (!updatedPath || path === stored) updatedPath = target
      }
      if (fields.has('archived')) db.prepare('UPDATE threads SET archived = ? WHERE id = ?').run(Number(chat.archived), row.id)
      if (updatedPath && fields.has('rollout_path')) db.prepare('UPDATE threads SET rollout_path = ? WHERE id = ?').run(updatedPath, row.id)
      return 1
    }
    const changeCwd = db?.prepare('UPDATE threads SET cwd = ? WHERE id = ?')
    const remove = db?.prepare('DELETE FROM threads WHERE id = ?')
    db?.exec('BEGIN IMMEDIATE')
    try {
      const removed = new Set()
      for (const row of matches) {
        const listed = rolloutPath(row.rollout_path, dir)
        const rollouts = new Set(paths.get(row.id) || [])
        if (listed) rollouts.add(listed)
        for (const path of rollouts) {
          if (action === 'rename') rewriteCodexRollout(path, oldRoot, newRoot)
          else rmSync(path, { force: true })
        }
        if (action === 'rename') changeCwd?.run(newRoot + row.cwd.slice(oldRoot.length), row.id)
        else {
          removed.add(row.id)
          remove?.run(row.id)
        }
      }
      if (removed.size && regular(indexPath)) {
        const keep = readCodexIndex(indexPath).filter(line => !removed.has(parseLine(line)?.id))
        atomicWrite(indexPath, keep.length ? keep.join('\n') + '\n' : '')
      }
      db?.exec('COMMIT')
      return matches.length
    } catch (error) {
      db?.exec('ROLLBACK')
      throw error
    }
  }
  return dbPath ? withDatabase(join(dir, dbPath), action, apply) : apply(null)
}

function relocateCodexHome(home) {
  const dir = join(home, '.codex')
  let updated = 0
  for (const entry of files(dir)) {
    if (!entry.isFile() || !/^state_\d+\.sqlite$/.test(entry.name)) continue
    updated += withDatabase(join(dir, entry.name), 'relocate-home', db => {
      if (!db.prepare('PRAGMA table_info(threads)').all().some(column => column.name === 'rollout_path')) return 0
      const move = db.prepare(`UPDATE threads SET rollout_path = ? || substr(rollout_path, length(?) + 1)
        WHERE substr(rollout_path, 1, length(?)) = ?`)
      let changed = 0
      for (const folder of ['sessions/', 'archived_sessions/']) {
        const old = '/core/.codex/' + folder
        changed += move.run(dir + '/' + folder, old, old, old).changes
      }
      return changed
    }) ?? 0
  }
  return updated
}

export function history(provider, action, payload = {}, home = process.env.HOME) {
  if (provider === 'codex' && action === 'relocate-home') return relocateCodexHome(home)
  if (provider === 'antigravity' && action === 'chat-times') {
    if (typeof payload.id !== 'string' || !UUID.test(payload.id)) throw new Error('Invalid chat request')
    const path = join(home, '.gemini', 'antigravity-cli', 'history.jsonl')
    if (!regular(path)) return []
    return readFileSync(path, 'utf8').split('\n').flatMap(line => {
      if (!line.includes(payload.id)) return []
      let row
      try { row = JSON.parse(line) } catch { return [] }
      if (row?.conversationId !== payload.id) return []
      const digest = typeof row.display === 'string' ? createHash('sha256').update(row.display.trim()).digest('hex') : undefined
      return [{ digest, sentAt: timestamp(row.timestamp) || undefined }]
    })
  }
  const chat = ['chat-title', 'chat-archive', 'chat-delete'].includes(action) ? payload : null
  if ((!chat && !['list', 'rename', 'delete'].includes(action)) || !['antigravity', 'codex'].includes(provider)) throw new Error('Invalid history request')
  if (chat && (typeof chat.id !== 'string' || !UUID.test(chat.id) ||
      (action === 'chat-title' && (typeof chat.title !== 'string' || !chat.title || chat.title.length > 120 || /\p{Cc}/u.test(chat.title))) ||
      (action === 'chat-archive' && typeof chat.archived !== 'boolean'))) throw new Error('Invalid chat request')
  if (action !== 'list' && (!validProject(payload.oldName) || (action === 'rename' && !validProject(payload.newName)))) {
    throw new Error('Invalid project history path')
  }
  const oldRoot = action === 'list' ? null : join(PROJECTS, payload.oldName)
  const newRoot = action === 'rename' ? join(PROJECTS, payload.newName) : null
  return provider === 'antigravity' ? agyHistory(home, action, oldRoot, newRoot, chat) : codexHistory(home, action, oldRoot, newRoot, chat)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [, , provider, action, payload] = process.argv
  process.stdout.write(JSON.stringify(history(provider, action, JSON.parse(payload))))
}
