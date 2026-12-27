import { randomUUID } from 'node:crypto'
import { chmodSync, closeSync, constants, copyFileSync, fchmodSync, fchownSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { Fault } from './fault.mjs'

export const fontName = /^[\p{L}\p{N}][\p{L}\p{N} ._()-]*\.(?:woff2?|otf|ttf)$/iu
export const soundName = /^[\p{L}\p{N}][\p{L}\p{N} ._()-]*\.(?:wav|mp3|ogg|m4a|webm)$/iu
export const themeImageName = /^[\p{L}\p{N}][\p{L}\p{N} ._()-]*\.(?:png|jpe?g|webp|gif|avif)$/iu
export const soundCategories = ['done', 'attention', 'error']
export const themeColors = [
  'background', 'header', 'sidebar', 'windows', 'status', 'menu', 'submenu', 'buttons', 'selected',
  'light_text', 'dark_text', 'light_muted', 'dark_muted', 'accent', 'link',
  'border', 'light_border', 'dark_border', 'success', 'warning', 'error',
  'agent_message', 'approval', 'vault_approval', 'code', 'input',
]
export const builtInThemeNames = ['Dark', 'Light', 'Silver']
const soundSegment = /^[\p{L}\p{N}][\p{L}\p{N} ._()-]*$/u
const themeName = /^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,79}$/u
const colorNames = new Set(themeColors)
const hexColor = /^#[0-9a-f]{6}$/i
const iniEntry = /^([a-z_]+)\s*=\s*(.+)$/i
const imageLimit = 5 * 1024 * 1024

const fallbackDark = {
  background: '#111319', header: '#17191f', sidebar: '#17191f', windows: '#17191f', status: '#17191f',
  menu: '#1e2129', submenu: '#17191f', buttons: '#1e2129', selected: '#29303c',
  light_text: '#e4e6ed', dark_text: '#20283a', light_muted: '#a2aab9', dark_muted: '#545d70',
  accent: '#303e69', link: '#a4baff', border: '#343844', light_border: '#d6dce8', dark_border: '#283042',
  success: '#22c55e', warning: '#f59e0b', error: '#f38ba8',
  agent_message: '#1b242c', approval: '#1b242c', vault_approval: '#13283d', code: '#141d2a', input: '#17191f',
}

const fallbackLight = {
  background: '#fafbff', header: '#f1f3f8', sidebar: '#f1f3f8', windows: '#f1f3f8', status: '#f1f3f8',
  menu: '#e7eaf3', submenu: '#f1f3f8', buttons: '#e7eaf3', selected: '#dce5fc',
  light_text: '#e4e6ed', dark_text: '#20283a', light_muted: '#a2aab9', dark_muted: '#545d70',
  accent: '#cfe0fc', link: '#2e509c', border: '#c9d0df', light_border: '#d6dce8', dark_border: '#283042',
  success: '#22c55e', warning: '#87540d', error: '#a81e40',
  agent_message: '#ffffff', approval: '#ffffff', vault_approval: '#e8f4ff', code: '#edf2fb', input: '#ffffff',
}

export function validChatThemeChoice(theme) {
  return ['dark', 'light', 'silver'].includes(theme) ||
    (typeof theme === 'string' && theme.startsWith('custom:') && themeName.test(theme.slice(7)))
}

export function validChatTheme(theme) {
  return theme === 'auto' || validChatThemeChoice(theme)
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

function isDarkHex(hex) {
  const [r, g, b] = [1, 3, 5].map(offset => {
    const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.179
}

function normalizeTone(value, mode) {
  if (typeof value === 'string') {
    const clean = value.trim().toLowerCase()
    if (clean === 'black' || clean === 'dark') return 'Black'
    if (clean === 'white' || clean === 'light') return 'White'
  }
  if (typeof mode === 'string') {
    if (mode === 'dark') return 'Black'
    if (mode === 'light') return 'White'
  }
  return null
}

function safeThemeImageFile(folder, fileName) {
  if (!themeImageName.test(fileName)) return false
  try {
    return lstatSync(join(folder, fileName)).isFile()
  } catch {
    return false
  }
}

function resolvePalette(rawColors, tone, bases, legacy) {
  const base = tone === 'White' ? (bases?.light ?? fallbackLight) : (bases?.dark ?? fallbackDark)
  const resolved = {}
  const background = rawColors.background ?? base.background
  const input = rawColors.input ?? base.input
  const { legacyPanel, legacyUserMessage, legacyText, legacyMuted, legacyControls, legacyAccentOld, isLegacy } = legacy ?? {}
  const buttons = rawColors.buttons ?? legacyControls ?? base.buttons
  for (const field of themeColors) {
    if (field === 'accent' && isLegacy && !legacyUserMessage && !rawColors.buttons && rawColors.accent && !legacyAccentOld) {
      resolved[field] = base.accent
    } else if (field === 'accent' && legacyUserMessage) {
      resolved[field] = legacyUserMessage
    } else if (field === 'link' && legacyAccentOld) {
      resolved[field] = legacyAccentOld
    } else if (field === 'link' && !rawColors.link && isLegacy && rawColors.accent) {
      resolved[field] = rawColors.accent
    } else if (field === 'buttons' && !rawColors.buttons && legacyControls) {
      resolved[field] = legacyControls
    } else if (field === 'menu' && isLegacy && !rawColors.submenu && legacyControls) {
      resolved[field] = legacyControls
    } else if (field === 'submenu' && !rawColors.submenu && isLegacy && rawColors.menu) {
      resolved[field] = rawColors.menu
    } else if (field === 'light_text' && !rawColors.light_text && legacyText && tone === 'Black') {
      resolved[field] = legacyText
    } else if (field === 'dark_text' && !rawColors.dark_text && legacyText && tone === 'White') {
      resolved[field] = legacyText
    } else if (field === 'light_muted' && !rawColors.light_muted && legacyMuted && tone === 'Black') {
      resolved[field] = legacyMuted
    } else if (field === 'dark_muted' && !rawColors.dark_muted && legacyMuted && tone === 'White') {
      resolved[field] = legacyMuted
    } else if (rawColors[field]) {
      resolved[field] = rawColors[field]
    } else if (legacyPanel && ['header', 'sidebar', 'windows', 'status'].includes(field)) {
      resolved[field] = legacyPanel
    } else if (field === 'agent_message') {
      resolved[field] = background
    } else if (field === 'menu') {
      resolved[field] = buttons
    } else if (field === 'submenu') {
      resolved[field] = input
    } else {
      resolved[field] = base[field]
    }
  }
  return resolved
}

function readTheme(folder, fileName) {
  const path = join(folder, fileName)
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > 64 * 1024) return null
    const source = readFileSync(fd, 'utf8')
    const colors = {}
    let tone = null
    let legacyPanel = null
    let legacyUserMessage = null
    let legacyText = null
    let legacyMuted = null
    let legacyControls = null
    let legacyAccentOld = null
    let backgroundImage = null
    let backgroundMode = null
    for (const rawLine of source.replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const text = rawLine.trim()
      if (!text || text.startsWith('#')) continue
      const match = iniEntry.exec(text)
      if (!match) return null
      const key = match[1].toLowerCase()
      const value = match[2].trim()
      if (key === 'theme') {
        const parsed = normalizeTone(value)
        if (!parsed) return null
        tone = parsed
      } else if (key === 'background_image') {
        if (!themeImageName.test(value)) return null
        backgroundImage = value
      } else if (key === 'background_mode') {
        const clean = value.toLowerCase()
        if (clean !== 'stretch' && clean !== 'tile') return null
        backgroundMode = clean
      } else if (key === 'panel') {
        if (!hexColor.test(value)) return null
        legacyPanel = value.toLowerCase()
      } else if (key === 'user_message') {
        if (!hexColor.test(value)) return null
        legacyUserMessage = value.toLowerCase()
      } else if (key === 'text') {
        if (!hexColor.test(value)) return null
        legacyText = value.toLowerCase()
      } else if (key === 'muted') {
        if (!hexColor.test(value)) return null
        legacyMuted = value.toLowerCase()
      } else if (key === 'controls') {
        if (!hexColor.test(value)) return null
        legacyControls = value.toLowerCase()
      } else if (key === 'accent_old') {
        if (!hexColor.test(value)) return null
        legacyAccentOld = value.toLowerCase()
      } else if (colorNames.has(key)) {
        if (!hexColor.test(value)) return null
        colors[key] = value.toLowerCase()
      } else {
        return null
      }
    }
    if (!colors.background && !Object.keys(colors).length) return null
    const legacy = !tone || Boolean(legacyPanel) || Boolean(legacyUserMessage) || Boolean(legacyText) ||
      Boolean(legacyMuted) || Boolean(legacyControls) || Boolean(legacyAccentOld) || !colors.link
    const image = backgroundImage && safeThemeImageFile(folder, backgroundImage)
      ? { file: backgroundImage, mode: backgroundMode ?? 'stretch' }
      : null
    return {
      tone, legacy, legacyPanel, legacyUserMessage, legacyText, legacyMuted, legacyControls, legacyAccentOld,
      colors, backgroundImage: image, source, stat,
    }
  } catch (error) {
    if (['ENOENT', 'EACCES', 'ELOOP', 'ENOTDIR'].includes(error.code)) return null
    throw error
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function themeBases(builtIns) {
  if (!builtIns) return { dark: fallbackDark, light: fallbackLight }
  return {
    dark: builtIns.find(theme => theme.id === 'dark')?.colors ?? fallbackDark,
    light: builtIns.find(theme => theme.id === 'light')?.colors ?? fallbackLight,
  }
}

export function listBuiltInThemes(directory) {
  const result = []
  for (const name of builtInThemeNames) {
    const folder = join(directory, name)
    const theme = readTheme(folder, name + '.ini')
    if (!theme || theme.legacy) continue
    const id = name.toLowerCase()
    const mode = theme.tone === 'White' ? 'light' : 'dark'
    result.push({
      id,
      name,
      tone: theme.tone,
      mode,
      builtIn: true,
      legacy: false,
      colors: resolvePalette(theme.colors, theme.tone),
      backgroundImage: theme.backgroundImage
        ? { ...theme.backgroundImage, url: `/theme-images/built-in/${encodeURIComponent(name)}/${encodeURIComponent(theme.backgroundImage.file)}` }
        : null,
    })
  }
  return result
}

export function listChatThemes(directory, builtInThemes = null) {
  const bases = themeBases(builtInThemes)
  return entries(directory).flatMap(entry => {
    if (!entry.isDirectory() || !themeName.test(entry.name)) return []
    const folder = join(directory, entry.name)
    const theme = readTheme(folder, entry.name + '.ini')
    if (!theme) return []
    const effectiveTone = theme.tone ?? (isDarkHex(theme.colors.background ?? '#111319') ? 'Black' : 'White')
    const mode = effectiveTone === 'White' ? 'light' : 'dark'
    const encodedTheme = encodeURIComponent(entry.name)
    return [{
      id: 'custom:' + entry.name,
      name: entry.name,
      tone: theme.tone,
      mode,
      legacy: theme.legacy,
      colors: resolvePalette(theme.colors, effectiveTone, bases, {
        isLegacy: theme.legacy,
        legacyPanel: theme.legacyPanel,
        legacyUserMessage: theme.legacyUserMessage,
        legacyText: theme.legacyText,
        legacyMuted: theme.legacyMuted,
        legacyControls: theme.legacyControls,
        legacyAccentOld: theme.legacyAccentOld,
      }),
      backgroundImage: theme.backgroundImage
        ? { ...theme.backgroundImage, url: `/theme-images/custom/${encodedTheme}/${encodeURIComponent(theme.backgroundImage.file)}` }
        : null,
    }]
  }).sort((a, b) => a.name.localeCompare(b.name))
}

export function resolveThemeImagePath(directory, folderName, fileName) {
  if (!themeName.test(folderName) || !themeImageName.test(fileName)) return null
  const folder = join(directory, folderName)
  let folderFd, fileFd
  try {
    if (!lstatSync(folder).isDirectory()) return null
    folderFd = openSync(folder, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    fileFd = openSync(`/proc/self/fd/${folderFd}/${fileName}`, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fileFd)
    if (!stat.isFile() || stat.size > imageLimit) return null
    return { path: join(folder, fileName), ext: extname(fileName).toLowerCase() }
  } catch {
    return null
  } finally {
    if (fileFd !== undefined) closeSync(fileFd)
    if (folderFd !== undefined) closeSync(folderFd)
  }
}

function themePalette(colors) {
  const input = colors && typeof colors === 'object' ? { ...colors } : null
  if (!input || Object.keys(input).length !== colorNames.size ||
      [...colorNames].some(key => typeof input[key] !== 'string' || !hexColor.test(input[key]))) {
    throw new Fault('UTR-371', 'Choose a six-digit hexadecimal color for every theme field.')
  }
  return Object.fromEntries(themeColors.map(key => [key, input[key].toLowerCase()]))
}

function parseToneInput(input) {
  const tone = normalizeTone(input?.tone ?? input?.theme, input?.mode)
  if (!tone) throw new Fault('UTR-378', 'Choose whether the theme is Dark or Light.')
  return tone
}

function parseBackgroundInput(input) {
  const bg = input?.backgroundImage
  if (!bg || bg.enabled === false) return { enabled: false }
  const mode = typeof bg.mode === 'string' ? bg.mode.toLowerCase() : 'stretch'
  if (mode !== 'stretch' && mode !== 'tile') {
    throw new Fault('UTR-379', 'Choose how the background image should be displayed.')
  }
  const fileName = typeof bg.fileName === 'string' ? bg.fileName.trim() : typeof bg.file === 'string' ? bg.file.trim() : ''
  if (!themeImageName.test(fileName)) {
    throw new Fault('UTR-380', 'Choose a PNG, JPG, WEBP, GIF, or AVIF image file for the theme background.')
  }
  if (typeof bg.data === 'string' && bg.data.length > 0) {
    const cleanBase64 = bg.data.replace(/\s+/g, '')
    const bytes = Buffer.from(cleanBase64, 'base64')
    if (!bytes.length || bytes.length > imageLimit) {
      throw new Fault('UTR-381', 'Theme background images must be 5 MB or smaller.')
    }
    return { enabled: true, fileName, mode, bytes }
  }
  return { enabled: true, fileName, mode, bytes: null }
}

function writeAtomicInFolder(folderFd, fileName, content, uid, mode = 0o644) {
  const basePath = `/proc/self/fd/${folderFd}`
  const target = join(basePath, fileName)
  const temp = join(basePath, '.utaru-' + randomUUID())
  let fd
  try {
    fd = openSync(temp, 'wx', 0o600)
    writeFileSync(fd, content)
    const stat = fstatSync(fd)
    if (uid !== undefined && (stat.uid !== uid.uid || stat.gid !== uid.gid)) fchownSync(fd, uid.uid, uid.gid)
    fchmodSync(fd, mode)
    renameSync(temp, target)
  } catch (error) {
    try { unlinkSync(temp) } catch { /* Ignore leftover temp cleanup error. */ }
    throw error
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function serializeNewIni(tone, palette, backgroundImage) {
  const lines = [`theme = ${tone}`]
  for (const field of themeColors) {
    lines.push(`${field} = ${palette[field]}`)
    if (field === 'background' && backgroundImage?.enabled) {
      lines.push(`background_image = ${backgroundImage.fileName}`)
      lines.push(`background_mode = ${backgroundImage.mode}`)
    }
  }
  return lines.join('\n') + '\n'
}

export function createChatTheme(directory, input) {
  const name = typeof input.name === 'string' ? input.name.trim().normalize('NFC') : ''
  if (!themeName.test(name) || Buffer.byteLength(name) > 251) {
    throw new Fault('UTR-370', 'Enter a theme name using letters, numbers, spaces, dots, dashes, underscores or parentheses.')
  }
  const tone = parseToneInput(input)
  const palette = themePalette(input.colors)
  const bg = parseBackgroundInput(input)
  if (bg.enabled && !bg.bytes) {
    throw new Fault('UTR-380', 'Choose a PNG, JPG, WEBP, GIF, or AVIF image file for the theme background.')
  }
  const folder = join(directory, name)
  const file = join(folder, name + '.ini')
  const imagePath = bg.enabled ? join(folder, bg.fileName) : null
  let created = false
  let fd
  let imageFd
  try {
    mkdirSync(folder, { mode: 0o755 })
    created = true
    chmodSync(folder, 0o755)
    if (bg.enabled) {
      imageFd = openSync(imagePath, 'wx', 0o644)
      fchmodSync(imageFd, 0o644)
      writeFileSync(imageFd, bg.bytes)
    }
    fd = openSync(file, 'wx', 0o644)
    fchmodSync(fd, 0o644)
    writeFileSync(fd, serializeNewIni(tone, palette, bg))
  } catch (error) {
    if (!created && error.code === 'EEXIST') throw new Fault('UTR-372', 'A theme already uses this name.', 409)
    if (error instanceof Fault) throw error
    if (fd !== undefined) {
      try { unlinkSync(file) } catch { /* Leave an inaccessible file for the volume owner. */ }
    }
    if (imageFd !== undefined) {
      try { unlinkSync(imagePath) } catch { /* Leave cleanup errors untouched. */ }
    }
    if (created) {
      try { rmdirSync(folder) } catch { /* Keep files added independently to the folder. */ }
    }
    console.error('UTR-373', error.code)
    throw new Fault('UTR-373', 'Could not write the theme to the themes directory. Check its permissions.', 503)
  } finally {
    if (imageFd !== undefined) closeSync(imageFd)
    if (fd !== undefined) closeSync(fd)
  }
  return {
    id: 'custom:' + name,
    name,
    tone,
    mode: tone === 'White' ? 'light' : 'dark',
    legacy: false,
    colors: palette,
    backgroundImage: bg.enabled
      ? { file: bg.fileName, mode: bg.mode, url: `/theme-images/custom/${encodeURIComponent(name)}/${encodeURIComponent(bg.fileName)}` }
      : null,
  }
}

export function updateChatTheme(directory, input) {
  const { id, colors } = input
  const missing = () => new Fault('UTR-375', 'This custom theme could not be found or read. Refresh the theme list.', 404)
  if (typeof id !== 'string' || !id.startsWith('custom:') || !validChatTheme(id)) throw missing()
  const name = id.slice(7)
  if (Buffer.byteLength(name) > 251) throw missing()
  const tone = parseToneInput(input)
  const palette = themePalette(colors)
  const bg = parseBackgroundInput(input)
  let folder
  let resolvedBg = null
  try {
    // Keep writes inside the opened theme directory even if its path is replaced.
    folder = openSync(join(directory, name), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    const basePath = `/proc/self/fd/${folder}`
    const fileName = name + '.ini'
    const theme = readTheme(basePath, fileName)
    if (!theme) throw missing()

    if (bg.enabled) {
      if (bg.bytes) {
        writeAtomicInFolder(folder, bg.fileName, bg.bytes, theme.stat, 0o644)
      } else if (!safeThemeImageFile(basePath, bg.fileName)) {
        throw new Fault('UTR-380', 'Choose a PNG, JPG, WEBP, GIF, or AVIF image file for the theme background.')
      }
      resolvedBg = {
        file: bg.fileName,
        mode: bg.mode,
        url: `/theme-images/custom/${encodeURIComponent(name)}/${encodeURIComponent(bg.fileName)}`,
      }
    }

    const bom = theme.source.startsWith('\uFEFF') ? '\uFEFF' : ''
    const eol = theme.source.includes('\r\n') ? '\r\n' : '\n'
    const rawLines = theme.source.replace(/^\uFEFF/, '').split(/\r?\n/)
    const seen = new Set()
    let hasThemeLine = false
    let hasBgImage = false
    let hasBgMode = false
    const updatedLines = []
    for (const line of rawLines) {
      const match = iniEntry.exec(line.trim())
      if (!match) {
        updatedLines.push(line)
        continue
      }
      const key = match[1].toLowerCase()
      if (['panel', 'user_message', 'text', 'muted', 'controls', 'accent_old'].includes(key)) continue
      if (key === 'theme') {
        if (!hasThemeLine) {
          updatedLines.push(`theme = ${tone}`)
          hasThemeLine = true
        }
        continue
      }
      if (key === 'background_image') {
        if (bg.enabled && !hasBgImage) {
          updatedLines.push(`background_image = ${bg.fileName}`)
          hasBgImage = true
        }
        continue
      }
      if (key === 'background_mode') {
        if (bg.enabled && !hasBgMode) {
          updatedLines.push(`background_mode = ${bg.mode}`)
          hasBgMode = true
        }
        continue
      }
      if (colorNames.has(key)) {
        seen.add(key)
        updatedLines.push(line.replace(/#[0-9a-f]{6}/i, palette[key]))
      } else {
        updatedLines.push(line)
      }
    }

    if (!hasThemeLine) updatedLines.unshift(`theme = ${tone}`)
    const extra = []
    if (bg.enabled && !hasBgImage) extra.push(`background_image = ${bg.fileName}`)
    if (bg.enabled && !hasBgMode) extra.push(`background_mode = ${bg.mode}`)
    for (const field of themeColors) {
      if (!seen.has(field)) extra.push(`${field} = ${palette[field]}`)
    }
    let body = updatedLines.join(eol)
    if (extra.length) {
      body = (body.endsWith(eol) ? body : body + eol) + extra.join(eol) + eol
    } else if (!body.endsWith(eol)) {
      body += eol
    }
    writeAtomicInFolder(folder, fileName, bom + body, theme.stat, theme.stat.mode & 0o777)
  } catch (error) {
    if (error instanceof Fault) throw error
    if (folder === undefined && ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) throw missing()
    console.error('UTR-373', error.code)
    throw new Fault('UTR-373', 'Could not write the theme to the themes directory. Check its permissions.', 503)
  } finally {
    if (folder !== undefined) closeSync(folder)
  }
  return {
    id,
    name,
    tone,
    mode: tone === 'White' ? 'light' : 'dark',
    legacy: false,
    colors: palette,
    backgroundImage: resolvedBg,
  }
}
