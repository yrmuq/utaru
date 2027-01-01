import { randomUUID } from 'node:crypto'
import { initializeBuildStorage } from './builds.mjs'
import { activeBuilds, diskWarning } from './maintenance.mjs'
import { measureStorage, StorageMeter } from './storage.mjs'
import { startingResponse } from './startup.mjs'
import { chmodSync, createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createSocketServer } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join, extname } from 'node:path'
import { WebSocketServer } from 'ws'
import { Auth, isHttpsRequest, isPrivateOrLoopback } from './auth.mjs'
import { NativeApi, mutation } from './native-api.mjs'
import { Fault } from './fault.mjs'
import { Notifications } from './notifications.mjs'
import { prepareDirectory, Sandbox } from './sandbox.mjs'
import { Sessions } from './sessions.mjs'
import { WebChats, promptLimit, promptInput } from './web-chats.mjs'
import { State } from './state.mjs'
import { PROVIDERS, UUID, validProject } from './paths.mjs'
import { Webhook } from './webhook.mjs'
import { Usage } from './usage.mjs'
import { RemoteControl } from './remote-control.mjs'
import { AppRelease, Releases } from './releases.mjs'
import { AccountAuth } from './account-auth.mjs'
import { accountLoginMethod } from './login-output.mjs'
import { projectFile } from './project-files.mjs'
import { parseAgyConversations, readProjectDiff, readSwarmSnapshot } from './project-diff.mjs'
import { codexConversations } from './history.mjs'
import { runHeadless } from './headless.mjs'
import { prepareExchange } from './exchange.mjs'
import { ProjectUploads, validUploadName } from './uploads.mjs'
import { SharedAuth } from './shared-auth.mjs'
import { proxyRequest, watchProxy } from './proxy-client.mjs'
import { Packages } from './packages.mjs'
import { Plugins } from './plugins.mjs'
import { skillIndex } from './skill-index.mjs'
import { MessageScheduler } from './scheduler.mjs'
import { ProjectPolicy } from './project-policy.mjs'
import { hassTools } from './shared-hass.mjs'
import { GitHubProjects } from './github-projects.mjs'
import { Bots } from './bots.mjs'
import { formatWallTime, resolveScheduledRunAt, serverTimezone } from './schedule-time.mjs'
import { createChatTheme, fontName, listBuiltInThemes, listChatFonts, listChatThemes, listNotificationSounds,
  resolveThemeImagePath, seedChatFonts, updateChatTheme, validSoundPath } from './chat-appearance.mjs'
import themeCatalog from '../terminal/themes.json' with { type: 'json' }

const root = new URL('../', import.meta.url).pathname
const data = '/core'
const runtime = '/run/utaru'
const initialPassword = process.env.UTARU_WEB_PASSWORD || ''
const initialUser = process.env.UTARU_WEB_USER || 'admin'
const safeMode = /^(?:1|true|yes|on)$/i.test(String(process.env.SAFE_MODE || '').trim())
const fcmConfigFile = String(process.env.FCM_CONFIG_FILE || '').trim()
let healthy = false

if (initialPassword && initialUser.includes(':')) {
  console.error('UTR-001: The web username cannot contain a colon.')
  process.exit(1)
}
delete process.env.UTARU_WEB_PASSWORD
delete process.env.UTARU_WEB_USER
delete process.env.SAFE_MODE
delete process.env.FCM_CONFIG_FILE

const shared = { projects: '/projects', skills: '/skills', plugins: '/plugins', utilities: '/utilities', fonts: '/terminal/fonts', cli: join(data, 'cli') }
const themesDirectory = '/terminal/themes'
const packagedThemes = join(root, 'terminal/built-in-themes')
const packagedFonts = join(root, 'terminal/fonts')
const packagedSounds = join(root, 'terminal/sounds')
process.umask(0o077)
prepareDirectory(data, { owner: 0, mode: 0o711 })
prepareDirectory(runtime, { owner: 0, mode: 0o711 })
for (const path of [shared.projects, shared.skills, shared.plugins, shared.utilities]) mkdirSync(path, { recursive: true, mode: 0o755 })
shared.uploads = new ProjectUploads('/uploads')
for (const path of [shared.fonts, themesDirectory]) {
  if (mkdirSync(path, { recursive: true, mode: 0o755 })) chmodSync(path, 0o755)
}
seedChatFonts(packagedFonts, shared.fonts)
const readAppearance = () => {
  const builtInThemes = listBuiltInThemes(packagedThemes)
  return {
    fonts: listChatFonts(shared.fonts, packagedFonts),
    builtInThemes,
    themes: listChatThemes(themesDirectory, builtInThemes),
    sounds: listNotificationSounds(packagedSounds),
  }
}
let appearance = readAppearance()
prepareDirectory(shared.cli, { mode: 0o755 })
const integrations = new SharedAuth(join(data, 'shared-auth'), join(runtime, 'shared-auth'))
shared.auth = integrations.catalogDir
shared.openChatSocket = chatId => integrations.openChatSocket(chatId)
shared.closeChatSocket = chatId => integrations.closeChatSocket(chatId)
const sandbox = new Sandbox(shared, data, runtime)
const skills = skillIndex(shared.skills, () => sandbox.refreshSkillsAccess(), list => shared.policy?.reconcileSkills(list))
shared.skillIndex = skills
const sessions = new Sessions(sandbox)
const state = new State(data, shared.projects, sandbox, sessions)
const storageMeter = new StorageMeter(options => measureStorage(state.profiles(), state.projectNames(), '/', options))
const plugins = new Plugins(state, shared.plugins, runtime)
shared.pluginIndex = plugins
const packages = new Packages(state, shared, integrations.github)
const githubProjects = new GitHubProjects(integrations.github)
const auth = new Auth(state.db, { safeMode })
const native = new NativeApi(auth)
const notifications = new Notifications(state.db, auth, { fcmConfigFile })
const webChats = sessions.web = new WebChats(sandbox, state)
integrations.onAgentStatus = (sessionId, event) => webChats.get(sessionId)?.childStatus(event)
const policy = shared.policy = new ProjectPolicy(state, integrations, skills, plugins, notifications)
function scopeOf(request) {
  if (!request) return null
  const { chat, token } = request
  if (chat.startsWith('bot-')) {
    const job = [...bots.active.values()].find(j => j.id === chat.slice(4))
    if (!job || job.controller.signal.aborted || token !== undefined) return null
    return { info:job, ask:r => bots.authorize(r), stop:() => {
      bots.suspend(job.task)
      job.controller.abort()
    } }
  }
  const session = webChats.get(chat)
  if (session && (token === undefined || session.authToken === token))
    return { info:session.info, ask:r => session.authorizeVault(r), stop:() => session.securityStop() }
  return token === undefined ? policy.scopes.get(chat) : null
}
integrations.mayDiscover = (ctx,key) => policy.allowed(scopeOf(ctx)?.info,key)
integrations.onHassWrite = ctx => {
  const job = ctx.chat.startsWith('bot-') && scopeOf(ctx)?.info
  if (job) job.hassWrite = true
}
integrations.setAuthorizer(request => policy.authorize(scopeOf(request),request))
policy.onChange = (project,removed,changed) => {
  for (const approval of bots.approvals.values()) {
    if (approval.job === bots.running(project)?.id && removed.includes(approval.key)) approval.respond('deny')
  }
  sessions.policyChanged(project,removed,changed)
  if (changed) {
    remote.policyChanged(project)
    void sandbox.refreshSharedPackageAccess()
  }
}
const accountLabel = profileId => {
  try { return state.profile(profileId).label } catch { return '' }
}
const activeTasks = () => sessions.list()
  .filter(session => ['working', 'waiting'].includes(session.status))
  .map(session => ({
    id: session.id,
    profile: session.profile,
    profileLabel: accountLabel(session.profile),
    project: session.project || '',
    chat: session.chat || '',
    status: session.status,
  })).concat([...bots.active.entries()].map(([project, job]) => ({
    id: job.id, profile: job.profile, profileLabel: accountLabel(job.profile),
    project, chat: job.task, status: [...bots.approvals.values()].some(a => a.job === job.id) ? 'waiting' : 'working',
  })))
notifications.setStatusProvider(() => ({ activeTasks: activeTasks() }))
const dispatchChatNotification = event => {
  native.changes.change('state')
  void notifications.notify({ ...event, accountLabel: accountLabel(event.profile) }).catch(() => {})
}
sessions.onStatusChanged = state.onStatusChanged = () => {
  notifications.broadcastStatus()
  native.changes.change('state')
}
state.onChatNotification = dispatchChatNotification
state.onNativeChange = domain => native.changes.change(domain)
sessions.onChatCompleted = chat => {
  shared.publicFiles?.repair?.(chat.project)
  shared.privateFiles?.repair?.(chat.project)
  state.completeChat(chat)
  dispatchChatNotification({
    event: chat.exhausted ? 'failed' : 'completed',
    exhausted: chat.exhausted,
    profile: chat.profile,
    project: chat.project,
    chat: chat.chat,
    viewing: sessions.isViewingChat(chat.profile, chat.project, chat.chat),
  })
}
sessions.onChatAttention = chat => {
  dispatchChatNotification({
    event: 'approval',
    profile: chat.profile,
    project: chat.project,
    chat: chat.chat,
    viewing: sessions.isViewingChat(chat.profile, chat.project, chat.chat),
  })
}
sessions.onChatViewed = chat => state.markChatRead(chat)
const webhookOptions = {}
for (const [option, suffix] of Object.entries({
  token: 'TOKEN', model: 'MODEL', reasoning: 'REASONING', callback: 'CALLBACK_URL', timeout: 'TIMEOUT_MS',
})) {
  const key = 'UTARU_WEBHOOK_' + suffix
  webhookOptions[option] = process.env[key]?.trim()
  delete process.env[key]
}
const webhook = new Webhook(state, sandbox, sessions, webhookOptions)
const usage = new Usage(sandbox, (profile, snapshot) => {
  native.changes.change('usage')
  void notifications.observeQuota(profile, snapshot).catch(() => console.warn('UTR-185: Could not process quota snapshot.'))
})
let pollingUsage = false
async function pollUsage() {
  if (pollingUsage || !healthy) return
  pollingUsage = true
  try {
    const settings = notifications.publicSettings()
    if (!settings.enabled || !(settings.weeklyReset || settings.fiveHourReset)) return
    for (const profile of state.profiles()) {
      const login = logins.get(profile.id)
      if (!healthy || profile.deleting || releases.updating.has(profile.provider) ||
          (login && !login.closedAt && ['preparing', 'starting', 'ready'].includes(login.stage))) continue
      await usage.read(profile, { checkingSignIn: true })
    }
  } catch {
    console.warn('UTR-186: Background quota check failed.')
  } finally { pollingUsage = false }
}
const usageGeneration = randomUUID()
const bots = new Bots({ state, sandbox, sessions, usage, notifications, github: integrations.github })
const remote = new RemoteControl(state, sandbox, sessions)
const releases = new Releases(state, sandbox, sessions, remote)
releases.onVersionChanged = provider => {
  if (!['grok', 'antigravity'].includes(provider)) return
  const profiles = state.profiles().filter(profile => profile.provider === provider)
  usage.providerUpdated(provider, profiles)
  for (const profile of profiles) accountAuth.invalidateCheck(profile.id)
  native.changes.change('usage')
}
releases.onChange = () => native.changes.change('state')
let proxyPhase = 'off'
const appRelease = new AppRelease(state.db, readFileSync(join(root, 'VERSION'), 'utf8').trim())
const scheduler = new MessageScheduler({
  state,
  webChats,
  openChat: payload => startSession(payload),
})

async function scheduleAssets({ project, files = [], skills: paths = [] }) {
  promptInput({ text: 'schedule', files }, { text: true, image: true, pdf: true, audio: true, video: true })
  if (!Array.isArray(paths)) throw new Fault('UTR-339', 'Choose available shared skills.')
  const selected = [...new Set(paths)]
  if (selected.some(path => !policy.read(project).skills.includes(path))) throw new Fault('UTR-339', 'Choose available shared skills.')
  const catalog = new Map((selected.length ? await skills.list() : []).map(skill => [skill.path, skill.name]))
  if (selected.some(path => !catalog.has(path))) throw new Fault('UTR-339', 'Choose available shared skills.')
  const labels = [...selected.map(path => 'skill: ' + catalog.get(path)), ...files.map(file => file.name)]
  return { files, skills: selected, labels }
}

function scheduleResponse(scope) {
  const tz = serverTimezone()
  const now = Date.now()
  const items = state.listScheduled(scope).map(item => ({
    ...item,
    wall: formatWallTime(item.runAt, tz),
  }))
  return {
    timezone: tz,
    serverNow: now,
    serverWall: formatWallTime(now, tz),
    items,
  }
}
const accountAuth = new AccountAuth(sandbox, usage, () => native.changes.change('state'))
const logins = new Map()
sessions.onClosed = session => {
  native.changes.change('state')
  if (session.mode === 'login') {
    const login = logins.get(session.profile)
    if (login?.session?.id === session.id) {
      login.closedAt ??= Date.now()
      login.exitCode = session.exitCode
      if (session.loginError && login.stage === 'ready') {
        Object.assign(login, { stage: 'failed', code: session.loginError })
      }
    }
    accountAuth.forget(session.profile)
    usage.forget(session.profile)
    notifications.clearQuota(session.profile)
    try {
      const owner = state.profile(session.profile)
      void accountAuth.verify(owner, {
        afterLogin: true,
        startedAt: login?.startedAt ?? session.startedAt,
      }).catch(() => {})
    } catch {}
  }
}
state.remote = remote
sessions.updating = releases.updating
sandbox.onInstall = provider => { if (!releases.updating.has(provider)) void releases.check(provider) }

const liveAuthConnections = new Set()

function trackAuthConnection(authContext, closeFn) {
  const entry = {
    close: closeFn,
    sessionId: authContext?.kind === 'cookie' ? authContext.session?.id ?? null : null,
    deviceId: authContext?.kind === 'device'
      ? authContext.device?.id ?? null
      : (authContext?.kind === 'cookie' ? authContext.session?.device_id ?? null : null),
  }
  liveAuthConnections.add(entry)
  return () => liveAuthConnections.delete(entry)
}

function revokeConnections({ all = false, allSessions = false, sessionId = null, deviceId = null, exceptSessionId = null, exceptDeviceId = null } = {}) {
  for (const entry of [...liveAuthConnections]) {
    const keep = (exceptSessionId && entry.sessionId === exceptSessionId) ||
      (exceptDeviceId && entry.deviceId === exceptDeviceId)
    if (keep) continue
    const match = all ||
      (allSessions && entry.sessionId !== null) ||
      (sessionId && entry.sessionId === sessionId) ||
      (deviceId && entry.deviceId === deviceId)
    if (match) {
      liveAuthConnections.delete(entry)
      try { entry.close() } catch {}
    }
  }
}

function requestHost(request) {
  if (isPrivateOrLoopback(request?.socket?.remoteAddress)) {
    const forwarded = String(request.headers['x-forwarded-host'] || '').split(',')[0].trim()
    if (forwarded) return forwarded
  }
  return request.headers.host || ''
}

function sameOrigin(request, requireOrigin = false) {
  const origin = request.headers.origin
  if (!origin) {
    if (!requireOrigin) return true
    return request.headers['sec-fetch-site'] === 'same-origin'
  }
  try {
    const url = new URL(origin)
    if (!['http:', 'https:'].includes(url.protocol)) return false
    const host = request.headers.host
    const forwardedHost = requestHost(request)
    return url.host === host || Boolean(forwardedHost && url.host === forwardedHost)
  } catch {
    return false
  }
}

function fromContainer(request) {
  return Object.values(networkInterfaces()).flat().some(info => info.address === request.socket.remoteAddress)
}

function isPublicShellPath(path) {
  return assets.has(path) || path.startsWith('/fonts/') || path.startsWith('/theme-images/built-in/')
}

function json(response, status, value) {
  if (status < 400 && response.req?.changeDomain) native.changes.change(response.req.changeDomain)
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(value))
}

async function body(request, webhookRequest = false, maxBytes = webhookRequest ? 256 * 1024 : 16_384, timeoutMs = 15_000) {
  if (!webhookRequest && !request.native && !(request.headers['content-type'] || '').startsWith('application/json')) {
    throw new Fault('UTR-002', 'This operation requires a JSON request.', 415)
  }
  const chunks = []
  let bytes = 0
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    request.destroy()
  }, timeoutMs)
  timer.unref()
  try {
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      bytes += chunk.length
      if (bytes > maxBytes) {
        request.resume()
        throw new Fault('UTR-003', 'The request is too large.', 413)
      }
      chunks.push(chunk)
    }
  } catch (error) {
    if (timedOut) throw new Fault('UTR-004', 'The request timed out.', 408)
    throw error
  } finally {
    clearTimeout(timer)
  }
  if (timedOut) throw new Fault('UTR-004', 'The request timed out.', 408)
  let result
  try { result = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {
    throw new Fault('UTR-004', 'The request contains invalid JSON.')
  }
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Fault('UTR-004', 'The request contains invalid JSON.')
  const payload = request.native ? native.parse(request, result) : result
  if (request.apiPath) request.changeDomain = mutation(request.apiPath, payload)
  return payload
}

async function startSession(payload, prepared, checkAttempt) {
  const { mode, chat } = payload
  const view = payload.view ?? 'cli'
  if (!['cli', 'utaru'].includes(view)) throw new Fault('UTR-251', 'Choose a supported chat view.')
  const { loginMethod } = payload
  if (!['new', 'resume', 'shell', 'login'].includes(mode)) throw new Fault('UTR-035', 'Choose a terminal action.')
  if (mode === 'login' && loginMethod !== undefined && !['code', 'oauth'].includes(loginMethod)) {
    throw new Fault('UTR-098', 'Choose a sign-in method.')
  }
  if (mode === 'resume' && (typeof chat !== 'string' || !UUID.test(chat))) throw new Fault('UTR-036', 'The chat ID is invalid.')
  const project = payload.project ?? null
  const verify = () => {
    const profile = state.profile(payload.profile)
    if (project !== null) {
      state.project(project)
      state.ensureAvailable(project)
    }
    if ((mode === 'new' || mode === 'resume') && project === null) throw new Fault('UTR-037', 'Choose a project for this chat.')
    if (bots.running(project)?.policy === 'wait') throw new Fault('UTR-602','Wait for the bot to finish its work.',409)
    const writable = project !== null && state.binding(project) === profile.id
    if (mode === 'new' && !writable) throw new Fault('UTR-038', 'Assign the project to this account to start a new chat.', 409)
    return { profile, writable }
  }
  const { profile } = await state.serial(verify)
  await sessions.prepare(profile, mode)
  prepared?.()
  const result = await state.serial(async () => {
    checkAttempt?.()
    const { writable } = verify()
    if (mode === 'resume') {
      const rows = await sandbox.metadata(profile, 'list', { id: chat })
      if (!rows.some(row => row.project === project && row.id === chat)) throw new Fault('UTR-039', 'This chat does not belong to the selected account and project.', 404)
    }
    const preview = mode === 'resume' && view === 'utaru' && payload.preview === true
    const options = { project, writable, mode, view, chat: mode === 'resume' ? chat : null, loginMethod, preview }
    return { session: ['new', 'resume'].includes(mode) ? sessions.openChat(profile, options) : sessions.start(profile, options) }
  })
  return result.session
}

function beginLogin(id, method, view = 'cli') {
  const profile = state.profile(id)
  if (method !== undefined && !['code', 'oauth'].includes(method)) throw new Fault('UTR-098', 'Choose a sign-in method.')
  if (!['cli', 'utaru'].includes(view)) throw new Fault('UTR-251', 'Choose a supported chat view.')
  const loginMethod = accountLoginMethod(profile.provider, view, method)
  const previous = logins.get(id)
  if (previous?.view === 'utaru' && previous.stage === 'ready') loginProgress(id)
  if (['preparing', 'starting', 'cancelling'].includes(previous?.stage) || (previous?.view === 'utaru' && previous.stage === 'ready')) {
    if (previous.loginMethod !== loginMethod || previous.view !== view || previous.stage === 'cancelling') {
      throw new Fault('UTR-099', 'Close the current sign-in before switching methods.', 409)
    }
    return view === 'utaru' ? { ok: true, attempt: previous.attempt } : { ok: true }
  }
  const login = { stage: 'preparing', loginMethod, view, attempt: randomUUID(), startedAt: Date.now() }
  logins.set(id, login)
  const checkAttempt = () => {
    if (logins.get(id) !== login || login.stage === 'cancelling') {
      throw new Fault('UTR-078', 'This sign-in attempt is no longer available.', 404)
    }
  }
  void startSession({ profile: id, mode: 'login', loginMethod, view }, () => {
    checkAttempt()
    login.stage = 'starting'
  }, checkAttempt).then(session => {
    if (logins.get(id) !== login || login.stage === 'cancelling') return sessions.stopAndWait(session.id)
    accountAuth.forget(id)
    usage.forget(id)
    Object.assign(login, { stage: 'ready', percent: 100, session })
  }).catch(error => {
    if (logins.get(id) !== login || login.stage === 'cancelling') return
    if (!(error instanceof Fault)) console.error('UTR-077', error.message)
    Object.assign(login, { stage: 'failed', code: error instanceof Fault ? error.code : 'UTR-077' })
  })
  return view === 'utaru' ? { ok: true, attempt: login.attempt } : { ok: true }
}

async function cancelLogin(id, attempt) {
  const login = logins.get(id)
  if (login?.view !== 'utaru' || login.attempt !== attempt) {
    throw new Fault('UTR-078', 'This sign-in attempt is no longer available.', 404)
  }
  login.stage = 'cancelling'
  if (login.session) await sessions.stopAndWait(login.session.id)
  if (logins.get(id) === login) logins.delete(id)
}

function loginProgress(id) {
  const profile = state.profile(id)
  const login = logins.get(id)
  if (!login) throw new Fault('UTR-078', 'This sign-in attempt is no longer available.', 404)
  const meta = { view: login.view, loginMethod: login.loginMethod, attempt: login.attempt }
  if (login.view === 'utaru' && login.stage === 'ready') {
    if (accountAuth.status(profile, true)) {
      if (!login.closedAt && profile.provider !== 'antigravity') usage.forget(id)
      login.stage = 'complete'
      void sessions.stopAndWait(login.session.id)
    } else {
      const challenge = sessions.signInChallenge(login.session.id)
      if (challenge) return { ...meta, stage: 'ready', session: login.session, ...challenge }
      login.closedAt ??= Date.now()
      const postCheck = accountAuth.recentCheck(profile.id, login.closedAt)
      if (accountAuth.checking(profile.id) ||
          (!postCheck?.conclusive && Date.now() - login.closedAt < 20_000) ||
          (postCheck?.signedIn === false && Date.now() - login.closedAt < 1500)) {
        return { ...meta, stage: 'verifying' }
      }
      Object.assign(login, { stage: 'failed', code: 'UTR-405' })
    }
  }
  if (login.stage === 'starting') return { ...meta, stage: 'starting', percent: 98 }
  if (login.stage !== 'preparing') return { ...meta, stage: login.stage, percent: login.percent,
    ...(login.view === 'cli' ? { session: login.session } : {}), code: login.code }
  const progress = sandbox.installProgress(profile.provider) ?? (existsSync(sandbox.binary(profile.provider))
    ? { stage: 'starting', percent: 95 } : { stage: 'checking', percent: 5 })
  return { ...meta, ...progress }
}

const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.ini': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.webm': 'audio/webm',
  '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.avif': 'image/avif', '.ico': 'image/x-icon',
}
const assets = new Map([
  ['/', 'terminal/index.html'],
  ['/ui/mask.woff', 'terminal/ui/mask.woff'],
  ['/app.js', 'terminal/app.js'],
  ['/themes.json', 'terminal/themes.json'],
  ['/style.css', 'terminal/style.css'],
  ['/workspace.css', 'terminal/workspace.css'],
  ['/dialogs.css', 'terminal/dialogs.css'],
  ['/ui-design.css', 'terminal/ui-design.css'],
  ['/ui/ui-design.js', 'terminal/ui/ui-design.js'],
  ['/manifest.webmanifest', 'terminal/manifest.webmanifest'],
  ['/sw.js', 'terminal/sw.js'],
  ['/favicon.ico', 'assets/favicon.ico'],
  ['/assets/favicon-large.ico', 'assets/favicon-large.ico'],
  ['/assets/icon-192.png', 'assets/icon-192.png'],
  ['/assets/sheep-logo.png', 'assets/sheep-logo.png'],
  ['/vendor/xterm.js', 'node_modules/@xterm/xterm/lib/xterm.js'],
  ['/vendor/xterm.css', 'node_modules/@xterm/xterm/css/xterm.css'],
  ['/vendor/fit.js', 'node_modules/@xterm/addon-fit/lib/addon-fit.js'],
  ['/vendor/marked.js', 'node_modules/marked/lib/marked.umd.js'],
  ['/vendor/purify.js', 'node_modules/dompurify/dist/purify.min.js'],
])
for (const name of ['i18n', 'theme-colors', 'chat-theme', 'appearance-menu', 'icons', 'workspace', 'settings', 'dialogs', 'theme-demo', 'auth-text', 'auth-assist', 'auth-screen', 'account-login', 'copy-selection', 'integrations', 'usage-policy', 'chat-markup', 'preview', 'md-preview', 'chat-files', 'chat-sounds', 'model-label', 'emoji-picker', 'web-chat']) assets.set(`/ui/${name}.js`, `terminal/ui/${name}.js`)
assets.set('/vendor/emoji-en.json', 'node_modules/emojibase-data/en/data.json')
assets.set('/vendor/emoji-ru.json', 'node_modules/emojibase-data/ru/data.json')
assets.set('/web-chat.css', 'terminal/web-chat.css')
assets.set('/md-preview.css', 'terminal/md-preview.css')
for (const font of ['inter-latin', 'inter-cyrillic', 'onest-latin', 'onest-cyrillic', 'emoji']) {
  assets.set('/ui/' + font + '.woff2', 'terminal/ui/' + font + '.woff2')
}
assets.set('/ui/proxy.js', 'terminal/ui/proxy.js')
assets.set('/proxy.css', 'terminal/proxy.css')
assets.set('/ui/packages.js', 'terminal/ui/packages.js')
assets.set('/vendor/codemirror.js', 'node_modules/codemirror/lib/codemirror.js')
assets.set('/vendor/codemirror.css', 'node_modules/codemirror/lib/codemirror.css')
for (const mode of ['xml', 'markdown', 'javascript', 'yaml', 'python', 'shell', 'css', 'htmlmixed']) {
  assets.set('/vendor/mode-' + mode + '.js', 'node_modules/codemirror/mode/' + mode + '/' + mode + '.js')
}
assets.set('/ui/plugins.js', 'terminal/ui/plugins.js')
assets.set('/ui/project-policy.js', 'terminal/ui/project-policy.js')
assets.set('/plugins.css', 'terminal/plugins.css')
assets.set('/ui/bots.js', 'terminal/ui/bots.js')
assets.set('/bots.css', 'terminal/bots.css')
assets.set('/ui/github-projects.js', 'terminal/ui/github-projects.js')
assets.set('/github-projects.css', 'terminal/github-projects.css')
assets.set('/ui/split-chat.js', 'terminal/ui/split-chat.js')
// Bot avatars use Unicode emoji; portrait image assets were removed.
for (const name of ['English', 'Russian']) assets.set(`/languages/${name}.ini`, `languages/${name}.ini`)
function staticFile(path, response) {
  const file = assets.has(path) ? join(root, assets.get(path)) : null
  let candidates = file ? [file] : []
  if (path.startsWith('/fonts/') && fontName.test(path.slice('/fonts/'.length))) {
    const name = path.slice('/fonts/'.length)
    candidates = [join(shared.fonts, name), join(packagedFonts, name)]
  } else if (path.startsWith('/sounds/')) {
    try {
      const relative = decodeURIComponent(path.slice('/sounds/'.length))
      if (validSoundPath(relative)) candidates = [join(packagedSounds, relative)]
    } catch { /* Ignore malformed sound paths. */ }
  } else if (path.startsWith('/theme-images/')) {
    const parts = path.slice('/theme-images/'.length).split('/')
    if (parts.length === 3 && (parts[0] === 'built-in' || parts[0] === 'custom')) {
      const baseDir = parts[0] === 'built-in' ? packagedThemes : themesDirectory
      const resolved = resolveThemeImagePath(baseDir, parts[1], parts[2])
      if (resolved) candidates = [resolved.path]
    }
  }
  for (const candidate of candidates) {
    try {
      if (!lstatSync(candidate).isFile()) continue
      response.writeHead(200, {
        'Content-Type': types[extname(candidate).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      })
      const stream = createReadStream(candidate)
      stream.on('error', () => response.destroy())
      stream.pipe(response)
      return
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  throw new Fault('UTR-005', 'This page or asset could not be found.', 404)
}

function integrationOrigin(request) {
  if (request.native) {
    const host = requestHost(request)
    if (/^[a-z0-9.\[\]:-]+$/i.test(host)) {
      try { return new URL('https://' + host).origin } catch {}
    }
  } else if (request.headers.origin && sameOrigin(request)) return new URL(request.headers.origin).origin
  throw new Fault('UTR-007', 'This request came from another website.', 403)
}

function revokeHass() {
  for (const { key } of hassTools) policy.revoke(key)
}

async function integrationRequest(path, request, response) {
  if (request.method === 'GET') {
    if (path === '/api/integrations') return json(response, 200, await integrations.status())
    if (path === '/api/integrations/oauth/callback') {
      const { searchParams } = new URL(request.url, 'http://localhost')
      let outcome = 'connected'
      try { await integrations.finish(searchParams.get('state'), searchParams.get('code')) } catch {
        outcome = 'failed'
      }
      response.writeHead(303, { Location: '/?integrations=' + outcome, 'Cache-Control': 'no-store' }).end()
      return
    }
  }
  if (request.method !== 'POST') throw new Fault('UTR-008', 'This request method is not supported.', 405)
  const payload = await body(request, false, 64 * 1024)
  switch (path) {
    case '/api/integrations/oauth/complete':
      if (!request.native) throw new Fault('UTR-005', 'This page or asset could not be found.', 404)
      await integrations.finish(payload.state, payload.code)
      break
    case '/api/integrations/hass/connect':
      await integrations.hass.connect(payload, revokeHass)
      break
    case '/api/integrations/hass/test': return json(response, 200, await integrations.hass.test())
    case '/api/integrations/hass/disconnect':
      integrations.hass.disconnect(revokeHass)
      break
    case '/api/integrations/github/login': integrations.github.login(); break
    case '/api/integrations/github/cancel': integrations.github.cancel(); break
    case '/api/integrations/github/logout': await integrations.github.logout(); policy.revoke('github'); break
    case '/api/integrations/mcp/add': {
      const entry = integrations.add(payload, integrationOrigin(request))
      return json(response, 200, entry.kind === 'remote' ? await integrations.connect(entry.name) : { status: 'connected' })
    }
    case '/api/integrations/mcp/update': {
      const entry = integrations.update(payload.originalName ?? payload.name, payload, integrationOrigin(request))
      if (payload.originalName && payload.originalName !== entry.name) policy.revoke('mcp:' + payload.originalName)
      return json(response, 200, entry.kind === 'remote' ? await integrations.connect(entry.name) : { status: 'connected' })
    }
    case '/api/integrations/mcp/connect': return json(response, 200, await integrations.connect(payload.name))
    case '/api/integrations/mcp/test': return json(response, 200, await integrations.testMcp(payload.name))
    case '/api/integrations/mcp/remove': integrations.remove(payload.name); policy.revoke('mcp:' + payload.name); break
    case '/api/integrations/ssh/add': return json(response, 201, integrations.addSsh(payload))
    case '/api/integrations/ssh/update': {
      const result = integrations.updateSsh(payload.originalName ?? payload.name,payload)
      if (payload.originalName && payload.originalName !== payload.name) policy.revoke('ssh:' + payload.originalName)
      return json(response,200,result)
    }
    case '/api/integrations/ssh/test': return json(response, 200, await integrations.testSsh(payload.name))
    case '/api/integrations/ssh/remove': integrations.removeSsh(payload.name); policy.revoke('ssh:' + payload.name); break
    case '/api/integrations/secrets/add': return json(response, 201, integrations.addSecret(payload))
    case '/api/integrations/secrets/update': {
      const result = integrations.updateSecret(payload.originalName ?? payload.name,payload)
      if (payload.originalName && payload.originalName !== payload.name) policy.revoke('secret:' + payload.originalName)
      return json(response,200,result)
    }
    case '/api/integrations/secrets/remove': integrations.removeSecret(payload.name); policy.revoke('secret:' + payload.name); break
    default: throw new Fault('UTR-005', 'This page or asset could not be found.', 404)
  }
  return json(response, 200, { ok: true })
}

const server = createServer(async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('X-Frame-Options', 'DENY')
  response.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' https: http: data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
  response.setHeader('Referrer-Policy', 'no-referrer')
  if (isHttpsRequest(request)) {
    response.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  }
  let webhookRequest = false
  try {
    let url, path
    try {
      url = new URL(request.url, 'http://localhost')
      path = decodeURIComponent(url.pathname)
    } catch { throw new Fault('UTR-005', 'This page or asset could not be found.', 404) }
    const method = request.method
    webhookRequest = path === '/api/webhook' || path.startsWith('/api/webhook/jobs/')
    if (method === 'GET' && path === '/livez') return json(response, 200, { ok: true, ready: healthy })
    if (method === 'GET' && path === '/healthz') return json(response, healthy ? 200 : 503, { ok: healthy })
    if (!healthy) return startingResponse(request, response, path, shared.buildProgress)
    if (fromContainer(request)) throw new Fault('UTR-007', 'Account processes cannot access the Utaru web interface.', 403)
    if (webhookRequest) {
      const botToken = (request.headers.authorization || '').match(/^Bearer\s+bot_/i) || request.headers['x-webhook-token']?.startsWith('bot_')
      if (botToken && ((method === 'POST' && path === '/api/webhook') ||
          (method === 'GET' && UUID.test(path.slice('/api/webhook/jobs/'.length))))) {
        const reply = bots.webhook(request.headers, method === 'POST' ? await body(request,true) : null,
          method === 'GET' ? path.slice('/api/webhook/jobs/'.length) : null)
        return json(response,reply.status,reply.body)
      }
      webhook.authorize(request.headers)
      if (method === 'POST' && path === '/api/webhook') {
        const payload = await body(request,true)
        if (payload.bot != null || payload.task != null) throw new Fault('UTR-041', 'Invalid or missing webhook token.', 401)
        const accepted = await webhook.accept(request.headers, payload)
        return json(response, accepted.status, accepted.body)
      }
      const id = path.slice('/api/webhook/jobs/'.length)
      if (method === 'GET' && UUID.test(id)) return json(response, 200, webhook.get(id))
      throw new Fault('UTR-043', 'Webhook route or job was not found.', 404)
    }

    if (path.startsWith('/api/v1/')) {
      request.native = native.enter(request, response, url)
      path = request.native.target
      if (request.native.context && !path.startsWith('/api/auth/')) {
        const untrack = trackAuthConnection(request.native.context, () => response.destroy())
        response.once('close', untrack)
      }
      if (method === 'GET') {
        const value = native.read(request.native, webChats)
        if (value !== undefined) return json(response, 200, value)
        if (path.startsWith('/shared/') || path.startsWith('/projects/') || path.startsWith('/uploads/')) {
          return projectFile(request, response, path, state, shared, { download: true })
        }
      }
    }
    const authContext = request.native ? request.native.context : auth.authenticate(request)
    if (method === 'POST' && path.startsWith('/api/')) {
      request.apiPath = path
      if (path === '/api/auth/logout') request.changeDomain = 'auth'
    }
    if (method === 'GET' && isPublicShellPath(path)) return staticFile(path, response)
    if (method === 'GET' && path === '/api/auth/status') return json(response, 200, auth.status(authContext))
    if (method === 'POST' && (path === '/api/auth/setup' || path === '/api/auth/login' || path === '/api/auth/logout')) {
      if (!sameOrigin(request, false)) throw new Fault('UTR-007', 'This request came from another website.', 403)
      if (path === '/api/auth/logout') {
        if (request.native) {
          await body(request)
          const deviceId = authContext.device.id
          auth.revokeDevice(deviceId)
          revokeConnections({ deviceId })
          return json(response, 200, { ok: true })
        }
        if (authContext?.kind === 'cookie' && !sameOrigin(request, true)) {
          throw new Fault('UTR-007', 'This request came from another website.', 403)
        }
        const out = auth.logout(authContext, request)
        if (authContext?.kind === 'cookie' && authContext.session?.id) {
          revokeConnections({ sessionId: authContext.session.id })
        }
        response.setHeader('Set-Cookie', out.cookie)
        return json(response, 200, { ok: true })
      }
      const payload = await body(request, false, 16_384, 10_000)
      const result = path === '/api/auth/setup'
        ? await auth.setup(payload, request, Boolean(request.native))
        : await auth.login(payload, request, Boolean(request.native))
      if (result.cookie) response.setHeader('Set-Cookie', result.cookie)
      return json(response, 200, result.device
        ? { ok: true, username: result.username, device: result.device }
        : { ok: true, username: result.username })
    }

    if (!authContext) throw new Fault('UTR-006', 'Sign in to Utaru.', 401)
    const requireBrowserOrigin = authContext.kind === 'cookie' && method !== 'GET' && method !== 'HEAD'
    if (!sameOrigin(request, requireBrowserOrigin)) throw new Fault('UTR-007', 'This request came from another website.', 403)

    if (request.native && path === '/api/auth/refresh' && method === 'POST') {
      await body(request)
      return json(response, 200, auth.refreshDevice(authContext.device))
    }
    if (path === '/api/auth/sessions' && method === 'GET') {
      return json(response, 200, auth.listSessions(authContext))
    }
    if (path === '/api/auth/device-session' && method === 'POST') {
      if (authContext.kind !== 'device') throw new Fault('UTR-006', 'Sign in to Utaru.', 401)
      const session = auth.exchangeDeviceForSession(authContext.device, request)
      response.setHeader('Set-Cookie', session.cookie)
      return json(response, 200, { ok: true })
    }
    if (path === '/api/auth/devices/push-token' && method === 'POST') {
      if (authContext.kind !== 'device') throw new Fault('UTR-006', 'Sign in to Utaru.', 401)
      const payload = await body(request)
      auth.updateDevicePushToken(authContext.device.id, payload.fcmToken)
      return json(response, 200, { ok: true })
    }
    if (path === '/api/auth/logout-all' && method === 'POST') {
      const payload = await body(request)
      const includeDevices = Boolean(request.native || payload.includeDevices)
      const out = auth.logoutAll(authContext, request, includeDevices)
      revokeConnections(includeDevices ? { all: true } : { allSessions: true })
      if (!request.native) response.setHeader('Set-Cookie', out.cookie)
      return json(response, 200, { ok: true })
    }
    if (path === '/api/auth/password' && method === 'POST') {
      const res = await auth.changeCredentials(await body(request), authContext, request)
      if (res.passwordChanged) {
        revokeConnections({
          all: true,
          exceptSessionId: authContext.kind === 'cookie' ? authContext.session?.id ?? null : null,
          exceptDeviceId: authContext.kind === 'device' ? authContext.device?.id ?? null : null,
        })
      }
      return json(response, 200, { ok: res.ok, username: res.username })
    }
    if (path === '/api/auth/totp/begin' && method === 'POST') {
      const payload = await body(request)
      return json(response, 200, await auth.beginTotp(payload.currentPassword, request))
    }
    if (path === '/api/auth/totp/enable' && method === 'POST') {
      const payload = await body(request)
      return json(response, 200, auth.enableTotp(payload.code, request))
    }
    if (path === '/api/auth/totp/disable' && method === 'POST') {
      const payload = await body(request)
      return json(response, 200, await auth.disableTotp(payload.currentPassword, payload.code, request))
    }
    if (path === '/api/auth/totp/recovery' && method === 'POST') {
      const payload = await body(request)
      return json(response, 200, await auth.regenerateRecoveryCodes(payload.currentPassword, request))
    }
    if (path === '/api/auth/sessions/revoke' && method === 'POST') {
      const payload = await body(request)
      const res = auth.revokeSession(payload.id)
      revokeConnections({ sessionId: String(payload.id || '') })
      return json(response, 200, res)
    }
    if (path === '/api/auth/devices/revoke' && method === 'POST') {
      const payload = await body(request)
      const res = auth.revokeDevice(payload.id)
      revokeConnections({ deviceId: String(payload.id || '') })
      return json(response, 200, res)
    }

    if (path === '/api/proxy' && method === 'POST') {
      const payload = await body(request, false, 512 * 1024)
      if (process.env.UTARU_PROXY !== 'true') return json(response, 200, { unavailable: true })
      return json(response, 200, await proxyRequest(payload))
    }
    if (path === '/api/notifications' && method === 'GET') {
      return json(response, 200, notifications.publicSettings(false))
    }
    if (path === '/api/notifications' && method === 'POST') {
      return json(response, 200, notifications.update(await body(request, false, 64 * 1024)))
    }
    if (path === '/api/notifications/test' && method === 'POST') {
      const payload = await body(request)
      return json(response, 200, await notifications.test(payload.language))
    }
    if (path === '/api/mobile/status' && method === 'GET') {
      return json(response, 200, {
        activeTasks: activeTasks(),
        notifications: notifications.publicSettings(authContext.kind === 'device'),
      })
    }
    if (path === '/api/mobile/events' && method === 'GET') {
      if (notifications.attachSse(response)) {
        const untrack = trackAuthConnection(authContext, () => { try { response.end() } catch {} })
        response.on('close', untrack)
        response.on('error', untrack)
      }
      return
    }
    if (path === '/api/integrations' || path.startsWith('/api/integrations/')) {
      return await integrationRequest(path, request, response)
    }
    if (method === 'GET' && path === '/api/packages/export') {
      const params = new URL(request.url, 'http://localhost').searchParams
      const id = params.get('id')
      const result = await packages.api({ action: 'export', kind: params.get('kind'), id })
      const filename = encodeURIComponent(id.split('/').at(-1)).replace(/'/g, '%27') + '.zip'
      response.writeHead(200, {
        'Content-Type': 'application/zip', 'Cache-Control': 'private, no-store',
        'Content-Disposition': "attachment; filename*=UTF-8''" + filename,
      })
      response.end(Buffer.from(result.data, 'base64'))
      return
    }
    if (method === 'GET' && path === '/api/skills') {
      const project = new URL(request.url, 'http://localhost').searchParams.get('project')
      const all = await skills.list({ icons: Boolean(project) && !request.native })
      const allowed = policy.read(project).skills
      return json(response, 200, project ? all.filter(s => allowed.includes(s.path)) : all)
    }
    if (method === 'GET' && path === '/api/policy') {
      const project = new URL(request.url, 'http://localhost').searchParams.get('project')
      const catalog = await policy.catalog()
      const value = policy.read(project)
      return json(response,200,{ catalog, policy:value, revision:policy.revision(value) })
    }
    if (!request.native && path === '/api/storage/maintenance' && ['GET', 'POST'].includes(method)) {
      const care = shared.builds?.care
      if (!care) throw new Fault('UTR-681', 'Build storage unavailable.', 503)
      if (method === 'GET') return json(response, 200, care.poll(url.searchParams.get('id')))
      const payload = await body(request)
      request.changeDomain = null
      return json(response, 202, care.start(payload))
    }
    if (!request.native && method === 'GET' && path === '/api/storage') {
      const reading = await storageMeter.read(url.searchParams.get('progress'))
      if (!reading) return json(response, 503, { unavailable: true })
      return json(response, 200, { ...reading, summary: shared.buildSummary,
        persistent: Boolean(shared.persistentBuilds) })
    }
    if (method === 'GET' && path === '/api/state') {
      const snapshot = await state.list()
      if (request.native) snapshot.sessions = snapshot.sessions.filter(s => s.view === 'utaru')
      const signingIn = new Set(snapshot.sessions.filter(session => session.mode === 'login').map(session => session.profile))
      const profiles = snapshot.profiles.map(profile => ({ ...profile, signedIn: accountAuth.status(profile, signingIn.has(profile.id)) }))
      return json(response, 200, { ...snapshot, profiles, security:policy.settings(), securityUnread:policy.unread(), bots: bots.summaries(), avatars: [], usageGeneration, releases: releases.list(),
        appRelease: appRelease.status(), sharedAuth: true, ...(!request.native && { proxyPhase,
          diskWarning: shared.builds ? shared.builds.care.warning : shared.diskWarning,
          storageGeneration: shared.builds?.care.generation }) })
    }
    if (method === 'GET' && (path.startsWith('/projects/') || path.startsWith('/uploads/') || path.startsWith('/shared/'))) {
      return projectFile(request, response, path, state, shared)
    }
    if (method === 'GET' && path.startsWith('/api/uploads/')) {
      const parts = path.slice('/api/uploads/'.length).split('/')
      if (parts.length !== 2 || !validProject(parts[0]) || !validUploadName(parts[1])) {
        throw new Fault('UTR-005', 'This page or asset could not be found.', 404)
      }
      state.project(parts[0])
      const image = shared.uploads.readImage(parts[0], parts[1])
      if (!image) throw new Fault('UTR-005', 'This page or asset could not be found.', 404)
      response.writeHead(200, { 'Content-Type': image.type, 'Cache-Control': request.native ? 'private, no-store' : 'private, max-age=3600' })
      response.end(image.bytes)
      return
    }
    if (method === 'GET' && path === '/api/fonts') return json(response, 200, listChatFonts(shared.fonts, packagedFonts))
    if (method === 'GET' && path === '/api/projects/permissions') return json(response, 200, { projects: state.listPermissionProjects() })
    if (method === 'GET' && path === '/api/voice/config') return json(response, 200, state.voiceConfig())
    if (method === 'GET' && path === '/api/chat/status') {
      const params = new URL(request.url, 'http://localhost').searchParams
      const id = params.get('id') || ''
      const chat = webChats.get(id)
      const session = chat?.info ?? (request.native ? null : sessions.list().find(item => item.id === id))
      if (!session) throw new Fault('UTR-034', 'The terminal has already closed.', 404)
      const owner = state.profile(session.profile)
      const summary = chat?.statusSummary?.() ?? { info: session, settings: {}, steps: [], phase: null, autoReview: [] }
      const permissions = session.project ? state.listProjectPermissions(session.project) : []
      const quota = await usage.read(owner, { force: false, checkingSignIn: false }).catch(() => null)
      return json(response, 200, {
        ...summary,
        account: { id: owner.id, label: owner.label, provider: owner.provider },
        permissions,
        quota,
      })
    }
    if (method === 'GET' && path === '/api/chat/agents') {
      const params = new URL(request.url, 'http://localhost').searchParams
      const profileId = params.get('profile') || ''
      const projectName = params.get('project') || ''
      const chatId = params.get('chat') || ''
      if (!UUID.test(profileId) || !validProject(projectName)) throw new Fault('UTR-036', 'The chat ID is invalid.')
      const owner = state.profile(profileId)
      const listed = await state.list()
      const proj = listed.projects.find(item => item.name === projectName)
      const subagents = (proj?.chats ?? [])
        .filter(item => item.subagent && item.profile === profileId && item.parentChat === chatId)
        .slice(0, 30)
        .map(item => {
          const live = listed.sessions.find(s => s.chat === item.id && s.profile === item.profile && s.project === projectName)
          return {
            id: item.id,
            title: item.nickname || item.title || item.id.slice(0, 8),
            ...(item.agentRole && { role: item.agentRole }),
            updated: item.updated || 0,
            archived: Boolean(item.archived),
            status: live?.status || 'idle',
            sessionId: live?.id || null,
          }
        })
      const parent = proj?.chats.some(item => item.id === chatId && item.profile === profileId) ||
        webChats.findByChat(profileId, projectName, chatId)
      const swarm = owner.provider === 'antigravity' && parent && UUID.test(chatId)
        ? readSwarmSnapshot(data, owner.folder, chatId)
        : null
      return json(response, 200, { subagents, swarm })
    }
    if (method === 'GET' && path === '/api/recovery') return json(response, 200, await state.scanRecovery())
    if (method === 'GET' && path === '/api/chat/draft') {
      const params = new URL(request.url, 'http://localhost').searchParams
      return json(response, 200, state.readDraft({
        profile: params.get('profile') || '',
        project: params.get('project') || '',
        chat: params.get('chat') || 'new',
      }))
    }
    if (method === 'GET' && path === '/api/schedule') {
      const params = new URL(request.url, 'http://localhost').searchParams
      const profile = params.get('profile') || ''
      const project = params.get('project') || ''
      const chat = params.get('chat') || ''
      if (!UUID.test(profile) || !validProject(project) || !UUID.test(chat)) {
        throw new Fault('UTR-036', 'The chat ID is invalid.')
      }
      state.profile(profile)
      state.project(project)
      if (params.has('id')) {
        const item = state.getScheduled(params.get('id'))
        if (!item || item.profile !== profile || item.project !== project || item.chat !== chat) {
          throw new Fault('UTR-257', 'This scheduled message was not found.', 404)
        }
        return json(response, 200, state.scheduledAssets(item.id))
      }
      return json(response, 200, scheduleResponse({ profile, project, chat }))
    }
    if (method === 'GET' && path === '/api/appearance') {
      if (new URL(request.url, 'http://localhost').searchParams.get('refresh') === '1') appearance = readAppearance()
      return json(response, 200, appearance)
    }
    const themePath = /^\/api\/profiles\/([a-f0-9-]+)\/theme$/i.exec(path)
    if (themePath && UUID.test(themePath[1]) && (method === 'GET' || method === 'POST')) {
      const id = themePath[1]
      const save = method === 'POST'
      const value = save ? (await body(request)).theme : undefined
      const update = async () => {
        const owner = state.profile(id)
        if (save && value !== null && (typeof value !== 'string' || !Object.hasOwn(themeCatalog[owner.provider], value))) {
          throw new Fault('UTR-080', 'Choose a theme supported by this account.')
        }
        try { return await sandbox.theme(owner, value) }
        catch { throw new Fault('UTR-079', 'Could not read or save the account theme.', 503) }
      }
      return json(response, 200, await (save ? state.serial(update) : update()))
    }
    const loginPath = /^\/api\/profiles\/([a-f0-9-]+)\/login$/i.exec(path)
    if (method === 'GET' && loginPath && UUID.test(loginPath[1])) return json(response, 200, loginProgress(loginPath[1]))
    const usagePath = /^\/api\/usage\/([a-f0-9-]+)$/i.exec(path)
    if (method === 'GET' && usagePath && UUID.test(usagePath[1])) {
      const force = new URL(request.url, 'http://localhost').searchParams.get('refresh') === '1'
      const owner = state.profile(usagePath[1])
      return json(response, 200, await usage.read(owner, { force, checkingSignIn: !accountAuth.status(owner) }))
    }
    if (method === 'GET') return staticFile(path, response)
    if (method !== 'POST') throw new Fault('UTR-008', 'This request method is not supported.', 405)
    if (path === '/api/packages') {
      const payload = await body(request, false, 36 * 1024 * 1024, 60000)
      return json(response, 200, await packages.api(payload))
    }
    const payload = await body(
      request,
      false,
      ['/api/bots', '/api/plugins','/api/policy','/api/projects','/api/chat/draft','/api/recovery/fix-all'].includes(path) ? 512 * 1024
        : (path === '/api/chat/prompt' || path === '/api/chat/edit' || path === '/api/chat/edit-queued' || path === '/api/voice/transcribe') ? promptLimit
        : path === '/api/appearance/themes' ? 8 * 1024 * 1024
        : (path === '/api/schedule' || path === '/api/schedule/update') ? promptLimit : undefined,
      ['/api/chat/prompt', '/api/chat/edit-queued', '/api/chat/btw', '/api/voice/transcribe', '/api/schedule', '/api/schedule/update', '/api/appearance/themes'].includes(path) ? 60_000 : 15_000,
    )
    if (path === '/api/security/settings') return json(response,200,policy.configure(payload))
    if (path === '/api/security/log') return json(response,200,policy.journal(payload))
    if (path === '/api/policy') {
      const value = await policy.validate(payload.policy)
      await state.serial(() => {
        policy.checkRevision(payload.project, value, payload.revision)
        policy.change(payload.project,value)
      })
      return json(response,200,{ ok:true })
    }
    if (path === '/api/plugins') return json(response, 200, await plugins.api(payload))
    if (path === '/api/github/projects') return json(response, 200, await githubProjects.api(payload))
    if (path === '/api/bots') return json(response,200,await bots.api(payload))
    if (path === '/api/appearance/themes') {
      const editing = payload.id !== undefined
      const theme = editing ? updateChatTheme(themesDirectory, payload) : createChatTheme(themesDirectory, payload)
      appearance = { ...appearance, themes: [...appearance.themes.filter(item => item.id !== theme.id), theme]
        .sort((a, b) => a.name.localeCompare(b.name)) }
      return json(response, editing ? 200 : 201, theme)
    }
    const resetPath = /^\/api\/usage\/([a-f0-9-]+)\/reset$/i.exec(path)
    if (resetPath && UUID.test(resetPath[1])) {
      const { idempotencyKey } = payload
      if (typeof idempotencyKey !== 'string' || !UUID.test(idempotencyKey)) {
        throw new Fault('UTR-181', 'The reset confirmation ID is invalid.')
      }
      return json(response, 200, await state.serial(() =>
        usage.redeemReset(state.profile(resetPath[1]), idempotencyKey)))
    }
    let result = { ok: true }
    if (path === '/api/sessions/start') {
      result = await startSession(payload)
      if (request.native && result.view !== 'utaru') throw new Fault('UTR-679', 'Close the CLI session before opening this chat.', 409)
    }
    else if (path === '/api/chats/view') {
      if (!['cli', 'utaru'].includes(payload.view)) throw new Fault('UTR-251', 'Choose a supported chat view.')
      const source = sessions.list().find(session => session.id === payload.id)
      if (!source) throw new Fault('UTR-034', 'The terminal has already closed.', 404)
      result = await sessions.switchChat(source.id, state.profile(source.profile), payload.view)
    }
    else if (/^\/api\/chat\/(prompt|edit|fork|cancel|cancel-queued|edit-queued|get-queued|send-queued|resume-queue|command|settings|answer|history)$/.test(path)) {
      const chat = webChats.get(payload.id)
      if (!chat) throw new Fault('UTR-034', 'The terminal has already closed.', 404)
      const actionName = path.split('/').at(-1)
      const prevChatId = chat.info.chat
      const outcome = await chat.act(actionName, payload)
      if (actionName === 'prompt' && Number.isSafeInteger(payload.draftUpdatedAt) && payload.draftUpdatedAt >= 0) {
        const draftChat = payload.draftChat === 'new' ? 'new' : prevChatId || 'new'
        state.clearDraft({ ...chat.info, chat: draftChat }, payload.draftUpdatedAt, payload.text)
      }
      if (outcome && typeof outcome === 'object') result = outcome
    }
    else if (path === '/api/chat/draft') {
      result = await state.serial(() => state.saveDraft(payload))
    }
    else if (path === '/api/chat/btw') {
      const chat = webChats.get(payload.id)
      if (!chat) throw new Fault('UTR-034', 'The terminal has already closed.', 404)
      const question = typeof payload.question === 'string' ? payload.question.trim() : ''
      if (!question || question.length > 8_000) throw new Fault('UTR-245', 'Enter a message or attach a supported file.')
      const owner = state.profile(chat.info.profile)
      const contextSummary = chat.recentTranscriptSummary?.(4) || ''
      const prompt = [
        'Answer this quick side question concisely based on the workspace and recent conversation context. Do not modify any files or run destructive commands.',
        contextSummary ? `Recent conversation:\n${contextSummary}` : '',
        `Side question: ${question}`,
      ].filter(Boolean).join('\n\n')
      const summary = chat.statusSummary?.()
      const activeModel = summary?.settings?.model?.current || null
      const controller = new AbortController()
      const res = await runHeadless(sandbox, owner, {
        project: chat.info.project,
        writable: false,
        message: prompt,
        mode: 'read-only',
        sideQuestion: true,
        model: activeModel,
      }, { onConversation: () => {}, signal: controller.signal, timeout: 60_000 })
      if (res.error && !res.response) throw new Fault('UTR-009', res.error, 502)
      result = { question, answer: res.response || '' }
    }
    else if (path === '/api/voice/config') {
      result = state.saveVoiceConfig(payload)
    }
    else if (path === '/api/voice/transcribe') {
      const cfg = state.voiceConfig({ includeSecret: true })
      if (cfg.engine !== 'custom' || !cfg.url) throw new Fault('UTR-653', 'Configure an external voice engine URL in Settings first.')
      const audioB64 = typeof payload.audio === 'string' ? payload.audio : ''
      if (!audioB64 || audioB64.length > 12_000_000) throw new Fault('UTR-245', 'Invalid audio payload.')
      const bytes = Buffer.from(audioB64, 'base64')
      const mime = typeof payload.mime === 'string' && /^audio\/[\w.+-]+$/i.test(payload.mime.split(';')[0].trim())
        ? payload.mime.split(';')[0].trim().toLowerCase()
        : 'audio/webm'
      const ext = mime.includes('wav') ? 'wav' : mime.includes('ogg') ? 'ogg' : mime.includes('mp4') ? 'm4a' : mime.includes('mpeg') ? 'mp3' : 'webm'
      const form = new FormData()
      form.append('file', new Blob([bytes], { type: mime }), `voice.${ext}`)
      form.append('model', cfg.model || 'whisper-1')
      const lang = (typeof payload.language === 'string' && payload.language.trim()) || cfg.language
      if (lang) form.append('language', lang)
      const headers = {}
      if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`
      const resp = await fetch(cfg.url, { method: 'POST', headers, body: form, signal: AbortSignal.timeout(45_000) })
      if (!resp.ok) throw new Fault('UTR-654', `Transcription service failed (${resp.status}).`, 502)
      const ct = resp.headers.get('content-type') || ''
      const parsed = ct.includes('json') ? await resp.json() : { text: await resp.text() }
      result = { text: typeof parsed?.text === 'string' ? parsed.text.trim() : '' }
    }
    else if (path === '/api/profiles/orchestrator') {
      const owner = state.profile(payload.profile)
      if (owner.provider !== 'antigravity') throw new Fault('UTR-241', 'This chat option is unavailable.')
      const value = payload.action === 'write' ? (payload.orchestrator ?? {}) : undefined
      result = await sandbox.orchestrator(owner, value)
    }
    else if (path === '/api/projects/diff') {
      state.project(payload.project)
      result = await readProjectDiff(join(projects, payload.project))
    }
    else if (path === '/api/profiles/conversations') {
      const owner = state.profile(payload.profile)
      const action = payload.action || 'list'
      if (owner.provider === 'codex' || owner.provider === 'grok') {
        if (action !== 'list') throw new Fault('UTR-241', 'This chat option is unavailable.')
        result = owner.provider === 'grok' ? await sandbox.metadata(owner, 'storage') : codexConversations(join(data, owner.folder))
      } else {
      if (owner.provider !== 'antigravity') throw new Fault('UTR-241', 'This chat option is unavailable.')
      const listArgs = ['conversations', 'list', '--limit', '0', '--sort', 'size']
      const allowed = {
        list: listArgs,
        compact: ['conversations', 'compact', '--yes'],
        undo: ['conversations', 'compact', '--undo', '--yes'],
        'delete-backups': ['conversations', 'compact', '--delete-backups', '--yes'],
      }
      let cliArgs = allowed[action]
      if (action === 'clean-preview' || action === 'clean') {
        const ids = Array.isArray(payload.ids) ? payload.ids.filter(id => typeof id === 'string' && UUID.test(id)).slice(0, 50) : []
        const olderThan = typeof payload.olderThan === 'string' && /^\d{1,4}[hdwm]$/i.test(payload.olderThan.trim()) ? payload.olderThan.trim() : ''
        const minSize = typeof payload.minSize === 'string' && /^\d{1,6}(?:\.\d{1,2})?\s*(?:B|KB|MB|GB)$/i.test(payload.minSize.trim()) ? payload.minSize.trim().replace(/\s+/g, '') : ''
        const keepRecent = Number.isInteger(Number(payload.keepRecent)) && Number(payload.keepRecent) >= 0 && Number(payload.keepRecent) <= 500
          ? Number(payload.keepRecent) : null
        if (!ids.length && !olderThan && !minSize) throw new Fault('UTR-241', 'Specify at least one cleanup filter or conversation ID.')
        cliArgs = ['conversations', 'clean']
        if (olderThan) cliArgs.push('--older-than', olderThan)
        if (minSize) cliArgs.push('--min-size', minSize)
        if (keepRecent !== null && keepRecent > 0) cliArgs.push('--keep-recent', String(keepRecent))
        cliArgs.push(action === 'clean-preview' ? '--dry-run' : '--yes')
        if (ids.length) cliArgs.push(...ids)
      }
      if (!cliArgs) throw new Fault('UTR-241', 'This chat option is unavailable.')
      if (!['list', 'clean-preview'].includes(action) && sessions.list().some(s => s.profile === owner.id && s.status !== 'idle')) {
        throw new Fault('UTR-074', 'Wait for this account’s tasks before running storage maintenance.', 409)
      }
      const out = await sandbox.runCli(owner, cliArgs)
      if (action === 'list') result = parseAgyConversations(out.stdout)
      else if (action === 'clean-preview') {
        result = { previewOutput: (out.stdout || out.stderr || '').trim() }
      } else {
        const refreshed = await sandbox.runCli(owner, listArgs).catch(() => ({ stdout: '' }))
        result = { ...parseAgyConversations(refreshed.stdout), actionOutput: (out.stdout || out.stderr || '').trim() }
      }
      }
    }
    else if (path === '/api/profiles/logout') {
      const owner = state.profile(payload.profile)
      if (sessions.list().some(s => s.profile === owner.id && s.status !== 'idle')) {
        throw new Fault('UTR-074', 'Wait for this account’s tasks before signing out.', 409)
      }
      await sandbox.bus(owner).catch(() => {})
      await sandbox.runCli(owner, ['logout'])
      accountAuth.forget(owner.id)
      usage.forget(owner.id)
      logins.delete(owner.id)
      result = { ok: true }
    }
    else if (path === '/api/schedule') {
      const runAt = resolveScheduledRunAt(payload)
      const created = state.addScheduled({
        assets: await scheduleAssets(payload),
        profile: payload.profile,
        project: payload.project,
        chat: payload.chat,
        text: payload.text,
        mode: payload.mode ?? null,
        model: payload.model ?? null,
        effort: payload.effort ?? null,
        runAt,
      })
      scheduler.notifyChat(created.profile, created.project, created.chat)
      result = scheduleResponse({ profile: created.profile, project: created.project, chat: created.chat })
    }
    else if (path === '/api/schedule/update') {
      state.scheduledForChange(payload)
      const assets = payload.files || payload.skills ? await scheduleAssets(payload) : undefined
      state.scheduledForChange(payload)
      const updated = state.updateScheduled({
        assets,
        originalRunAt: payload.originalRunAt,
        id: payload.id,
        text: payload.text,
        mode: payload.mode ?? null,
        model: payload.model ?? null,
        effort: payload.effort ?? null,
        runAt: payload.originalRunAt === undefined ? resolveScheduledRunAt(payload) : undefined,
      })
      scheduler.notifyChat(updated.profile, updated.project, updated.chat)
      result = scheduleResponse({ profile: updated.profile, project: updated.project, chat: updated.chat })
    }
    else if (path === '/api/schedule/delete') {
      state.scheduledForChange(payload)
      const removed = state.deleteScheduled(payload.id)
      scheduler.notifyChat(removed.profile, removed.project, removed.chat)
      result = scheduleResponse({ profile: removed.profile, project: removed.project, chat: removed.chat })
    }
    else if (request.native && path.startsWith('/api/sessions/') && !sessions.list().some(item => item.id === payload.id && item.view === 'utaru')) {
      throw new Fault('UTR-034', 'The terminal has already closed.', 404)
    }
    else if (path === '/api/profiles/login') result = beginLogin(payload.profile, payload.loginMethod, payload.view)
    else if (path === '/api/profiles/login/cancel') await cancelLogin(payload.profile, payload.attempt)
    else if (path === '/api/sessions/oauth') await sessions.completeOAuth(payload.id, payload.callback)
    else if (path === '/api/sessions/login-code') sessions.submitLoginCode(payload.id, payload.code)
    else await state.serial(async () => {
      switch (path) {
        case '/api/profiles': result = state.addProfile(payload.provider, payload.label, payload); break
        case '/api/profiles/edit': result = state.updateProfile(payload.profile, payload); break
        case '/api/profiles/rename': result = state.renameProfile(payload.profile, payload.label); break
        case '/api/profiles/reorder': state.reorderProfile(payload.profile, payload.before); break
        case '/api/profiles/avatar': result = state.changeAvatar(payload.profile, payload.avatar); break
        case '/api/profiles/delete':
          await state.deleteProfile(payload.profile, payload.confirm)
          accountAuth.forget(payload.profile)
          usage.forget(payload.profile)
          logins.delete(payload.profile)
          void sandbox.refreshSharedPackageAccess()
          break
        case '/api/projects': {
          const value = await policy.validate(payload.policy)
          policy.checkRevision(null, value, payload.revision)
          state.create(payload.name, payload.profile ?? null, payload.list ?? null)
          policy.write(payload.name,value)
          void sandbox.refreshSharedPackageAccess()
          break
        }
        case '/api/projects/bind':
          await state.bind(payload.name, payload.profile ?? null, payload.list ?? null)
          void sandbox.refreshSharedPackageAccess()
          break
        case '/api/projects/note': state.setProjectNote(payload.name, payload.note ?? ''); break
        case '/api/projects/reorder': state.reorderProject(payload.name, payload.profile ?? null, payload.before ?? null, payload.list ?? null); break
        case '/api/projects/rename': await state.mutate('rename', payload.name, payload.newName); break
        case '/api/projects/delete':
          await state.mutate('delete', payload.name, payload.confirm)
          void sandbox.refreshSharedPackageAccess()
          break
        case '/api/project-lists': result = state.addProjectList(payload.name, payload.emoji ?? null); break
        case '/api/project-lists/rename': result = state.renameProjectList(payload.id, payload.name, Object.hasOwn(payload, 'emoji') ? payload.emoji : undefined); break
        case '/api/project-lists/reorder': state.reorderProjectList(payload.id, payload.before ?? null); break
        case '/api/project-lists/delete': state.deleteProjectList(payload.id); break
        case '/api/projects/permissions/reset':
          state.resetProjectPermissions(payload.project)
          result = { projects: state.listPermissionProjects() }
          break
        case '/api/recovery/fix':
          result = await state.recoverChat(payload)
          break
        case '/api/recovery/delete':
          result = await state.deleteRecoveryChat(payload)
          break
        case '/api/recovery/fix-all': {
          result = await state.recoverAll(Array.isArray(payload.items) ? payload.items : [])
          break
        }
        case '/api/projects/retry': await state.retry(payload.id); break
        case '/api/projects/remote': result = await remote.toggle(payload.project, payload.enabled); break
        case '/api/chats/title': await state.editChat('chat-title', payload); break
        case '/api/chats/archive': await state.editChat('chat-archive', payload); break
        case '/api/chats/delete': await state.editChat('chat-delete', payload); break
        case '/api/preferences': result = state.savePreferences(payload); break
        case '/api/cli/update': releases.update(payload.provider); break
        case '/api/sessions/stop': await sessions.stop(payload.id); break
        default: throw new Fault('UTR-005', 'This page or asset could not be found.', 404)
      }
    })
    json(response, 200, result)
  } catch (error) {
    if (!(error instanceof Fault)) console.error('UTR-009', request.native ? response.getHeader('X-Request-Id') : error.stderr || error.stack || error.message)
    if (error.code === 'UTR-006' && request.url.startsWith('/api/v1/') && !response.headersSent) response.setHeader('WWW-Authenticate', 'Bearer')
    if (webhookRequest && !response.headersSent) {
      if (error.status === 401) response.setHeader('WWW-Authenticate', 'Bearer')
      return json(response, error.status || 500, {
        error: error instanceof Fault ? `${error.code}: ${error.message}` : 'UTR-009: Utaru could not complete the request.',
      })
    }
    if (error.retryAfter && !response.headersSent) response.setHeader('Retry-After', String(error.retryAfter))
    if (!response.headersSent) json(response, error.status || 500, {
      code: error.code && error instanceof Fault ? error.code : 'UTR-009',
      message: error instanceof Fault ? error.message : 'Utaru could not complete the request.',
      detail: error instanceof Fault ? error.detail : undefined,
      ...(error.retryAfter ? { retryAfterSeconds: error.retryAfter } : {}),
    })
    else response.destroy()
  }
})

server.headersTimeout = 15_000
server.requestTimeout = 120_000

const sockets = new WebSocketServer({ noServer: true, maxPayload: 262_144 })
const wsHeartbeat = setInterval(() => {
  native.prune()
  for (const client of [...sockets.clients, ...native.sockets.clients]) {
    if (client.readyState !== 1) continue
    if (client.isAlive === false) {
      try { client.terminate() } catch {}
      continue
    }
    client.isAlive = false
    try { client.ping() } catch {}
  }
}, 25_000)
wsHeartbeat.unref()

function markWsAlive(client) {
  client.isAlive = true
  client.on('pong', () => { client.isAlive = true })
}

server.on('upgrade', (request, socket, head) => {
  if (!healthy) return socket.end('HTTP/1.1 503 Service Unavailable\r\nRetry-After: 5\r\nConnection: close\r\n\r\n')
  if (fromContainer(request)) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    return
  }
  if (request.url.startsWith('/ws/v1/')) {
    return native.upgrade(request, socket, head, { webChats, notifications, track: trackAuthConnection, heartbeat: markWsAlive })
  }
  let authContext
  try { authContext = auth.authenticate(request) }
  catch { return socket.end('HTTP/1.1 503 Service Unavailable\r\nRetry-After: 5\r\nConnection: close\r\n\r\n') }
  if (!authContext || !sameOrigin(request, authContext.kind === 'cookie')) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    return
  }
  if (request.url === '/ws/mobile') {
    sockets.handleUpgrade(request, socket, head, client => {
      markWsAlive(client)
      if (notifications.attachWs(client)) {
        const untrack = trackAuthConnection(authContext, () => { try { client.close(4001, 'Session revoked') } catch {} })
        client.on('close', untrack)
        client.on('error', untrack)
      }
    })
    return
  }
  const match = /^\/ws\/([a-f0-9-]+)$/i.exec(request.url)
  if (!match || !UUID.test(match[1]) || (!request.headers.origin && authContext.kind === 'cookie')) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    return
  }
  sockets.handleUpgrade(request, socket, head, client => {
    markWsAlive(client)
    const untrack = trackAuthConnection(authContext, () => { try { client.close(4001, 'Session revoked') } catch {} })
    client.on('close', untrack)
    client.on('error', untrack)
    sessions.attach(match[1], client)
  })
})

// Only the container administrator can traverse this directory.
const adminDir = join(runtime, 'admin')
prepareDirectory(adminDir, { owner: 0, mode: 0o700 })
const resetSocket = join(adminDir, 'reset-2fa.sock')
rmSync(resetSocket, { force: true })
const admin = createSocketServer(socket => {
  socket.setTimeout(10_000, () => socket.destroy())
  socket.on('error', () => socket.destroy())
  socket.once('data', data => {
    if (String(data) !== 'RESET') return socket.destroy()
    try {
      auth.resetTotp()
      revokeConnections({ all: true })
      socket.end('OK')
    } catch {
      console.error('UTR-566: Could not complete the local 2FA reset.')
      socket.end('ERROR')
    }
  })
})
admin.on('error', () => console.error('UTR-566: Local 2FA reset unavailable.'))
admin.listen(resetSocket)

try {
  await auth.bootstrap(initialUser, initialPassword)
  const setupCode = auth.initSetupCode()
  if (setupCode) console.log(`UTARU SAFE_MODE setup code: ${setupCode}`)
  await sandbox.probe()
  // Only startup status is served while offline data preparation is in progress.
  server.listen(7681, '0.0.0.0')
  Object.assign(shared, prepareExchange('/shared'))
  await sandbox.refreshSkillsAccess()
  await policy.initialize()
  await sandbox.refreshSharedPackageAccess()
  void packages.prune()
  setInterval(() => void packages.prune(), 3600_000).unref()
  await state.initializeAccounts()
  await initializeBuildStorage(shared, runtime, state)
  if (shared.builds) {
    const care = shared.builds.care
    care.activeBuilds = () => activeBuilds(state.profiles(), sessions.projectSessions(), bots.active.values())
    care.preferences = () => state.preferences()
    care.core = data
    care.toolAccounts = () => Object.fromEntries(state.profiles().map(p => [p.uid, p.label || p.folder]))
    care.projects = shared.projects
    void care.startup().catch(() => { console.warn('UTR-698: Incomplete storage cleanup deferred.') })
  }
  await state.scanRecovery().catch(() => {})
  scheduler.start()
  setInterval(() => policy.prune(), 3600000).unref()
  bots.start()
  healthy = true
} catch (error) {
  console.error((error instanceof Fault ? error.code : 'UTR-030') + ': Account isolation could not start.', error.stderr || error.message)
  process.exit(1)
}
async function cleanupHistory() {
  if (!healthy) return
  try { await state.pruneSubagents() }
  catch { console.warn('UTR-642: Could not finish subagent history cleanup.') }
  try {
    await shared.builds?.care.automatic()
  } catch { console.warn('UTR-683: Could not finish unused build cleanup.') }
  if (healthy) setTimeout(cleanupHistory, 3600_000).unref()
}
setTimeout(cleanupHistory, 60_000).unref()
async function checkSpace() {
  if (!healthy) return
  try {
    if (shared.builds) await shared.builds.care.checkDisk()
    else shared.diskWarning = await diskWarning([data])
  } catch {
    console.warn('UTR-699: Could not complete disk space check.')
  }
}
checkSpace()
const spaceTimer = setInterval(checkSpace, 30_000)
spaceTimer.unref()
void pollUsage()
const proxyTimer = process.env.UTARU_PROXY === 'true' ? watchProxy(state.db, notifications, () => native.changes.change('proxy'), undefined, phase => { proxyPhase = phase }) : null
const usageTimer = setInterval(pollUsage, 60_000)
usageTimer.unref()
for (const provider of PROVIDERS) void releases.check(provider)
void appRelease.check()
setInterval(() => void appRelease.check(), 60_000).unref()
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    healthy = false
    storageMeter.close()
    clearInterval(spaceTimer)
    clearInterval(usageTimer)
    clearInterval(proxyTimer)
    clearInterval(wsHeartbeat)
    skills.close()
    shared.toolPublisher?.close()
    admin.close()
    scheduler.stop()
    bots.close()
    sessions.close()
    remote.close()
    webhook.close()
    sandbox.close()
    integrations?.close()
    notifications.close()
    for (const client of [...sockets.clients, ...native.sockets.clients]) client.terminate()
    server.close(() => process.exit(0))
  })
}
