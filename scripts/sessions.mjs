import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { accessSync, closeSync, constants, fstatSync, openSync, readSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Fault } from './fault.mjs'
import { UUID } from './paths.mjs'
import { authorizationUrl, forwardOAuthCallback } from './codex-login.mjs'

const bufferLimit = 1024 * 1024
const idleTimeout = 24 * 60 * 60 * 1000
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

  forProject(name) {
    return Array.from(this.#running.values()).some(session => session.info.project === name)
  }

  list() {
    return Array.from(this.#running.values(), session => {
      this.#refresh(session)
      return session.info
    }).filter(info => info.mode !== 'remote')
  }

  isViewingChat(profile, project, chat) {
    return [...this.#running.values()].some(session => session.info.profile === profile &&
      session.info.project === project && session.info.chat === chat && this.#hasViewer(session))
  }

  #hasViewer(session) {
    return [...session.viewers].some(client => client.readyState === 1)
  }

  #refresh(session) {
    if (session.oauthPath && !session.info.authUrl) {
      const url = authorizationUrl(readSessionFile(session.oauthPath, session.uid, 8192))
      if (url) session.info.authUrl = url.href
    }
    const now = Date.now()
    const event = readStatus(session.statusPath, session.uid)
    if (event && ['ready', 'idle', 'working', 'waiting'].includes(event.state) &&
        Number.isSafeInteger(event.at) && event.at > session.reportedAt && event.at <= now) {
      session.reportedAt = event.at
      session.activity = Math.max(session.activity, event.at)
      session.info.status = event.state === 'ready' ? 'idle' : event.state
      if (typeof event.chat === 'string' && UUID.test(event.chat) && event.chat !== session.info.chat) {
        session.info.chat = event.chat
        if (this.#hasViewer(session)) this.onChatViewed?.(session.info)
      }
    }
    if (!session.completionPath) return
    const completed = readStatus(session.completionPath, session.uid)
    if (!completed || completed.state !== 'idle' || !Number.isSafeInteger(completed.at) ||
        completed.at <= session.completedAt || completed.at > now) return
    session.completedAt = completed.at
    const chat = typeof completed.chat === 'string' && UUID.test(completed.chat) ? completed.chat : session.info.chat
    if (chat) this.onChatCompleted?.({ ...session.info, chat })
  }

  reap(now = Date.now()) {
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
    await this.sandbox.prepareSkills(profile)
    await this.sandbox.bus(profile)
  }

  start(profile, { project, writable, mode, chat, loginMethod = 'code' }) {
    if (this.updating?.has(profile.provider)) throw new Fault('UTR-061', 'This CLI is being updated.', 409)
    const active = this.list().find(session => session.profile === profile.id &&
      ((mode === 'resume' && session.chat === chat && session.project === project) ||
        (mode === 'shell' && session.mode === 'shell' && session.project === project) ||
        (mode === 'login' && session.mode === 'login')))
    if (active) {
      if (mode === 'login' && active.loginMethod !== loginMethod) {
        throw new Fault('UTR-099', 'Close the current sign-in terminal before switching methods.', 409)
      }
      return active
    }
    const codexOAuth = mode === 'login' && profile.provider === 'codex' && loginMethod === 'oauth'
    if (codexOAuth && [...this.#running.values()].some(session => session.oauthPath)) {
      throw new Fault('UTR-111', 'Finish the other Codex browser sign-in first.', 409)
    }
    const id = randomUUID()
    const info = { id, profile: profile.id, project, writable, mode, chat, status: 'idle' }
    if (mode === 'login') info.loginMethod = loginMethod
    const command = ['/usr/bin/bash', '/opt/utaru/scripts/session.sh', profile.provider, mode, chat ?? '', id, loginMethod]
    const sandbox = this.sandbox.terminalArguments(profile, { project, writable }, command)
    const process = spawn('/usr/bin/python3', ['/opt/utaru/scripts/pty-bridge.py', '/usr/bin/setpriv', ...sandbox],
      { stdio: ['pipe', 'pipe', 'inherit'], env: { PATH: '/usr/bin:/bin' } })
    const session = { process, info, clients: new Set(), viewers: new Set(), buffer: Buffer.alloc(0),
      activity: Date.now(), reportedAt: 0, completedAt: 0, uid: profile.uid, provider: profile.provider,
      statusPath: join(this.sandbox.runtimePath, profile.id, `${id}.status`), remote: null }
    if (['new', 'resume', 'remote'].includes(mode)) session.completionPath = join(this.sandbox.runtimePath, profile.id, `${id}.completed`)
    if (codexOAuth) session.oauthPath = join(this.sandbox.runtimePath, profile.id, `${id}.oauth`)
    this.#running.set(id, session)
    process.stdin.on('error', () => {})
    process.stdout.on('data', data => {
      session.buffer = Buffer.concat([session.buffer, data]).subarray(-bufferLimit)
      session.activity = Date.now()
      this.#refresh(session)
      // Antigravity has no approval hook. Look for its prompt in new output.
      if (session.provider === 'antigravity' && session.info.status === 'working' &&
          waiting.test(data.toString('utf8').replace(ansi, ''))) {
        session.info.status = 'waiting'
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
    session.closed = new Promise(resolve => process.once('close', code => {
      this.#refresh(session)
      this.#running.delete(id)
      this.onClosed?.(info)
      try { rmSync(session.statusPath, { force: true }) } catch {}
      if (session.completionPath) {
        try { rmSync(session.completionPath, { force: true }) } catch {}
      }
      if (session.oauthPath) {
        try { rmSync(session.oauthPath, { force: true }) } catch {}
      }
      for (const client of session.clients) {
        if (client.readyState !== 1) continue
        client.send(JSON.stringify({ exit: code }))
        client.close(1000)
      }
      resolve()
    }))
    return info
  }

  async completeOAuth(id, callback) {
    const session = this.#running.get(id)
    if (!session?.oauthPath) throw new Fault('UTR-112', 'Start a Codex browser sign-in first.', 404)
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
    const session = this.#running.get(id)
    if (!session) {
      client.close(1008, 'UTR-034')
      return
    }
    session.clients.add(client)
    if (session.buffer.length) client.send(session.buffer)
    const detach = () => {
      session.clients.delete(client)
      session.viewers.delete(client)
    }
    client.on('close', detach)
    client.on('error', detach)
    client.on('message', (message, binary) => {
      if (!session.process.stdin.writable) return
      if (binary) {
        if (this.updating?.has(session.provider) && session.info.mode !== 'shell') return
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
        session.process.stdin.write(JSON.stringify({ cols, rows }) + '\n')
      }
    })
  }

  stop(id) {
    const session = this.#running.get(id)
    if (!session) throw new Fault('UTR-034', 'The terminal has already closed.', 404)
    session.process.kill()
  }

  async stopAndWait(id) {
    const session = this.#running.get(id)
    if (!session) return
    session.process.kill()
    await session.closed
  }

  close() {
    clearInterval(this.reaper)
    for (const session of this.#running.values()) {
      this.#refresh(session)
      session.process.kill()
    }
  }
}
