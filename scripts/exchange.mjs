import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Fault } from './fault.mjs'
import { realDirectory } from './paths.mjs'
import { ensureDirectory, ProjectDirectories } from './uploads.mjs'

const exists = path => lstatSync(path, { throwIfNoEntry: false }) !== undefined
const imageExts = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif'])
export const privateAccess = ({ bot, privateFiles }) => !bot || privateFiles === true

// Each rename stays on the mount. A restart picks up only the remaining entries.
export function migrateExchange(root) {
  const marker = join(root, '.utaru-layout-v2')
  const publicDir = ensureDirectory(join(root, 'public'))
  const privateDir = ensureDirectory(join(root, 'private'), 0o710)
  if (!exists(marker)) {
    for (const name of readdirSync(root)) {
      if (name === 'public' || name === 'private') continue
      let target = join(publicDir, name)
      for (let i = 1; exists(target); i++) target = join(publicDir, name + ' (' + i + ')')
      renameSync(join(root, name), target)
    }
    writeFileSync(marker, '2\n', { flag: 'wx', mode: 0o600 })
  }
  return { publicDir, privateDir }
}

function applyPrivateTreeAcl(dir) {
  const acl = ['/usr/bin/setfacl', '-P', '-m']
  execFileSync('/usr/bin/find', [dir, '-xdev',
    '-type', 'd', '-exec', ...acl, 'u:1000:rwx,g:1000:rwx,o::---,d:u:1000:rwx,d:g:1000:rwx,d:o::---', '--', '{}', '+',
    '-o', '-type', 'f', '-links', '1', '-exec', ...acl, 'u:1000:rw,o::---', '--', '{}', '+'])
}

function applyPublicTreeAcl(dir) {
  const acl = ['/usr/bin/setfacl', '-P', '-m']
  execFileSync('/usr/bin/find', [dir, '-xdev',
    '-type', 'd', '-exec', ...acl, 'g:1000:rwx,d:g:1000:rwx', '--', '{}', '+',
    '-o', '-type', 'f', '-links', '1', '-exec', ...acl, 'g:1000:rw', '--', '{}', '+'])
}

export class PublicFiles extends ProjectDirectories {
  ensure(project) {
    try {
      if (!realDirectory(this.root)) throw Error()
      const dir = ensureDirectory(this.path(project), 0o775)
      if (process.getuid?.() === 0) {
        try { execFileSync('/usr/bin/setfacl', ['-P', '-m', 'g:1000:rwx,d:g:1000:rwx', '--', dir]) } catch { /* ignore */ }
      }
      return dir
    } catch {
      throw new Fault('UTR-655', 'Could not open the public project directory.', 503)
    }
  }

  repair(project) {
    if (!project) return
    try {
      if (!realDirectory(this.root)) return
      const dir = this.path(project)
      if (!realDirectory(dir)) return
      applyPublicTreeAcl(dir)
    } catch { /* Never interrupt chat or bot completion on public ACL refresh errors. */ }
  }

  saveImage(project, bytes, ext = 'png') {
    if (!project || !Buffer.isBuffer(bytes) || !bytes.length) return null
    const cleanExt = String(ext || 'png').toLowerCase().replace(/^\./, '')
    if (!imageExts.has(cleanExt)) return null
    try {
      const dir = this.ensure(project)
      const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 12)
      const name = `generated-${hash}.${cleanExt}`
      const target = join(dir, name)
      try {
        writeFileSync(target, bytes, { flag: 'wx', mode: 0o664 })
        if (process.getuid?.() === 0) {
          try { execFileSync('/usr/bin/setfacl', ['-P', '-m', 'g:1000:rw', '--', target]) } catch { /* ignore */ }
        }
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
      }
      return {
        name,
        path: `/shared/public/${project}/${name}`,
        url: `/shared/public/${encodeURIComponent(project)}/${encodeURIComponent(name)}`,
      }
    } catch {
      return null
    }
  }
}

export class PrivateFiles extends ProjectDirectories {
  ensure(project) {
    try {
      if (!realDirectory(this.root)) throw Error()
      return ensureDirectory(this.path(project), 0o770)
    } catch {
      throw new Fault('UTR-656', 'Could not open the private project directory.', 503)
    }
  }

  repair(project) {
    if (!project) return
    try {
      if (!realDirectory(this.root)) return
      const dir = this.path(project)
      if (!realDirectory(dir)) return
      applyPrivateTreeAcl(dir)
    } catch { /* Never interrupt chat or bot completion on private ACL refresh errors. */ }
  }
}

export function prepareExchange(root) {
  let layout
  try { layout = migrateExchange(root) }
  catch {
    throw new Fault('UTR-657', 'Could not migrate /shared. Check the public and private directories and mount permissions.', 503)
  }
  const { publicDir, privateDir } = layout
  const acl = ['/usr/bin/setfacl', '-P', '-m']
  try {
    // Host users can browse both parents. Landlock grants sessions only the allowed subdirectories.
    execFileSync('/usr/bin/setfacl', ['-P', '-m', 'g:1000:rx', '--', root])
    execFileSync('/usr/bin/setfacl', ['-P', '-m', 'u:1000:rx,g:1000:rx,o::---,d:u:1000:rwx,d:g:1000:rwx,d:o::---', '--', privateDir])
    execFileSync('/usr/bin/find', [privateDir, '-xdev', '-mindepth', '1', '-maxdepth', '1', '-type', 'd', '!', '-name', '.*',
      '-exec', ...acl, 'u:1000:rwx,g:1000:rwx,o::---,d:u:1000:rwx,d:g:1000:rwx,d:o::---', '--', '{}', '+'])
    // Grant host owner UID 1000 access to private files (even chmod 600 keys) without exposing them to other agent UIDs or others.
    for (const name of readdirSync(privateDir)) {
      if (name.startsWith('.')) continue
      const dir = join(privateDir, name)
      if (realDirectory(dir)) applyPrivateTreeAcl(dir)
    }
    applyPublicTreeAcl(publicDir)
  } catch {
    throw new Fault('UTR-655', 'Could not set shared file permissions.', 503)
  }
  return { exchange: publicDir, publicFiles: new PublicFiles(publicDir), privateFiles: new PrivateFiles(privateDir) }
}
