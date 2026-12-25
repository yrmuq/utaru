import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { Fault } from './fault.mjs'
import { qrSvg } from './qr.mjs'

const scryptAsync = promisify(scrypt)
const MAX_CONCURRENT_SCRYPT = 4
const MAX_QUEUED_SCRYPT = 64
let activeScrypt = 0
const scryptQueue = []

async function runScrypt(password, salt, keylen, options) {
  if (activeScrypt >= MAX_CONCURRENT_SCRYPT) {
    if (scryptQueue.length >= MAX_QUEUED_SCRYPT) {
      throw new Fault('UTR-554', 'Too many failed sign-in attempts. Try again later.', 429)
    }
    await new Promise(resolve => scryptQueue.push(resolve))
  }
  activeScrypt += 1
  try {
    return await scryptAsync(password, salt, keylen, options)
  } finally {
    activeScrypt -= 1
    const next = scryptQueue.shift()
    if (next) next()
  }
}

const SESSION_COOKIE = 'utaru_session'
export const NATIVE_TTL_MS = 90 * 24 * 60 * 60 * 1000
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000
const SLIDING_REFRESH_MS = 24 * 60 * 60 * 1000
const WINDOW_MS = 15 * 60 * 1000
const MAX_FAILURE_ENTRIES = 4096
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const RECOVERY_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const DUMMY_HASH = 'scrypt$16384$8$1$00000000000000000000000000000000$' + '00'.repeat(64)

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex')
}

async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex')
  const derived = await runScrypt(password, salt, 64, { N: 16384, r: 8, p: 1 })
  return `scrypt$16384$8$1$${salt}$${Buffer.from(derived).toString('hex')}`
}

async function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const N = Number(parts[1])
  const r = Number(parts[2])
  const p = Number(parts[3])
  const salt = parts[4]
  const expected = Buffer.from(parts[5], 'hex')
  if (!salt || !expected.length || !Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p)) return false
  const derived = await runScrypt(password, salt, expected.length, { N, r, p })
  return timingSafeEqual(Buffer.from(derived), expected)
}

function encodeBase32(buffer) {
  let bits = 0
  let value = 0
  let output = ''
  for (const byte of buffer) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31]
  return output
}

function decodeBase32(text) {
  const clean = String(text || '').toUpperCase().replace(/[^A-Z2-7]/g, '')
  let bits = 0
  let value = 0
  const bytes = []
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch)
    if (idx < 0) continue
    value = (value << 5) | idx
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return Buffer.from(bytes)
}

export function generateTotpCode(secretBase32, step) {
  const key = decodeBase32(secretBase32)
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const hmac = createHmac('sha1', key).update(counter).digest()
  const offset = hmac[hmac.length - 1] & 0x0f
  const bin = ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff)
  return String(bin % 1_000_000).padStart(6, '0')
}

function verifyTotpCode(secretBase32, rawCode, lastUsedStep = null, now = Date.now()) {
  const code = String(rawCode || '').replace(/\s+/g, '')
  if (!/^\d{6}$/.test(code)) return null
  const currentStep = Math.floor(now / 30_000)
  for (const delta of [0, -1, 1]) {
    const step = currentStep + delta
    if (lastUsedStep !== null && step <= lastUsedStep) continue
    const expected = generateTotpCode(secretBase32, step)
    if (timingSafeEqual(Buffer.from(code), Buffer.from(expected))) return step
  }
  return null
}

function makeRecoveryCode() {
  const bytes = randomBytes(8)
  let out = ''
  for (let i = 0; i < 8; i++) {
    if (i === 4) out += '-'
    out += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length]
  }
  return out
}

function makeSetupCode() {
  const bytes = randomBytes(16)
  let out = ''
  for (let i = 0; i < 16; i++) {
    if (i > 0 && i % 4 === 0) out += '-'
    out += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length]
  }
  return out
}

function normalizeRecoveryCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
}

function validUsername(raw) {
  if (typeof raw !== 'string') return null
  const name = raw.trim()
  if (!name || name.length > 64 || /[\s\p{Cc}:]/u.test(name)) return null
  return name
}

function validPassword(raw, allowShort = false) {
  if (typeof raw !== 'string' || raw.length > 256) return null
  if (allowShort ? !raw.length : raw.length < 8) return null
  return raw
}

function parseCookies(header) {
  const map = new Map()
  if (typeof header !== 'string' || !header) return map
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim()
    const val = part.slice(idx + 1).trim()
    if (!map.has(key)) map.set(key, val)
  }
  return map
}

export function isPrivateOrLoopback(ip) {
  if (!ip) return false
  const clean = String(ip).trim().replace(/^\[|\]$/g, '').replace(/^::ffff:/i, '').toLowerCase()
  if (clean === '::1' || clean === 'localhost' || clean.startsWith('127.')) return true
  if (clean.startsWith('10.') || clean.startsWith('192.168.') || clean.startsWith('169.254.')) return true
  const m172 = /^172\.(\d+)\./.exec(clean)
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true
  const m100 = /^100\.(\d+)\./.exec(clean)
  if (m100 && Number(m100[1]) >= 64 && Number(m100[1]) <= 127) return true
  return clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('fe80:')
}

export function isHttpsRequest(request) {
  if (request?.socket?.encrypted) return true
  if (!isPrivateOrLoopback(request?.socket?.remoteAddress)) return false
  const proto = String(request?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase()
  return proto === 'https'
}

export function clientIp(request) {
  const remote = String(request?.socket?.remoteAddress || 'unknown').trim()
  if (isPrivateOrLoopback(remote)) {
    const xffHeader = String(request?.headers?.['x-forwarded-for'] || '')
    if (xffHeader) {
      const parts = xffHeader.split(',').map(part => part.trim()).filter(Boolean)
      for (let i = parts.length - 1; i >= 0; i -= 1) {
        if (!isPrivateOrLoopback(parts[i])) return parts[i].slice(0, 64)
      }
      if (parts.length) return parts[parts.length - 1].slice(0, 64)
    }
    const real = String(request?.headers?.['x-real-ip'] || '').trim()
    if (real) return real.slice(0, 64)
  }
  return remote.slice(0, 64)
}

export class Auth {
  #failures = new Map()
  #globalFailure = null
  #setupCodeHash = null

  constructor(db, { safeMode = false } = {}) {
    this.db = db
    this.safeMode = Boolean(safeMode)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS auth_account(
        slot INTEGER PRIMARY KEY CHECK(slot = 1),
        username TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        totp_secret TEXT,
        totp_pending_secret TEXT,
        totp_enabled INTEGER NOT NULL DEFAULT 0,
        totp_last_step INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS auth_recovery_codes(
        id TEXT PRIMARY KEY,
        code_hash TEXT NOT NULL,
        used_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS auth_sessions(
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        device_id TEXT,
        user_agent TEXT,
        ip TEXT,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS auth_devices(
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        platform TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        fcm_token TEXT,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL
      );
    `)
    const sessionCols = this.db.prepare('PRAGMA table_info(auth_sessions)').all()
    if (!sessionCols.some(col => col.name === 'device_id')) {
      this.db.exec('ALTER TABLE auth_sessions ADD COLUMN device_id TEXT')
    }
    this.#pruneDuplicateDeviceSessions()
  }

  #pruneDuplicateDeviceSessions() {
    this.db.exec(`
      DELETE FROM auth_sessions
      WHERE device_id IS NOT NULL
        AND id NOT IN (
          SELECT id FROM (
            SELECT id, ROW_NUMBER() OVER (PARTITION BY device_id ORDER BY last_seen_at DESC, created_at DESC) AS rn
            FROM auth_sessions
            WHERE device_id IS NOT NULL
          )
          WHERE rn = 1
        )
    `)
  }

  initSetupCode() {
    if (!this.safeMode || !this.setupRequired()) {
      this.#setupCodeHash = null
      return null
    }
    const code = makeSetupCode()
    this.#setupCodeHash = sha256Hex(normalizeRecoveryCode(code))
    return code
  }

  account() {
    return this.db.prepare('SELECT * FROM auth_account WHERE slot = 1').get() ?? null
  }

  setupRequired() {
    return !this.account()
  }

  async bootstrap(username = 'admin', password = '') {
    if (this.account()) return false
    const cleanPass = validPassword(password, true)
    if (!cleanPass) return false
    const cleanUser = validUsername(username) || 'admin'
    const now = Date.now()
    const hash = await hashPassword(cleanPass)
    this.db.prepare(`INSERT OR IGNORE INTO auth_account
      (slot, username, password_hash, totp_enabled, created_at, updated_at)
      VALUES (1, ?, ?, 0, ?, ?)`).run(cleanUser, hash, now, now)
    return true
  }

  sessionCookieHeader(rawToken, request, clear = false) {
    const parts = [
      `${SESSION_COOKIE}=${clear ? '' : rawToken}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      clear ? 'Max-Age=0' : `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
    ]
    if (isHttpsRequest(request)) parts.push('Secure')
    return parts.join('; ')
  }

  #createSession(request, deviceId = null) {
    const rawToken = randomBytes(32).toString('base64url')
    const id = randomBytes(16).toString('hex')
    const now = Date.now()
    const expiresAt = now + SESSION_TTL_MS
    const ua = String(request?.headers?.['user-agent'] || '').slice(0, 180)
    const ip = clientIp(request)
    this.db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(now)
    this.db.prepare(`INSERT INTO auth_sessions (id, token_hash, device_id, user_agent, ip, created_at, last_seen_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, sha256Hex(rawToken), deviceId || null, ua, ip, now, now, expiresAt)
    return { id, deviceId: deviceId || null, rawToken, cookie: this.sessionCookieHeader(rawToken, request) }
  }

  #createDevice(name, platform = 'android', fcmToken = null, native = false) {
    const cleanName = typeof name === 'string' && name.trim().slice(0, 80)
    if (!cleanName) throw new Fault('UTR-559', 'Enter a valid device name.')
    const cleanPlatform = typeof platform === 'string' && /^[a-z0-9_-]{1,24}$/i.test(platform) ? platform.toLowerCase() : 'android'
    const cleanFcm = typeof fcmToken === 'string' && fcmToken.trim() ? fcmToken.trim().slice(0, 512) : null
    const rawToken = (native ? 'utn_' : 'utd_') + randomBytes(32).toString('base64url')
    const id = (native ? 'v1_' : '') + randomBytes(16).toString('hex')
    const now = Date.now()
    if (cleanFcm) {
      this.db.prepare('UPDATE auth_devices SET fcm_token = NULL WHERE fcm_token = ?').run(cleanFcm)
    }
    this.db.prepare(`INSERT INTO auth_devices (id, name, platform, token_hash, fcm_token, created_at, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, cleanName, cleanPlatform, sha256Hex(rawToken), cleanFcm, now, now)
    return { id, name: cleanName, platform: cleanPlatform, token: rawToken, ...(native && { expiresAt: now + NATIVE_TTL_MS }) }
  }

  authenticate(request, native = false) {
    const authHeader = String(request?.headers?.authorization || '')
    if (authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim()
      if (native ? /^utn_[A-Za-z0-9_-]{43}$/.test(token) : token.startsWith('utd_')) {
        const hash = sha256Hex(token)
        const device = this.db.prepare('SELECT * FROM auth_devices WHERE token_hash = ?').get(hash)
        if (device) {
          const now = Date.now()
          if (native && device.last_seen_at + NATIVE_TTL_MS <= now) return null
          if (now - device.last_seen_at > 60_000) {
            this.db.prepare('UPDATE auth_devices SET last_seen_at = ? WHERE id = ?').run(now, device.id)
            device.last_seen_at = now
          }
          return { kind: 'device', device }
        }
      }
      return null
    }
    if (native) return null
    const cookies = parseCookies(request?.headers?.cookie)
    const raw = cookies.get(SESSION_COOKIE)
    if (!raw) return null
    const hash = sha256Hex(raw)
    const now = Date.now()
    const session = this.db.prepare('SELECT * FROM auth_sessions WHERE token_hash = ? AND expires_at > ?').get(hash, now)
    if (!session) return null
    if (now - session.last_seen_at > SLIDING_REFRESH_MS) {
      this.db.prepare('UPDATE auth_sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?')
        .run(now, now + SESSION_TTL_MS, session.id)
    }
    return { kind: 'cookie', session }
  }

  #checkRateLimit(ip) {
    const now = Date.now()
    const check = (entry, clear) => {
      if (!entry) return
      if (now - entry.firstAt > WINDOW_MS && (!entry.blockedUntil || now >= entry.blockedUntil)) {
        clear()
        return
      }
      if (entry.blockedUntil && now < entry.blockedUntil) {
        const retryAfter = Math.max(1, Math.ceil((entry.blockedUntil - now) / 1000))
        const fault = new Fault('UTR-554', 'Too many failed sign-in attempts. Try again later.', 429)
        fault.retryAfter = retryAfter
        throw fault
      }
    }
    check(this.#failures.get(ip), () => this.#failures.delete(ip))
    check(this.#globalFailure, () => { this.#globalFailure = null })
  }

  #pruneFailures(now) {
    for (const [key, entry] of this.#failures) {
      if (now - entry.firstAt > WINDOW_MS && (!entry.blockedUntil || now >= entry.blockedUntil)) {
        this.#failures.delete(key)
      }
    }
    if (this.#failures.size < MAX_FAILURE_ENTRIES) return
    // Evict oldest unblocked entries first so active bans are preserved.
    for (const [key, entry] of this.#failures) {
      if (!entry.blockedUntil || now >= entry.blockedUntil) {
        this.#failures.delete(key)
        if (this.#failures.size < MAX_FAILURE_ENTRIES) return
      }
    }
    // If all entries are actively blocked, evict oldest entries only to make room.
    for (const key of this.#failures.keys()) {
      this.#failures.delete(key)
      if (this.#failures.size < MAX_FAILURE_ENTRIES) return
    }
  }

  #recordFailure(ip) {
    const now = Date.now()
    if (!this.#failures.has(ip) && this.#failures.size >= MAX_FAILURE_ENTRIES) {
      this.#pruneFailures(now)
    }
    const nextEntry = (prev, threshold, maxBlockMs) => {
      const entry = prev && now - prev.firstAt <= WINDOW_MS
        ? { ...prev, count: prev.count + 1 }
        : { count: 1, firstAt: now, blockedUntil: 0 }
      if (entry.count >= threshold) {
        const delay = Math.min(maxBlockMs, 60_000 * (2 ** Math.min(entry.count - threshold, 4)))
        entry.blockedUntil = now + delay
      }
      return entry
    }
    const ipEntry = nextEntry(this.#failures.get(ip), 5, WINDOW_MS)
    this.#failures.delete(ip)
    this.#failures.set(ip, ipEntry)
    this.#globalFailure = nextEntry(this.#globalFailure, 30, 60_000)
  }

  #clearFailures(ip) {
    this.#failures.delete(ip)
  }

  async setup(payload, request, native = false) {
    if (this.account()) throw new Fault('UTR-550', 'Account setup has already been completed.', 409)
    const ip = clientIp(request)
    this.#checkRateLimit(ip)
    if (this.safeMode && this.#setupCodeHash) {
      const normalized = normalizeRecoveryCode(payload?.setupCode)
      const matched = normalized.length > 0 &&
        timingSafeEqual(Buffer.from(sha256Hex(normalized)), Buffer.from(this.#setupCodeHash))
      if (!matched) {
        this.#recordFailure(ip)
        throw new Fault('UTR-564', 'Invalid setup code. Check the container logs for the SAFE_MODE code.', 403)
      }
    }
    const username = validUsername(payload?.username)
    const password = validPassword(payload?.password)
    if (!username || !password) {
      this.#recordFailure(ip)
      throw new Fault('UTR-551', 'Enter a valid username and a password of at least 8 characters.')
    }
    const now = Date.now()
    const hash = await hashPassword(password)
    const info = this.db.prepare(`INSERT OR IGNORE INTO auth_account
      (slot, username, password_hash, totp_enabled, created_at, updated_at)
      VALUES (1, ?, ?, 0, ?, ?)`).run(username, hash, now, now)
    if (!info.changes) throw new Fault('UTR-550', 'Account setup has already been completed.', 409)
    this.#setupCodeHash = null
    this.#clearFailures(ip)
    if (native) return { ok: true, username, device: this.#createDevice(payload.deviceName, payload.platform, payload.fcmToken, true) }
    const session = this.#createSession(request)
    return { ok: true, username, cookie: session.cookie }
  }

  async login(payload, request, native = false) {
    let account = this.account()
    if (!account) throw new Fault('UTR-006', 'Sign in to Utaru.', 401)
    const ip = clientIp(request)
    this.#checkRateLimit(ip)
    const username = typeof payload?.username === 'string' ? payload.username.trim() : ''
    const password = typeof payload?.password === 'string' ? payload.password : ''
    const userMatch = username.length > 0 && username === account.username
    const passwordMatch = await verifyPassword(password, userMatch ? account.password_hash : DUMMY_HASH)
    // A concurrent login can consume a TOTP step while scrypt is running.
    const current = this.account()
    if (!userMatch || !passwordMatch || current?.password_hash !== account.password_hash || current.username !== username) {
      this.#recordFailure(ip)
      throw new Fault('UTR-553', 'Invalid username, password, or verification code.', 401)
    }
    account = current
    if (account.totp_enabled) {
      const code = typeof payload?.code === 'string' ? payload.code.trim() : ''
      if (!code) {
        const fault = new Fault('UTR-552', 'Enter the 6-digit verification code from your authenticator app.', 401)
        fault.detail = 'totp-required'
        throw fault
      }
      const step = verifyTotpCode(account.totp_secret, code, account.totp_last_step)
      if (step !== null) {
        this.db.prepare('UPDATE auth_account SET totp_last_step = ? WHERE slot = 1').run(step)
      } else {
        const normalized = normalizeRecoveryCode(code)
        const rows = this.db.prepare('SELECT id, code_hash FROM auth_recovery_codes WHERE used_at IS NULL').all()
        const matched = rows.find(row => timingSafeEqual(Buffer.from(sha256Hex(normalized)), Buffer.from(row.code_hash)))
        if (!matched) {
          this.#recordFailure(ip)
          throw new Fault('UTR-553', 'Invalid username, password, or verification code.', 401)
        }
        const res = this.db.prepare('UPDATE auth_recovery_codes SET used_at = ? WHERE id = ? AND used_at IS NULL')
          .run(Date.now(), matched.id)
        if (!res.changes) {
          this.#recordFailure(ip)
          throw new Fault('UTR-553', 'Invalid username, password, or verification code.', 401)
        }
      }
    }
    this.#clearFailures(ip)
    if (native || payload?.mode === 'device') {
      const device = this.#createDevice(payload.deviceName || 'Android Device', payload.platform || 'android', payload.fcmToken, native)
      return { ok: true, username: account.username, device }
    }
    const session = this.#createSession(request)
    return { ok: true, username: account.username, cookie: session.cookie }
  }

  exchangeDeviceForSession(device, request) {
    if (!device?.id) throw new Fault('UTR-006', 'Sign in to Utaru.', 401)
    this.db.prepare('DELETE FROM auth_sessions WHERE device_id = ?').run(device.id)
    return this.#createSession(request, device.id)
  }

  logout(authContext, request) {
    if (authContext?.kind === 'cookie' && authContext.session?.id) {
      this.db.prepare('DELETE FROM auth_sessions WHERE id = ?').run(authContext.session.id)
    }
    return { ok: true, cookie: this.sessionCookieHeader('', request, true) }
  }

  logoutAll(authContext, request, includeDevices = false) {
    this.db.prepare('DELETE FROM auth_sessions').run()
    if (includeDevices) this.db.prepare('DELETE FROM auth_devices').run()
    return { ok: true, cookie: this.sessionCookieHeader('', request, true) }
  }

  #recheckOwner(account, request) {
    const current = this.account()
    if (current?.password_hash !== account.password_hash || current.username !== account.username ||
        current.totp_secret !== account.totp_secret || (request?.native && !this.authenticate(request, true))) {
      throw new Fault('UTR-006', 'Sign in to Utaru.', 401)
    }
    return current
  }

  async changeCredentials(payload, currentAuth, request = null) {
    const account = this.account()
    if (!account) throw new Fault('UTR-006', 'Sign in to Utaru.', 401)
    const ip = clientIp(request)
    this.#checkRateLimit(ip)
    const currentPassword = typeof payload?.currentPassword === 'string' ? payload.currentPassword : ''
    if (!currentPassword || !(await verifyPassword(currentPassword, account.password_hash))) {
      this.#recordFailure(ip)
      throw new Fault('UTR-555', 'Enter your current password to confirm this change.', 403)
    }
    this.#clearFailures(ip)
    const nextUsername = payload?.username !== undefined ? validUsername(payload.username) : account.username
    const nextPassword = payload?.newPassword ? validPassword(payload.newPassword) : null
    if (!nextUsername || (payload?.newPassword !== undefined && payload?.newPassword !== '' && !nextPassword)) {
      throw new Fault('UTR-551', 'Enter a valid username and a password of at least 8 characters.')
    }
    const nextHash = nextPassword ? await hashPassword(nextPassword) : account.password_hash
    this.#recheckOwner(account, request)
    this.db.prepare('UPDATE auth_account SET username = ?, password_hash = ?, updated_at = ? WHERE slot = 1')
      .run(nextUsername, nextHash, Date.now())
    if (nextPassword) {
      if (currentAuth?.kind === 'cookie' && currentAuth.session?.id) {
        this.db.prepare('DELETE FROM auth_sessions WHERE id != ?').run(currentAuth.session.id)
      } else {
        this.db.prepare('DELETE FROM auth_sessions').run()
      }
      if (currentAuth?.kind === 'device' && currentAuth.device?.id) {
        this.db.prepare('DELETE FROM auth_devices WHERE id != ?').run(currentAuth.device.id)
      } else {
        this.db.prepare('DELETE FROM auth_devices').run()
      }
    }
    return { ok: true, username: nextUsername, passwordChanged: Boolean(nextPassword) }
  }

  async beginTotp(currentPassword, request = null) {
    const account = this.account()
    if (!account) throw new Fault('UTR-006', 'Sign in to Utaru.', 401)
    const ip = clientIp(request)
    this.#checkRateLimit(ip)
    if (!currentPassword || !(await verifyPassword(currentPassword, account.password_hash))) {
      this.#recordFailure(ip)
      throw new Fault('UTR-555', 'Enter your current password to confirm this change.', 403)
    }
    this.#clearFailures(ip)
    this.#recheckOwner(account, request)
    const secret = encodeBase32(randomBytes(20))
    this.db.prepare('UPDATE auth_account SET totp_pending_secret = ? WHERE slot = 1').run(secret)
    const otpauthUri = `otpauth://totp/Utaru:${encodeURIComponent(account.username)}?secret=${secret}&issuer=Utaru&algorithm=SHA1&digits=6&period=30`
    return { secret, otpauthUri, qrSvg: qrSvg(otpauthUri) }
  }

  #issueRecoveryCodes() {
    this.db.prepare('DELETE FROM auth_recovery_codes').run()
    const codes = []
    const insert = this.db.prepare('INSERT INTO auth_recovery_codes (id, code_hash, used_at) VALUES (?, ?, NULL)')
    for (let i = 0; i < 8; i++) {
      const code = makeRecoveryCode()
      codes.push(code)
      insert.run(randomBytes(8).toString('hex'), sha256Hex(normalizeRecoveryCode(code)))
    }
    return codes
  }

  enableTotp(code, request = null) {
    const account = this.account()
    if (!account?.totp_pending_secret) throw new Fault('UTR-556', 'Start two-factor setup before enabling it.', 409)
    const ip = clientIp(request)
    this.#checkRateLimit(ip)
    const step = verifyTotpCode(account.totp_pending_secret, code, null)
    if (step === null) {
      this.#recordFailure(ip)
      throw new Fault('UTR-557', 'The verification code is invalid.')
    }
    this.#clearFailures(ip)
    this.db.prepare(`UPDATE auth_account
      SET totp_secret = totp_pending_secret, totp_pending_secret = NULL, totp_enabled = 1, totp_last_step = ?, updated_at = ?
      WHERE slot = 1`).run(step, Date.now())
    return { ok: true, totpEnabled: true, recoveryCodes: this.#issueRecoveryCodes() }
  }

  resetTotp() {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.exec(`UPDATE auth_account SET totp_secret = NULL, totp_pending_secret = NULL,
        totp_enabled = 0, totp_last_step = NULL, updated_at = unixepoch() * 1000 WHERE slot = 1;
        DELETE FROM auth_recovery_codes;
        DELETE FROM auth_sessions;
        DELETE FROM auth_devices;
        COMMIT;`)
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  async disableTotp(currentPassword, code, request = null) {
    const account = this.account()
    if (!account?.totp_enabled) return { ok: true, totpEnabled: false }
    const ip = clientIp(request)
    this.#checkRateLimit(ip)
    if (!currentPassword || !(await verifyPassword(currentPassword, account.password_hash))) {
      this.#recordFailure(ip)
      throw new Fault('UTR-555', 'Enter your current password to confirm this change.', 403)
    }
    const current = this.#recheckOwner(account, request)
    const step = verifyTotpCode(current.totp_secret, code, current.totp_last_step)
    if (step === null) {
      const normalized = normalizeRecoveryCode(code)
      const rows = this.db.prepare('SELECT id, code_hash FROM auth_recovery_codes WHERE used_at IS NULL').all()
      const matched = rows.find(row => timingSafeEqual(Buffer.from(sha256Hex(normalized)), Buffer.from(row.code_hash)))
      if (!matched) {
        this.#recordFailure(ip)
        throw new Fault('UTR-557', 'The verification code is invalid.')
      }
    }
    this.#clearFailures(ip)
    this.db.prepare(`UPDATE auth_account
      SET totp_secret = NULL, totp_pending_secret = NULL, totp_enabled = 0, totp_last_step = NULL, updated_at = ?
      WHERE slot = 1`).run(Date.now())
    this.db.prepare('DELETE FROM auth_recovery_codes').run()
    return { ok: true, totpEnabled: false }
  }

  async regenerateRecoveryCodes(currentPassword, request = null) {
    const account = this.account()
    if (!account?.totp_enabled) throw new Fault('UTR-556', 'Start two-factor setup before enabling it.', 409)
    const ip = clientIp(request)
    this.#checkRateLimit(ip)
    if (!currentPassword || !(await verifyPassword(currentPassword, account.password_hash))) {
      this.#recordFailure(ip)
      throw new Fault('UTR-555', 'Enter your current password to confirm this change.', 403)
    }
    this.#clearFailures(ip)
    this.#recheckOwner(account, request)
    return { ok: true, recoveryCodes: this.#issueRecoveryCodes() }
  }

  listSessions(currentAuth) {
    const now = Date.now()
    this.db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(now)
    this.#pruneDuplicateDeviceSessions()
    const sessions = this.db.prepare('SELECT id, user_agent, ip, created_at, last_seen_at, expires_at FROM auth_sessions ORDER BY last_seen_at DESC').all()
      .map(row => ({
        id: row.id,
        userAgent: row.user_agent || '',
        ip: row.ip || '',
        createdAt: row.created_at,
        lastSeenAt: row.last_seen_at,
        expiresAt: row.expires_at,
        current: currentAuth?.kind === 'cookie' && currentAuth.session?.id === row.id,
      }))
    const devices = this.db.prepare('SELECT id, name, platform, created_at, last_seen_at, (fcm_token IS NOT NULL) AS hasPush FROM auth_devices ORDER BY last_seen_at DESC').all()
      .map(row => ({
        id: row.id,
        name: row.name,
        platform: row.platform,
        createdAt: row.created_at,
        lastSeenAt: row.last_seen_at,
        hasPush: Boolean(row.hasPush),
        ...(row.id.startsWith('v1_') && { expiresAt: row.last_seen_at + NATIVE_TTL_MS }),
        current: currentAuth?.kind === 'device' && currentAuth.device?.id === row.id,
      }))
    return { sessions, devices }
  }

  refreshDevice(device) {
    const account = this.account()
    if (!account || !device?.id?.startsWith('v1_')) throw new Fault('UTR-006', 'Sign in to Utaru.', 401)
    const now = Date.now()
    const rawToken = 'utn_' + randomBytes(32).toString('base64url')
    const res = this.db.prepare('UPDATE auth_devices SET token_hash = ?, last_seen_at = ? WHERE id = ? AND token_hash = ? AND last_seen_at > ?')
      .run(sha256Hex(rawToken), now, device.id, device.token_hash, now - NATIVE_TTL_MS)
    if (!res.changes) throw new Fault('UTR-006', 'Sign in to Utaru.', 401)
    return {
      ok: true,
      username: account.username,
      device: {
        id: device.id,
        name: device.name,
        platform: device.platform,
        token: rawToken,
        expiresAt: now + NATIVE_TTL_MS,
      },
    }
  }

  revokeDevice(id) {
    const deviceId = String(id || '')
    const res = this.db.prepare('DELETE FROM auth_devices WHERE id = ?').run(deviceId)
    if (!res.changes) throw new Fault('UTR-558', 'The device was not found.', 404)
    this.db.prepare('DELETE FROM auth_sessions WHERE device_id = ?').run(deviceId)
    return { ok: true }
  }

  revokeSession(id) {
    const res = this.db.prepare('DELETE FROM auth_sessions WHERE id = ?').run(String(id || ''))
    if (!res.changes) throw new Fault('UTR-558', 'The device was not found.', 404)
    return { ok: true }
  }

  updateDevicePushToken(deviceId, fcmToken) {
    const clean = typeof fcmToken === 'string' && fcmToken.trim() ? fcmToken.trim().slice(0, 512) : null
    if (clean) {
      this.db.prepare('UPDATE auth_devices SET fcm_token = NULL WHERE fcm_token = ? AND id != ?').run(clean, deviceId)
    }
    this.db.prepare('UPDATE auth_devices SET fcm_token = ?, last_seen_at = ? WHERE id = ?')
      .run(clean, Date.now(), deviceId)
  }

  fcmTargets() {
    return this.db.prepare(`SELECT id, fcm_token FROM (
      SELECT id, fcm_token, ROW_NUMBER() OVER (PARTITION BY fcm_token ORDER BY last_seen_at DESC, created_at DESC) AS rn
      FROM auth_devices
      WHERE fcm_token IS NOT NULL AND length(fcm_token) > 0
        AND (id NOT GLOB 'v1_*' OR last_seen_at > ?)
    ) WHERE rn = 1`).all(Date.now() - NATIVE_TTL_MS)
  }

  clearDeviceFcmToken(deviceId) {
    const row = this.db.prepare('SELECT fcm_token FROM auth_devices WHERE id = ?').get(deviceId)
    if (row?.fcm_token) {
      this.db.prepare('UPDATE auth_devices SET fcm_token = NULL WHERE fcm_token = ?').run(row.fcm_token)
    } else {
      this.db.prepare('UPDATE auth_devices SET fcm_token = NULL WHERE id = ?').run(deviceId)
    }
  }

  status(authContext) {
    const account = this.account()
    if (!account) {
      return {
        setupRequired: true,
        authenticated: false,
        ...(this.safeMode && this.#setupCodeHash ? { setupCodeRequired: true } : {}),
      }
    }
    if (!authContext) return { setupRequired: false, authenticated: false }
    const recoveryCount = account.totp_enabled
      ? this.db.prepare('SELECT count(*) AS count FROM auth_recovery_codes WHERE used_at IS NULL').get().count
      : 0
    return {
      setupRequired: false,
      authenticated: true,
      kind: authContext.kind,
      username: account.username,
      totpEnabled: Boolean(account.totp_enabled),
      recoveryRemaining: recoveryCount,
    }
  }
}
