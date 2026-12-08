import assert from 'node:assert/strict'
import { test } from 'node:test'
import { accountLoginMethod, loginChallenge, loginCode } from '../scripts/login-output.mjs'
import '../terminal/ui/auth-text.js'

test('the login helper recognizes both providers without relying on prompt wording', () => {
  for (const url of [
    'https://accounts.google.com/o/oauth2/v2/auth?client_id=client',
    'https://auth.openai.com/codex/device',
  ]) {
    assert.equal(globalThis.TerminalAuthText.authorizationUrl([{ text: 'Open ' + url, y: 1 }]), url)
  }
})

test('Utaru extracts only the provider challenge from the sign-in terminal', () => {
  const deviceUrl = 'https://auth.openai.com/codex/device'
  const devicePrompt = `Open this link\r\n\x1b[94m${deviceUrl}\x1b[0m\r\nEnter this one-time code\r\n\x1b[94mTEST-CODE\x1b[0m\r\n`
  assert.deepEqual(loginChallenge('codex', 'code', null, devicePrompt), { authUrl: deviceUrl, deviceCode: 'TEST-CODE' })
  const tmuxDevicePrompt = `1. Open this link\r\n   \x1b[94m${deviceUrl}\x1b[10;1H\x1b[39m2. Enter this one-time code\r\n   \x1b[94mQ79V-13Y6W\x1b[13;1H\x1b[90mContinue only if you started this login`
  assert.deepEqual(loginChallenge('codex', 'code', null, tmuxDevicePrompt), { authUrl: deviceUrl, deviceCode: 'Q79V-13Y6W' })
  assert.deepEqual(loginChallenge('codex', 'code', null, devicePrompt.replace('auth.openai.com', 'other.example')), {})
  assert.deepEqual(loginChallenge('codex', 'code', 'https://auth.openai.com/oauth/authorize?state=login', ''), {})
  const menu = 'Select login method:\x1b[K\r\n > 1. Google OAuth\x1b[K\x1b[12;3H\x1b[1K\x1b[C2. Use a Google Cloud project'
  assert.deepEqual(loginChallenge('antigravity', 'oauth', null, menu), { selectGoogle: true })
  assert.deepEqual(loginChallenge('antigravity', 'code', null, menu), {})
  const google = 'https://accounts.google.com/o/oauth2/auth?client_id=fixture&state=Abc_123'
  assert.deepEqual(loginChallenge('antigravity', 'code', null,
    `Open this link:\x1b[3;1H  ${google}\x1b[5;1HThen paste the authorization code`), { authUrl: google, input: 'code' })
  assert.deepEqual(loginChallenge('antigravity', 'oauth', null, `${menu}\r\n${google}\r\n`), { authUrl: google, input: 'code' })
})

test('the Utaru card uses Codex device authorization for both requests for browser sign-in and code sign-in', () => {
  assert.equal(accountLoginMethod('codex', 'utaru', 'oauth'), 'code')
  assert.equal(accountLoginMethod('codex', 'utaru', 'code'), 'code')
  assert.equal(accountLoginMethod('codex', 'cli', 'oauth'), 'oauth')
  assert.equal(accountLoginMethod('antigravity', 'utaru'), 'code')
  assert.equal(accountLoginMethod('antigravity', 'utaru', 'oauth'), 'oauth')
  assert.equal(accountLoginMethod('antigravity', 'cli'), 'oauth')
})

test('an authorization code extracted from a callback can only contain one safe token', () => {
  assert.equal(loginCode('http://localhost/?code=4%2Ffixture-value'), '4/fixture-value')
  assert.equal(loginCode('http://localhost/?code=first%0Asecond'), null)
  assert.equal(loginCode('http://localhost/?code=first&code=second'), null)
  assert.equal(loginCode('https://accounts.google.com/o/oauth2/auth?client_id=fixture'), null)
})
