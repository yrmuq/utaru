import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createChatTheme,
  listBuiltInThemes,
  listChatFonts,
  listChatThemes,
  resolveThemeImagePath,
  seedChatFonts,
  themeColors,
  updateChatTheme,
  validChatTheme,
} from '../scripts/chat-appearance.mjs'

const colors = Object.fromEntries(themeColors.map(key => [key, '#1122aa']))
const builtInDir = new URL('../terminal/built-in-themes/', import.meta.url).pathname

test('loads packaged built-in INI themes with all fields and Silver background image', () => {
  const builtIns = listBuiltInThemes(builtInDir)
  assert.deepEqual(builtIns.map(item => [item.id, item.tone, item.mode]), [
    ['dark', 'Black', 'dark'],
    ['light', 'White', 'light'],
    ['silver', 'White', 'light'],
  ])
  for (const theme of builtIns) {
    assert.deepEqual(Object.keys(theme.colors), themeColors)
    assert.equal(theme.colors.warning, '#ff922b')
    assert.equal(theme.legacy, false)
  }
  const silver = builtIns.find(item => item.id === 'silver')
  assert.deepEqual(silver.backgroundImage, {
    file: 'silver.png',
    mode: 'stretch',
    url: '/theme-images/built-in/Silver/silver.png',
  })
  assert.ok(resolveThemeImagePath(builtInDir, 'Silver', 'silver.png'))
})

test('discovers fonts, partial new themes, legacy themes, and safe background images', t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-appearance-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const [packaged, fonts, themes] = ['packaged', 'fonts', 'themes'].map(name => join(root, name))
  for (const dir of [packaged, fonts, themes]) mkdirSync(dir)
  writeFileSync(join(packaged, 'Fira Code.woff2'), 'bundled')
  writeFileSync(join(packaged, 'JetBrains Mono.woff2'), 'bundled')
  writeFileSync(join(fonts, 'Fira Code.woff2'), 'user copy')
  seedChatFonts(packaged, fonts)
  assert.equal(readFileSync(join(fonts, 'Fira Code.woff2'), 'utf8'), 'user copy')
  assert.equal(readFileSync(join(fonts, 'JetBrains Mono.woff2'), 'utf8'), 'bundled')
  assert.deepEqual(listChatFonts(fonts, packaged), ['Fira Code.woff2', 'JetBrains Mono.woff2'])

  const builtIns = listBuiltInThemes(builtInDir)
  assert.deepEqual(listChatThemes(themes, builtIns), [])

  writeFileSync(join(fonts, 'Custom.OTF'), 'new font')
  symlinkSync(join(fonts, 'Custom.OTF'), join(fonts, 'Linked.otf'))
  mkdirSync(join(themes, 'Forest'))
  mkdirSync(join(themes, 'Modern'))
  mkdirSync(join(themes, 'Invalid'))
  mkdirSync(join(themes, 'Linked'))
  writeFileSync(join(themes, 'Forest', 'Forest.ini'), '\uFEFF# Interface\r\nbackground = #18232F\r\npanel = #202E38\r\ntext = #E0E0E0\r\n')
  writeFileSync(join(themes, 'Modern', 'bg.png'), Buffer.from('png'))
  writeFileSync(join(themes, 'Modern', 'Modern.ini'), 'theme = Black\nbackground = #101520\nlink = #aabbcc\nbuttons = #334455\nbackground_image = bg.png\nbackground_mode = tile\ninput = #223344\n')
  mkdirSync(join(themes, 'OutdatedAccent'))
  writeFileSync(join(themes, 'OutdatedAccent', 'OutdatedAccent.ini'), 'theme = Black\nbackground = #101520\nuser_message = #334455\ncontrols = #445566\naccent_old = #556677\n')
  writeFileSync(join(themes, 'Invalid', 'Invalid.ini'), 'background = url(//example.com)')
  symlinkSync(join(themes, 'Forest', 'Forest.ini'), join(themes, 'Linked', 'Linked.ini'))
  symlinkSync(join(themes, 'Modern', 'bg.png'), join(themes, 'Modern', 'link.png'))

  assert.deepEqual(listChatFonts(fonts, packaged), ['Custom.OTF', 'Fira Code.woff2', 'JetBrains Mono.woff2'])
  const found = listChatThemes(themes, builtIns)
  assert.equal(found.length, 3)
  const [forest, modern, outdated] = found
  assert.equal(forest.id, 'custom:Forest')
  assert.equal(forest.legacy, true)
  assert.equal(forest.colors.header, '#202e38')
  assert.equal(forest.colors.windows, '#202e38')
  assert.equal(forest.colors.light_text, '#e0e0e0')
  assert.equal(forest.colors.dark_text, '#222224')
  assert.equal(forest.colors.agent_message, '#18232f')

  assert.equal(outdated.id, 'custom:OutdatedAccent')
  assert.equal(outdated.legacy, true)
  assert.equal(outdated.colors.accent, '#334455')
  assert.equal(outdated.colors.buttons, '#445566')
  assert.equal(outdated.colors.link, '#556677')

  assert.equal(modern.id, 'custom:Modern')
  assert.equal(modern.legacy, false)
  assert.equal(modern.tone, 'Black')
  assert.equal(modern.mode, 'dark')
  assert.equal(modern.colors.link, '#aabbcc')
  assert.equal(modern.colors.buttons, '#334455')
  assert.equal(modern.colors.menu, '#334455')
  assert.equal(modern.colors.submenu, '#223344')
  assert.equal(modern.colors.agent_message, '#101520')
  assert.deepEqual(modern.backgroundImage, {
    file: 'bg.png',
    mode: 'tile',
    url: '/theme-images/custom/Modern/bg.png',
  })
  assert.ok(resolveThemeImagePath(themes, 'Modern', 'bg.png'))
  assert.equal(resolveThemeImagePath(themes, 'Modern', 'link.png'), null)

  assert.equal(validChatTheme('custom:Forest'), true)
  assert.equal(validChatTheme('custom:../Forest'), false)
})

test('writes a complete INI theme with theme line, tone, and optional uploaded image', t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-theme-create-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const builtIns = listBuiltInThemes(builtInDir)
  assert.throws(() => createChatTheme(root, { name: '../Other', tone: 'Black', colors }), { code: 'UTR-370' })
  assert.throws(() => createChatTheme(root, { name: 'Moon', colors }), { code: 'UTR-378' })
  assert.throws(() => createChatTheme(root, { name: 'Moon', tone: 'Black', colors: { ...colors, light_text: '#123' } }), { code: 'UTR-371' })

  const samplePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString('base64')
  const theme = createChatTheme(root, {
    name: ' Луна ',
    tone: 'White',
    colors,
    backgroundImage: { enabled: true, fileName: 'wall.png', mode: 'stretch', data: samplePng },
  })
  assert.equal(theme.id, 'custom:Луна')
  assert.equal(theme.tone, 'White')
  assert.equal(theme.mode, 'light')
  assert.deepEqual(listChatThemes(root, builtIns), [theme])
  const path = join(root, 'Луна', 'Луна.ini')
  const ini = readFileSync(path, 'utf8')
  assert.match(ini, /^theme = White\n/)
  assert.match(ini, /background_image = wall\.png\nbackground_mode = stretch\n/)
  assert.match(ini, /approval = #1122aa/)
  assert.throws(() => createChatTheme(root, { name: 'Луна', tone: 'Black', colors: { ...colors, light_text: '#000000' } }), { code: 'UTR-372' })
  assert.deepEqual(listChatThemes(root, builtIns), [theme])
})

test('migrates a legacy partial theme in place and preserves comments and identity', t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-theme-edit-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const builtIns = listBuiltInThemes(builtInDir)
  const name = 'Caf\u212b'
  const id = 'custom:' + name
  const folder = join(root, name)
  const file = join(folder, name + '.ini')
  mkdirSync(folder)
  writeFileSync(file, '\uFEFF# My palette\r\nBackground = #123456\r\npanel = #234567\r\nuser_message = #345678\r\ncontrols = #456789\r\naccent_old = #56789a\r\ntext = #d0d0d0\r\nmuted = #808080\r\n# Comment')
  symlinkSync(folder, join(root, 'Alias'))
  writeFileSync(join(folder, 'Alias.ini'), 'theme = Black\r\nbackground = #123456\nlink = #a4baff\n')
  mkdirSync(join(root, 'Linked'))
  symlinkSync(file, join(root, 'Linked', 'Linked.ini'))
  for (const invalid of ['dark', 'custom:../Outside', 'custom:Alias', 'custom:Linked', 'custom:Missing']) {
    assert.throws(() => updateChatTheme(root, { id: invalid, tone: 'Black', colors }), { code: 'UTR-375' })
  }
  assert.throws(() => updateChatTheme(root, { id, tone: 'Black', colors: {} }), { code: 'UTR-371' })

  const edited = updateChatTheme(root, { id, tone: 'Black', colors })
  assert.equal(edited.id, id)
  assert.equal(edited.legacy, false)
  assert.deepEqual(listChatThemes(root, builtIns), [edited])
  const content = readFileSync(file, 'utf8')
  assert.match(content, /^\uFEFFtheme = Black\r\n# My palette\r\nBackground = #1122aa\r\n# Comment\r\n/)
  assert.doesNotMatch(content, /^panel\s*=/im)
  assert.doesNotMatch(content, /^user_message\s*=/im)
  assert.doesNotMatch(content, /^text\s*=/im)
  assert.doesNotMatch(content, /^muted\s*=/im)
  assert.doesNotMatch(content, /^controls\s*=/im)
  assert.doesNotMatch(content, /^accent_old\s*=/im)
  assert.match(content, /light_text = #1122aa/)
  assert.match(content, /dark_muted = #1122aa/)
  assert.match(content, /buttons = #1122aa/)
  assert.match(content, /submenu = #1122aa/)
  assert.match(content, /link = #1122aa/)
  assert.match(content, /input = #1122aa\r\n$/)
})

test('applies per-surface auto text/muted ink and conditional agent border across themes', async () => {
  const vars = new Map()
  const attrs = new Set()
  const dataset = {}
  const prevWindow = globalThis.window
  const prevDoc = globalThis.document
  globalThis.document = {
    documentElement: {
      dataset,
      style: {
        setProperty(k, v) { vars.set(k, v) },
        removeProperty(k) { vars.delete(k) },
      },
      toggleAttribute(name, force) {
        if (force) attrs.add(name)
        else attrs.delete(name)
      },
      removeAttribute(name) { attrs.delete(name) },
    },
  }
  globalThis.window = {}
  try {
    await import('../terminal/ui/chat-theme.js?t=' + Date.now())
    const chatTheme = globalThis.window.UtaruChatTheme
    chatTheme.apply('custom:Mix', {
      mode: 'dark',
      colors: {
        ...colors,
        background: '#111319',
        agent_message: '#ffffff',
        accent: '#cfe0fc',
        light_text: '#e4e6ed',
        dark_text: '#20283a',
        light_muted: '#a2aab9',
        dark_muted: '#545d70',
        light_border: '#d6dce8',
        dark_border: '#283042',
      },
    })
    assert.equal(vars.get('--bar-fg'), '#e4e6ed')
    assert.equal(vars.get('--subtle'), '#a2aab9')
    assert.equal(vars.get('--contrast-outline'), '#d6dce8')
    assert.equal(vars.get('--agent-fg'), '#20283a')
    assert.equal(vars.get('--agent-muted'), '#545d70')
    assert.equal(vars.get('--agent-outline'), '#283042')
    assert.equal(vars.get('--utaru-accent-fg'), '#20283a')
    assert.equal(vars.get('--utaru-accent-outline'), '#283042')
    assert.equal(attrs.has('data-agent-bordered'), true)

    chatTheme.apply('custom:BorderlineSuccess', {
      mode: 'dark',
      colors: {
        ...colors,
        success: '#1b8a4b',
        light_text: '#e4e6ed',
        dark_text: '#20283a',
      },
    })
    assert.equal(vars.get('--ok-fg'), '#e4e6ed')

    chatTheme.apply('custom:LowContrastThemeText', {
      mode: 'dark',
      colors: {
        ...colors,
        success: '#22c55e',
        light_text: '#77dd99',
        dark_text: '#33aa55',
      },
    })
    assert.equal(vars.get('--ok-fg'), '#111319')

    chatTheme.apply('custom:Blend', {
      mode: 'dark',
      colors: {
        ...colors,
        background: '#111319',
        agent_message: '#111319',
      },
    })
    assert.equal(attrs.has('data-agent-bordered'), false)
  } finally {
    globalThis.window = prevWindow
    globalThis.document = prevDoc
  }
})

test('restores system theme light or dark palette on initial load from prefers-color-scheme', async () => {
  for (const prefersDark of [false, true]) {
    const vars = new Map()
    const dataset = {}
    const storage = new Map([
      ['utaru.chatTheme', 'auto'],
      ['utaru.chatThemeLight', 'silver'],
      ['utaru.chatThemeDark', 'custom:Midnight'],
      ['utaru.chatThemePaletteDark', JSON.stringify({
        id: 'custom:Midnight',
        mode: 'dark',
        colors: { ...colors, background: '#10141c', agent_message: '#10141c' },
      })],
    ])
    const prevWindow = globalThis.window
    const prevDoc = globalThis.document
    const prevStorage = globalThis.localStorage
    globalThis.localStorage = {
      getItem: k => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k),
    }
    globalThis.document = {
      documentElement: {
        dataset,
        style: {
          setProperty(k, v) { vars.set(k, v) },
          removeProperty(k) { vars.delete(k) },
        },
        toggleAttribute() {},
        removeAttribute() {},
      },
    }
    globalThis.window = { matchMedia: () => ({ matches: prefersDark }) }
    try {
      await import(`../terminal/ui/chat-theme.js?sys=${prefersDark}-${Date.now()}`)
      const chatTheme = globalThis.window.UtaruChatTheme
      assert.equal(chatTheme.initialTheme, 'auto')
      assert.equal(chatTheme.initialLightTheme, 'silver')
      assert.equal(chatTheme.initialDarkTheme, 'custom:Midnight')
      if (prefersDark) {
        assert.equal(dataset.webChatTheme, 'dark')
        assert.equal(dataset.theme, 'dark')
        assert.equal(vars.get('--terminal-bg'), '#10141c')
      } else {
        assert.equal(dataset.webChatTheme, 'silver')
        assert.equal(dataset.theme, 'light')
      }
    } finally {
      globalThis.window = prevWindow
      globalThis.document = prevDoc
      globalThis.localStorage = prevStorage
    }
  }
})
