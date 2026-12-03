import { lstatSync } from 'node:fs'

export const PROJECTS = '/projects'
export const PROVIDERS = new Set(['antigravity', 'codex'])
export const AVATARS = ['fox', 'deer', 'bear', 'rabbit', 'panda', 'otter', 'owl', 'frog', 'dog', 'raccoon']
export const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

export function validProject(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 160 &&
    !name.startsWith('.') && !/[\\/\p{Cc}]/u.test(name)
}

export function projectPath(path, root) {
  return typeof path === 'string' && (path === root || path.startsWith(root + '/'))
}

export function realDirectory(path) {
  try {
    return lstatSync(path).isDirectory()
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}
