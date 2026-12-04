import { execFileSync } from 'node:child_process'
import { Fault } from './fault.mjs'

const sharedGroup = 1000

export function assignAccess(path, previous, next) {
  const acl = '/usr/bin/setfacl'
  const tree = ['-R', '-P']
  const directories = [path, '-type', 'd', '-exec', acl]
  const grant = [`g:${sharedGroup}:rX`]
  const inherit = [`d:g:${sharedGroup}:rx`]
  if (next) {
    grant.push(`u:${next.uid}:rwX`)
    inherit.push(`d:u:${next.uid}:rwx`)
  }
  try {
    if (previous && previous.uid !== next?.uid) {
      // Revoke ownership as well as ACL entries so the old account cannot chmod its files.
      execFileSync('/usr/bin/find', [path, '-uid', String(previous.uid),
        '-exec', '/usr/bin/chown', '-h', String(sharedGroup), '--', '{}', '+'])
      execFileSync(acl, [...tree, '-x', `u:${previous.uid}`, '--', path])
      execFileSync('/usr/bin/find', [...directories, '-x', `d:u:${previous.uid}`, '--', '{}', '+'])
    }
    execFileSync(acl, [...tree, '-m', grant.join(','), '--', path])
    execFileSync('/usr/bin/find', [...directories, '-m', inherit.join(','), '--', '{}', '+'])
  } catch (error) {
    console.error('UTR-022', error.stderr?.toString() || error.message)
    throw new Fault('UTR-022', 'Could not set project access. The project filesystem must support access control lists.', 500)
  }
}
