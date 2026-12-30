import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { Auth, clientIp, generateTotpCode, isHttpsRequest } from '../scripts/auth.mjs'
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
  const devCookie = exchanged.cookie.split(';')[0]
  assert.equal(auth.authenticate(mockRequest({ headers: { cookie: devCookie } })).session.device_id, devLogin.device.id)
  auth.revokeDevice(devLogin.device.id)
  assert.equal(auth.authenticate(mockRequest({ headers: { authorization: 'Bearer ' + devLogin.device.token } })), null)
  // Revoking a device also invalidates WebView cookie sessions created by that device.
  assert.equal(auth.authenticate(mockRequest({ headers: { cookie: devCookie } })), null)
  db.close()
})

test('Auth hardens proxy headers, SAFE_MODE setup codes, authenticated rate limits, and password-change revocation', async () => {
  // Right-to-left X-Forwarded-For stops client spoofing behind NPM / KeenDNS proxies.
  assert.equal(
    clientIp(mockRequest({ remoteAddress: '172.18.0.2', headers: { 'x-forwarded-for': '8.8.8.8, 198.51.100.5' } })),
    '198.51.100.5',
  )
  assert.equal(
    clientIp(mockRequest({ remoteAddress: '192.168.1.1', headers: { 'x-forwarded-for': '1.2.3.4, 203.0.113.9, 10.0.0.5' } })),
    '203.0.113.9',
  )
  // Public peers cannot spoof X-Forwarded-For or X-Forwarded-Proto.
  assert.equal(
    clientIp(mockRequest({ remoteAddress: '203.0.113.55', headers: { 'x-forwarded-for': '127.0.0.1' } })),
    '203.0.113.55',
  )
  assert.equal(
    isHttpsRequest(mockRequest({ remoteAddress: '203.0.113.55', headers: { 'x-forwarded-proto': 'https' } })),
    false,
  )
  assert.equal(
    isHttpsRequest(mockRequest({ remoteAddress: '100.64.0.10', headers: { 'x-forwarded-proto': 'https' } })),
    true,
  )

  // SAFE_MODE requires a one-time setup code even from localhost and rate-limits bad attempts.
  const db = new DatabaseSync(':memory:')
  const auth = new Auth(db, { safeMode: true })
  const setupCode = auth.initSetupCode()
  assert.match(setupCode, /^[A-Z0-9]{4}(?:-[A-Z0-9]{4}){3}$/)
  assert.equal(auth.status(null).setupCodeRequired, true)

  const badReq = mockRequest({ headers: { 'x-forwarded-for': '198.51.100.40' } })
  for (let i = 0; i < 5; i++) {
    await assert.rejects(
      () => auth.setup({ username: 'owner', password: 'strong-password-1', setupCode: 'WRONG-CODE' }, badReq),
      { code: 'UTR-564' },
    )
  }
  await assert.rejects(
    () => auth.setup({ username: 'owner', password: 'strong-password-1', setupCode }, badReq),
    { code: 'UTR-554' },
  )

  const okReq = mockRequest({ headers: { 'x-forwarded-for': '198.51.100.41' } })
  const setupRes = await auth.setup({ username: 'owner', password: 'strong-password-1', setupCode }, okReq)
  assert.equal(setupRes.ok, true)
  const ownerCtx = auth.authenticate(mockRequest({ headers: { cookie: setupRes.cookie.split(';')[0] } }))

  // Register a mobile device and verify password change revokes all devices while keeping current browser session.
  const dev = await auth.login({
    username: 'owner',
    password: 'strong-password-1',
    mode: 'device',
    deviceName: 'Phone',
  }, okReq)
  assert.ok(auth.authenticate(mockRequest({ headers: { authorization: 'Bearer ' + dev.device.token } })))

  // Authenticated password endpoint is rate-limited against brute force.
  const bruteReq = mockRequest({ headers: { 'x-forwarded-for': '198.51.100.42' } })
  for (let i = 0; i < 5; i++) {
    await assert.rejects(() => auth.beginTotp('wrong-current', bruteReq), { code: 'UTR-555' })
  }
  await assert.rejects(() => auth.beginTotp('strong-password-1', bruteReq), { code: 'UTR-554' })

  const changed = await auth.changeCredentials(
    { currentPassword: 'strong-password-1', newPassword: 'strong-password-2' },
    ownerCtx,
    okReq,
  )
  assert.equal(changed.passwordChanged, true)
  assert.ok(auth.authenticate(mockRequest({ headers: { cookie: setupRes.cookie.split(';')[0] } })))
  assert.equal(auth.authenticate(mockRequest({ headers: { authorization: 'Bearer ' + dev.device.token } })), null)
  db.close()
})

test('Notifications enforce short vs full formatting and load Firebase strictly from FCM_CONFIG_FILE', async () => {
  const db = new DatabaseSync(':memory:')
  const auth = new Auth(db)
  const tempDir = mkdtempSync(join(tmpdir(), 'utaru-fcm-'))
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' })

  // Seed legacy SQLite firebase secrets to verify automatic migration strips them.
  db.exec('CREATE TABLE IF NOT EXISTS notification_settings(slot INTEGER PRIMARY KEY CHECK(slot = 1), data TEXT NOT NULL)')
  db.prepare('INSERT INTO notification_settings(slot, data) VALUES (1, ?)').run(JSON.stringify({
    enabled: true,
    channel: 'direct',
    firebase: { serviceAccount: { private_key: privatePem, client_email: 'old@demo.iam.gserviceaccount.com' } },
  }))

  const fcmPath = join(tempDir, 'firebase.json')
  writeFileSync(fcmPath, JSON.stringify({
    project_id: 'demo-proj',
    client_email: 'fcm@demo-proj.iam.gserviceaccount.com',
    private_key: privatePem,
    app_id: '1:123:android:release',
    dev_app_id: '1:123:android:dev',
    api_key: 'AIzaTestKey',
    sender_id: '123',
  }))
  const notifications = new Notifications(db, auth, { fcmConfigFile: fcmPath })

  // Legacy SQLite firebase block must be stripped on startup.
  const migratedRow = JSON.parse(db.prepare('SELECT data FROM notification_settings WHERE slot = 1').get().data)
  assert.equal('firebase' in migratedRow, false)

  const saved = notifications.update({
    enabled: true,
    channel: 'ntfy',
    detailLevel: 'short',
    language: 'ru',
    onlyWhenAway: true,
    ntfy: {
      url: 'https://ntfy.example.com',
      topic: 'utaru_alerts',
      authKind: 'bearer',
      token: 'tk_secret_123',
    },
  })

  // Web settings must expose public Firebase client fields (including devAppId) and never expose the private key or ntfy token.
  assert.equal(saved.firebase.configured, true)
  assert.equal(saved.firebase.hasServiceAccount, true)
  assert.equal(saved.firebase.serviceAccountEmail, 'fcm@demo-proj.iam.gserviceaccount.com')
  assert.equal(saved.firebase.client.appId, '1:123:android:release')
  assert.equal(saved.firebase.client.devAppId, '1:123:android:dev')
  assert.equal(saved.firebase.client.messagingSenderId, '123')
  assert.equal(saved.firebase.privateKey, undefined)
  assert.equal(saved.ntfy.hasToken, true)
  assert.equal(saved.ntfy.token, undefined)

  // Switching to Firebase succeeds when FCM_CONFIG_FILE is valid.
  const fbEnabled = notifications.update({ channel: 'firebase' })
  assert.equal(fbEnabled.channel, 'firebase')
  notifications.update({ channel: 'ntfy' })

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

    // Reject arbitrary token_uri in FCM_CONFIG_FILE (prevent SSRF) and reject enabling firebase without a valid file.
    const badPath = join(tempDir, 'bad-firebase.json')
    writeFileSync(badPath, JSON.stringify({
      project_id: 'demo-proj',
      client_email: 'fcm@demo-proj.iam.gserviceaccount.com',
      private_key: privatePem,
      token_uri: 'https://evil.example/oauth/token',
      app_id: '1:123:android:release',
      api_key: 'AIzaTestKey',
      sender_id: '123',
    }))
    const badNotifications = new Notifications(db, auth, { fcmConfigFile: badPath })
    try {
      assert.equal(badNotifications.publicSettings().firebase.configured, false)
      assert.throws(() => badNotifications.update({ channel: 'firebase' }), { code: 'UTR-561' })
    } finally {
      badNotifications.close()
    }

    const noFcmNotifications = new Notifications(db, auth)
    try {
      assert.equal(noFcmNotifications.publicSettings().firebase.configured, false)
      assert.throws(() => noFcmNotifications.update({ channel: 'firebase' }), { code: 'UTR-561' })
    } finally {
      noFcmNotifications.close()
    }

    // Cap active SSE/WS streams to protect server memory.
    const extraSse = []
    for (let i = 0; i < 31; i++) {
      const stream = { headersSent: false, writeHead() { this.headersSent = true }, write() {}, on() {}, end() {} }
      assert.equal(notifications.attachSse(stream), true)
      extraSse.push(stream)
    }
    let cappedStatus = 0
    const overflowSse = {
      headersSent: false,
      writeHead(code) { cappedStatus = code; this.headersSent = true },
      write() {},
      on() {},
      end() {},
    }
    assert.equal(notifications.attachSse(overflowSse), false)
    assert.equal(cappedStatus, 429)
  } finally {
    globalThis.fetch = origFetch
    notifications.close()
    db.close()
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('exchangeDeviceForSession replaces prior WebView sessions for the same device without touching browser sessions', async () => {
  const db = new DatabaseSync(':memory:')
  const auth = new Auth(db)
  await auth.bootstrap('admin', 'StrongPass123!')
  const browserReq = mockRequest({ headers: { 'user-agent': 'Mozilla/5.0 Desktop' }, remoteAddress: '10.0.0.10' })
  const phoneReq = mockRequest({ headers: { 'user-agent': 'okhttp/4.12.0' }, remoteAddress: '10.0.0.11' })

  const browserLogin = await auth.login({ username: 'admin', password: 'StrongPass123!' }, browserReq)
  assert.equal(browserLogin.ok, true)

  const deviceLogin = await auth.login({
    username: 'admin',
    password: 'StrongPass123!',
    mode: 'device',
    deviceName: 'Pixel Phone',
    platform: 'android',
  }, phoneReq)
  const device = { id: deviceLogin.device.id }

  const first = auth.exchangeDeviceForSession(device, phoneReq)
  const second = auth.exchangeDeviceForSession(device, phoneReq)
  const third = auth.exchangeDeviceForSession(device, phoneReq)

  assert.notEqual(first.id, second.id)
  assert.notEqual(second.id, third.id)
  const listed = auth.listSessions()
  assert.equal(listed.sessions.length, 2) // 1 browser session + 1 latest phone WebView session
  assert.ok(listed.sessions.some(s => s.id === third.id))
  assert.equal(listed.sessions.some(s => s.id === first.id || s.id === second.id), false)
  assert.equal(auth.authenticate(mockRequest({ headers: { cookie: first.cookie.split(';')[0] } })), null)
  assert.ok(auth.authenticate(mockRequest({ headers: { cookie: third.cookie.split(';')[0] } })))
  db.close()
})

test('emergency 2FA reset preserves login and invalidates codes, sessions and devices', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const auth = new Auth(db)
  const credentials = { username: 'owner', password: 'strong-password-2' }
  await auth.setup(credentials, mockRequest())
  const { secret } = await auth.beginTotp(credentials.password)
  auth.enableTotp(generateTotpCode(secret, Math.floor(Date.now() / 30000)))
  db.exec("INSERT INTO auth_devices VALUES ('1','phone','android','hash',NULL,0,0)")
  auth.resetTotp()
  for (const table of ['auth_sessions', 'auth_devices', 'auth_recovery_codes']) {
    assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table).get().n, 0)
  }
  assert.equal(auth.account().totp_secret, null)
  assert.equal((await auth.login(credentials, mockRequest())).ok, true)
})

test('quota alerts persist per profile, combine resets, apply the weekly floor and skip unused 5h windows', async t => {
  const db = new DatabaseSync(':memory:')
  db.exec("PRAGMA foreign_keys=ON; CREATE TABLE profiles(id TEXT PRIMARY KEY); INSERT INTO profiles VALUES ('p'), ('q')")
  const emitted = []
  const connect = () => {
    const client = new Notifications(db, new Auth(db))
    client.attachSse({ writeHead() {}, on() {}, end() {}, write(chunk) {
      if (chunk.startsWith('event: notification')) emitted.push(JSON.parse(chunk.split('\n')[1].slice(6)))
    } })
    return client
  }
  let alerts = connect()
  t.after(() => { alerts.close(); db.close() })
  const profile = { id: 'p', label: 'Codex 1' }
  const sample = (at, hour, week, resetAt, weeklyAt = 1000, owner = profile) => alerts.observeQuota(owner, { at, windows: [
    { label: '5h', remaining: hour, resetAt }, { label: '1w', remaining: week, resetAt: weeklyAt },
  ] })
  assert.equal(alerts.publicSettings().weeklyMinimum, 5)
  assert.throws(() => alerts.update({ weeklyMinimum: -1 }), { code: 'UTR-569' })
  await sample(10, 0, 4, 20)
  await sample(20, 100, 4, 30)
  await sample(30, 100, 5, 40)
  await sample(31, 0, 5, 40)
  assert.equal(emitted.length, 0)
  alerts.close()
  alerts = connect()
  await sample(40, 100, 5, 50)
  await sample(40, 100, 5, 50)
  await sample(40, 100, 5, 50, 1000, { id: 'q', label: 'Q' })
  assert.equal(emitted.length, 1)
  assert.match(emitted[0].body, /Codex 1.*5%/)
  await sample(41, 10, 1, 1000)
  await sample(1000, 100, 100, 1010, 2000)
  assert.equal(emitted.length, 2)
  assert.match(emitted[1].title, /недельный и пятичасовой/)
  alerts.update({ weeklyReset: false, fiveHourReset: false })
  await sample(2000, 50, 100, 2020, 3000)
  assert.equal(emitted.length, 2)
  await sample(2001, 0, 70, Date.now() + 60000, Date.now() + 86400000)
  await alerts.notify({ event: 'failed', profile: 'p', accountLabel: 'Codex 1', exhausted: {} })
  assert.match(emitted.at(-1).title, /исчерпан пятичасовой лимит/)
  assert.match(emitted.at(-1).body, /Обновление/)
})

test('Firebase channel skips Android WebSocket alerts and deduplicates FCM push tokens across device logins', async t => {
  const db = new DatabaseSync(':memory:')
  const auth = new Auth(db)
  const tempDir = mkdtempSync(join(tmpdir(), 'utaru-fcm-dedup-'))
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const fcmPath = join(tempDir, 'firebase.json')
  writeFileSync(fcmPath, JSON.stringify({
    project_id: 'demo-proj',
    client_email: 'fcm@demo-proj.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    app_id: '1:123:android:release',
    api_key: 'AIzaTestKey',
    sender_id: '123',
  }))
  const notifications = new Notifications(db, auth, { fcmConfigFile: fcmPath })
  t.after(() => {
    notifications.close()
    db.close()
    rmSync(tempDir, { recursive: true, force: true })
  })

  await auth.bootstrap('owner', 'StrongPass123!')
  const req = mockRequest({ encrypted: true })
  const login1 = await auth.login({ username: 'owner', password: 'StrongPass123!', deviceName: 'Phone 1', platform: 'android', fcmToken: 'tok-same' }, req, true)
  const login2 = await auth.login({ username: 'owner', password: 'StrongPass123!', deviceName: 'Phone 2', platform: 'android', fcmToken: 'tok-same' }, req, true)
  // Re-registering the same FCM token clears it from the older device row.
  assert.deepEqual(auth.fcmTargets().map(r => ({ ...r })), [{ id: login2.device.id, fcm_token: 'tok-same' }])

  // Even if legacy duplicate rows exist directly in SQLite, fcmTargets() returns only one target per token.
  db.prepare('UPDATE auth_devices SET fcm_token = ? WHERE id = ?').run('tok-same', login1.device.id)
  assert.equal(auth.fcmTargets().length, 1)

  // Updating another device to the same token clears prior rows.
  auth.updateDevicePushToken(login1.device.id, 'tok-same')
  assert.deepEqual(auth.fcmTargets().map(r => ({ ...r })), [{ id: login1.device.id, fcm_token: 'tok-same' }])

  // Check WS routing per channel and platform.
  const makeWs = (platform) => {
    const sent = []
    return {
      readyState: 1,
      platform,
      sent,
      send(msg) { sent.push(JSON.parse(msg)) },
      on() {},
      close() {},
      terminate() {},
    }
  }
  const androidWs = makeWs('android')
  const linuxWs = makeWs('linux')
  const legacyAndroidWs = makeWs(undefined)
  notifications.attachWs(androidWs, { native: true })
  notifications.attachWs(linuxWs, { native: true })
  notifications.attachWs(legacyAndroidWs, { native: false })

  const origFetch = globalThis.fetch
  const fcmCalls = []
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('oauth2.googleapis.com')) {
      return new Response(JSON.stringify({ access_token: 'ya29.test', expires_in: 3600 }), { status: 200 })
    }
    fcmCalls.push(JSON.parse(opts.body))
    return new Response('{}', { status: 200 })
  }
  try {
    notifications.update({ enabled: true, channel: 'firebase' })
    await notifications.notify({ event: 'completed', accountLabel: 'Codex', project: 'demo', viewing: false })
    assert.equal(fcmCalls.length, 1)
    assert.equal(androidWs.sent.filter(m => m.type === 'notification').length, 0)
    assert.equal(legacyAndroidWs.sent.filter(m => m.type === 'notification').length, 0)
    assert.equal(linuxWs.sent.filter(m => m.type === 'notification').length, 1)

    assert.equal((await notifications.test('ru')).sent, 1)
    assert.equal(fcmCalls.length, 2)
    assert.equal(androidWs.sent.filter(m => m.type === 'notification').length, 0)
    assert.equal(legacyAndroidWs.sent.filter(m => m.type === 'notification').length, 0)
    assert.equal(linuxWs.sent.filter(m => m.type === 'notification').length, 2)

    notifications.update({ enabled: true, channel: 'direct' })
    await notifications.notify({ event: 'completed', accountLabel: 'Codex', project: 'demo', viewing: false })
    assert.equal(fcmCalls.length, 2)
    assert.equal(androidWs.sent.filter(m => m.type === 'notification').length, 1)
    assert.equal(legacyAndroidWs.sent.filter(m => m.type === 'notification').length, 1)
    assert.equal(linuxWs.sent.filter(m => m.type === 'notification').length, 3)
    notifications.update({ enabled: true, channel: 'firebase' })
    await notifications.notify({ event: 'completed', accountLabel: 'Bot', project: 'demo', viewing: false, botId: 'bot1', taskId: 'task2' })
    const data = fcmCalls.at(-1).message.data
    assert.equal(data.botId, 'bot1')
    assert.equal(data.taskId, 'task2')
    assert.equal(data.deviceId, login1.device.id)
    globalThis.fetch = async () => new Response('UNREGISTERED', { status: 404 })
    await assert.rejects(notifications.test('ru'), { code: 'UTR-687' })
    assert.equal(auth.fcmTargets().length, 0)
    globalThis.fetch = async () => assert.fail('No destinations should skip network requests')
    await assert.rejects(notifications.test('ru'), { code: 'UTR-687' })
  } finally {
    globalThis.fetch = origFetch
  }
})
