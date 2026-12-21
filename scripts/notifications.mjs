import { createSign } from 'node:crypto'
import { Fault } from './fault.mjs'

const CHANNELS = new Set(['direct', 'firebase', 'ntfy'])
const DETAIL_LEVELS = new Set(['short', 'full'])
const LANGUAGES = new Set(['ru', 'en'])
const proxyAlerts = {
  lost: ['Proxy disconnected', 'Потеряно соединение с прокси'],
  restored: ['Proxy reconnected', 'Соединение с прокси восстановлено'],
  switched: ['Switched proxy server', 'Сменился прокси-сервер'],
  subscription: ['Proxy subscription update failed', 'Не удалось обновить подписку прокси'],
  update: ['Xray-core update available', 'Доступно обновление Xray-core'],
}
const MAX_SSE_CLIENTS = 32
const MAX_WS_CLIENTS = 32
const MAX_NATIVE_WS_CLIENTS = 128
const ALLOWED_GOOGLE_TOKEN_URIS = new Set([
  'https://oauth2.googleapis.com/token',
  'https://www.googleapis.com/oauth2/v4/token',
])

function base64Url(input) {
  return Buffer.from(input).toString('base64url')
}

function validHttpsOrHttpUrl(raw) {
  if (typeof raw !== 'string') return null
  try {
    const url = new URL(raw.trim())
    if (!['http:', 'https:'].includes(url.protocol)) return null
    return url.origin + url.pathname.replace(/\/+$/, '')
  } catch {
    return null
  }
}

function sanitizeSnippet(text, maxLength = 700) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  return clean.length > maxLength ? clean.slice(0, maxLength - 1) + '…' : clean
}

function formatMessage(payload, settings) {
  const lang = settings.language === 'en' ? 'en' : 'ru'
  if (payload.event === 'security') {
    const label = payload.stopped ? (lang === 'en' ? 'Task stopped' : 'Задача остановлена')
      : (lang === 'en' ? 'Tool request blocked' : 'Запрос инструмента заблокирован')
    return { title:'Utaru · ' + label, body:[payload.accountLabel,payload.project,payload.tool].join(' · '),shortBody:label }
  }
  if (payload.event === 'proxy') {
    const label = proxyAlerts[payload.kind][lang === 'en' ? 0 : 1]
    return { title: 'Utaru · ' + label, body: payload.name || label, shortBody: label }
  }
  const labels = lang === 'en'
    ? {
        completed: 'Task completed',
        failed: 'Task failed',
        approval: 'Approval required',
        test: 'Test notification',
        testBody: 'Utaru notification channel is configured.',
      }
    : {
        completed: 'Работа завершена',
        failed: 'Задача завершилась с ошибкой',
        approval: 'Требуется подтверждение',
        test: 'Тестовое уведомление',
        testBody: 'Канал уведомлений Utaru настроен и работает.',
      }

  if (payload.event === 'test') {
    return {
      title: `Utaru · ${labels.test}`,
      body: labels.testBody,
      shortBody: labels.testBody,
    }
  }

  const head = [payload.accountLabel, payload.project].filter(Boolean).join(' · ') || 'Utaru'
  if (payload.botQuota) {
    const body = lang === 'ru' ? 'Задача ожидает доступного аккаунта с лимитами' : 'Waiting for an account with available quota'
    return { title: head, body, shortBody: body }
  }
  if (payload.event === 'reset') {
    const { weekly, fiveHour, weeklyRemaining, fiveRemaining } = payload
    const title = lang === 'ru'
      ? weekly && fiveHour ? 'Обновлены недельный и пятичасовой лимиты' : weekly ? 'Обновлён недельный лимит' : 'Обновлён пятичасовой лимит'
      : weekly && fiveHour ? 'Weekly and 5-hour limits reset' : weekly ? 'Weekly limit reset' : '5-hour limit reset'
    const values = [head]
    if (fiveRemaining != null) values.push((lang === 'ru' ? '5 ч' : '5h') + ' ' + fiveRemaining + '%')
    if (weeklyRemaining != null) values.push((lang === 'ru' ? 'Неделя' : 'Weekly') + ' ' + weeklyRemaining + '%')
    return { title, body: values.join(' · ') }
  }
  if (payload.event === 'failed' && payload.exhausted) {
    const { label, resetAt } = payload.exhausted
    const ru = lang === 'ru'
    const limit = label === '1w' ? (ru ? 'недельный лимит' : 'weekly limit')
      : label === '5h' ? (ru ? 'пятичасовой лимит' : '5-hour limit') : (ru ? 'лимит использования' : 'usage limit')
    const title = ru ? 'Задача остановлена — исчерпан ' + limit : 'Task stopped — ' + limit + ' reached'
    const reset = resetAt > Date.now() ? new Date(resetAt).toLocaleString(ru ? 'ru-RU' : 'en-GB',
      { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' }) : ''
    return { title, body: head + (reset ? (ru ? ' · Обновление ' : ' · Resets ') + reset : '') }
  }
  const statusText = labels[payload.event] || labels.completed
  const shortBody = payload.chatTitle ? `${statusText}: ${payload.chatTitle}` : statusText

  if (payload.event === 'approval' || settings.detailLevel !== 'full') {
    return { title: head, body: shortBody, shortBody }
  }

  const snippet = sanitizeSnippet(payload.text)
  const body = snippet ? `${shortBody}\n${snippet}` : shortBody
  return { title: head, body, shortBody }
}

function parseServiceAccount(raw) {
  if (!raw) return null
  let parsed = raw
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw) } catch { return null }
  }
  if (!parsed || typeof parsed !== 'object') return null
  if (typeof parsed.client_email !== 'string' || typeof parsed.private_key !== 'string' || typeof parsed.project_id !== 'string') {
    return null
  }
  if (!parsed.private_key.includes('BEGIN') || !parsed.client_email.includes('@')) return null
  const rawTokenUri = parsed.token_uri === undefined ? 'https://oauth2.googleapis.com/token' : String(parsed.token_uri).trim()
  if (!ALLOWED_GOOGLE_TOKEN_URIS.has(rawTokenUri)) return null
  return {
    project_id: parsed.project_id.trim(),
    client_email: parsed.client_email.trim(),
    private_key: parsed.private_key,
    token_uri: rawTokenUri,
  }
}

function parseGoogleServicesJson(raw) {
  if (!raw) return null
  let parsed = raw
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw) } catch { return null }
  }
  const info = parsed?.project_info
  const client = Array.isArray(parsed?.client) ? parsed.client[0] : null
  const appId = client?.client_info?.mobilesdk_app_id
  const apiKey = client?.api_key?.[0]?.current_key
  const projectId = info?.project_id
  const messagingSenderId = info?.project_number
  if (!projectId || !appId || !apiKey || !messagingSenderId) return null
  return { projectId, appId, apiKey, messagingSenderId }
}

export class Notifications {
  #sseClients = new Set()
  #wsClients = new Set()
  #statusProvider = null
  #fcmAccessToken = null
  #fcmTokenExpiresAt = 0

  constructor(db, auth) {
    this.db = db
    this.auth = auth
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS quota_snapshots(
        profile TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
        windows TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS notification_settings(
        slot INTEGER PRIMARY KEY CHECK(slot = 1),
        data TEXT NOT NULL
      );
    `)
    this.pingTimer = setInterval(() => this.#heartbeat(), 25_000)
    this.pingTimer.unref()
  }

  setStatusProvider(provider) {
    this.#statusProvider = provider
  }

  #readRaw() {
    const row = this.db.prepare('SELECT data FROM notification_settings WHERE slot = 1').get()
    let parsed = {}
    if (row?.data) {
      try { parsed = JSON.parse(row.data) } catch { parsed = {} }
    }
    return {
      enabled: parsed.enabled !== false,
      proxy: parsed.proxy || {},
      weeklyReset: parsed.weeklyReset !== false,
      fiveHourReset: parsed.fiveHourReset !== false,
      weeklyMinimum: parsed.weeklyMinimum ?? 5,
      channel: CHANNELS.has(parsed.channel) ? parsed.channel : 'direct',
      detailLevel: DETAIL_LEVELS.has(parsed.detailLevel) ? parsed.detailLevel : 'short',
      language: LANGUAGES.has(parsed.language) ? parsed.language : 'ru',
      onlyWhenAway: parsed.onlyWhenAway !== false,
      firebase: {
        serviceAccount: parsed.firebase?.serviceAccount || null,
        client: parsed.firebase?.client || { projectId: '', appId: '', apiKey: '', messagingSenderId: '' },
      },
      ntfy: {
        url: parsed.ntfy?.url || 'https://ntfy.sh',
        topic: parsed.ntfy?.topic || '',
        authKind: ['none', 'bearer', 'basic'].includes(parsed.ntfy?.authKind) ? parsed.ntfy.authKind : 'none',
        token: parsed.ntfy?.token || '',
        username: parsed.ntfy?.username || '',
        password: parsed.ntfy?.password || '',
      },
    }
  }

  #saveRaw(data) {
    this.db.prepare('INSERT INTO notification_settings (slot, data) VALUES (1, ?) ON CONFLICT(slot) DO UPDATE SET data = excluded.data')
      .run(JSON.stringify(data))
  }

  publicSettings(includeDeviceSecrets = false) {
    const s = this.#readRaw()
    const client = s.firebase.client
    const hasClient = Boolean(client?.projectId && client?.appId && client?.apiKey && client?.messagingSenderId)
    return {
      enabled: s.enabled,
      proxy: s.proxy,
      weeklyReset: s.weeklyReset,
      fiveHourReset: s.fiveHourReset,
      weeklyMinimum: s.weeklyMinimum,
      channel: s.channel,
      detailLevel: s.detailLevel,
      language: s.language,
      onlyWhenAway: s.onlyWhenAway,
      firebase: {
        configured: Boolean(s.firebase.serviceAccount && hasClient),
        hasServiceAccount: Boolean(s.firebase.serviceAccount),
        serviceAccountEmail: s.firebase.serviceAccount?.client_email || '',
        client: {
          projectId: client.projectId || '',
          appId: client.appId || '',
          apiKey: client.apiKey || '',
          messagingSenderId: client.messagingSenderId || '',
        },
      },
      ntfy: {
        configured: Boolean(s.ntfy.url && s.ntfy.topic),
        url: s.ntfy.url,
        topic: s.ntfy.topic,
        authKind: s.ntfy.authKind,
        hasToken: Boolean(s.ntfy.token),
        username: s.ntfy.username,
        hasPassword: Boolean(s.ntfy.password),
        ...(includeDeviceSecrets ? {
          token: s.ntfy.token,
          password: s.ntfy.password,
        } : {}),
      },
    }
  }

  update(payload) {
    if (!payload || typeof payload !== 'object') {
      throw new Fault('UTR-560', 'Choose a supported notification channel and detail level.')
    }
    const current = this.#readRaw()
    if (payload.weeklyReset !== undefined) current.weeklyReset = Boolean(payload.weeklyReset)
    if (payload.fiveHourReset !== undefined) current.fiveHourReset = Boolean(payload.fiveHourReset)
    if (payload.weeklyMinimum !== undefined) {
      if (!Number.isInteger(payload.weeklyMinimum) || payload.weeklyMinimum < 0 || payload.weeklyMinimum > 100) {
        throw new Fault('UTR-569', 'Enter a whole percentage from 0 to 100.')
      }
      current.weeklyMinimum = payload.weeklyMinimum
    }
    if (payload.proxy) current.proxy = Object.fromEntries(Object.keys(proxyAlerts).map(k => [k, payload.proxy[k] !== false]))
    if (payload.enabled !== undefined) current.enabled = Boolean(payload.enabled)
    if (payload.onlyWhenAway !== undefined) current.onlyWhenAway = Boolean(payload.onlyWhenAway)
    if (payload.channel !== undefined) {
      if (!CHANNELS.has(payload.channel)) throw new Fault('UTR-560', 'Choose a supported notification channel and detail level.')
      current.channel = payload.channel
    }
    if (payload.detailLevel !== undefined) {
      if (!DETAIL_LEVELS.has(payload.detailLevel)) throw new Fault('UTR-560', 'Choose a supported notification channel and detail level.')
      current.detailLevel = payload.detailLevel
    }
    if (payload.language !== undefined) {
      if (!LANGUAGES.has(payload.language)) throw new Fault('UTR-560', 'Choose a supported notification channel and detail level.')
      current.language = payload.language
    }

    if (payload.firebase && typeof payload.firebase === 'object') {
      if (payload.firebase.clearServiceAccount) {
        current.firebase.serviceAccount = null
        this.#fcmAccessToken = null
        this.#fcmTokenExpiresAt = 0
      } else if (payload.firebase.serviceAccountJson) {
        const parsed = parseServiceAccount(payload.firebase.serviceAccountJson)
        if (!parsed) throw new Fault('UTR-561', 'Enter valid Firebase service account and client settings.')
        current.firebase.serviceAccount = parsed
        if (!current.firebase.client.projectId) current.firebase.client.projectId = parsed.project_id
        this.#fcmAccessToken = null
        this.#fcmTokenExpiresAt = 0
      }
      if (payload.firebase.googleServicesJson) {
        const extracted = parseGoogleServicesJson(payload.firebase.googleServicesJson)
        if (!extracted) throw new Fault('UTR-561', 'Enter valid Firebase service account and client settings.')
        current.firebase.client = extracted
      }
      if (payload.firebase.client && typeof payload.firebase.client === 'object') {
        const nextClient = { ...current.firebase.client }
        for (const key of ['projectId', 'appId', 'apiKey', 'messagingSenderId']) {
          if (typeof payload.firebase.client[key] === 'string') {
            nextClient[key] = payload.firebase.client[key].trim().slice(0, 200)
          }
        }
        current.firebase.client = nextClient
      }
    }

    if (payload.ntfy && typeof payload.ntfy === 'object') {
      if (payload.ntfy.url !== undefined) {
        const cleanUrl = validHttpsOrHttpUrl(payload.ntfy.url)
        if (!cleanUrl) throw new Fault('UTR-562', 'Enter a valid ntfy server URL and topic.')
        current.ntfy.url = cleanUrl
      }
      if (payload.ntfy.topic !== undefined) {
        const topic = String(payload.ntfy.topic || '').trim()
        if (topic && !/^[a-zA-Z0-9_-]{1,128}$/.test(topic)) {
          throw new Fault('UTR-562', 'Enter a valid ntfy server URL and topic.')
        }
        current.ntfy.topic = topic
      }
      if (payload.ntfy.authKind !== undefined) {
        if (!['none', 'bearer', 'basic'].includes(payload.ntfy.authKind)) {
          throw new Fault('UTR-562', 'Enter a valid ntfy server URL and topic.')
        }
        current.ntfy.authKind = payload.ntfy.authKind
      }
      if (typeof payload.ntfy.token === 'string' && payload.ntfy.token !== '') {
        current.ntfy.token = payload.ntfy.token.trim().slice(0, 512)
      } else if (payload.ntfy.clearToken) {
        current.ntfy.token = ''
      }
      if (typeof payload.ntfy.username === 'string') {
        current.ntfy.username = payload.ntfy.username.trim().slice(0, 128)
      }
      if (typeof payload.ntfy.password === 'string' && payload.ntfy.password !== '') {
        current.ntfy.password = payload.ntfy.password.slice(0, 256)
      } else if (payload.ntfy.clearPassword) {
        current.ntfy.password = ''
      }
    }

    if (current.channel === 'ntfy' && (!current.ntfy.url || !current.ntfy.topic)) {
      throw new Fault('UTR-562', 'Enter a valid ntfy server URL and topic.')
    }
    if (current.channel === 'firebase') {
      const c = current.firebase.client
      if (!current.firebase.serviceAccount || !c.projectId || !c.appId || !c.apiKey || !c.messagingSenderId) {
        throw new Fault('UTR-561', 'Enter valid Firebase service account and client settings.')
      }
    }

    this.#saveRaw(current)
    this.broadcastStatus()
    return this.publicSettings(false)
  }

  #currentStatus() {
    return this.#statusProvider ? this.#statusProvider() : { activeTasks: [] }
  }

  broadcastStatus() {
    const packet = JSON.stringify({ type: 'status', ...this.#currentStatus() })
    for (const res of this.#sseClients) {
      try { res.write(`event: status\ndata: ${packet}\n\n`) } catch { this.#sseClients.delete(res) }
    }
    for (const ws of this.#wsClients) {
      if (ws.readyState === 1) ws.send(packet)
    }
  }

  #heartbeat() {
    for (const res of this.#sseClients) {
      try { res.write(': ping\n\n') } catch { this.#sseClients.delete(res) }
    }
    for (const ws of this.#wsClients) {
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'ping', at: Date.now() }))
    }
  }

  attachSse(response) {
    if (this.#sseClients.size >= MAX_SSE_CLIENTS) {
      if (!response.headersSent) {
        response.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        response.end(JSON.stringify({ code: 'UTR-009', message: 'Too many active event streams.' }))
      }
      return false
    }
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    this.#sseClients.add(response)
    const init = JSON.stringify({ type: 'status', ...this.#currentStatus() })
    response.write(`event: status\ndata: ${init}\n\n`)
    const cleanup = () => this.#sseClients.delete(response)
    response.on('close', cleanup)
    response.on('error', cleanup)
    return true
  }

  attachWs(socket, { native = false } = {}) {
    const active = [...this.#wsClients].filter(client => Boolean(client.isNativeEvents) === Boolean(native)).length
    if (active >= (native ? MAX_NATIVE_WS_CLIENTS : MAX_WS_CLIENTS)) {
      try { socket.close(1013, 'Too many connections') } catch {}
      return false
    }
    if (native) socket.isNativeEvents = true
    this.#wsClients.add(socket)
    if (socket.readyState === 1) {
      socket.send(JSON.stringify({ type: 'status', ...this.#currentStatus() }))
    }
    const cleanup = () => this.#wsClients.delete(socket)
    socket.on('close', cleanup)
    socket.on('error', cleanup)
    return true
  }

  clearQuota(profile) {
    this.db.prepare('DELETE FROM quota_snapshots WHERE profile = ?').run(profile)
  }

  quotaSnapshot(profile) {
    const row = this.db.prepare('SELECT windows FROM quota_snapshots WHERE profile = ?').get(profile)
    return row ? JSON.parse(row.windows) : {}
  }

  async observeQuota(profile, { windows, at }) {
    const previous = this.quotaSnapshot(profile.id)
    const current = Object.fromEntries(windows.filter(w => ['5h', '1w'].includes(w.label)).map(w => [w.label, w]))
    if (!Object.keys(current).length) return
    const next = { ...previous, ...current }
    this.db.prepare('INSERT OR REPLACE INTO quota_snapshots(profile, windows) VALUES (?, ?)').run(profile.id, JSON.stringify(next))
    const settings = this.#readRaw()
    if (!settings.enabled) return
    const reset = label => {
      const old = previous[label], now = current[label]
      if (!old?.resetAt || !now || old.resetAt > at) return false
      return now.resetAt > at || (now.resetAt == null && now.remaining === 100)
    }
    const weeklyRemaining = current['1w']?.remaining
    const fiveRemaining = current['5h']?.remaining
    const weekly = settings.weeklyReset && reset('1w')
    const balance = current['1w']?.fraction ?? (weeklyRemaining / 100)
    const fiveHour = settings.fiveHourReset && reset('5h') && balance >= settings.weeklyMinimum / 100 &&
      !(previous['5h'].remaining === 100 && fiveRemaining === 100)
    if (weekly || fiveHour) {
      await this.notify({ event: 'reset', profile: profile.id, accountLabel: profile.label,
        weekly, fiveHour, weeklyRemaining, fiveRemaining })
    }
  }

  async notify(payload) {
    const settings = this.#readRaw()
    this.broadcastStatus()
    if (payload.event === 'proxy' && settings.proxy[payload.kind] === false) return { skipped: true }
    if (!settings.enabled && payload.event !== 'test') return { skipped: true }
    if (payload.event !== 'test' && settings.onlyWhenAway && payload.viewing) return { skipped: true }

    if (payload.event === 'failed' && payload.exhausted && payload.profile) {
      const known = this.quotaSnapshot(payload.profile)
      const exhausted = Object.values(known).filter(window => !window.remaining && window.resetAt > Date.now())
      const label = payload.exhausted.label || (exhausted.length === 1 ? exhausted[0].label : null)
      payload = { ...payload, exhausted: { label, resetAt: known[label]?.resetAt } }
    }
    const formatted = formatMessage(payload, settings)
    const eventPacket = {
      type: 'notification',
      event: payload.event,
      profile: payload.profile || '',
      project: payload.project || '',
      chat: payload.chat || '',
      title: formatted.title,
      body: formatted.body,
      timestamp: Date.now(),
    }

    // Always broadcast live to connected direct mobile listeners so active app gets immediate event.
    const serialized = JSON.stringify(eventPacket)
    for (const res of this.#sseClients) {
      try { res.write(`event: notification\ndata: ${serialized}\n\n`) } catch { this.#sseClients.delete(res) }
    }
    for (const ws of this.#wsClients) {
      if (ws.readyState === 1) ws.send(serialized)
    }

    if (settings.channel === 'firebase') {
      await this.#sendFirebase(settings.firebase.serviceAccount, eventPacket)
    } else if (settings.channel === 'ntfy') {
      await this.#sendNtfy(settings.ntfy, eventPacket)
    }
    return { ok: true, channel: settings.channel }
  }

  async test(language) {
    const settings = this.#readRaw()
    if (language && LANGUAGES.has(language)) settings.language = language
    const formatted = formatMessage({ event: 'test' }, settings)
    const eventPacket = {
      type: 'notification',
      event: 'test',
      profile: '',
      project: '',
      chat: '',
      title: formatted.title,
      body: formatted.body,
      timestamp: Date.now(),
    }
    if (settings.channel === 'firebase') {
      const targets = this.auth.fcmTargets()
      if (!targets.length) {
        // Still verify we can mint a Google OAuth token with the service account.
        await this.#getFirebaseAccessToken(settings.firebase.serviceAccount)
      } else {
        await this.#sendFirebase(settings.firebase.serviceAccount, eventPacket, true)
      }
    } else if (settings.channel === 'ntfy') {
      await this.#sendNtfy(settings.ntfy, eventPacket, true)
    }
    const serialized = JSON.stringify(eventPacket)
    for (const res of this.#sseClients) {
      try { res.write(`event: notification\ndata: ${serialized}\n\n`) } catch {}
    }
    for (const ws of this.#wsClients) {
      if (ws.readyState === 1) ws.send(serialized)
    }
    return { ok: true, channel: settings.channel }
  }

  async #getFirebaseAccessToken(sa) {
    if (!sa || !ALLOWED_GOOGLE_TOKEN_URIS.has(sa.token_uri)) {
      throw new Fault('UTR-561', 'Enter valid Firebase service account and client settings.')
    }
    if (this.#fcmAccessToken && Date.now() < this.#fcmTokenExpiresAt - 60_000) {
      return this.#fcmAccessToken
    }
    const now = Math.floor(Date.now() / 1000)
    const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
    const claim = base64Url(JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: sa.token_uri,
      exp: now + 3600,
      iat: now,
    }))
    const signingInput = `${header}.${claim}`
    const signer = createSign('RSA-SHA256')
    signer.update(signingInput)
    const signature = signer.sign(sa.private_key, 'base64url')
    const jwt = `${signingInput}.${signature}`
    const res = await fetch(sa.token_uri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) throw new Fault('UTR-563', 'Failed to send test notification.', 502)
    const data = await res.json()
    if (!data?.access_token) throw new Fault('UTR-563', 'Failed to send test notification.', 502)
    this.#fcmAccessToken = data.access_token
    this.#fcmTokenExpiresAt = Date.now() + (Number(data.expires_in) || 3600) * 1000
    return this.#fcmAccessToken
  }

  async #sendFirebase(sa, packet, throwOnError = false) {
    const targets = this.auth.fcmTargets()
    if (!targets.length || !sa) return
    let token
    try {
      token = await this.#getFirebaseAccessToken(sa)
    } catch (error) {
      if (throwOnError) throw error
      console.error('UTR-563', error.message)
      return
    }
    const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`
    for (const target of targets) {
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: {
              token: target.fcm_token,
              android: { priority: 'HIGH' },
              data: {
                event: String(packet.event),
                profile: String(packet.profile),
                project: String(packet.project),
                chat: String(packet.chat),
                title: String(packet.title),
                body: String(packet.body),
                timestamp: String(packet.timestamp),
                fcmProjectId: String(sa.project_id),
              },
            },
          }),
          signal: AbortSignal.timeout(10_000),
        })
        if (!res.ok) {
          const text = await res.text().catch(() => '')
          if (res.status === 404 || text.includes('UNREGISTERED')) {
            this.auth.clearDeviceFcmToken(target.id)
          } else if (throwOnError) {
            throw new Fault('UTR-563', 'Failed to send test notification.', 502)
          }
        }
      } catch (error) {
        if (throwOnError) throw error instanceof Fault ? error : new Fault('UTR-563', 'Failed to send test notification.', 502)
      }
    }
  }

  async #sendNtfy(ntfy, packet, throwOnError = false) {
    if (!ntfy.url || !ntfy.topic) return
    const headers = { 'Content-Type': 'application/json' }
    if (ntfy.authKind === 'bearer' && ntfy.token) {
      headers.Authorization = `Bearer ${ntfy.token}`
    } else if (ntfy.authKind === 'basic' && ntfy.username) {
      headers.Authorization = `Basic ${Buffer.from(`${ntfy.username}:${ntfy.password || ''}`).toString('base64')}`
    }
    const route = `utaru://chat?event=${encodeURIComponent(packet.event)}&profile=${encodeURIComponent(packet.profile)}&project=${encodeURIComponent(packet.project)}&chat=${encodeURIComponent(packet.chat)}`
    const priority = packet.event === 'approval' || packet.event === 'failed' ? 4 : 3
    try {
      const res = await fetch(ntfy.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          topic: ntfy.topic,
          title: packet.title,
          message: packet.body,
          priority,
          tags: [packet.event === 'approval' ? 'warning' : packet.event === 'failed' ? 'x' : 'white_check_mark'],
          click: route,
        }),
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok && throwOnError) throw new Fault('UTR-563', 'Failed to send test notification.', 502)
    } catch (error) {
      if (throwOnError) throw error instanceof Fault ? error : new Fault('UTR-563', 'Failed to send test notification.', 502)
    }
  }

  close() {
    clearInterval(this.pingTimer)
    for (const res of this.#sseClients) {
      try { res.end() } catch {}
    }
    this.#sseClients.clear()
    for (const ws of this.#wsClients) {
      try { ws.terminate() } catch {}
    }
    this.#wsClients.clear()
  }
}
