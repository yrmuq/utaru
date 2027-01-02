import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { PROJECTS, UUID, projectPath, validProject, realDirectory } from './paths.mjs'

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

function skipProtoVarint(buf, offset) {
  let i = offset
  let count = 0
  while (i < buf.length && count < 10) {
    const byte = buf[i++]
    count++
    if ((byte & 0x80) === 0) return i
  }
  return -1
}

function readProtoSmallVarint(buf, offset) {
  let value = 0
  let shift = 0
  let i = offset
  while (i < buf.length && shift <= 28) {
    const byte = buf[i++]
    value += (byte & 0x7f) * (2 ** shift)
    if ((byte & 0x80) === 0) return [value, i]
    shift += 7
  }
  return [null, -1]
}

function encodeProtoVarint(value) {
  const bytes = []
  let n = value >>> 0
  while (n >= 0x80) {
    bytes.push((n & 0x7f) | 0x80)
    n >>>= 7
  }
  bytes.push(n)
  return Buffer.from(bytes)
}

function rewriteProjectUri(text, oldRoot, newRoot) {
  const path = pathFromUri(text)
  if (!projectPath(path, oldRoot)) return null
  const nextPath = newRoot + path.slice(oldRoot.length)
  return text.startsWith('file://') ? pathToFileURL(nextPath).href : nextPath
}

function rewriteAnyProjectUri(text, newRoot) {
  const path = pathFromUri(text)
  const currentProject = projectOf(path)
  if (!currentProject) return null
  const oldRoot = join(PROJECTS, currentProject)
  const nextPath = newRoot + path.slice(oldRoot.length)
  return text.startsWith('file://') ? pathToFileURL(nextPath).href : nextPath
}

function rewriteProtoUris(raw, rewriteUri) {
  if (!raw || typeof raw === 'string') return null
  const buf = raw instanceof Uint8Array ? Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength) : Buffer.from(raw)
  const marker = PROJECTS + '/'
  if (!buf.includes(marker)) return null

  const rewritePlain = slice => {
    const text = slice.toString('utf8')
    if (/[\x00-\x1f]/.test(text) || (!text.startsWith('file://') && !text.startsWith('/'))) return null
    const next = rewriteUri(text)
    return next !== null && next !== text ? Buffer.from(next, 'utf8') : null
  }

  const walk = input => {
    const parts = []
    let i = 0
    let changed = false
    while (i < input.length) {
      const fieldStart = i
      const [tag, afterTag] = readProtoSmallVarint(input, i)
      if (tag === null || tag <= 0) return { buffer: input, changed: false, valid: false }
      const num = Math.floor(tag / 8)
      const wire = tag & 7
      if (num <= 0) return { buffer: input, changed: false, valid: false }
      if (wire === 0) {
        const next = skipProtoVarint(input, afterTag)
        if (next < 0) return { buffer: input, changed: false, valid: false }
        parts.push(input.subarray(fieldStart, next))
        i = next
      } else if (wire === 1) {
        if (afterTag + 8 > input.length) return { buffer: input, changed: false, valid: false }
        parts.push(input.subarray(fieldStart, afterTag + 8))
        i = afterTag + 8
      } else if (wire === 5) {
        if (afterTag + 4 > input.length) return { buffer: input, changed: false, valid: false }
        parts.push(input.subarray(fieldStart, afterTag + 4))
        i = afterTag + 4
      } else if (wire === 2) {
        const [len, start] = readProtoSmallVarint(input, afterTag)
        if (len === null || len < 0 || start + len > input.length) return { buffer: input, changed: false, valid: false }
        const payload = input.subarray(start, start + len)
        let nextPayload = null
        if (payload.includes(marker)) {
          nextPayload = rewritePlain(payload)
          if (!nextPayload) {
            const nested = walk(payload)
            if (nested.valid && nested.changed) nextPayload = nested.buffer
          }
        }
        if (nextPayload) {
          parts.push(input.subarray(fieldStart, afterTag), encodeProtoVarint(nextPayload.length), nextPayload)
          changed = true
        } else {
          parts.push(input.subarray(fieldStart, start + len))
        }
        i = start + len
      } else {
        return { buffer: input, changed: false, valid: false }
      }
    }
    return { buffer: changed ? Buffer.concat(parts) : input, changed, valid: true }
  }

  const parsed = walk(buf)
  if (parsed.valid) return parsed.changed ? parsed.buffer : null
  return rewritePlain(buf)
}

function rewriteAgyConversationDb(convPath, rewriteUri) {
  if (!regular(convPath)) return
  try {
    if (!lstatSync(convPath).size) return
    withDatabase(convPath, 'rename', convDb => {
      if (!convDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'trajectory_metadata_blob'").get()) return
      const rows = convDb.prepare('SELECT rowid, data FROM trajectory_metadata_blob WHERE data IS NOT NULL').all()
      const update = convDb.prepare('UPDATE trajectory_metadata_blob SET data = ? WHERE rowid = ?')
      for (const row of rows) {
        const next = rewriteProtoUris(row.data, rewriteUri)
        if (next) update.run(next, row.rowid)
      }
    })
  } catch { /* Best-effort metadata blob update when conversation DB is absent or locked. */ }
}

function rewriteAgyFtsWorkspace(db, id, rewriteWorkspace) {
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'conversations_fts'").get()) return
    const ftsRows = db.prepare("SELECT rowid, workspace FROM conversations_fts WHERE conversation_id = ? AND workspace != ''").all(id)
    const update = db.prepare('UPDATE conversations_fts SET workspace = ? WHERE rowid = ?')
    for (const ftsRow of ftsRows) {
      const ws = String(ftsRow.workspace || '')
      const nextWs = rewriteWorkspace(ws)
      if (nextWs !== null && nextWs !== ws) update.run(nextWs, ftsRow.rowid)
    }
  } catch { /* Best-effort FTS workspace update. */ }
}

function protoVarint(buf, offset) {
  let value = 0
  let shift = 0
  let i = offset
  while (i < buf.length) {
    const byte = buf[i++]
    value += (byte & 0x7f) * (2 ** shift)
    if ((byte & 0x80) === 0) return [value, i]
    shift += 7
    if (shift > 53) return [null, buf.length]
  }
  return [null, buf.length]
}

function protoFields(raw) {
  if (!raw || typeof raw === 'string') return []
  const buf = raw instanceof Uint8Array ? raw : Buffer.from(raw)
  const fields = []
  let i = 0
  while (i < buf.length) {
    const [tag, afterTag] = protoVarint(buf, i)
    if (tag === null || tag <= 0) break
    i = afterTag
    const num = Math.floor(tag / 8)
    const wire = tag & 7
    if (wire === 0) {
      const [val, next] = protoVarint(buf, i)
      if (val === null) break
      fields.push([num, wire, val])
      i = next
    } else if (wire === 2) {
      const [len, start] = protoVarint(buf, i)
      if (len === null || len < 0 || start + len > buf.length) break
      fields.push([num, wire, buf.subarray(start, start + len)])
      i = start + len
    } else if (wire === 1) {
      if (i + 8 > buf.length) break
      i += 8
    } else if (wire === 5) {
      if (i + 4 > buf.length) break
      i += 4
    } else {
      break
    }
  }
  return fields
}

function parseAgyMetadataBlob(raw, selfId) {
  let parentChat = null
  let typeName = ''
  let role = ''
  let depth = 0
  for (const [num, wire, val] of protoFields(raw)) {
    if (num === 5 && wire === 2) {
      const candidate = Buffer.from(val).toString('utf8').trim()
      if (UUID.test(candidate) && candidate !== selfId) parentChat = candidate
    } else if (num === 4 && wire === 2 && !typeName) {
      for (const [f, w, v] of protoFields(val)) {
        if (f === 1 && w === 2) {
          const text = Buffer.from(v).toString('utf8').trim()
          if (text) typeName = text
        }
      }
    } else if (num === 8 && wire === 2) {
      for (const [f, w, v] of protoFields(val)) {
        if (f === 1 && w === 2) {
          const text = Buffer.from(v).toString('utf8').trim()
          if (text) typeName = text
        } else if (f === 2 && w === 2) {
          const text = Buffer.from(v).toString('utf8').trim()
          if (text) role = text
        }
      }
    } else if (num === 17 && wire === 0 && val > 0) {
      depth = val
    }
  }
  const subagent = Boolean(parentChat || typeName || role || depth > 0)
  return { subagent, parentChat, typeName, role }
}

function parseAgyRawSummary(raw, selfId) {
  for (const [num, wire, val] of protoFields(raw)) {
    if (num === 17 && wire === 2) return parseAgyMetadataBlob(val, selfId)
  }
  return { subagent: false, parentChat: null, typeName: '', role: '' }
}

function agyChild(dir, id) {
  const empty = { subagent: false, parentChat: null, typeName: '', role: '' }
  const path = join(dir, 'conversations', id + '.db')
  try {
    return withDatabase(path, 'list', db => {
      const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => r.name))
      if (tables.has('parent_references')) {
        const row = db.prepare('SELECT * FROM parent_references LIMIT 1').get()
        if (row) {
          const value = row.parent_conversation_id || row.parent_id || row.data
          const text = value instanceof Uint8Array ? Buffer.from(value).toString() : String(value || '')
          const parent = text.match(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i)?.[0]
          return { subagent: true, parentChat: parent && UUID.test(parent) && parent !== id ? parent : null, typeName: '', role: '' }
        }
      }
      if (tables.has('trajectory_metadata_blob')) {
        const row = db.prepare('SELECT data FROM trajectory_metadata_blob LIMIT 1').get()
        if (row?.data) {
          const meta = parseAgyMetadataBlob(row.data, id)
          if (meta.subagent) return meta
        }
      }
      return empty
    }) ?? empty
  } catch { return empty }
}

function agyRowSubagent(row, dir, parentTable) {
  const id = row.conversation_id
  const fromRaw = row.raw_summary ? parseAgyRawSummary(row.raw_summary, id) : { subagent: false, parentChat: null, typeName: '', role: '' }
  const colParent = typeof row.parent_conversation_id === 'string' && UUID.test(row.parent_conversation_id.trim()) && row.parent_conversation_id.trim() !== id
    ? row.parent_conversation_id.trim() : null
  const tableParent = parentTable?.get(id) || null
  const agentName = typeof row.agent_name === 'string' ? row.agent_name.trim() : ''
  const depth = Number(row.nesting_depth) || 0
  if (colParent || tableParent || depth > 0 || agentName || fromRaw.subagent) {
    return {
      subagent: true,
      parentChat: colParent || tableParent || fromRaw.parentChat || null,
      typeName: agentName || fromRaw.typeName || '',
      role: fromRaw.role || '',
    }
  }
  return agyChild(dir, id)
}

function agyHistory(home, action, oldRoot, newRoot, chat, lookup) {
  const dir = join(home, '.gemini', 'antigravity-cli')
  const uiPath = join(dir, 'terminal-ui.json')
  let archive = {}
  if (!lookup && regular(uiPath)) {
    try { archive = JSON.parse(readFileSync(uiPath, 'utf8')) || {} } catch { archive = {} }
  }
  const archived = new Set(Array.isArray(archive.archivedChats) ? archive.archivedChats : [])
  return withDatabase(join(dir, 'conversation_summaries.db'), action, db => {
    const sumCols = new Set(db.prepare('PRAGMA table_info(conversation_summaries)').all().map(col => col.name))
    const extraCols = ['parent_conversation_id', 'nesting_depth', 'agent_name', 'raw_summary'].filter(col => sumCols.has(col))
    const selectCols = ['conversation_id', 'title', 'workspace_uris', 'last_modified_time', ...extraCols].join(', ')
    const query = `SELECT ${selectCols} FROM conversation_summaries`
    const rows = (lookup ? db.prepare(query + ' WHERE conversation_id = ?').all(lookup) : db.prepare(query).all())
      .filter(row => UUID.test(row.conversation_id))
    const parentTable = new Map()
    if (!lookup) {
      try {
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'conversation_parents'").get()) {
          for (const edge of db.prepare('SELECT conversation_id, parent_id FROM conversation_parents').all()) {
            if (UUID.test(edge.conversation_id) && UUID.test(edge.parent_id) && edge.parent_id !== edge.conversation_id) {
              parentTable.set(edge.conversation_id, edge.parent_id)
            }
          }
        }
      } catch { /* Older DBs may not have conversation_parents. */ }
    }
    let ftsWorkspaces = null
    const hasFts = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'conversations_fts'").get())
    const lookupFtsWorkspace = conversationId => {
      if (ftsWorkspaces === null) {
        ftsWorkspaces = new Map()
        if (hasFts) {
          try {
            const ftsQuery = "SELECT DISTINCT conversation_id, workspace FROM conversations_fts WHERE workspace != ''"
            const workspaces = lookup ? db.prepare(ftsQuery + ' AND conversation_id = ?').all(lookup) : db.prepare(ftsQuery).all()
            for (const row of workspaces) {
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
    if (action === 'list') {
      return rows.flatMap(row => {
        const projects = new Set(array(row.workspace_uris).map(uri => projectOf(pathFromUri(uri))).filter(Boolean))
        if (!projects.size) {
          for (const fallback of lookupFtsWorkspace(row.conversation_id)) projects.add(fallback)
        }
        if (lookup) return Array.from(projects, project => ({ id: lookup, project }))
        const sub = projects.size ? agyRowSubagent(row, dir, parentTable) : { subagent: false, parentChat: null, typeName: '', role: '' }
        const resolvedTitle = row.title || (sub.subagent ? (sub.role || sub.typeName || '') : '')
        return Array.from(projects, project => ({
          ...(sub.subagent && { subagent: true }),
          ...(sub.parentChat && { parentChat: sub.parentChat }),
          ...(sub.role && { agentRole: sub.role }),
          ...(sub.typeName && { nickname: sub.typeName }),
          id: row.conversation_id, title: resolvedTitle, updated: timestamp(row.last_modified_time),
          project, archived: archived.has(row.conversation_id),
        }))
      })
    }

    const oldProject = oldRoot ? projectOf(oldRoot) : null
    const newProject = newRoot ? projectOf(newRoot) : null
    const rowMatchesProject = row => {
      const uris = array(row.workspace_uris)
      if (uris.some(uri => projectPath(pathFromUri(uri), oldRoot))) return true
      if (!uris.some(uri => projectOf(pathFromUri(uri))) && oldProject) {
        return lookupFtsWorkspace(row.conversation_id).has(oldProject)
      }
      return false
    }

    if (chat?.expiredBefore) {
      const row = rows.find(row => row.conversation_id === chat.id)
      const updated = timestamp(row?.last_modified_time)
      if (!row || !updated || updated > chat.expiredBefore || !agyRowSubagent(row, dir, parentTable).subagent) return 0
      const path = join(dir, 'conversations', chat.id + '.db')
      if ([path, path + '-wal'].some(file => regular(file) && lstatSync(file).size && lstatSync(file).mtimeMs > chat.expiredBefore)) return 0
    }
    if (chat && !rows.some(row => row.conversation_id === chat.id && rowMatchesProject(row))) return 0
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

    const hasRawSummary = sumCols.has('raw_summary')
    const update = db.prepare('UPDATE conversation_summaries SET workspace_uris = ? WHERE conversation_id = ?')
    const updateRaw = hasRawSummary ? db.prepare('UPDATE conversation_summaries SET raw_summary = ? WHERE conversation_id = ?') : null
    const remove = db.prepare('DELETE FROM conversation_summaries WHERE conversation_id = ?')
    const matching = rows.filter(row => (!chat || row.conversation_id === chat.id) && rowMatchesProject(row))
    const renamedIds = []
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const row of matching) {
        const id = row.conversation_id
        if (action === 'rename') {
          let replacedUri = false
          const uris = array(row.workspace_uris).map(uri => {
            const path = pathFromUri(uri)
            if (!projectPath(path, oldRoot)) return uri
            replacedUri = true
            return pathToFileURL(newRoot + path.slice(oldRoot.length)).href
          })
          if (!replacedUri) uris.push(pathToFileURL(newRoot).href)
          update.run(JSON.stringify(uris), id)
          if (updateRaw && row.raw_summary) {
            const nextRaw = rewriteProtoUris(row.raw_summary, text => rewriteProjectUri(text, oldRoot, newRoot))
            if (nextRaw) updateRaw.run(nextRaw, id)
          }
          if (hasFts && oldProject && newProject) {
            rewriteAgyFtsWorkspace(db, id, ws => {
              if (ws === oldProject) return newProject
              return rewriteProjectUri(ws, oldRoot, newRoot)
            })
          }
          renamedIds.push(id)
        } else {
          rmSync(join(dir, 'conversations', id + '.db'), { force: true })
          rmSync(join(dir, 'conversations', id + '.db-wal'), { force: true })
          rmSync(join(dir, 'conversations', id + '.db-shm'), { force: true })
          rmSync(join(dir, 'annotations', id + '.pbtxt'), { force: true })
          archived.delete(id)
          remove.run(id)
          if (hasFts) {
            try { db.prepare('DELETE FROM conversations_fts WHERE conversation_id = ?').run(id) } catch {}
          }
        }
      }
      if (action !== 'rename' && matching.length && regular(uiPath)) {
        atomicWrite(uiPath, JSON.stringify({ ...archive, archivedChats: Array.from(archived) }) + '\n')
      }
      db.exec('COMMIT')
      for (const id of renamedIds) {
        rewriteAgyConversationDb(join(dir, 'conversations', id + '.db'), text => rewriteProjectUri(text, oldRoot, newRoot))
      }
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

function spawnEdges(db) {
  const columns = db?.prepare('PRAGMA table_info(thread_spawn_edges)').all().map(row => row.name) || []
  if (!columns.includes('child_thread_id') || !columns.includes('parent_thread_id')) return new Map()
  return new Map(db.prepare('SELECT child_thread_id, parent_thread_id FROM thread_spawn_edges').all()
    .filter(edge => UUID.test(edge.parent_thread_id) && edge.parent_thread_id !== edge.child_thread_id)
    .map(edge => [edge.child_thread_id, edge.parent_thread_id]))
}

function parentThread(source) {
  try {
    const data = typeof source === 'string' ? JSON.parse(source) : source
    const spawn = data?.subagent?.thread_spawn ?? data?.subAgent?.threadSpawn
    const id = spawn?.parent_thread_id ?? spawn?.parentThreadId
    if (UUID.test(id)) return { parentChat: id }
  } catch { /* Older providers only store a source label. */ }
}

function codexChild(source) {
  if (typeof source === 'string') {
    if (source === 'subagent') return true
    source = parseLine(source)
  }
  return source === 'subagent' || Boolean(source?.subagent || source?.subAgent || source?.sub_agent)
}

function completedRollout(path, cutoff) {
  const fd = openSync(path, 'r')
  try {
    const { size, mtimeMs } = fstatSync(fd)
    if (mtimeMs > cutoff) return false
    const tail = Buffer.alloc(Math.min(size, 65536))
    readSync(fd, tail, 0, tail.length, size - tail.length)
    for (const line of tail.toString().trimEnd().split('\n').reverse()) {
      const item = parseLine(line)
      if (item?.type !== 'event_msg') continue
      if (['task_complete', 'turn_aborted'].includes(item.payload?.type)) return true
      if (['task_started', 'user_message'].includes(item.payload?.type)) return false
    }
    return false
  } finally { closeSync(fd) }
}

function codexHistory(home, action, oldRoot, newRoot, chat, lookup) {
  const dir = join(home, '.codex')
  const indexPath = join(dir, 'session_index.jsonl')
  const dbPath = files(dir).filter(entry => entry.isFile() && /^state_\d+\.sqlite$/.test(entry.name))
    .sort((a, b) => Number(b.name.match(/\d+/)[0]) - Number(a.name.match(/\d+/)[0]))[0]?.name
  const index = lookup ? [] : readCodexIndex(indexPath)
  const names = new Map(index.map(parseLine).filter(entry => entry && UUID.test(entry.id))
    .map(entry => [entry.id, entry.thread_name]))
  const apply = db => {
    const fields = db ? new Set(db.prepare('PRAGMA table_info(threads)').all().map(row => row.name)) : new Set()
    if (db && (!fields.has('id') || !fields.has('cwd'))) throw new Error('Unsupported Codex thread schema')
    if (lookup) {
      const row = db?.prepare('SELECT cwd FROM threads WHERE id = ?').get(lookup)
      if (row?.cwd) return [{ id: lookup, project: projectOf(row.cwd) }]
      for (const section of ['sessions', 'archived_sessions']) {
        for (const path of codexRolloutPaths(join(dir, section))) {
          if (basename(path).match(filename)[1] !== lookup) continue
          const meta = parseLine(readFirstLine(path).line)
          if (meta?.type === 'session_meta' && meta.payload?.id === lookup) {
            return [{ id: lookup, project: projectOf(meta.payload.cwd) }]
          }
        }
      }
      return []
    }
    const optional = ['rollout_path', 'title', 'name', 'updated_at_ms', 'updated_at', 'archived', 'source', 'agent_nickname', 'agent_role']
      .filter(field => fields.has(field))
    const rows = db ? db.prepare(`SELECT id, cwd, ${optional.join(', ') || 'id AS thread_id'} FROM threads`).all() : []
    const byId = new Map(rows.filter(row => UUID.test(row.id)).map(row => [row.id, row]))
    const children = spawnEdges(db)
    const paths = new Map()
    for (const section of ['sessions', 'archived_sessions']) {
      for (const path of codexRolloutPaths(join(dir, section))) {
        const id = basename(path).match(filename)[1]
        if (!paths.has(id)) paths.set(id, [])
        paths.get(id).push(path)
        const existing = byId.get(id)
        if (existing?.cwd && existing.source) continue
        const { line: firstLine, mtimeMs } = readFirstLine(path)
        const meta = parseLine(firstLine)
        if (meta?.type !== 'session_meta' || meta.payload?.id !== id) continue
        byId.set(id, {
          ...(existing ?? {}),
          id,
          cwd: existing?.cwd || meta.payload.cwd,
          source: existing?.source || meta.payload.source,
          archived: existing?.archived ?? (section === 'archived_sessions'),
          updated_at: existing?.updated_at_ms || existing?.updated_at || meta.timestamp || mtimeMs,
        })
      }
    }
    if (action === 'list') return Array.from(byId.values()).filter(row => projectOf(row.cwd)).map(row => ({
      ...((children.has(row.id) || codexChild(row.source)) && { subagent: true }),
      ...(children.has(row.id) ? { parentChat: children.get(row.id) } : parentThread(row.source)),
      ...(row.agent_nickname && { nickname: row.agent_nickname }),
      ...(row.agent_role && { agentRole: row.agent_role }),
      id: row.id, project: projectOf(row.cwd), title: names.get(row.id) || row.name || row.title || '',
      archived: Boolean(row.archived), updated: timestamp(row.updated_at_ms || row.updated_at),
    }))

    const matches = Array.from(byId.values()).filter(row => (!chat || row.id === chat.id) && projectPath(row.cwd, oldRoot))
    if (chat && !matches.length) return 0
    if (chat?.expiredBefore) {
      const row = matches[0]
      const logs = paths.get(row.id) || []
      const updated = timestamp(row.updated_at_ms || row.updated_at)
      if ((!children.has(row.id) && !codexChild(row.source)) || !updated || updated > chat.expiredBefore || !logs.length ||
          !logs.every(path => completedRollout(path, chat.expiredBefore))) return 0
      const stored = rolloutPath(row.rollout_path, dir)
      if (stored && !logs.includes(stored)) return 0
    }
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
          if (children.has(row.id)) db.prepare('DELETE FROM thread_spawn_edges WHERE child_thread_id = ?').run(row.id)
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

function detectProjectFromText(text, sortedProjects) {
  if (!text || !sortedProjects.length) return null
  for (const name of sortedProjects) {
    const encoded = encodeURIComponent(name)
    if (text.includes(`file:///projects/${encoded}`) || text.includes(`/projects/${name}`)) return name
  }
  return null
}

function readHeadChunk(path, maxBytes = 65_536) {
  let fd
  try {
    fd = openSync(path, 'r')
    const stat = fstatSync(fd)
    const size = Math.min(stat.size, maxBytes)
    const buffer = Buffer.alloc(size)
    const read = size > 0 ? readSync(fd, buffer, 0, size, 0) : 0
    return { text: buffer.toString('utf8', 0, read), mtimeMs: stat.mtimeMs, size: stat.size }
  } catch {
    return { text: '', mtimeMs: 0, size: 0 }
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function hasCodexConversationContent(text, fileSize = 0) {
  if (fileSize > 262_144) return true
  if (!text) return false
  for (const line of text.split('\n')) {
    const item = parseLine(line)
    if (!item) continue
    if (item.type === 'response_item' && (['user', 'assistant'].includes(item.payload?.role) || item.payload?.type === 'message')) {
      return true
    }
    if (item.type === 'event_msg' && ['user_message', 'agent_message'].includes(item.payload?.type)) {
      return true
    }
    if (item.type === 'message' && ['user', 'assistant'].includes(item.role)) {
      return true
    }
  }
  return false
}

function readAgyAnnotationTitle(dir, id) {
  const path = join(dir, 'annotations', id + '.pbtxt')
  if (!regular(path)) return ''
  try {
    const raw = readFileSync(path, 'utf8')
    const match = /\btitle:\s*("(?:\\.|[^"\\])*")/.exec(raw)
    return match ? JSON.parse(match[1]) : ''
  } catch {
    return ''
  }
}

function inspectAgyConversation(convDbPath, sortedProjects) {
  if (!regular(convDbPath)) return { hasContent: false, isSubagent: false, suggestedProject: null }
  try {
    return withDatabase(convDbPath, 'list', db => {
      const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => r.name))
      let isSubagent = false
      if (tables.has('parent_references')) {
        if (db.prepare('SELECT 1 FROM parent_references LIMIT 1').get()) isSubagent = true
      }
      if (!isSubagent && tables.has('trajectory_metadata_blob')) {
        const selfId = basename(convDbPath, '.db')
        const metaRow = db.prepare('SELECT data FROM trajectory_metadata_blob LIMIT 1').get()
        if (metaRow?.data && parseAgyMetadataBlob(metaRow.data, selfId).subagent) isSubagent = true
      }
      let hasContent = false
      if (tables.has('steps')) {
        hasContent = Boolean(db.prepare('SELECT 1 FROM steps LIMIT 1').get())
      } else if (tables.has('trajectory_metadata_blob')) {
        hasContent = Boolean(db.prepare('SELECT 1 FROM trajectory_metadata_blob WHERE length(data) > 0 LIMIT 1').get())
      }
      let suggestedProject = null
      if (hasContent && !isSubagent && sortedProjects.length) {
        const parts = []
        if (tables.has('trajectory_metadata_blob')) {
          for (const row of db.prepare('SELECT data FROM trajectory_metadata_blob LIMIT 5').all()) {
            if (row.data) parts.push(Buffer.from(row.data).toString('latin1'))
          }
        }
        suggestedProject = detectProjectFromText(parts.join('\n'), sortedProjects)
        if (!suggestedProject && tables.has('steps')) {
          const stepParts = []
          for (const row of db.prepare('SELECT metadata, step_payload FROM steps LIMIT 15').all()) {
            if (row.metadata) stepParts.push(Buffer.from(row.metadata).toString('latin1'))
            if (row.step_payload) stepParts.push(Buffer.from(row.step_payload).toString('latin1'))
          }
          suggestedProject = detectProjectFromText(stepParts.join('\n'), sortedProjects)
        }
      }
      return { hasContent, isSubagent, suggestedProject }
    })
  } catch {
    return { hasContent: false, isSubagent: false, suggestedProject: null }
  }
}

function agyDiagnose(home, projects) {
  const dir = join(home, '.gemini', 'antigravity-cli')
  const existing = new Set((projects || []).filter(validProject))
  const sorted = [...existing].sort((a, b) => b.length - a.length)
  const issues = []
  const uiPath = join(dir, 'terminal-ui.json')
  if (regular(uiPath)) {
    try {
      JSON.parse(readFileSync(uiPath, 'utf8'))
    } catch {
      issues.push({
        kind: 'corrupt-ui-json',
        id: 'terminal-ui.json',
        title: 'terminal-ui.json',
        reason: 'corrupt-ui-json',
        previousProject: null,
        suggestedProject: null,
        updated: readHeadChunk(uiPath, 1).mtimeMs,
      })
    }
  }
  const summaryMap = new Map()
  const ftsWorkspaces = new Map()
  const summaryPath = join(dir, 'conversation_summaries.db')
  if (regular(summaryPath)) {
    try {
      withDatabase(summaryPath, 'list', db => {
        for (const row of db.prepare('SELECT conversation_id, title, workspace_uris, last_modified_time FROM conversation_summaries').all()) {
          if (UUID.test(row.conversation_id)) summaryMap.set(row.conversation_id, row)
        }
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'conversations_fts'").get()) {
          try {
            for (const row of db.prepare("SELECT DISTINCT conversation_id, workspace FROM conversations_fts WHERE workspace != ''").all()) {
              const candidate = row.workspace.startsWith('/') || row.workspace.startsWith('file://')
                ? projectOf(pathFromUri(row.workspace))
                : (validProject(row.workspace) ? row.workspace : null)
              if (!candidate) continue
              if (!ftsWorkspaces.has(row.conversation_id)) ftsWorkspaces.set(row.conversation_id, new Set())
              ftsWorkspaces.get(row.conversation_id).add(candidate)
            }
          } catch { /* Ignore FTS differences. */ }
        }
      })
    } catch { /* Treat missing/unreadable summaries as missing index for on-disk conversations. */ }
  }
  for (const entry of files(join(dir, 'conversations'))) {
    if (!entry.isFile() || !entry.name.endsWith('.db')) continue
    const id = entry.name.slice(0, -3)
    if (!UUID.test(id)) continue
    const summary = summaryMap.get(id)
    const uriProjects = summary ? array(summary.workspace_uris).map(uri => projectOf(pathFromUri(uri))).filter(Boolean) : []
    const fallbackProjects = [...(ftsWorkspaces.get(id) ?? [])]
    const listedProjects = uriProjects.length ? uriProjects : fallbackProjects
    if (listedProjects.some(name => existing.has(name))) continue
    const convPath = join(dir, 'conversations', entry.name)
    const inspected = inspectAgyConversation(convPath, sorted)
    if (!inspected.hasContent || inspected.isSubagent) continue
    const stat = lstatSync(convPath)
    const previousProject = listedProjects[0] || null
    const reason = !summary ? 'missing-index' : previousProject ? 'missing-project' : 'empty-workspace'
    issues.push({
      kind: 'chat',
      id,
      title: summary?.title || readAgyAnnotationTitle(dir, id) || '',
      reason,
      previousProject,
      suggestedProject: inspected.suggestedProject,
      updated: timestamp(summary?.last_modified_time) || stat.mtimeMs,
    })
  }
  return issues.sort((a, b) => b.updated - a.updated)
}

function agyRecover(home, { id, project, kind }) {
  const dir = join(home, '.gemini', 'antigravity-cli')
  if (kind === 'corrupt-ui-json') {
    const uiPath = join(dir, 'terminal-ui.json')
    if (regular(uiPath)) {
      try { renameSync(uiPath, uiPath + '.bak') } catch {}
    }
    mkdirSync(dir, { recursive: true })
    atomicWrite(uiPath, '{}\n')
    return { ok: true }
  }
  if (typeof id !== 'string' || !UUID.test(id) || !validProject(project)) throw new Error('Invalid recovery request')
  const convPath = join(dir, 'conversations', id + '.db')
  if (!regular(convPath)) throw new Error('Conversation database not found')
  const summaryPath = join(dir, 'conversation_summaries.db')
  mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(summaryPath)
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    db.exec(`CREATE TABLE IF NOT EXISTS conversation_summaries(
      conversation_id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      workspace_uris TEXT NOT NULL DEFAULT '[]',
      last_modified_time TEXT NOT NULL DEFAULT ''
    )`)
    const newRoot = join(PROJECTS, project)
    const workspaceUris = JSON.stringify([pathToFileURL(newRoot).href])
    const columns = db.prepare('PRAGMA table_info(conversation_summaries)').all()
    const hasRawSummary = columns.some(col => col.name === 'raw_summary')
    const existing = db.prepare(
      hasRawSummary
        ? 'SELECT conversation_id, raw_summary FROM conversation_summaries WHERE conversation_id = ?'
        : 'SELECT conversation_id FROM conversation_summaries WHERE conversation_id = ?'
    ).get(id)
    if (existing) {
      db.prepare('UPDATE conversation_summaries SET workspace_uris = ? WHERE conversation_id = ?').run(workspaceUris, id)
      if (hasRawSummary && existing.raw_summary) {
        const nextRaw = rewriteProtoUris(existing.raw_summary, text => rewriteAnyProjectUri(text, newRoot))
        if (nextRaw) db.prepare('UPDATE conversation_summaries SET raw_summary = ? WHERE conversation_id = ?').run(nextRaw, id)
      }
    } else {
      const mtimeIso = new Date(lstatSync(convPath).mtimeMs || Date.now()).toISOString()
      const title = readAgyAnnotationTitle(dir, id) || ''
      const known = {
        conversation_id: id,
        title,
        workspace_uris: workspaceUris,
        last_modified_time: mtimeIso,
        last_user_input_time: mtimeIso,
      }
      const insertCols = []
      const insertVals = []
      for (const col of columns) {
        if (Object.hasOwn(known, col.name)) {
          insertCols.push(col.name)
          insertVals.push(known[col.name])
        } else if (col.notnull && col.dflt_value === null) {
          insertCols.push(col.name)
          insertVals.push(/int|num|real/i.test(col.type || '') ? 0 : '')
        }
      }
      db.prepare(`INSERT INTO conversation_summaries (${insertCols.join(', ')}) VALUES (${insertCols.map(() => '?').join(', ')})`)
        .run(...insertVals)
    }
    rewriteAgyFtsWorkspace(db, id, ws => {
      if (validProject(ws)) return project
      return rewriteAnyProjectUri(ws, newRoot)
    })
    rewriteAgyConversationDb(convPath, text => rewriteAnyProjectUri(text, newRoot))
    return { ok: true }
  } finally {
    db.close()
  }
}

function codexDiagnose(home, projects) {
  const dir = join(home, '.codex')
  const existing = new Set((projects || []).filter(validProject))
  const sorted = [...existing].sort((a, b) => b.length - a.length)
  const index = readCodexIndex(join(dir, 'session_index.jsonl'))
  const names = new Map(index.map(parseLine).filter(entry => entry && UUID.test(entry.id))
    .map(entry => [entry.id, entry.thread_name]))
  const dbPath = files(dir).filter(entry => entry.isFile() && /^state_\d+\.sqlite$/.test(entry.name))
    .sort((a, b) => Number(b.name.match(/\d+/)[0]) - Number(a.name.match(/\d+/)[0]))[0]?.name
  const byId = new Map()
  let children = new Set()
  if (dbPath) {
    try {
      withDatabase(join(dir, dbPath), 'list', db => {
        const fields = new Set(db.prepare('PRAGMA table_info(threads)').all().map(r => r.name))
        if (!fields.has('id') || !fields.has('cwd')) return
        children = spawnEdges(db)
        const optional = ['title', 'name', 'updated_at_ms', 'updated_at', 'archived', 'source'].filter(f => fields.has(f))
        for (const row of db.prepare(`SELECT id, cwd, ${optional.join(', ') || 'id AS thread_id'} FROM threads`).all()) {
          if (UUID.test(row.id)) byId.set(row.id, row)
        }
      })
    } catch { /* Fall back to rollouts on disk. */ }
  }
  const seen = new Set()
  const issues = []
  for (const section of ['sessions', 'archived_sessions']) {
    for (const path of codexRolloutPaths(join(dir, section))) {
      const id = basename(path).match(filename)[1]
      if (seen.has(id)) continue
      seen.add(id)
      const row = byId.get(id)
      const { line: firstLine, mtimeMs } = readFirstLine(path)
      const meta = parseLine(firstLine)
      if (children.has(id) || codexChild(row?.source) || codexChild(meta?.payload?.source)) continue
      const effectiveCwd = row?.cwd || (meta?.type === 'session_meta' ? meta.payload?.cwd : '')
      const proj = projectOf(effectiveCwd)
      if (proj && existing.has(proj)) continue
      const { text, size } = readHeadChunk(path, 262_144)
      if (!hasCodexConversationContent(text, size)) continue
      issues.push({
        kind: 'chat',
        id,
        title: names.get(id) || row?.name || row?.title || '',
        reason: proj ? 'missing-project' : 'empty-workspace',
        previousProject: proj || null,
        suggestedProject: detectProjectFromText(text, sorted),
        updated: timestamp(row?.updated_at_ms || row?.updated_at || meta?.timestamp) || mtimeMs,
      })
    }
  }
  return issues.sort((a, b) => b.updated - a.updated)
}

function codexRecover(home, { id, project }) {
  if (typeof id !== 'string' || !UUID.test(id) || !validProject(project)) throw new Error('Invalid recovery request')
  const dir = join(home, '.codex')
  const newCwd = join(PROJECTS, project)
  const rollouts = []
  for (const section of ['sessions', 'archived_sessions']) {
    for (const path of codexRolloutPaths(join(dir, section))) {
      if (basename(path).match(filename)[1] === id) rollouts.push(path)
    }
  }
  if (!rollouts.length) throw new Error('Codex rollout file not found')
  for (const path of rollouts) {
    const raw = readFileSync(path, 'utf8')
    const lines = raw.split('\n')
    let hasMeta = false
    const updated = lines.map((line, idx) => {
      const item = parseLine(line)
      if (!item || !['session_meta', 'turn_context'].includes(item.type)) return line
      if (item.type === 'session_meta' && idx === 0) hasMeta = true
      item.payload = { ...(item.payload ?? {}), cwd: newCwd }
      if (item.type === 'session_meta') item.payload.id = id
      return JSON.stringify(item)
    })
    if (!hasMeta) {
      const mtimeIso = new Date(lstatSync(path).mtimeMs || Date.now()).toISOString()
      updated.unshift(JSON.stringify({ type: 'session_meta', timestamp: mtimeIso, payload: { id, cwd: newCwd } }))
    }
    atomicWrite(path, updated.join('\n'))
  }
  const dbPath = files(dir).filter(entry => entry.isFile() && /^state_\d+\.sqlite$/.test(entry.name))
    .sort((a, b) => Number(b.name.match(/\d+/)[0]) - Number(a.name.match(/\d+/)[0]))[0]?.name
  if (dbPath) {
    withDatabase(join(dir, dbPath), 'recover', db => {
      const fields = new Set(db.prepare('PRAGMA table_info(threads)').all().map(r => r.name))
      if (fields.has('id') && fields.has('cwd')) {
        db.prepare('UPDATE threads SET cwd = ? WHERE id = ?').run(newCwd, id)
      }
    })
  }
  return { ok: true }
}

function agyDeleteOrphan(home, { id }) {
  if (typeof id !== 'string' || !UUID.test(id)) throw new Error('Invalid recovery delete request')
  const dir = join(home, '.gemini', 'antigravity-cli')
  rmSync(join(dir, 'conversations', id + '.db'), { force: true })
  rmSync(join(dir, 'conversations', id + '.db-wal'), { force: true })
  rmSync(join(dir, 'conversations', id + '.db-shm'), { force: true })
  rmSync(join(dir, 'annotations', id + '.pbtxt'), { force: true })
  const summaryPath = join(dir, 'conversation_summaries.db')
  if (regular(summaryPath)) {
    try {
      withDatabase(summaryPath, 'delete', db => {
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'conversation_summaries'").get()) {
          db.prepare('DELETE FROM conversation_summaries WHERE conversation_id = ?').run(id)
        }
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'conversations_fts'").get()) {
          try { db.prepare('DELETE FROM conversations_fts WHERE conversation_id = ?').run(id) } catch {}
        }
      })
    } catch { /* Best-effort index cleanup. */ }
  }
  const uiPath = join(dir, 'terminal-ui.json')
  if (regular(uiPath)) {
    try {
      const parsed = JSON.parse(readFileSync(uiPath, 'utf8'))
      if (parsed && Array.isArray(parsed.archivedChats) && parsed.archivedChats.includes(id)) {
        parsed.archivedChats = parsed.archivedChats.filter(entry => entry !== id)
        atomicWrite(uiPath, JSON.stringify(parsed) + '\n')
      }
    } catch { /* Ignore corrupt UI file during orphan delete. */ }
  }
  return { ok: true }
}

function codexDeleteOrphan(home, { id }) {
  if (typeof id !== 'string' || !UUID.test(id)) throw new Error('Invalid recovery delete request')
  const dir = join(home, '.codex')
  for (const section of ['sessions', 'archived_sessions']) {
    for (const path of codexRolloutPaths(join(dir, section))) {
      if (basename(path).match(filename)[1] === id) rmSync(path, { force: true })
    }
  }
  const indexPath = join(dir, 'session_index.jsonl')
  if (regular(indexPath)) {
    const keep = readCodexIndex(indexPath).filter(line => parseLine(line)?.id !== id)
    atomicWrite(indexPath, keep.length ? keep.join('\n') + '\n' : '')
  }
  const dbPath = files(dir).filter(entry => entry.isFile() && /^state_\d+\.sqlite$/.test(entry.name))
    .sort((a, b) => Number(b.name.match(/\d+/)[0]) - Number(a.name.match(/\d+/)[0]))[0]?.name
  if (dbPath) {
    try {
      withDatabase(join(dir, dbPath), 'delete', db => {
        const fields = new Set(db.prepare('PRAGMA table_info(threads)').all().map(r => r.name))
        if (fields.has('id')) db.prepare('DELETE FROM threads WHERE id = ?').run(id)
      })
    } catch { /* Best-effort SQLite cleanup. */ }
  }
  return { ok: true }
}

// Grok Build 2.x stores both terminal and ACP sessions in agent-host, keyed by UUID.
function grokProject(path) {
  if (typeof path !== 'string' || /\p{Cc}/u.test(path) || path.split('/').includes('..')) return null
  return projectOf(path)
}

function grokSessions(home, lookup) {
  const root = join(home, '.grok', 'agent-host', 'sessions')
  if (!realDirectory(root) || realpathSync(root) !== root) return []
  const ids = lookup ? [lookup] : files(root).filter(entry => entry.isDirectory()).map(entry => entry.name)
  const sessions = []
  for (const id of ids) {
    if (!UUID.test(id)) continue
    const dir = join(root, id)
    if (!realDirectory(dir)) continue
    const path = join(dir, 'meta.json')
    if (!regular(path) || lstatSync(path).size > 1024 * 1024) continue
    let meta
    try { meta = JSON.parse(readFileSync(path, 'utf8')) }
    catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) continue
      throw error
    }
    if (meta?.sessionId !== id || meta.schemaVersion !== 1) continue
    if (meta.workspacePaths == null) meta.workspacePaths = []
    if (!Array.isArray(meta.workspacePaths)) continue
    const project = grokProject(meta.workspacePaths[0])
    const title = typeof meta.title === 'string' ? meta.title : ''
    const updated = [meta.updatedAtMs, meta.createdAtMs].find(value =>
      Number.isFinite(value) && value > 0 && Number.isFinite(new Date(value).getTime())) ?? lstatSync(path).mtimeMs
    const row = { id, title, updated, project, archived: meta.isArchived === true }
    sessions.push({ dir, path, meta, row })
  }
  return sessions
}

function grokHistory(home, action, payload) {
  const { id, oldName, newName } = payload
  if (id != null && (typeof id !== 'string' || !UUID.test(id))) throw new Error('Invalid chat request')
  if (action === 'chat-times') return []
  const sessions = grokSessions(home, id)
  if (action === 'list') return sessions.filter(s => s.row.project).map(s => s.row)
  if (action === 'storage') {
    const items = sessions.map(({ dir, row }) => {
      const sizeBytes = files(dir).reduce((sum, item) =>
        sum + (item.isFile() ? lstatSync(join(dir, item.name)).size : 0), 0)
      return { id: row.id, project: row.project, title: row.title, sizeBytes, size: formatStorageBytes(sizeBytes),
        modified: new Date(row.updated).toISOString().slice(0, 16).replace('T', ' '), status: row.archived ? 'archived' : 'active' }
    }).sort((a, b) => b.sizeBytes - a.sizeBytes)
    const totalBytes = items.reduce((sum, item) => sum + item.sizeBytes, 0)
    return { items, count: items.length, totalBytes, totalSize: formatStorageBytes(totalBytes), backupSize: null }
  }
  if (action === 'diagnose') {
    const projects = new Set(payload.projects)
    return sessions.filter(s => !projects.has(s.row.project))
      .map(({ row }) => ({ kind: 'chat', id: row.id, title: row.title, updated: row.updated,
        reason: row.project ? 'missing-project' : 'empty-workspace', previousProject: row.project, suggestedProject: null }))
  }
  const recovering = action === 'recover' || action === 'recover-delete'
  if (recovering && (!UUID.test(id) || (action === 'recover' && !validProject(payload.project)))) {
    throw new Error('Invalid recovery request')
  }
  if (payload.expiredBefore) return 0
  let count = 0
  for (const { dir, path, meta, row } of sessions) {
    const secondary = (action === 'rename' || action === 'delete') && row.project !== oldName
    if (secondary) {
      if (!meta.workspacePaths.slice(1).some(value => grokProject(value) === oldName)) continue
    } else if (!recovering && row.project !== oldName) continue
    if (action === 'chat-title') meta.title = payload.title
    else if (action === 'chat-archive') meta.isArchived = payload.archived
    else if (action === 'recover') {
      const root = join(PROJECTS, payload.project)
      const others = meta.workspacePaths.slice(1).filter(grokProject).map(value =>
        grokProject(value) === row.project ? root + value.slice(join(PROJECTS, row.project).length) : value)
      meta.workspacePaths = [...new Set([root, ...others])]
    } else if (action === 'rename') {
      const root = join(PROJECTS, oldName)
      meta.workspacePaths = meta.workspacePaths.map(value =>
        grokProject(value) === oldName ? join(PROJECTS, newName) + value.slice(root.length) : value)
    } else if (secondary) {
      meta.workspacePaths = meta.workspacePaths.filter(value => grokProject(value) !== oldName)
    } else if (['chat-delete', 'delete', 'recover-delete'].includes(action)) {
      rmSync(dir, { recursive: true })
      count++
      continue
    } else throw new Error('Invalid history request')
    atomicWrite(path, JSON.stringify(meta) + '\n')
    count++
  }
  if (recovering && !count) throw new Error('Missing chat')
  return count
}

export function history(provider, action, payload = {}, home = process.env.HOME) {
  if (provider === 'grok' && ['storage', 'diagnose', 'recover', 'recover-delete', 'chat-times'].includes(action)) {
    return grokHistory(home, action, payload)
  }
  if (provider === 'codex' && action === 'relocate-home') return relocateCodexHome(home)
  if (action === 'diagnose' && ['antigravity', 'codex'].includes(provider)) {
    return provider === 'antigravity' ? agyDiagnose(home, payload?.projects) : codexDiagnose(home, payload?.projects)
  }
  if (action === 'recover' && ['antigravity', 'codex'].includes(provider)) {
    return provider === 'antigravity' ? agyRecover(home, payload || {}) : codexRecover(home, payload || {})
  }
  if (action === 'recover-delete' && ['antigravity', 'codex'].includes(provider)) {
    return provider === 'antigravity' ? agyDeleteOrphan(home, payload || {}) : codexDeleteOrphan(home, payload || {})
  }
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
  if ((!chat && !['list', 'rename', 'delete'].includes(action)) || !['antigravity', 'codex', 'grok'].includes(provider)) throw new Error('Invalid history request')
  if (chat && (typeof chat.id !== 'string' || !UUID.test(chat.id) ||
      (action === 'chat-title' && (typeof chat.title !== 'string' || !chat.title || chat.title.length > 120 || /\p{Cc}/u.test(chat.title))) ||
      (action === 'chat-archive' && typeof chat.archived !== 'boolean'))) throw new Error('Invalid chat request')
  if (action !== 'list' && (!validProject(payload.oldName) || (action === 'rename' && !validProject(payload.newName)))) {
    throw new Error('Invalid project history path')
  }
  const oldRoot = action === 'list' ? null : join(PROJECTS, payload.oldName)
  const newRoot = action === 'rename' ? join(PROJECTS, payload.newName) : null
  const lookup = action === 'list' && payload?.id
  if (lookup && !UUID.test(lookup)) throw new Error('Invalid chat request')
  if (provider === 'grok') return grokHistory(home, action, payload)
  const read = provider === 'antigravity' ? agyHistory : codexHistory
  return read(home, action, oldRoot, newRoot, chat, lookup)
}

export function formatStorageBytes(bytes) {
  const n = Number(bytes) || 0
  if (n >= 1024 ** 3) return `${(n / (1024 ** 3)).toFixed(2)} GB`
  if (n >= 1024 ** 2) return `${(n / (1024 ** 2)).toFixed(1)} MB`
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${Math.max(0, Math.round(n))} B`
}

export function codexConversations(home) {
  const dir = join(home, '.codex')
  const indexPath = join(dir, 'session_index.jsonl')
  const index = readCodexIndex(indexPath)
  const names = new Map(index.map(parseLine).filter(entry => entry && UUID.test(entry.id))
    .map(entry => [entry.id, entry.thread_name]))
  const dbPath = files(dir).filter(entry => entry.isFile() && /^state_\d+\.sqlite$/.test(entry.name))
    .sort((a, b) => Number(b.name.match(/\d+/)[0]) - Number(a.name.match(/\d+/)[0]))[0]?.name
  const metaById = new Map()
  if (dbPath) {
    try {
      withDatabase(join(dir, dbPath), 'list', db => {
        const fields = new Set(db.prepare('PRAGMA table_info(threads)').all().map(row => row.name))
        if (!fields.has('id') || !fields.has('cwd')) return
        const optional = ['title', 'name', 'updated_at_ms', 'updated_at', 'archived'].filter(f => fields.has(f))
        for (const row of db.prepare(`SELECT id, cwd, ${optional.join(', ') || 'id AS thread_id'} FROM threads`).all()) {
          if (UUID.test(row.id)) metaById.set(row.id, row)
        }
      })
    } catch { /* Fall back to rollout files only. */ }
  }
  const byId = new Map()
  for (const section of ['sessions', 'archived_sessions']) {
    for (const path of codexRolloutPaths(join(dir, section))) {
      const id = basename(path).match(filename)?.[1]
      if (!id) continue
      let size = 0
      let mtimeMs = 0
      try {
        const st = lstatSync(path)
        size = st.size || 0
        mtimeMs = st.mtimeMs || 0
      } catch { continue }
      const existing = byId.get(id)
      if (existing) {
        existing.sizeBytes += size
        if (mtimeMs > existing.mtimeMs) existing.mtimeMs = mtimeMs
        continue
      }
      const dbRow = metaById.get(id)
      let project = dbRow?.cwd ? projectOf(dbRow.cwd) : null
      if (!project) {
        const { line: firstLine } = readFirstLine(path)
        const meta = parseLine(firstLine)
        if (meta?.type === 'session_meta' && meta.payload?.cwd) project = projectOf(meta.payload.cwd)
      }
      const archived = Boolean(dbRow?.archived ?? (section === 'archived_sessions'))
      byId.set(id, {
        id,
        sizeBytes: size,
        mtimeMs,
        status: archived ? 'archived' : 'active',
        title: names.get(id) || dbRow?.name || dbRow?.title || '',
        project: project || null,
      })
    }
  }
  let totalBytes = 0
  const items = Array.from(byId.values())
    .sort((a, b) => b.sizeBytes - a.sizeBytes)
    .map(item => {
      totalBytes += item.sizeBytes
      const d = item.mtimeMs ? new Date(item.mtimeMs) : null
      const modified = d && !Number.isNaN(d.getTime())
        ? `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
        : ''
      return {
        id: item.id,
        size: formatStorageBytes(item.sizeBytes),
        sizeBytes: item.sizeBytes,
        modified,
        status: item.status,
        title: item.title,
        project: item.project,
      }
    })
  return {
    count: items.length,
    totalSize: formatStorageBytes(totalBytes),
    totalBytes,
    backupSize: null,
    items,
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [, , provider, action, payload] = process.argv
  process.stdout.write(JSON.stringify(history(provider, action, JSON.parse(payload))))
}
