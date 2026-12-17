import { randomUUID } from 'node:crypto'
import { closeSync, constants, fchmodSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { Fault } from './fault.mjs'
import { validProject } from './paths.mjs'

const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
const imageMimeTypes = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

export function validUploadName(name) {
  return typeof name === 'string' && name.trim() && name !== '.' && name !== '..' &&
    Buffer.byteLength(name) <= 255 && !/[\\/\p{Cc}]/u.test(name)
}

function pathExists(path) {
  try { lstatSync(path); return true }
  catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

export function ensureDirectory(path, mode = 0o755) {
  const created = mkdirSync(path, { mode, recursive: true })
  const fd = openSync(path, directoryFlags)
  try { if (created) fchmodSync(fd, mode) }
  finally { closeSync(fd) }
  return path
}

function collisionName(name, index) {
  const suffix = ` (${index})`
  const extension = extname(name)
  let stem = extension ? name.slice(0, -extension.length) : name
  let tail = suffix + extension
  if (Buffer.byteLength(tail) >= 255) {
    stem = name
    tail = suffix
  }
  while (Buffer.byteLength(stem + tail) > 255) stem = Array.from(stem).slice(0, -1).join('')
  return stem + tail
}

const writeFault = () => new Fault('UTR-376', 'Could not save the attachment. Check the uploads directory and available disk space.', 503)

export class ProjectDirectories {
  constructor(root) {
    this.root = ensureDirectory(root)
  }

  path(project) {
    if (!validProject(project)) throw new Fault('UTR-013', 'Enter a valid project folder name.')
    return join(this.root, project)
  }

  exists(project) {
    return pathExists(this.path(project))
  }

  move({ action, id, oldName, newName }) {
    const source = this.path(oldName)
    if (!pathExists(source)) return
    const fd = openSync(source, directoryFlags)
    closeSync(fd)
    let target
    if (action === 'rename') target = this.path(newName)
    else {
      const archive = ensureDirectory(join(this.root, '.archive'), 0o700)
      target = join(ensureDirectory(join(archive, id), 0o700), oldName)
    }
    if (pathExists(target)) throw new Error('The project directory destination already exists.')
    renameSync(source, target)
  }
}

export class ProjectUploads extends ProjectDirectories {
  ensure(project) {
    try { return ensureDirectory(this.path(project)) }
    catch (error) {
      console.error('UTR-377', error.code)
      throw new Fault('UTR-377', 'Could not open the project uploads directory. Check its permissions.', 503)
    }
  }

  save(project, files) {
    const directory = this.ensure(project)
    let fd, parent
    const saved = []
    try {
      fd = openSync(directory, directoryFlags)
      parent = `/proc/self/fd/${fd}`
      for (const { name, bytes } of files) {
        if (!validUploadName(name)) throw new Fault('UTR-245', 'Enter a message or attach a supported file.')
        const stage = join(parent, '.utaru-' + randomUUID())
        const upload = openSync(stage, 'wx', 0o644)
        try {
          writeFileSync(upload, bytes)
          fchmodSync(upload, 0o644)
          for (let index = 1; ; index++) {
            const filename = index === 1 ? name : collisionName(name, index)
            const target = join(parent, filename)
            try { linkSync(stage, target) }
            catch (error) {
              if (error.code === 'EEXIST') continue
              throw error
            }
            saved.push(filename)
            break
          }
        } finally {
          closeSync(upload)
          unlinkSync(stage)
        }
      }
      return saved.map(filename => join(directory, filename))
    } catch (error) {
      for (const filename of saved) {
        try { unlinkSync(join(parent, filename)) } catch { /* Preserve the original storage error. */ }
      }
      if (error instanceof Fault) throw error
      console.error('UTR-376', error.code)
      throw writeFault()
    } finally { if (fd !== undefined) closeSync(fd) }
  }

  readImage(project, filename) {
    const type = validUploadName(filename) ? imageMimeTypes[extname(filename).toLowerCase()] : null
    if (!type) return null
    let dirFd, fileFd
    try {
      dirFd = openSync(this.path(project), directoryFlags)
      fileFd = openSync(`/proc/self/fd/${dirFd}/${filename}`, constants.O_RDONLY | constants.O_NOFOLLOW)
      const stat = fstatSync(fileFd)
      if (!stat.isFile() || stat.size <= 0 || stat.size > 6_000_000) return null
      return { bytes: readFileSync(fileFd), type }
    } catch (error) {
      if (['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES'].includes(error.code)) return null
      throw error
    } finally {
      if (fileFd !== undefined) closeSync(fileFd)
      if (dirFd !== undefined) closeSync(dirFd)
    }
  }
}
