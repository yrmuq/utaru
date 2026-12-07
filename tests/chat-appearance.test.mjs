import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createChatTheme, listChatFonts, listChatThemes, seedChatFonts, updateChatTheme, validChatTheme } from '../scripts/chat-appearance.mjs'

const colors = Object.fromEntries([
  'background', 'panel', 'menu', 'controls', 'selected', 'text', 'muted', 'accent', 'border', 'success', 'warning', 'error',
  'user_message', 'agent_message', 'code', 'input',
].map(key => [key, '#1122AA']))

test('discovers new fonts and folder-based themes while preserving user font files', t => {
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
  assert.deepEqual(listChatThemes(themes), [])

  writeFileSync(join(fonts, 'Custom.OTF'), 'new font')
  symlinkSync(join(fonts, 'Custom.OTF'), join(fonts, 'Linked.otf'))
  mkdirSync(join(themes, 'Forest'))
  mkdirSync(join(themes, 'Invalid'))
  mkdirSync(join(themes, 'Linked'))
  writeFileSync(join(themes, 'Forest', 'Forest.ini'), '\uFEFF# Interface\r\nbackground = #18232F\r\ntext = #E0E0E0\r\n')
  writeFileSync(join(themes, 'Invalid', 'Invalid.ini'), 'background = url(//example.com)')
  symlinkSync(join(themes, 'Forest', 'Forest.ini'), join(themes, 'Linked', 'Linked.ini'))
  assert.deepEqual(listChatFonts(fonts, packaged), ['Custom.OTF', 'Fira Code.woff2', 'JetBrains Mono.woff2'])
  assert.deepEqual(listChatThemes(themes), [
    { id: 'custom:Forest', name: 'Forest', colors: { background: '#18232f', text: '#e0e0e0' } },
  ])
  assert.equal(validChatTheme('custom:Forest'), true)
  assert.equal(validChatTheme('custom:../Forest'), false)
})

test('writes a complete INI theme and preserves folders with duplicate names', t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-theme-create-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  assert.throws(() => createChatTheme(root, { name: '../Other', colors }), { code: 'UTR-370' })
  assert.throws(() => createChatTheme(root, { name: 'Moon', colors: { ...colors, text: '#123' } }), { code: 'UTR-371' })
  const theme = createChatTheme(root, { name: ' Луна ', colors })
  assert.equal(theme.id, 'custom:Луна')
  assert.deepEqual(listChatThemes(root), [theme])
  const path = join(root, 'Луна', 'Луна.ini')
  assert.match(readFileSync(path, 'utf8'), /agent_message = #1122aa/)
  assert.throws(() => createChatTheme(root, { name: 'Луна', colors: { ...colors, text: '#000000' } }), { code: 'UTR-372' })
  assert.deepEqual(listChatThemes(root), [theme])
})

test('edits an existing partial theme in place and preserves its comments and identity', t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-theme-edit-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const name = 'Caf\u212b'
  const id = 'custom:' + name
  const folder = join(root, name)
  const file = join(folder, name + '.ini')
  mkdirSync(folder)
  writeFileSync(file, '\uFEFF# My palette\r\nBackground = #123456\r\n# Comment')
  symlinkSync(folder, join(root, 'Alias'))
  writeFileSync(join(folder, 'Alias.ini'), 'background = #123456\n')
  mkdirSync(join(root, 'Linked'))
  symlinkSync(file, join(root, 'Linked', 'Linked.ini'))
  for (const invalid of ['dark', 'custom:../Outside', 'custom:Alias', 'custom:Linked', 'custom:Missing']) {
    assert.throws(() => updateChatTheme(root, { id: invalid, colors }), { code: 'UTR-375' })
  }
  assert.throws(() => updateChatTheme(root, { id, colors: {} }), { code: 'UTR-371' })
  assert.match(readFileSync(file, 'utf8'), /#123456/)
  const edited = updateChatTheme(root, { id, colors })
  assert.equal(edited.id, id)
  assert.deepEqual(listChatThemes(root), [edited])
  assert.match(readFileSync(file, 'utf8'), /^\uFEFF# My palette\r\nBackground = #1122aa\r\n# Comment\r\n/)
  assert.match(readFileSync(file, 'utf8'), /input = #1122aa\r\n$/)
})
