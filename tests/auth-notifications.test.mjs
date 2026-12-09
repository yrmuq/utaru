import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { Auth, generateTotpCode } from '../scripts/auth.mjs'
import { Notifications } from '../scripts/notifications.mjs'

function mockRequest({ headers = {}, encrypted = false, remoteAddress = '127.0.0.1' } = {}) {
  return { headers, socket: { encrypted, remoteAddress } }
}

test('Auth setup, login, brute-force lockout, TOTP 2FA, recovery codes, and device tokens', async () => {
  const db = new DatabaseSync(':memory:')
  const auth = new Auth(db)

  assert.equal(auth.setupRequired(), true)
  await assert.rejects(() => auth.setup({ username: 'admin', password: 'short' }, mockRequest()), { code: 'UTR-551' })

  const setup = await auth.setup(
    { username: 'owner', password: 'correct-horse-battery' },
    mockRequest({ headers: { 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.10' } }),
  )
  assert.equal(setup.ok, true)
  assert.match(setup.cookie, /^utaru_session=.*; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/)
  assert.equal(auth.setupRequired(), false)

  // Brute-force lockout after 5 wrong attempts from the same forwarded client IP.
  const attackerReq = mockRequest({ headers: { 'x-forwarded-for': '198.51.100.7' } })
  for (let i = 0; i < 5; i++) {
    await assert.rejects(() => auth.login({ username: 'owner', password: 'wrong-password' }, attackerReq), { code: 'UTR-553' })
  }
  await assert.rejects(() => auth.login({ username: 'owner', password: 'correct-horse-battery' }, attackerReq), { code: 'UTR-554' })

  // Legitimate login from another IP succeeds and sets session cookie.
  const legReq = mockRequest({ headers: { 'x-forwarded-for': '198.51.100.99' } })
  const cookieLogin = await auth.login({ username: 'owner', password: 'correct-horse-battery' }, legReq)
  const rawCookie = cookieLogin.cookie.split(';')[0]
  const ctx = auth.authenticate(mockRequest({ headers: { cookie: rawCookie } }))
  assert.equal(ctx.kind, 'cookie')

  // Enable TOTP 2FA.
  const begin = await auth.beginTotp('correct-horse-battery')
  assert.match(begin.qrSvg, /^<svg[^>]*>.*<\/svg>$/)
  assert.ok(begin.otpauthUri.startsWith('otpauth://totp/Utaru:owner?'))
  const step = Math.floor(Date.now() / 30_000)
  const validCode = generateTotpCode(begin.secret, step)
  const enabled = auth.enableTotp(validCode)
  assert.equal(enabled.totpEnabled, true)
  assert.equal(enabled.recoveryCodes.length, 8)

  // Login without code requests 2FA, replay of same step fails, recovery code works once.
  await assert.rejects(() => auth.login({ username: 'owner', password: 'correct-horse-battery' }, legReq), { code: 'UTR-552' })
  await assert.rejects(() => auth.login({ username: 'owner', password: 'correct-horse-battery', code: validCode }, legReq), { code: 'UTR-553' })

  const devLogin = await auth.login({
    username: 'owner',
    password: 'correct-horse-battery',
    code: enabled.recoveryCodes[0],
    mode: 'device',
    deviceName: 'Pixel 9',
    platform: 'android',
  }, legReq)
  assert.ok(devLogin.device.token.startsWith('utd_'))
  const devCtx = auth.authenticate(mockRequest({ headers: { authorization: 'Bearer ' + devLogin.device.token } }))
  assert.equal(devCtx.kind, 'device')

  // Used recovery code cannot be reused.
  await assert.rejects(() => auth.login({
    username: 'owner',
    password: 'correct-horse-battery',
    code: enabled.recoveryCodes[0],
  }, legReq), { code: 'UTR-553' })

  // Exchange device token for WebView cookie session and revoke device.
  const exchanged = auth.exchangeDeviceForSession(devCtx.device, legReq)
  assert.ok(exchanged.cookie.startsWith('utaru_session='))
  auth.revokeDevice(devLogin.device.id)
  assert.equal(auth.authenticate(mockRequest({ headers: { authorization: 'Bearer ' + devLogin.device.token } })), null)
  db.close()
})

test('Notifications enforce short vs full formatting and isolate Firebase secrets', async () => {
  const db = new DatabaseSync(':memory:')
  const auth = new Auth(db)
  const notifications = new Notifications(db, auth)
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' })

  const saved = notifications.update({
    enabled: true,
    channel: 'ntfy',
    detailLevel: 'short',
    language: 'ru',
    onlyWhenAway: true,
    firebase: {
      serviceAccountJson: JSON.stringify({
        type: 'service_account',
        project_id: 'demo-proj',
        client_email: 'fcm@demo-proj.iam.gserviceaccount.com',
        private_key: privatePem,
      }),
      client: {
        projectId: 'demo-proj',
        appId: '1:123:android:abc',
        apiKey: 'AIzaTestKey',
        messagingSenderId: '123',
      },
    },
    ntfy: {
      url: 'https://ntfy.example.com',
      topic: 'utaru_alerts',
      authKind: 'bearer',
      token: 'tk_secret_123',
    },
  })

  // Web settings must never expose the Firebase private key or ntfy token.
  assert.equal(saved.firebase.hasServiceAccount, true)
  assert.equal(saved.firebase.serviceAccountEmail, 'fcm@demo-proj.iam.gserviceaccount.com')
  assert.equal(saved.firebase.privateKey, undefined)
  assert.equal(saved.ntfy.hasToken, true)
  assert.equal(saved.ntfy.token, undefined)

  // Device status includes ntfy token so APK can subscribe without external ntfy app.
  const deviceSettings = notifications.publicSettings(true)
  assert.equal(deviceSettings.ntfy.token, 'tk_secret_123')
  assert.equal(deviceSettings.firebase.privateKey, undefined)

  // Capture SSE notifications for short vs full detail levels.
  const emitted = []
  const fakeSse = {
    writeHead() {},
    write(chunk) {
      if (chunk.startsWith('event: notification')) {
        const line = chunk.split('\n').find(l => l.startsWith('data: '))
        if (line) emitted.push(JSON.parse(line.slice(6)))
      }
    },
    on() {},
    end() {},
  }
  notifications.attachSse(fakeSse)

  // Mock fetch so ntfy calls succeed offline.
  const origFetch = globalThis.fetch
  const ntfyPayloads = []
  globalThis.fetch = async (_url, opts) => {
    ntfyPayloads.push(JSON.parse(opts.body))
    return new Response('{}', { status: 200 })
  }
  try {
    await notifications.notify({
      event: 'completed',
      accountLabel: 'Codex 1',
      project: 'demo',
      chat: '00000000-0000-4000-8000-000000000001',
      viewing: false,
      text: 'Detailed implementation response that should stay hidden in short mode.',
    })
    assert.equal(emitted.at(-1).body, 'Работа завершена')

    notifications.update({ detailLevel: 'full' })
    await notifications.notify({
      event: 'approval',
      accountLabel: 'Codex 1',
      project: 'demo',
      chat: '00000000-0000-4000-8000-000000000001',
      viewing: false,
      text: 'rm -rf /secret should not be pushed',
    })
    assert.equal(emitted.at(-1).body, 'Требуется подтверждение')

    await notifications.notify({
      event: 'completed',
      accountLabel: 'Codex 1',
      project: 'demo',
      chat: '00000000-0000-4000-8000-000000000001',
      viewing: false,
      text: 'All tests passed and deployment succeeded.',
    })
    assert.match(emitted.at(-1).body, /Работа завершена\nAll tests passed/)
    assert.match(ntfyPayloads.at(-1).click, /^utaru:\/\/chat\?/)
  } finally {
    globalThis.fetch = origFetch
    notifications.close()
    db.close()
  }
})
