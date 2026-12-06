import { chmodSync, closeSync, constants, copyFileSync, fchmodSync, fstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Fault } from './fault.mjs'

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

export function createChatTheme(directory, input) {
  const name = typeof input.name === 'string' ? input.name.trim().normalize('NFC') : ''
  if (!themeName.test(name) || Buffer.byteLength(name) > 251) {
    throw new Fault('UTR-370', 'Enter a theme name using letters, numbers, spaces, dots, dashes, underscores or parentheses.')
  }
  const colors = input.colors
  if (!colors || typeof colors !== 'object' || Object.keys(colors).length !== colorNames.size ||
      [...colorNames].some(key => typeof colors[key] !== 'string' || !/^#[0-9a-f]{6}$/i.test(colors[key]))) {
    throw new Fault('UTR-371', 'Choose a six-digit hexadecimal color for every theme field.')
  }
  const palette = Object.fromEntries([...colorNames].map(key => [key, colors[key].toLowerCase()]))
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
