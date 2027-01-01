import { z } from 'zod'
import { UUID } from './paths.mjs'
import { Fault } from './fault.mjs'

const str = z.string()
const bool = z.boolean()
const int = z.int()
const uuid = str.regex(UUID)
const project = str.min(1).max(160)
const provider = z.enum(['codex', 'antigravity', 'grok'])
const strings = z.array(str)
const object = z.looseObject({})
const records = z.array(object)
const map = z.record(str, str)
const questionAnswer = z.record(str, z.union([str, strings]))
const id = { id: str.min(1) }
const session = { id: uuid }
const scope = { project, profile: uuid, chat: uuid }
const owner = { profile: uuid }
const name = { name: str }
const credentials = {
  username: str.min(1).max(64), password: str.min(1).max(256), platform: z.enum(['linux', 'android']),
  deviceName: str.trim().min(1).max(80), fcmToken: str.max(512).optional(),
}
const currentPassword = str.min(1).max(256)
const device = z.object({ ...id, ...name, platform: str, token: str, expiresAt: int })
const grant = z.object({ ok: bool, username: str, device })
const authStatus = z.object({ authenticated: bool, setupRequired: bool, setupCodeRequired: bool.optional(),
  username: str.optional(), kind: str.optional(), totpEnabled: bool.optional(), recoveryRemaining: int.optional() })
const announcement = z.object({ apiVersion: int, serverTime: int, timezone: str, version: str, events: str, chat: str, contract: str })
const changes = z.object({ cursor: str, reset: bool, domains: strings })
const summary = z.looseObject({ ...session, ...owner, project: project.nullable(), status: str, mode: str,
  chat: str.nullable().optional(), connecting: bool.optional(), writable: bool.optional(), view: str.optional() })
const state = z.looseObject({ profiles: z.array(z.looseObject({ ...id, label: str, provider, signedIn: bool })),
  projects: z.array(z.looseObject({ ...name, profile: str.nullable(), chats: z.array(z.looseObject({ ...id, ...owner })) })),
  sessions: z.array(summary), bots: records, projectLists: records, preferences: object, security: object })
const attachment = z.strictObject({ ...name, kind: str.optional(), mime: str.optional(), range: str.optional(),
  text: str.max(200000).optional(), data: str.max(44000000).optional() })
const prompt = { text: str.max(200000).optional(), files: z.array(attachment).max(8).optional(), skills: strings.optional() }
const clock = { ...prompt, kind: z.enum(['timer', 'time']), hour: int.optional(), minute: int.optional(),
  hours: int.optional(), minutes: int.optional(), model: str.nullish(), mode: str.nullish(), effort: str.nullish() }
const schedule = z.object({ timezone: str, serverNow: int, serverWall: object, items: records })
const draft = z.object({ text: str, skills: strings, updatedAt: int })
const draftChatId = z.union([uuid, z.literal('new')])
const chat = { project, profile: uuid, id: uuid }
const message = z.looseObject({ id: str, role: str, text: str.optional(), files: records.optional(), final: bool.optional(),
  sentAt: int.optional(), durationMs: int.optional(), turnId: str.nullish() })
const queueItem = z.looseObject({ ...id, text: str, editable: bool, locked: bool, interrupt: bool, files: strings })
const approval = z.looseObject({ ...id, title: str.optional(), options: records.optional(), questions: records.optional() })
const packet = z.looseObject({ type: z.literal('web-chat'), full: bool, items: z.array(message), info: summary.optional(),
  settings: object.optional(), approvals: z.array(approval).optional(), queued: z.array(queueItem).optional(), queuePaused: bool.optional(),
  scheduled: object.optional(), agents: records.optional(), steps: records.optional(), phase: object.nullish(),
  taskElapsedMs: int.nullish(), turnId: str.nullish() })
const event = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready'), cursor: str }),
  z.object({ type: z.literal('changed'), cursor: str, domains: strings }),
  z.object({ type: z.literal('status'), activeTasks: records }),
  z.object({ type: z.literal('ping'), at: int }),
  z.object({ type: z.literal('notification'), event: str, title: str, body: str, timestamp: int, profile: str, chat: str, project: str,
    botId: str.optional(), taskId: str.optional() }),
])
const chatEvent = z.discriminatedUnion('type', [packet, z.object({ type: z.literal('pong'), at: int }),
  z.object({ type: z.literal('web-chat-closed'), coordinated: bool.optional(), error: str.nullish() })])
export const chatControl = z.union([z.strictObject({ ping: z.literal(true) }), z.strictObject({ sync: z.literal(true) }),
  z.strictObject({ viewing: bool })])
const itemId = str.min(1)
const queued = { ...session, itemId }
const mcp = { ...name, kind: z.enum(['local','remote']), url: str.optional(), command: str.optional(),
  args: strings.optional(), env: map.optional(), bearer: str.optional(), clientId: str.optional(), clientSecret: str.optional() }
const ssh = { ...name, host: str, port: z.union([int, str]).optional(), username: str, authType: z.enum(['password','key']),
  secret: str.optional(), passphrase: str.optional(), description: str.optional() }
const secret = { ...name, value: str.optional(), description: str.optional() }
const kind = z.enum(['skills','plugins'])
const policy = z.looseObject({ tools: strings.optional(), skills: strings.optional(), plugins: strings.optional(),
  skillsWrite: bool.optional(), pluginsWrite: bool.optional() })
const botConfig = z.looseObject({ ...name, alias: str.optional(), avatar: z.union([str, int]).nullish(), instructions: str.optional(),
  memory: int.optional(), retention: str.optional(), ttl: int.optional(), policy: z.enum(['wait','parallel','worktree']).optional(),
  weekly: int.optional(), five: int.optional(), accounts: strings.optional(), skills: strings.optional(), grants: strings.optional(),
  writable: bool.optional(), privateFiles: bool.optional(), webSearch: bool.optional(), alerts: strings.optional(), codex: str.optional(),
  codexEffort: str.optional(), antigravity: str.optional(), antigravityEffort: str.optional(), grok: str.optional(), grokEffort: str.optional() })
const taskConfig = z.looseObject({ ...name, project, message: str.optional(), enabled: bool.optional(), webhook: bool.optional(),
  trigger: str, service: str.optional(), overrides: object.optional(), every: int.optional(), time: str.optional(),
  date: str.optional(), days: z.array(int).optional(), combine: bool.optional(), latest: bool.optional() })
const profileFields = { label: str, avatar: str.nullish(), accent: str.nullish() }
const binding = { name: project, profile: uuid.nullish(), list: str.nullish() }
const fix = z.strictObject({ ...owner, id: str, kind: str.optional(), project: project.optional() })
const refresh = { refresh: z.enum(['0','1']).optional() }
const ok = z.looseObject({ ok: bool })
const error = z.object({ code: str, message: str, detail: z.unknown().optional(), retryAfterSeconds: int.optional() })
const profileRecord = z.looseObject({ ...id, label: str, provider, folder: str, uid: int, avatar: str.nullable(), accent: str.nullable(), deleting: z.union([int, bool]) })
const projectListRecord = z.looseObject({ ...id, ...name, position: int, emoji: str.nullable().optional() })
const permissionProjects = z.object({ projects: z.array(z.looseObject({ project, count: int })) })
const notificationSettings = z.looseObject({
  enabled: bool, proxy: z.record(str, bool), weeklyReset: bool, fiveHourReset: bool, weeklyMinimum: int,
  channel: z.enum(['direct', 'firebase', 'ntfy']), detailLevel: z.enum(['short', 'full']), language: z.enum(['en', 'ru']),
  onlyWhenAway: bool,
  firebase: z.looseObject({ configured: bool, hasServiceAccount: bool, serviceAccountEmail: str, client: map }),
  ntfy: z.looseObject({ configured: bool, url: str, topic: str, authKind: str, hasToken: bool, username: str, hasPassword: bool }),
})
const voiceConfig = z.looseObject({ engine: z.enum(['custom', 'browser']), url: str, model: str, language: str, hasApiKey: bool })
const securitySettings = z.looseObject({ retention: int, attempts: int, minutes: int, notify: bool, stop: bool })
const securityJournal = z.looseObject({ events: records, profiles: records, projects: records, tools: records, unread: int, latest: int })
const recoveryResult = z.looseObject({ scannedAt: int, issues: records, projects: strings, projectList: records,
  unavailable: strings.optional(), failures: records.optional() })
const sshRecord = z.looseObject({ ...name, host: str, port: int, username: str, authType: z.enum(['password', 'key']), hasPassphrase: bool, description: str })
const secretRecord = z.looseObject({ ...name, description: str })
const mcpStatus = z.looseObject({ status: str })
const testResult = z.looseObject({ ok: bool })
const themeRecord = z.looseObject({ ...id, ...name, tone: str, colors: map })
const passwordResult = z.looseObject({ ok: bool, username: str })
const totpToggleResult = z.looseObject({ ok: bool, totpEnabled: bool })
const themeSelection = z.looseObject({ theme: str.nullable() })

// Dispatch and OpenAPI use the same explicit allowlist. A new web route is never public in v1 by default.
export const operations = []
function add(method, path, input, output, options) {
  operations.push({ method, path, input: input instanceof z.ZodType ? input : z.strictObject(input), output, ...options })
}
const get = (path, query = {}, output = object, options) => add('GET', path, query, output, options)
const post = (path, body = {}, output = object, options) => add('POST', path, body, output, options)
get('info', {}, announcement)
get('openapi.json')
get('changes', { since: str.max(96).optional() }, changes)
get('state', {}, state)
get('auth/status', {}, authStatus, { public: true })
post('auth/setup', { ...credentials, setupCode: str.optional() }, grant, { public: true })
post('auth/login', { ...credentials, code: str.optional() }, grant, { public: true })
post('auth/logout', {}, ok)
post('auth/refresh', {}, grant)
post('auth/logout-all', { includeDevices: bool.optional() }, ok)
post('auth/password', { currentPassword, username: str.optional(), newPassword: str.max(256).optional() }, passwordResult)
post('auth/totp/begin', { currentPassword }, z.object({ secret: str, otpauthUri: str, qrSvg: str }))
post('auth/totp/enable', { code: str }, z.object({ ok: bool, totpEnabled: bool, recoveryCodes: strings }))
post('auth/totp/disable', { currentPassword, code: str }, totpToggleResult)
post('auth/totp/recovery', { currentPassword }, z.object({ ok: bool, recoveryCodes: strings }))
get('auth/sessions', {}, z.object({ sessions: records, devices: records }))
post('auth/sessions/revoke', id, ok)
post('auth/devices/revoke', id, ok)
post('auth/devices/push-token', { fcmToken: str.max(512).nullable() }, ok)
get('mobile/status', {}, z.object({ activeTasks: records, notifications: notificationSettings }))
get('notifications', {}, notificationSettings)
post('notifications', { enabled: bool.optional(), channel: z.enum(['direct','firebase','ntfy']).optional(),
  language: z.enum(['en','ru']).optional(), onlyWhenAway: bool.optional(), detailLevel: z.enum(['short','full']).optional(),
  proxy: z.record(str, bool).optional(), weeklyReset: bool.optional(), fiveHourReset: bool.optional(), weeklyMinimum: int.optional(),
  ntfy: z.strictObject({ url: str.optional(), topic: str.optional(), authKind: str.optional(), token: str.optional(),
    username: str.optional(), password: str.optional(), clearToken: bool.optional(), clearPassword: bool.optional() }).optional() }, notificationSettings)
post('notifications/test', { language: str.optional() }, z.object({ ok: bool, channel: str, sent: int.optional() }))
get('appearance', refresh, z.object({ fonts: strings, builtInThemes: records, themes: records, sounds: object }))
get('fonts', {}, strings)
post('appearance/themes', { id: str.optional(), name: str.optional(), tone: str, colors: map, backgroundImage: z.unknown().optional() }, themeRecord, { created: true })
post('preferences', z.looseObject({ chatView: z.literal('utaru').optional(), showAllChats: bool.optional(),
  chatDensity: z.enum(['full','compact','minimal']).optional(), chatTheme: str.optional(),
  chatThemeLight: str.optional(), chatThemeDark: str.optional(), subagentDays: int.optional(),
  buildDays: z.literal([0, 1, 2, 3, 7, 14, 30]).optional(), cacheDays: z.literal([0, 1, 2, 3, 7, 14, 30]).optional() }))
get('voice/config', {}, voiceConfig)
post('voice/config', { engine: z.enum(['custom','browser']), url: str.optional(), model: str.optional(), language: str.optional(), apiKey: str.optional() }, voiceConfig)
post('voice/transcribe', { audio: str.max(12000000), mime: str.optional(), language: str.optional() }, z.object({ text: str }))
post('profiles', { provider, ...profileFields }, profileRecord)
post('profiles/edit', { ...owner, ...profileFields }, profileRecord)
post('profiles/rename', { ...owner, label: str }, profileRecord)
post('profiles/avatar', { ...owner, avatar: str.nullable() }, profileRecord)
post('profiles/delete', { ...owner, confirm: str }, ok)
post('profiles/reorder', { ...owner, before: uuid.nullable() }, ok)
post('profiles/login', { ...owner, loginMethod: z.enum(['oauth','code']).optional(), view: z.literal('utaru').optional() }, z.object({ ok: bool, attempt: uuid }))
post('profiles/login/cancel', { ...owner, attempt: str }, ok)
post('profiles/logout', owner, ok)
post('profiles/orchestrator', { ...owner, action: z.enum(['read','write']), orchestrator: object.optional() })
post('profiles/conversations', { ...owner, action: z.enum(['list','compact','undo','delete-backups','clean-preview','clean']),
  ids: z.array(uuid).max(50).optional(), olderThan: str.optional(), minSize: str.optional(), keepRecent: int.optional() })
get('profiles/{profile}/login', {}, z.looseObject({ stage: str }))
get('profiles/{profile}/theme', {}, themeSelection)
post('profiles/{profile}/theme', { theme: str.nullable() }, themeSelection)
get('usage/{profile}', refresh, z.looseObject({ windows: records, issue: str.optional(), signedIn: bool.optional() }))
post('usage/{profile}/reset', { idempotencyKey: uuid }, z.looseObject({ outcome: str, usage: object }))
post('cli/update', { provider }, ok)
post('projects', { ...binding, policy: policy.optional(), revision: str.optional() }, ok)
post('projects/bind', binding, ok)
post('projects/reorder', { ...binding, before: str.nullish() }, ok)
post('projects/note', { name: project, note: str }, ok)
post('projects/rename', { name: project, newName: project }, ok)
post('projects/delete', { name: project, confirm: str }, ok)
post('projects/retry', id, ok)
post('projects/remote', { project, enabled: bool })
post('projects/diff', { project })
get('projects/permissions', {}, permissionProjects)
post('projects/permissions/reset', { project }, permissionProjects)
post('project-lists', { ...name, emoji: str.max(32).nullable().optional() }, projectListRecord)
post('project-lists/rename', { ...id, ...name, emoji: str.max(32).nullable().optional() }, projectListRecord)
post('project-lists/reorder', { ...id, before: str.nullish() }, ok)
post('project-lists/delete', id, ok)
get('recovery', {}, recoveryResult)
post('recovery/fix', fix, recoveryResult)
post('recovery/delete', { ...owner, ...id }, recoveryResult)
post('recovery/fix-all', { items: z.array(fix) }, recoveryResult)
post('sessions/start', z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('new'), project, ...owner, view: z.literal('utaru').optional() }),
  z.strictObject({ mode: z.literal('resume'), ...scope, preview: bool.optional(), view: z.literal('utaru').optional() }),
]), summary)
post('sessions/stop', session, ok)
post('sessions/oauth', { ...session, callback: str }, ok)
post('sessions/login-code', { ...session, code: str }, ok)
post('chats/title', { ...chat, title: str }, ok)
post('chats/archive', { ...chat, archived: bool }, ok)
post('chats/delete', { ...chat, confirm: z.literal(true) }, ok)
get('chat/status', session, z.looseObject({ info: summary, settings: object, steps: records, phase: object.nullable(),
  agents: records, autoReview: records, account: object, permissions: records, quota: object.nullable() }))
get('chat/agents', scope, z.object({ subagents: records, swarm: z.unknown() }))
get('chat/snapshot', session, packet)
post('chat/prompt', { ...session, ...prompt, queue: bool.optional(), draftUpdatedAt: int.nonnegative().optional(), draftChat: z.literal('new').optional() }, ok)
post('chat/edit', { ...session, itemId, latest: str, text: str })
post('chat/fork', { ...session, itemId: itemId.optional() })
post('chat/cancel', session)
post('chat/cancel-queued', queued)
post('chat/get-queued', queued, z.object({ text: str, files: records, skills: records, resume: bool }))
post('chat/edit-queued', { ...queued, ...prompt, resume: bool.optional() })
post('chat/send-queued', { ...queued, interrupt: bool.optional(), turnId: str.nullish() })
post('chat/resume-queue', { ...session, itemId: str.optional() })
post('chat/command', { ...session, name: str, text: str })
post('chat/settings', { ...session, kind: z.enum(['mode','effort','model','summary']), value: str })
post('chat/answer', { ...session, request: str, answer: z.union([str, questionAnswer]) })
post('chat/history', session)
post('chat/btw', { ...session, question: str.max(8000) }, z.object({ question: str, answer: str }))
get('chat/draft', { ...owner, project, chat: draftChatId.optional() }, draft)
post('chat/draft', { ...owner, project, chat: draftChatId.nullish(), text: str.max(200000), skills: z.array(str.max(512)).max(32).optional(), updatedAt: int.optional() }, draft)
get('schedule', { ...scope, id: uuid.optional() }, z.union([schedule, z.looseObject({ files: records, skills: strings })]))
post('schedule', { ...scope, ...clock }, schedule)
post('schedule/update', { ...session, ...scope, ...clock, originalRunAt: int.optional() }, schedule)
post('schedule/delete', { ...session, ...scope }, schedule)
get('skills', { project: project.optional() }, z.array(z.object({ name: str, path: str })))
get('policy', { project: project.optional() }, z.object({ catalog: object, policy, revision: str }))
post('policy', { project, policy, revision: str.optional() }, ok)
post('security/log', { action: str.optional(), before: int.nullish(), through: int.nullish(),
  profile: str.optional(), project: str.optional(), tool: str.optional() }, securityJournal)
post('security/settings', { retention: int.optional(), attempts: int.optional(), minutes: int.optional(), notify: bool.optional(), stop: bool.optional() }, securitySettings)
post('integrations/hass/connect', { url: str.max(2048), token: str.min(8).max(8192) }, ok)
post('integrations/hass/test', {}, ok)
post('integrations/hass/disconnect', {}, ok)
get('integrations', {}, z.object({ github: object, hass: z.object({ connected: bool, generation: str.optional(), url: str.optional(), tools: records.optional() }).optional(), mcp: records, ssh: records, secrets: records }))
for (const action of ['login','cancel','logout']) post('integrations/github/' + action, {}, ok)
const integrationOutputs = { mcp: mcpStatus, ssh: sshRecord, secrets: secretRecord }
for (const [group, fields] of Object.entries({ mcp, ssh, secrets: secret })) {
  post('integrations/' + group + '/add', fields, integrationOutputs[group], { created: group !== 'mcp' })
  post('integrations/' + group + '/update', { ...fields, originalName: str.optional() }, integrationOutputs[group])
  post('integrations/' + group + '/remove', name, ok)
}
post('integrations/mcp/connect', name, mcpStatus)
post('integrations/mcp/test', name, testResult)
post('integrations/ssh/test', name, testResult)
post('integrations/oauth/complete', { state: str.min(1), code: str.min(1) }, ok)
post('packages', { kind, action: z.enum(['list','open','save','delete','trash','restore','purge','export','github','unpack']),
  id: str.optional(), ticket: str.optional(), url: str.optional(), data: str.optional(), version: str.nullish(),
  files: z.array(z.looseObject({ path: str, data: str.optional(), executable: bool.optional() })).optional() })
post('plugins', { action: z.enum(['list','preview','set','order']), project: project.optional(),
  id: str.optional(), value: bool.nullish(), order: strings.optional() }, z.union([records, object]))
post('github/projects', z.looseObject({ action: z.enum(['repos','overview','items','detail']), repo: str.optional(),
  kind: str.optional(), page: int.optional(), refresh: bool.optional(), id: int.optional(),
  archived: bool.optional(), shared: bool.optional(), state: str.optional() }))
post('bots', { action: z.enum(['models','create','order','settings','read','send','jobs','cancel','permission','pause',
  'rotate','resumeTask','duplicate','log','test','check','task','removeTask','save','clear','clearTask','delete']),
  idempotencyKey: uuid.optional(),
  id: str.nullish(), profile: str.optional(), project: project.nullish(), config: botConfig.optional(), message: str.optional(),
  task: taskConfig.optional(), taskId: str.nullish(), requestId: str.optional(), decision: str.optional(),
  before: z.union([str,int]).nullish(), jobId: str.optional() }, z.union([object, records]))
post('proxy', { action: z.enum(['status','inspect','install','rollback','checkVersion','settings','save',
  'order','remove','subscribe','refresh','unsubscribe','test','connect','disconnect']),
  id: str.nullish(), name: str.optional(), url: str.optional(), hours: int.optional(), order: strings.optional(),
  profile: object.optional(), settings: z.strictObject({ block: bool.optional(), local: bool.optional(), dns: bool.optional(),
    automatic: bool.optional(), fallback: bool.optional(), restore: bool.optional(), strategy: z.enum(['order','latency']).optional(),
    interval: int.min(15).max(3600).optional(), exclude: strings.optional() }).optional() })
get('packages/export', { kind, ...id }, null)
get('uploads/{project}/{file}', {}, null)
get('files/{root}/{path}', {}, null)
get('assets/{root}/{path}', {}, null)

const routes = new Map(operations.map(op => [op.method + ' ' + op.path, op]))
const missing = () => new Fault('UTR-005', 'This page or asset could not be found.', 404)
const invalid = () => new Fault('UTR-676', 'The request does not match the Utaru API contract.')
export function validate(schema, input) {
  const result = schema.safeParse(input)
  if (!result.success) throw invalid()
  return result.data
}

export function resolveOperation(method, path, params) {
  let key = path
  let target = '/api/' + path
  const parts = path.split('/')
  if (['profiles','usage'].includes(parts[0]) && UUID.test(parts[1])) {
    parts[1] = '{profile}'
    key = parts.join('/')
  } else if (parts[0] === 'uploads' && parts.length === 3) {
    key = 'uploads/{project}/{file}'
  } else if (parts[0] === 'files' || parts[0] === 'assets') {
    const roots = parts[0] === 'files' ? ['projects','uploads','shared'] : ['fonts','sounds','theme-images','avatars']
    if (parts.length < 3 || !roots.includes(parts[1]) || (parts[1] === 'shared' && parts[2] !== 'public')) throw missing()
    key = parts[0] + '/{root}/{path}'
    target = '/' + parts.slice(1).join('/')
  } else if (path.includes('{')) throw missing()
  const op = routes.get(method + ' ' + key)
  if (!op) throw missing()
  if (new Set(params.keys()).size !== params.size) throw invalid()
  const query = validate(method === 'GET' ? op.input : z.strictObject({}), Object.fromEntries(params))
  return { op, target, query }
}

const schema = value => {
  const { $schema, ...result } = z.toJSONSchema(value, { target: 'draft-2020-12', io: 'input' })
  return result
}
const json = value => ({ 'application/json': { schema: value } })
export function openApi() {
  const paths = {}
  for (const { method, path, input, output, public: anonymous, created } of operations) {
    const parameters = [...path.matchAll(/\{(\w+)\}/g)].map(([,name]) =>
      ({ in: 'path', name, required: true, schema: name === 'profile' ? schema(uuid) : { type: 'string' } }))
    if (method === 'GET') {
      const query = schema(input)
      for (const [name, field] of Object.entries(query.properties)) {
        parameters.push({ in: 'query', name, required: query.required?.includes(name) ?? false, schema: field })
      }
    }
    const content = output ? json(schema(output)) : { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } }
    const success = { description: 'Success', content }
    const operationId = method.toLowerCase() + path.replace(/[{}]/g, '').replace(/(^|[-/\.])(\w)/g, (_,sep,c) => c.toUpperCase())
    const operation = { operationId, parameters, ...(anonymous && { security: [] }),
      responses: { 200: success, ...(created && { 201: success }), default: { description: 'Request failed', content: json(schema(error)) } } }
    if (method === 'POST') {
      operation.requestBody = { required: true, content: json(schema(input)) }
      if (!anonymous) parameters.push({ in: 'header', name: 'Idempotency-Key', required: false, schema: schema(uuid),
        description: 'One UUID per device and submission. A repeated key returns 409 for 24 hours, including after a restart.' })
    }
    const entry = paths['/' + path] ??= {}
    entry[method.toLowerCase()] = operation
  }
  return { openapi: '3.1.0', info: { title: 'Utaru native API', version: '1.0.0' },
    servers: [{ url: '/api/v1' }], security: [{ device: [] }], paths,
    'x-websockets': {
      '/ws/v1/events': {
        receive: 'Event',
        maxConnections: 128,
        maxPerDevice: 16,
        closeCodes: { 1008: 'Invalid frame or rate limit exceeded', 1013: 'Too many connections or slow consumer', 4001: 'Session revoked or expired' },
      },
      '/ws/v1/chat/{id}': {
        receive: 'ChatEvent',
        send: 'ChatControl',
        maxPayloadBytes: 1024,
        maxControlPerSecond: 10,
        closeCodes: { 1000: 'Chat closed', 1008: 'Invalid control frame or rate limit exceeded', 1013: 'Slow consumer', 4001: 'Session revoked or expired' },
      },
    },
    components: { securitySchemes: { device: { type: 'http', scheme: 'bearer' } },
      schemas: { Event: schema(event), ChatEvent: schema(chatEvent), ChatControl: schema(chatControl),
        ChatPacket: schema(packet), Message: schema(message), Session: schema(summary), Changes: schema(changes), Error: schema(error) } } }
}

if (import.meta.main) process.stdout.write(JSON.stringify(openApi(), null, 2) + '\n')
