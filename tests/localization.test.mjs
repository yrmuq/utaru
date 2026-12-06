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
