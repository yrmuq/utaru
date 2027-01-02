import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { accessSync, closeSync, constants, fstatSync, openSync, readSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Fault } from './fault.mjs'
import { withPluginRules } from './plugins.mjs'
import { UUID } from './paths.mjs'
import { authorizationUrl, forwardOAuthCallback } from './codex-login.mjs'
import { accountLoginMethod, loginChallenge, loginCode } from './login-output.mjs'

const bufferLimit = 1024 * 1024
const bridge = fileURLToPath(new URL('./pty-bridge.py', import.meta.url))
const idleTimeout = 60 * 60 * 1000
const waiting = /\b(?:approve|allow|review)\b[^\r\n]{0,80}(?:\[y\/n\]|press enter)|yes, proceed|waiting for (?:your )?approval|approve this command/i
const ansi = /\x1b\[[0-?]*[ -\/]*[@-~]/g

function readSessionFile(path, uid, limit) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.uid !== uid || stat.size > limit) return null
    const buffer = Buffer.alloc(stat.size)
    return buffer.toString('utf8', 0, readSync(fd, buffer))
  } catch {
    return null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function readStatus(path, uid) {
  try { return JSON.parse(readSessionFile(path, uid, 1024)) } catch { return null }
}

export class Sessions {
  #running = new Map()

  constructor(sandbox) {
    this.sandbox = sandbox
    this.reaper = setInterval(() => this.reap(), 60_000)
    this.reaper.unref()
  }

  isBusy(sessionOrId) {
    const id = typeof sessionOrId === 'string' ? sessionOrId : sessionOrId?.id
    const chat = this.web?.get(id)
    if (chat) return chat.activeWork ?? chat.busy
    const native = this.#running.get(id)
    if (native) {
      this.#refresh(native)
      return Boolean(native.switching || native.info.status !== 'idle')
    }
    return Boolean(sessionOrId && sessionOrId.status !== 'idle')
  }

  projectSessions() {
    // Include remote terminals without refreshing their status or exposing them in list().
    return Array.from(this.#running.values(), session => session.info).concat(this.web?.list() ?? [])
  }

  forProject(name) {
    return this.projectSessions().some(session => session.project === name)
  }

  list() {
    const terminals = Array.from(this.#running.values(), session => {
      this.#refresh(session)
      return session.info
    }).filter(info => info.mode !== 'remote')
    return terminals.concat(this.web?.list() ?? [])
  }

  isViewingChat(profile, project, chat) {
    return [...this.#running.values()].some(session => session.info.profile === profile &&
      session.info.project === project && session.info.chat === chat && this.#hasViewer(session)) ||
      Boolean(this.web?.list().some(info => info.profile === profile && info.project === project &&
        info.chat === chat && this.web.get(info.id)?.viewing))
  }

  #hasViewer(session) {
    return [...session.viewers].some(client => client.readyState === 1)
  }

  #refresh(session) {
    if (session.codexOAuth && !session.info.authUrl) {
      const url = authorizationUrl(readSessionFile(session.oauthPath, session.uid, 8192))
      if (url) session.info.authUrl = url.href
    }
    const now = Date.now()
    const event = readStatus(session.statusPath, session.uid)
    const nextState = event?.state === 'ready' ? 'idle' : event?.state
    if (event && ['ready', 'idle', 'working', 'waiting'].includes(event.state) &&
        Number.isSafeInteger(event.at) && event.at <= now &&
        (event.at > session.reportedAt || (event.at === session.reportedAt && nextState === 'idle' && session.info.status !== 'idle'))) {
      const previousStatus = session.info.status
      session.reportedAt = event.at
      session.activity = Math.max(session.activity, event.at)
      session.info.status = nextState
      if (typeof event.chat === 'string' && UUID.test(event.chat) && event.chat !== session.info.chat) {
        session.info.chat = event.chat
        if (this.#hasViewer(session)) this.onChatViewed?.(session.info)
      }
      if (session.refreshPolicy && nextState === 'idle') session.process.kill()
      if (session.info.status !== previousStatus) {
        this.onStatusChanged?.()
        if (session.info.status === 'waiting') this.onChatAttention?.({ ...session.info })
      }
    }
    if (!session.completionPath) return
    const completed = readStatus(session.completionPath, session.uid)
    if (!completed || completed.state !== 'idle' || !Number.isSafeInteger(completed.at) ||
        completed.at <= session.completedAt || completed.at > now) return
    session.completedAt = completed.at
    this.sandbox.shared?.builds?.care?.finish(session.info.id, session.uid)
    const chat = typeof completed.chat === 'string' && UUID.test(completed.chat) ? completed.chat : session.info.chat
    const exhausted = ['5h', '1w', 'unknown'].includes(completed.quota)
      ? { label: completed.quota === 'unknown' ? null : completed.quota } : undefined
    if (chat) this.onChatCompleted?.({ ...session.info, chat, exhausted })
  }

  reap(now = Date.now()) {
    this.web?.reap(now)
    for (const session of this.#running.values()) {
      this.#refresh(session)
      if (session.info.mode !== 'remote' && !session.clients.size && session.info.status === 'idle' && now - session.activity >= idleTimeout) {
        session.process.kill()
      }
    }
  }

  async prepare(profile, mode) {
    if (this.updating?.has(profile.provider)) throw new Fault('UTR-061', 'This CLI is being updated.', 409)
    if (mode !== 'shell') {
      try {
        accessSync(this.sandbox.binary(profile.provider), constants.X_OK)
      } catch {
        await this.sandbox.install(profile.provider)
      }
    }
    await Promise.all([
      !['shell', 'login'].includes(mode) && this.sandbox.shared?.pluginIndex?.refresh(),
      this.sandbox.prepareSkills(profile),
      this.sandbox.bus(profile),
    ])
  }

  start(profile, { project, writable, mode, chat, view, loginMethod: requestedMethod }) {
    if (this.updating?.has(profile.provider)) throw new Fault('UTR-061', 'This CLI is being updated.', 409)
    const loginMethod = accountLoginMethod(profile.provider, view, requestedMethod)
    const active = this.list().find(session => session.profile === profile.id &&
      ((mode === 'resume' && session.view !== 'utaru' && session.chat === chat && session.project === project) ||
        (mode === 'shell' && session.mode === 'shell' && session.project === project) ||
        (mode === 'login' && session.mode === 'login')))
    if (active) {
      if (mode === 'login' && (active.loginMethod !== loginMethod || (active.view === 'utaru') !== (view === 'utaru'))) {
        throw new Fault('UTR-099', 'Close the current sign-in before switching methods.', 409)
      }
      return active
    }
    const codexOAuth = mode === 'login' && profile.provider === 'codex' && loginMethod === 'oauth'
    if (codexOAuth && [...this.#running.values()].some(session => session.codexOAuth)) {
      throw new Fault('UTR-111', 'Finish the other Codex browser sign-in first.', 409)
    }
    const id = randomUUID()
    const grokTerminal = profile.provider === 'grok' && ['new', 'resume'].includes(mode)
    const initialChat = grokTerminal && mode === 'new' ? randomUUID() : ''
    const info = { id, profile: profile.id, project, writable, mode, chat, status: 'idle' }
    const loginCard = mode === 'login' && view === 'utaru'
    if (mode === 'login') info.loginMethod = loginMethod
    if (loginCard) info.view = 'utaru'
    const env = { PATH: '/usr/bin:/bin' }
    if (loginCard) env.UTARU_LOGIN_PTY = '1'
    const start = options => {
      const scope = options.scope
      const current = info.chat && mode === 'new' ? 'resume' : mode
      const command = ['/usr/bin/bash', '/opt/utaru/scripts/session.sh', profile.provider, current, info.chat || initialChat, id, loginMethod]
      const sandbox = this.sandbox.terminalArguments(profile, { ...options, ...scope }, command)
      const child = spawn('/usr/bin/python3', ['-B', bridge, '/usr/bin/setpriv', ...sandbox],
        { stdio: ['pipe', 'pipe', 'inherit'], env })
      this.sandbox.shared?.builds?.care?.watch(sandbox, child, id)
      return child
    }
    const session = { info, clients: new Set(), viewers: new Set(), buffer: Buffer.alloc(0),
      startedAt: Date.now(), exitCode: null, googleSelectedAt: 0, googleSelectAttempts: 0, authChallenge: null,
      activity: Date.now(), reportedAt: 0, completedAt: 0, uid: profile.uid, provider: profile.provider, codexOAuth, loginCard,
      statusPath: join(this.sandbox.runtimePath, profile.id, `${id}.status`), remote: null }
    if (['new', 'resume', 'remote'].includes(mode)) session.completionPath = join(this.sandbox.runtimePath, profile.id, `${id}.completed`)
    if (mode === 'login') session.oauthPath = join(this.sandbox.runtimePath, profile.id, `${id}.oauth`)
    const {promise,resolve} = Promise.withResolvers()
    session.closed = promise
    const launch = () => {
      const scope = project && this.sandbox.shared?.policy?.scope(info, () => this.stop(id))
      let process
      try {
        if (grokTerminal) {
          // Do not close a terminal until its own lifecycle hook has confirmed it is idle.
          info.status = 'working'
          rmSync(session.statusPath, { force: true })
        }
        process = ['new', 'resume', 'remote'].includes(mode)
          ? withPluginRules(this.sandbox, { project, writable, scope, terminal: true }, start, profile) : start({ project, writable, scope })
      } catch (error) {
        scope?.release()
        throw error
      }
      session.process = process
      const grokLogin = loginCard && profile.provider === 'grok'
      if (grokLogin) {
        session.loginTimer = setTimeout(() => {
          if (session.stopping || session.authChallenge) return
          session.loginError = 'UTR-709'
          this.stop(id)
        }, 45_000)
        session.loginTimer.unref()
      }
      if (session.size) process.stdin.write(session.size)
      process.stdin.on('error', () => {})
      process.stdout.on('data', data => {
        session.buffer = Buffer.concat([session.buffer, data]).subarray(-bufferLimit)
        session.activity = Date.now()
        this.#refresh(session)
        if (grokLogin && !session.authChallenge && !session.stopping) this.signInChallenge(id)
        // Antigravity has no approval hook. Look for its prompt in new output.
        if (session.provider === 'antigravity' && session.info.status === 'working' &&
            waiting.test(data.toString('utf8').replace(ansi, ''))) {
          session.info.status = 'waiting'
          this.onStatusChanged?.()
          this.onChatAttention?.({ ...session.info })
        }
        if (mode === 'remote' && !session.remote) {
          const recent = session.buffer.subarray(-1000).toString('utf8').replace(ansi, '')
          const url = /https:\/\/antigravity\.google(?:\.com)?\/r\/[A-Za-z0-9._~?&%=/+-]+/.exec(recent)?.[0]
          if (url || /Remote control on for this session/i.test(recent)) session.remote = { status: 'enabled', url }
          else if (/remote control is not enabled|failed to (?:start|enable) remote control/i.test(recent)) session.remote = { status: 'failed' }
        }
        for (const client of session.clients) {
          if (client.bufferedAmount > bufferLimit * 2) client.close(1013)
          else if (client.readyState === 1) client.send(data)
        }
      })
      process.once('error', error => console.error('UTR-033', id, error.message))
      process.once('close', code => {
        scope?.release()
        clearTimeout(session.loginTimer)
        session.exitCode = code
        this.#refresh(session)
        if (session.refreshPolicy && !session.stopping && !session.switching && !info.stopped) {
          session.refreshPolicy = false
          session.remote = null
          session.buffer = Buffer.from('\x1bc')
          for (const client of session.clients) if (client.readyState === 1) client.send(session.buffer)
          try {
            launch()
            this.onStatusChanged?.()
            return
          } catch (error) {
            console.error('UTR-033', id, error.message)
          }
        }
        this.#running.delete(id)
        this.sandbox.invalidateHistory?.(info.profile)
        this.onClosed?.({ ...info, startedAt: session.startedAt, exitCode: code, loginError: session.loginError })
        this.onStatusChanged?.()
        try { rmSync(session.statusPath, { force: true }) } catch {}
        if (session.completionPath) {
          try { rmSync(session.completionPath, { force: true }) } catch {}
        }
        if (session.oauthPath) {
          try { rmSync(session.oauthPath, { force: true }) } catch {}
        }
        for (const client of session.clients) {
          if (client.readyState !== 1) continue
          client.send(JSON.stringify({ exit: code, coordinated: Boolean(session.stopping) }))
          client.close(1000)
        }
        resolve()
      })
    }
    launch()
    this.#running.set(id, session)
    return info
  }

  signInChallenge(id) {
    const session = this.#running.get(id)
    if (!session?.loginCard) return null
    const url = readSessionFile(session.oauthPath, session.uid, 8192)
    const { selectGoogle, selectGrok, ...parsed } = loginChallenge(session.provider, session.info.loginMethod, url,
      session.buffer.subarray(-128 * 1024).toString('utf8'))
    if (parsed.authUrl) {
      clearTimeout(session.loginTimer)
      session.authChallenge = parsed
    } else if (selectGrok && !session.grokSelected && !session.authChallenge && !session.stopping && session.process.stdin.writable) {
      session.grokSelected = true
      this.#loginInput(session, selectGrok)
    } else if (selectGoogle && !session.authChallenge && session.process.stdin.writable &&
        session.googleSelectAttempts < 5 && (!session.googleSelectedAt || Date.now() - session.googleSelectedAt >= 1500)) {
      session.googleSelectedAt = Date.now()
      session.googleSelectAttempts += 1
      this.#loginInput(session, '\r')
    }
    const challenge = parsed.authUrl ? parsed : (session.authChallenge ? { ...session.authChallenge } : parsed)
    if (session.loginSubmitted) {
      delete challenge.input
      challenge.submitted = true
    }
    return challenge
  }

  #loginInput(session, input) {
    session.activity = Date.now()
    session.process.stdin.write(JSON.stringify({ input: Buffer.from(input).toString('base64') }) + '\n')
  }

  submitLoginCode(id, value) {
    const session = this.#running.get(id)
    if (!session?.loginCard || session.provider !== 'antigravity' || !session.process.stdin.writable ||
        (session.authChallenge?.input !== 'code' && this.signInChallenge(id)?.input !== 'code')) {
      throw new Fault('UTR-078', 'This sign-in attempt is no longer available.', 404)
    }
    if (this.updating?.has(session.provider)) throw new Fault('UTR-061', 'This CLI is being updated.', 409)
    const code = loginCode(value)
    if (!code) throw new Fault('UTR-406', 'Enter a valid authorization code or callback address.')
    session.loginSubmitted = true
    this.#loginInput(session, code + '\r')
  }

  async completeOAuth(id, callback) {
    const session = this.#running.get(id)
    if (!session?.codexOAuth) throw new Fault('UTR-112', 'Start a Codex browser sign-in first.', 404)
    this.#refresh(session)
    if (!session.info.authUrl || session.oauthPending) {
      throw new Fault('UTR-113', 'Wait for Codex to get ready for the browser sign-in.', 409)
    }
    session.oauthPending = true
    try {
      await forwardOAuthCallback(session.info.authUrl, callback)
    } finally {
      session.oauthPending = false
    }
  }

  remoteStatus(id) {
    const session = this.#running.get(id)
    if (!session) return { status: 'failed' }
    const remote = session.remote ?? { status: 'starting' }
    return { ...remote, activity: session.info.status }
  }

  attach(id, client) {
    const chat = this.web?.get(id)
    if (chat) return chat.attach(client)
    const session = this.#running.get(id)
    if (!session || session.loginCard) {
      client.close(1008, 'UTR-034')
      return
    }
    session.clients.add(client)
    if (session.buffer.length) client.send(session.buffer)
    const detach = () => {
      if (session.clients.delete(client)) session.activity = Date.now()
      session.viewers.delete(client)
    }
    client.on('close', detach)
    client.on('error', detach)
    client.on('message', (message, binary) => {
      if (!session.process.stdin.writable) return
      if (binary) {
        if (session.stopping || session.switching || (this.updating?.has(session.provider) && session.info.mode !== 'shell')) return
        session.activity = Date.now()
        if (!session.process.stdin.write(JSON.stringify({ input: message.toString('base64') }) + '\n')) client.close(1013)
        return
      }
      let data
      try { data = JSON.parse(message) } catch { return }
      if (typeof data?.viewing === 'boolean' && ['new', 'resume'].includes(session.info.mode)) {
        this.#refresh(session)
        if (data.viewing) {
          session.viewers.add(client)
          this.onChatViewed?.(session.info)
        } else {
          session.viewers.delete(client)
        }
        return
      }
      const { cols, rows } = data ?? {}
      if (Number.isInteger(cols) && Number.isInteger(rows) && cols >= 2 && cols <= 1000 && rows >= 2 && rows <= 500) {
        session.size = JSON.stringify({ cols, rows }) + '\n'
        session.process.stdin.write(session.size)
      }
    })
  }

  policyChanged(project,removed,changed) {
    for (const info of this.web?.list() || []) {
      if (info.project === project) this.web.get(info.id)?.policyChanged(removed,changed)
    }
    if (!changed) return
    for (const session of this.#running.values()) {
      if (session.info.project !== project || session.info.mode === 'login') continue
      this.#refresh(session)
      session.refreshPolicy = true
      if (session.info.status === 'idle') session.process.kill()
    }
  }

  stop(id) {
    const chat = this.web?.get(id)
    if (chat) {
      if (chat.switching) throw new Fault('UTR-246', 'Wait for the chat to finish switching views.', 409)
      return chat.close()
    }
    const session = this.#running.get(id)
    if (!session) throw new Fault('UTR-034', 'The terminal has already closed.', 404)
    if (session.switching) throw new Fault('UTR-246', 'Wait for the chat to finish switching views.', 409)
    session.stopping = true
    session.process.kill()
  }

  async stopAndWait(id) {
    const chat = this.web?.get(id)
    if (chat) return chat.close()
    const session = this.#running.get(id)
    if (!session) return
    session.stopping = true
    session.process.kill()
    await session.closed
  }

  close() {
    clearInterval(this.reaper)
    this.web?.close()
    for (const session of this.#running.values()) {
      session.stopping = true
      this.#refresh(session)
      session.process.kill()
    }
  }

  openChat(profile, options) {
    const { project, chat } = options
    if (chat) {
      const current = this.list().find(item => item.profile === profile.id && item.project === project && item.chat === chat)
      if (current) return options.preview ? current : this.web?.get(current.id)?.ready ?? current
    }
    return options.view === 'utaru' ? this.web.start(profile, options) : this.start(profile, options)
  }

  async switchChat(id, profile, view) {
    const native = this.#running.get(id)
    if (native) this.#refresh(native)
    const current = native ?? this.web?.get(id)
    const info = current?.info
    if (!info || !['new', 'resume'].includes(info.mode) || info.profile !== profile.id || !info.chat) {
      throw new Fault('UTR-250', 'Open a saved chat before switching views.', 409)
    }
    if ((info.view ?? 'cli') === view) return info
    if (info.connecting || info.status !== 'idle' || current.switching || current.setting || current.editing) {
      throw new Fault('UTR-249', 'Wait for the current chat action to finish.', 409)
    }
    current.switching = true
    try {
      await this.sandbox.shared?.pluginIndex?.refresh()
      const options = { project: info.project, writable: info.writable, mode: 'resume', chat: info.chat }
      const next = await (view === 'utaru' ? this.web.start(profile, options) : this.start(profile, options))
      await this.stopAndWait(id)
      return next
    } finally { current.switching = false }
  }
}
