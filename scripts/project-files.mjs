import { closeSync, constants, createReadStream, fstatSync, openSync } from 'node:fs'
import { extname } from 'node:path'
import { Fault } from './fault.mjs'
import { validProject } from './paths.mjs'
import { validUploadName } from './uploads.mjs'

const missing = () => new Fault('UTR-005', 'This page or asset could not be found.', 404)
const dirFlags = constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW
const types = new Map(Object.entries({
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  gif: 'image/gif', avif: 'image/avif', pdf: 'application/pdf',
}))
const text = /^(txt|md|mdx|csv|tsv|json|jsonl|xml|ya?ml|toml|ini|log|sql|[cm]?[jt]sx?|css|scss|py|rb|sh|rs|go|java|kt|c|h|cpp|hpp|php|vue|svelte|svg|jsx|diff|patch)$/i

// Resolve each component relative to a pinned directory, even during concurrent renames.
function openFile(root, parts) {
  if (!parts.length || parts.some(p => !validUploadName(p) || p.startsWith('.'))) throw missing()
  let fd
  try {
    fd = openSync(root, dirFlags)
    for (const [i, part] of parts.entries()) {
      const flags = i === parts.length - 1 ? constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK : dirFlags
      const next = openSync(`/proc/self/fd/${fd}/${part}`, flags)
      closeSync(fd)
      fd = next
    }
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1) throw missing()
    return { fd, size: stat.size }
  } catch {
    if (fd !== undefined) closeSync(fd)
    throw missing()
  }
}

function resolveFile(path, state, shared) {
  const [, kind, ...parts] = path.split('/')
  if (kind === 'shared') {
    // Old links resolve only inside public, never against the mount root.
    if (parts[0] === 'private') throw missing()
    if (parts[0] === 'public') parts.shift()
    return openFile(shared.exchange, parts)
  }
  let project = parts.shift()
  if (!validProject(project) || !parts.length) throw missing()
  try { state.project(project) }
  catch (error) {
    if (error.code !== 'UTR-014' || !project.trimEnd() || project === project.trimEnd()) throw missing()
    project = project.trimEnd()
    state.project(project)
  }
  return openFile(kind === 'projects' ? state.projects : shared.uploads.root, [project, ...parts])
}

export function projectFile(request, response, path, state, shared, options = {}) {
  const url = new URL(request.url, 'http://localhost')
  if (/%2f|%5c/i.test(url.pathname)) throw missing()
  const { fd, size } = resolveFile(path, state, shared)
  const name = path.split('/').at(-1)
  const ext = extname(name).slice(1).toLowerCase()
  response.setHeader('Cache-Control', 'private, no-store')
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  const download = options.download || url.searchParams.has('download')
  const raw = url.searchParams.has('raw')
  const source = request.headers['x-utaru-preview'] === 'source'
  if (!download && !source && ['htm', 'html'].includes(ext)) {
    closeSync(fd)
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'unsafe-inline' data:; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'self'; frame-src 'self' about:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    response.setHeader('Content-Type', 'text/html; charset=utf-8')
    response.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Utaru</title><style>body{margin:0}iframe{display:block;width:100%;height:100dvh;border:0}</style><script defer src="/ui/i18n.js"></script><script defer src="/ui/preview.js"></script><body><iframe sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>')
    return
  }
  if (!download && !raw && !source && ['md', 'markdown'].includes(ext)) {
    closeSync(fd)
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    response.setHeader('Content-Type', 'text/html; charset=utf-8')
    response.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Utaru</title><link rel="stylesheet" href="/md-preview.css"><script defer src="/vendor/marked.js"></script><script defer src="/vendor/purify.js"></script><script defer src="/ui/chat-theme.js"></script><script defer src="/ui/md-preview.js"></script><body><main id="md-app"></main>')
    return
  }
  const type = types.get(ext) || (text.test(ext) ? 'text/plain; charset=utf-8' : 'application/octet-stream')
  const attachment = download || source || type === 'application/octet-stream'
  response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'")
  response.setHeader('Content-Type', attachment ? 'application/octet-stream' : type)
  response.setHeader('Content-Disposition', (attachment ? 'attachment' : 'inline') + "; filename*=UTF-8''" +
    encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16)))
  response.setHeader('Content-Length', size)
  const stream = createReadStream(null, { fd, end: Math.max(0, size - 1) })
  stream.on('error', () => response.destroy())
  response.on('close', () => stream.destroy())
  stream.pipe(response)
}
