import { execFile } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const MAX_FILE_DIFF = 128 * 1024
const MAX_UNTRACKED_BYTES = 32 * 1024
const MAX_FILES = 200

async function git(cwd, args) {
  const { stdout } = await run('git', args, {
    cwd,
    timeout: 15_000,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
  })
  return stdout
}

function splitDiffByFile(raw) {
  const map = new Map()
  if (!raw) return map
  const chunks = raw.split(/(?=^diff --git )/m).filter(Boolean)
  for (const chunk of chunks) {
    const header = /^diff --git a\/(.+?) b\/(.+?)(?:\r?\n|$)/.exec(chunk)
    const file = header ? header[2] : null
    if (!file) continue
    const truncated = chunk.length > MAX_FILE_DIFF
    const text = truncated ? chunk.slice(0, MAX_FILE_DIFF) + '\n… (diff truncated)' : chunk
    map.set(file, { text, truncated })
  }
  return map
}

function countDiffLines(text) {
  let additions = 0
  let deletions = 0
  if (!text) return { additions, deletions }
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('+++') || line.startsWith('---')) continue
    if (line.startsWith('+')) additions++
    else if (line.startsWith('-')) deletions++
  }
  return { additions, deletions }
}

function untrackedPreview(cwd, relPath) {
  try {
    const full = join(cwd, relPath)
    const stat = lstatSync(full)
    if (!stat.isFile()) return { text: '', truncated: false }
    const buf = readFileSync(full)
    const slice = buf.subarray(0, MAX_UNTRACKED_BYTES)
    if (slice.includes(0)) return { text: `Binary file (${stat.size} bytes)`, truncated: false }
    const content = slice.toString('utf8')
    const lines = content.replace(/\r?\n$/, '').split(/\r?\n/)
    const truncated = buf.length > MAX_UNTRACKED_BYTES
    const body = lines.map(line => '+' + line).join('\n')
    const header = `diff --git a/${relPath} b/${relPath}\nnew file\n--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${lines.length} @@\n`
    return { text: header + body + (truncated ? '\n… (preview truncated)' : ''), truncated }
  } catch {
    return { text: '', truncated: false }
  }
}

export async function readProjectDiff(cwd) {
  try {
    const inside = (await git(cwd, ['rev-parse', '--is-inside-work-tree'])).trim()
    if (inside !== 'true') return { isGit: false, branch: '', files: [] }
  } catch {
    return { isGit: false, branch: '', files: [] }
  }
  let branch = ''
  try {
    branch = (await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()
  } catch { /* Detached or unborn HEAD */ }

  const [statusRaw, unstagedRaw, stagedRaw] = await Promise.all([
    git(cwd, ['status', '--porcelain=v1', '-uall', '-z']),
    git(cwd, ['diff', '--no-color', '--unified=3']).catch(() => ''),
    git(cwd, ['diff', '--cached', '--no-color', '--unified=3']).catch(() => ''),
  ])
  const unstagedMap = splitDiffByFile(unstagedRaw)
  const stagedMap = splitDiffByFile(stagedRaw)
  const tokens = statusRaw.split('\0')
  const files = []
  for (let i = 0; i < tokens.length && files.length < MAX_FILES; i++) {
    const entry = tokens[i]
    if (!entry || entry.length < 4) continue
    const x = entry[0]
    const y = entry[1]
    const relPath = entry.slice(3)
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') i++ // skip original path token
    const untracked = x === '?' && y === '?'
    const staged = !untracked && x !== ' '
    const unstaged = !untracked && y !== ' '
    const status = untracked ? '?' : (y !== ' ' ? y : x)
    const parts = []
    let truncated = false
    if (untracked) {
      const prev = untrackedPreview(cwd, relPath)
      if (prev.text) parts.push(prev.text)
      truncated = prev.truncated
    } else {
      if (stagedMap.has(relPath)) {
        const s = stagedMap.get(relPath)
        parts.push(s.text)
        truncated ||= s.truncated
      }
      if (unstagedMap.has(relPath)) {
        const u = unstagedMap.get(relPath)
        parts.push(u.text)
        truncated ||= u.truncated
      }
    }
    const diff = parts.join('\n')
    const { additions, deletions } = countDiffLines(diff)
    files.push({ path: relPath, status, staged, unstaged, untracked, additions, deletions, diff, truncated })
  }
  return { isGit: true, branch, files }
}

function parseSizeToBytes(raw) {
  const m = /^([0-9]+(?:\.[0-9]+)?)\s*(B|KB|MB|GB)$/i.exec(String(raw || '').trim())
  if (!m) return 0
  const n = Number(m[1])
  if (!Number.isFinite(n)) return 0
  const mult = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 }[m[2].toLowerCase()] || 1
  return Math.round(n * mult)
}

export function parseAgyConversations(raw) {
  const text = String(raw || '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').trim()
  const header = /Saved conversations:\s*(\d+)\s*\(total\s+([^)]+)\)/i.exec(text)
  const backups = /backup[s]?[^0-9]*([0-9]+(?:\.[0-9]+)?\s*(?:B|KB|MB|GB))/i.exec(text)
  const items = []
  for (const line of text.split(/\r?\n/)) {
    const m = /^([a-f0-9-]{36})\s+([0-9.]+\s*(?:B|KB|MB|GB))\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s+(\S+)\s*(.*)$/i.exec(line.trim())
    if (!m) continue
    items.push({ id: m[1], size: m[2], sizeBytes: parseSizeToBytes(m[2]), modified: m[3], status: m[4], title: m[5].trim() })
  }
  const totalSize = header ? header[2].trim() : null
  return {
    count: header ? Number(header[1]) : items.length,
    totalSize,
    totalBytes: totalSize ? parseSizeToBytes(totalSize) : items.reduce((sum, item) => sum + (item.sizeBytes || 0), 0),
    backupSize: backups ? backups[1].trim() : null,
    items,
    raw: text,
  }
}

export function readSwarmSnapshot(accountsDir, folder, chatId) {
  if (!accountsDir || !folder || !chatId) return null
  try {
    const brainDir = join(accountsDir, folder, '.gemini', 'antigravity-cli', 'brain', chatId)
    if (!existsSync(brainDir)) return null
    const candidates = [
      join(brainDir, 'swarm', 'overview.json'),
      join(brainDir, 'swarm.json'),
      join(brainDir, 'swarm_overview.json'),
    ]
    for (const file of candidates) {
      if (!existsSync(file)) continue
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      if (parsed && typeof parsed === 'object') return parsed
    }
    const swarmDir = join(brainDir, 'swarm')
    if (existsSync(swarmDir) && lstatSync(swarmDir).isDirectory()) {
      const files = readdirSync(swarmDir).filter(name => name.endsWith('.json')).slice(0, 20)
      if (files.length) return { files }
    }
  } catch { /* Swarm directory absent or unreadable. */ }
  return null
}
