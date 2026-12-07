import { randomUUID } from 'node:crypto'
import { chmodSync, closeSync, constants, copyFileSync, fchmodSync, fchownSync, fstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Fault } from './fault.mjs'

export const fontName = /^[\p{L}\p{N}][\p{L}\p{N} ._()-]*\.(?:woff2?|otf|ttf)$/iu
export const soundName = /^[\p{L}\p{N}][\p{L}\p{N} ._()-]*\.(?:wav|mp3|ogg|m4a|webm)$/iu
export const soundCategories = ['done', 'attention', 'error']
const soundSegment = /^[\p{L}\p{N}][\p{L}\p{N} ._()-]*$/u
const themeName = /^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,79}$/u
const colorLine = /^([a-z_]+)\s*=\s*(#[0-9a-f]{6})$/i
const colorNames = new Set([
  'background', 'panel', 'menu', 'controls', 'selected', 'text', 'muted', 'accent', 'border', 'success', 'warning', 'error',
  'user_message', 'agent_message', 'code', 'input',
])

export function validChatTheme(theme) {
  return ['dark', 'light', 'silver'].includes(theme) ||
    (typeof theme === 'string' && theme.startsWith('custom:') && themeName.test(theme.slice(7)))
}

export function validSoundPath(sound) {
  if (typeof sound !== 'string' || !sound || sound.includes('..') || sound.startsWith('/')) return false
  const parts = sound.split('/')
  if (parts.length > 4) return false
  return parts.slice(0, -1).every(part => soundSegment.test(part)) && soundName.test(parts[parts.length - 1])
}

export function validSoundChoice(sound) {
  return sound === 'none' || validSoundPath(sound)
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

function listFiles(pattern, ...directories) {
  return [...new Set(directories.flatMap(directory => entries(directory)
    .filter(entry => entry.isFile() && pattern.test(entry.name)).map(entry => entry.name)))]
    .sort((a, b) => a.localeCompare(b))
}

export function listChatFonts(...directories) {
  return listFiles(fontName, ...directories)
}

export function listChatSounds(...directories) {
  return listFiles(soundName, ...directories)
}

export function listNotificationSounds(directory) {
  return Object.fromEntries(soundCategories.map(category => [
    category,
    listFiles(soundName, join(directory, 'notifications', category)).map(file => `notifications/${category}/${file}`),
  ]))
}

function readTheme(path) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > 64 * 1024) return null
    const source = readFileSync(fd, 'utf8')
    const colors = {}
    for (const line of source.split(/\r?\n/)) {
      const text = line.trim()
      if (!text || text.startsWith('#')) continue
      const match = colorLine.exec(text)
      if (!match || !colorNames.has(match[1].toLowerCase())) return null
      colors[match[1].toLowerCase()] = match[2].toLowerCase()
    }
    return colors.background ? { colors, source, stat } : null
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
    const theme = readTheme(join(directory, entry.name, entry.name + '.ini'))
    return theme ? [{ id: 'custom:' + entry.name, name: entry.name, colors: theme.colors }] : []
  }).sort((a, b) => a.name.localeCompare(b.name))
}

function themePalette(colors) {
  const input = colors && typeof colors === 'object' ? { ...colors } : null
  if (input && input.menu === undefined && typeof input.panel === 'string') input.menu = input.panel
  if (!input || Object.keys(input).length !== colorNames.size ||
      [...colorNames].some(key => typeof input[key] !== 'string' || !/^#[0-9a-f]{6}$/i.test(input[key]))) {
    throw new Fault('UTR-371', 'Choose a six-digit hexadecimal color for every theme field.')
  }
  return Object.fromEntries([...colorNames].map(key => [key, input[key].toLowerCase()]))
}

export function createChatTheme(directory, input) {
  const name = typeof input.name === 'string' ? input.name.trim().normalize('NFC') : ''
  if (!themeName.test(name) || Buffer.byteLength(name) > 251) {
    throw new Fault('UTR-370', 'Enter a theme name using letters, numbers, spaces, dots, dashes, underscores or parentheses.')
  }
  const palette = themePalette(input.colors)
  const text = Object.entries(palette).map(([field, color]) => field + ' = ' + color).join('\n')
  const folder = join(directory, name)
  const file = join(folder, name + '.ini')
  let created = false
  let fd
  try {
    mkdirSync(folder, { mode: 0o755 })
    created = true
    chmodSync(folder, 0o755)
    fd = openSync(file, 'wx', 0o644)
    fchmodSync(fd, 0o644)
    writeFileSync(fd, '# Utaru chat theme\n' + text + '\n')
  } catch (error) {
    if (!created && error.code === 'EEXIST') throw new Fault('UTR-372', 'A theme already uses this name.', 409)
    if (fd !== undefined) {
      try { unlinkSync(file) } catch { /* Leave an inaccessible file for the volume owner. */ }
    }
    if (created) {
      try { rmdirSync(folder) } catch { /* Keep files added independently to the folder. */ }
    }
    console.error('UTR-373', error.code)
    throw new Fault('UTR-373', 'Could not write the theme to the themes directory. Check its permissions.', 503)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
  return { id: 'custom:' + name, name, colors: palette }
}

export function updateChatTheme(directory, { id, colors }) {
  const missing = () => new Fault('UTR-375', 'This custom theme could not be found or read. Refresh the theme list.', 404)
  if (typeof id !== 'string' || !id.startsWith('custom:') || !validChatTheme(id)) throw missing()
  const name = id.slice(7)
  if (Buffer.byteLength(name) > 251) throw missing()
  const palette = themePalette(colors)
  let folder, fd, temp
  try {
    // Keep the write inside the opened theme directory even if its path is replaced.
    folder = openSync(join(directory, name), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    const path = `/proc/self/fd/${folder}`
    const file = join(path, name + '.ini')
    const theme = readTheme(file)
    if (!theme) throw missing()
    const eol = theme.source.includes('\r\n') ? '\r\n' : '\n'
    const updated = theme.source.split(/\r?\n/).map(line => {
      const match = colorLine.exec(line.trim())
      return match ? line.replace(/#[0-9a-f]{6}/i, palette[match[1].toLowerCase()]) : line
    }).join(eol)
    const added = Object.entries(palette).filter(([field]) => !Object.hasOwn(theme.colors, field))
    const content = added.length ? (updated.endsWith(eol) ? updated : updated + eol) +
      added.map(([field, color]) => field + ' = ' + color).join(eol) + eol : updated
    temp = join(path, '.utaru-' + randomUUID())
    fd = openSync(temp, 'wx', 0o600)
    writeFileSync(fd, content)
    const stat = fstatSync(fd)
    if (stat.uid !== theme.stat.uid || stat.gid !== theme.stat.gid) fchownSync(fd, theme.stat.uid, theme.stat.gid)
    fchmodSync(fd, theme.stat.mode & 0o777)
    renameSync(temp, file)
    temp = undefined
  } catch (error) {
    if (error instanceof Fault) throw error
    if (folder === undefined && ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) throw missing()
    console.error('UTR-373', error.code)
    throw new Fault('UTR-373', 'Could not write the theme to the themes directory. Check its permissions.', 503)
  } finally {
    if (fd !== undefined) {
      closeSync(fd)
      if (temp) {
        try { unlinkSync(temp) } catch { /* Leave an inaccessible file for the volume owner. */ }
      }
    }
    if (folder !== undefined) closeSync(folder)
  }
  return { id, name, colors: palette }
}
