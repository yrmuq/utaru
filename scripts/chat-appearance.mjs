import { closeSync, constants, copyFileSync, fstatSync, openSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export const fontName = /^[\p{L}\p{N}][\p{L}\p{N} ._()-]*\.(?:woff2?|otf|ttf)$/iu
const themeName = /^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,79}$/u
const colorNames = new Set([
  'background', 'panel', 'controls', 'selected', 'text', 'muted', 'accent', 'border', 'success', 'warning', 'error',
  'user_message', 'agent_message', 'code', 'input',
])

export function validChatTheme(theme) {
  return ['dark', 'light', 'silver'].includes(theme) ||
    (typeof theme === 'string' && theme.startsWith('custom:') && themeName.test(theme.slice(7)))
}

function entries(directory) {
  try { return readdirSync(directory, { withFileTypes: true }) }
  catch (error) {
    if (['ENOENT', 'EACCES'].includes(error.code)) return []
    throw error
  }
}

export function seedChatFonts(packagedFonts, sharedFonts) {
  for (const entry of entries(packagedFonts)) {
    if (!entry.isFile() || !(fontName.test(entry.name) || entry.name.endsWith('-OFL.txt'))) continue
    try { copyFileSync(join(packagedFonts, entry.name), join(sharedFonts, entry.name), constants.COPYFILE_EXCL) }
    catch (error) {
      if (!['EEXIST', 'EACCES', 'EPERM', 'EROFS'].includes(error.code)) throw error
    }
  }
}

export function listChatFonts(...directories) {
  return [...new Set(directories.flatMap(directory => entries(directory)
    .filter(entry => entry.isFile() && fontName.test(entry.name)).map(entry => entry.name)))]
    .sort((a, b) => a.localeCompare(b))
}

function readTheme(path) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > 64 * 1024) return null
    const colors = {}
    for (const line of readFileSync(fd, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const text = line.trim()
      if (!text || text.startsWith('#')) continue
      const match = /^([a-z_]+)\s*=\s*(#[0-9a-f]{6})$/i.exec(text)
      if (!match || !colorNames.has(match[1].toLowerCase())) return null
      colors[match[1].toLowerCase()] = match[2].toLowerCase()
    }
    return colors.background ? colors : null
  } catch (error) {
    if (['ENOENT', 'EACCES', 'ELOOP', 'ENOTDIR'].includes(error.code)) return null
    throw error
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

export function listChatThemes(directory) {
  return entries(directory).flatMap(entry => {
    if (!entry.isDirectory() || !themeName.test(entry.name)) return []
    const colors = readTheme(join(directory, entry.name, entry.name + '.ini'))
    return colors ? [{ id: 'custom:' + entry.name, name: entry.name, colors }] : []
  }).sort((a, b) => a.name.localeCompare(b.name))
}
