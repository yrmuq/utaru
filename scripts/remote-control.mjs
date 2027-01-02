import { createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { CodexRPC } from './codex-rpc.mjs'
import { Fault } from './fault.mjs'

const connectionState = {
  connected: 'enabled', connecting: 'starting', disabled: 'disabled', errored: 'failed',
}

export class RemoteControl {
  #projects = new Map()

  constructor(state, sandbox, sessions) {
    this.state = state
    this.sandbox = sandbox
    this.sessions = sessions
  }

  forProject(name) {
    return this.#projects.has(name)
  }

  forProvider(provider) {
    return Array.from(this.#projects.values()).some(record => record.profile.provider === provider)
  }

  list() {
    return Array.from(this.#projects, ([project, record]) => {
      const session = record.id ? this.sessions.remoteStatus(record.id) : null
      return { project, profile: record.profile.id, status: record.timer ? 'stopping' : session?.status ?? record.status,
        activity: session?.activity ?? (record.turns.size > 0 ? 'working' : 'idle'),
        url: session?.url, displayName: record.displayName }
    })
  }

  async toggle(project, enabled) {
    if (enabled && this.state.bots?.running(project)) throw new Fault('UTR-602','Wait for the bot to finish its work.',409)
    this.state.project(project)
    this.state.ensureAvailable(project)
    if (typeof enabled !== 'boolean') throw new Fault('UTR-062', 'Choose whether to enable project Remote Control.')
    const existing = this.#projects.get(project)
    if (!enabled) {
      if (!existing) return { status: 'disabled' }
      return this.#disable(project, existing)
    }
    if (existing?.timer) return { status: 'stopping' }
    if (existing?.server && existing.status === 'disabled') {
      const result = await existing.server.request('remoteControl/enable', { ephemeral: true })
      existing.status = connectionState[result?.status] ?? 'starting'
      return { status: existing.status }
    }
    if (existing && existing.status !== 'failed' &&
        (!existing.id || this.sessions.remoteStatus(existing.id).status !== 'failed')) return { status: existing.status }
    if (existing) await this.#disable(project, existing)
    const account = this.state.binding(project)
    if (!account) throw new Fault('UTR-063', 'Assign the project to an account before enabling Remote Control.', 409)
    const profile = this.state.profile(account)
    if (profile.provider === 'grok') throw new Fault('UTR-241', 'This chat option is unavailable.')
    const record = { profile, status: 'starting', turns: new Set() }
    this.#projects.set(project, record)
    try {
      await this.sessions.prepare(profile, 'remote')
      if (profile.provider === 'antigravity') {
        record.id = this.sessions.start(profile, { project, writable: true, mode: 'remote', chat: null }).id
        for (let attempt = 0; attempt < 40; attempt++) {
          const status = this.sessions.remoteStatus(record.id).status
          if (status === 'failed') throw new Error('Antigravity could not start the project connection.')
          if (status === 'enabled') {
            record.status = 'enabled'
            return { status }
          }
          await sleep(250)
        }
        // Some CLI versions only show the pairing URL after their service connects.
        return { status: 'starting' }
      }
      const suffix = createHash('sha256').update(project).digest('hex').slice(0, 12)
      const info = { id:project, profile:profile.id, project, mode:'remote' }
      record.scope = this.state.policy?.scope(info, () => { void this.#retire(project,record) })
      const server = new CodexRPC(this.sandbox, profile, {
        ...record.scope,
        name: `utaru-${profile.folder}-${suffix}`, title: `Utaru · ${project}`, project, writable: true, experimental: true, prepareChat: true,
      }, (method, params) => {
        if (method === 'remoteControl/status/changed') {
          record.status = connectionState[params?.status] ?? record.status
          record.displayName = params?.serverName ?? record.displayName
        }
        if (method === 'turn/started' && params?.turn?.id) {
          info.chat = params.threadId
          record.turns.add(params.turn.id)
        }
        if (method === 'turn/completed' && params?.turn?.id) {
          record.turns.delete(params.turn.id)
          if (params.turn.status === 'completed') this.state.completeChat({ profile: profile.id, project, chat: params.threadId })
          if (!record.turns.size && record.status === 'disabled') void this.#retire(project, record)
          else if (!record.turns.size && record.refresh) void this.#restart(project,record)
        }
      })
      record.server = server
      server.closed.then(() => {
        record.scope?.release()
        if (this.#projects.get(project) === record) record.status = 'failed'
      })
      await server.ready
      const result = await server.request('remoteControl/enable', { ephemeral: true })
      record.status = connectionState[result?.status] ?? 'starting'
      record.displayName = result?.serverName
      if (record.status === 'failed' || record.status === 'disabled') throw new Error('Codex rejected the project connection.')
      return { status: record.status }
    } catch (error) {
      record.scope?.release()
      await record.server?.close()
      if (record.id) await this.sessions.stopAndWait(record.id)
      this.#projects.delete(project)
      if (error instanceof Fault) throw error
      console.error('UTR-064', profile.folder, error.message)
      throw new Fault('UTR-064', 'The CLI could not enable native Remote Control for this project.', 503)
    }
  }

  policyChanged(project) {
    const record = this.#projects.get(project)
    if (!record?.server || record.status === 'disabled') return
    record.refresh = true
    if (!record.turns.size) void this.#restart(project,record)
  }

  async #restart(project,record) {
    if (record.restarting) return
    record.restarting = true
    await this.#retire(project,record)
    if (record.refresh) await this.toggle(project,true).catch(() => this.state.onStatusChanged?.())
  }

  async #disable(project, record) {
    record.refresh = false
    if (record.id && this.sessions.remoteStatus(record.id).activity !== 'idle' &&
        this.sessions.remoteStatus(record.id).status !== 'failed') {
      record.timer ??= setInterval(() => {
        const status = this.sessions.remoteStatus(record.id)
        if (status.activity === 'idle' || status.status === 'failed') void this.#retire(project, record)
      }, 1000)
      record.timer.unref()
      return { status: 'stopping' }
    }
    if (record.server && record.status !== 'failed') {
      const result = await record.server.request('remoteControl/disable', { ephemeral: true }).catch(error => {
        console.error('UTR-066', record.profile.folder, error.message)
        throw new Fault('UTR-066', 'Codex could not close this remote connection.', 503)
      })
      if (result?.status !== 'disabled') throw new Fault('UTR-066', 'Codex could not close this remote connection.', 503)
    }
    if (record.turns.size) {
      record.status = 'disabled'
      return { status: 'disabled' }
    }
    await this.#retire(project, record)
    return { status: 'disabled' }
  }

  async #retire(project, record) {
    clearInterval(record.timer)
    await record.server?.close()
    if (record.id) await this.sessions.stopAndWait(record.id)
    if (this.#projects.get(project) === record) this.#projects.delete(project)
  }

  close() {
    for (const record of this.#projects.values()) {
      record.refresh = false
      clearInterval(record.timer)
      void record.server?.close()
    }
  }
}
