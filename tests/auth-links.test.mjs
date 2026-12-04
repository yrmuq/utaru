import assert from 'node:assert/strict'
import { test } from 'node:test'
import '../terminal/ui/auth-text.js'

test('the login helper recognizes both providers without relying on prompt wording', () => {
  for (const url of [
    'https://accounts.google.com/o/oauth2/v2/auth?client_id=client',
    'https://auth.openai.com/codex/device',
  ]) {
    assert.equal(globalThis.TerminalAuthText.authorizationUrl([{ text: 'Open ' + url, y: 1 }]), url)
  }
})
