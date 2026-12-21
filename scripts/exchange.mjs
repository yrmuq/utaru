import { execFileSync } from 'node:child_process'
import { lstatSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Fault } from './fault.mjs'
import { realDirectory } from './paths.mjs'
import { ensureDirectory, ProjectDirectories } from './uploads.mjs'

const exists = path => lstatSync(path, { throwIfNoEntry: false }) !== undefined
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
    execFileSync('/usr/bin/find', [publicDir, '-xdev',
      '-type', 'd', '-exec', ...acl, 'g:1000:rwx,d:g:1000:rwx', '--', '{}', '+',
      '-o', '-type', 'f', '-links', '1', '-exec', ...acl, 'g:1000:rw', '--', '{}', '+'])
  } catch {
    throw new Fault('UTR-655', 'Could not set shared file permissions.', 503)
  }
  return { exchange: publicDir, privateFiles: new PrivateFiles(privateDir) }
}
