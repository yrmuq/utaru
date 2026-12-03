import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { join } from 'node:path'
import { Fault } from './fault.mjs'

const bufferLimit = 1024 * 1024

export class Sessions {
  #running = new Map()

  constructor(sandbox) {
    this.sandbox = sandbox
  }

  forProject(name) {
    return Array.from(this.#running.values()).some(session => session.info.project === name)
  }

  list() {
    return Array.from(this.#running.values(), session => session.info)
  }

  async prepare(profile, mode) {
    if (mode !== 'shell') {
      const binary = profile.provider === 'codex' ? 'codex' : 'agy'
      try {
        accessSync(join(this.sandbox.shared.cli, profile.provider, '.local', 'bin', binary), constants.X_OK)
      } catch {
        await this.sandbox.install(profile.provider)
      }
    }
    await this.sandbox.bus(profile)
  }

  start(profile, { project, writable, mode, chat }) {
    const active = this.list().find(session => session.profile === profile.id &&
      ((mode === 'resume' && session.chat === chat && session.project === project) ||
        (mode === 'login' && session.mode === 'login')))
    if (active) return active
    const id = randomUUID()
    const info = { id, profile: profile.id, project, writable, mode, chat }
    const command = ['/usr/bin/bash', '/opt/utaru/scripts/session.sh', profile.provider, mode, chat ?? '', id]
    const sandbox = this.sandbox.terminalArguments(profile, { project, writable }, command)
    const process = spawn('/usr/bin/python3', ['/opt/utaru/scripts/pty-bridge.py', '/usr/bin/setpriv', ...sandbox],
      { stdio: ['pipe', 'pipe', 'inherit'], env: { PATH: '/usr/bin:/bin' } })
    const session = { process, info, clients: new Set(), buffer: Buffer.alloc(0) }
    this.#running.set(id, session)
    process.stdin.on('error', () => {})
    process.stdout.on('data', data => {
      session.buffer = Buffer.concat([session.buffer, data]).subarray(-bufferLimit)
      for (const client of session.clients) {
        if (client.bufferedAmount > bufferLimit * 2) client.close(1013)
        else if (client.readyState === 1) client.send(data)
      }
    })
    process.once('error', error => console.error('UTR-033', id, error.message))
    process.once('close', code => {
      this.#running.delete(id)
      for (const client of session.clients) {
        if (client.readyState !== 1) continue
        client.send(JSON.stringify({ exit: code }))
        client.close(1000)
      }
    })
    return info
  }

  attach(id, client) {
    const session = this.#running.get(id)
    if (!session) {
      client.close(1008, 'UTR-034')
      return
    }
    session.clients.add(client)
    if (session.buffer.length) client.send(session.buffer)
    client.on('close', () => session.clients.delete(client))
    client.on('error', () => session.clients.delete(client))
    client.on('message', (message, binary) => {
      if (!session.process.stdin.writable) return
      if (binary) {
        if (!session.process.stdin.write(JSON.stringify({ input: message.toString('base64') }) + '\n')) client.close(1013)
        return
      }
      let data
      try { data = JSON.parse(message) } catch { return }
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

  close() {
    for (const session of this.#running.values()) session.process.kill()
  }
}
