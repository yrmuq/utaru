import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import '../terminal/ui/i18n.js'

test('the Russian catalog keeps the canonical English fallback for every entry', () => {
  const { parseCatalog, placeholders, translate } = globalThis.TerminalI18n
  const load = language => parseCatalog(readFileSync(new URL('../languages/' + language + '.ini', import.meta.url), 'utf8'))
  const english = load('English')
  const russian = load('Russian')

  assert.deepEqual(Object.keys(russian.entries), Object.keys(english.entries))
  for (const [id, entry] of Object.entries(english.entries)) {
    assert.equal(russian.entries[id].en, entry.en, 'English fallback for ' + id)
    assert.equal(placeholders(russian.entries[id].text), placeholders(entry.en), 'Placeholders for ' + id)
    assert.doesNotMatch(entry.text, /\p{Script=Cyrillic}/u, 'English translation for ' + id)
  }
  assert.equal(translate({ entries: { 44: { ...russian.entries[44], text: '' } } }, 44), english.entries[44].en)
})

test('scheduler failures do not use labels for elapsed time or tool actions', () => {
  const { parseCatalog, translate, errorId } = globalThis.TerminalI18n
  const en = parseCatalog(readFileSync(new URL('../languages/English.ini', import.meta.url), 'utf8'))
  assert.match(translate(en, errorId('UTR-255')), /timer duration/)
  for (const code of ['UTR-256', 'UTR-257', 'UTR-258']) assert.match(translate(en, errorId(code)), /scheduled message/)
  assert.equal(errorId('UTR-001'), 101)
  assert.equal(errorId('UTR-378'), 478)
  assert.match(translate(en, errorId('UTR-681')), /Build storage/)
  assert.match(translate(en, errorId('UTR-682')), /Build import/)
  assert.match(translate(en, errorId('UTR-690')), /starting/)
  assert.equal(errorId('ABC-255'), null)
})
