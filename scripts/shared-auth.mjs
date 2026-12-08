import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, chownSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { JSONRPCMessageSchema, isJSONRPCRequest } from '@modelcontextprotocol/sdk/types.js'
import { Fault } from './fault.mjs'
import { prepareDirectory } from './sandbox.mjs'
import { RemoteMcp, webUrl } from './shared-mcp.mjs'
import { SharedGitHub } from './shared-github.mjs'

const group = 1000
const isRoot = process.getuid?.() === 0
const rootUid = isRoot ? 0 : (process.getuid?.() ?? 0)
const sharedGroup = isRoot ? group : (process.getgid?.() ?? group)
const maxLine = 16 * 1024 * 1024
const namePattern = /^[a-z0-9][a-z0-9_-]{0,47}$/
const vaultNamePattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/
const hostPattern = /^[A-Za-z0-9][A-Za-z0-9.:_-]{0,252}$/
const userPattern = /^[^\x00-\x1f\x7f\s]{1,128}$/
const callbackPath = '/api/integrations/oauth/callback'
const askpassScript = '/opt/utaru/scripts/ssh-askpass.mjs'

function configError() {
  return new Fault('UTR-083', 'Enter a valid MCP name and server configuration.')
}

function sshConfigError() {
  return new Fault('UTR-382', 'Enter a valid SSH entry name, host, port, username, and password or private key.')
}

function secretConfigError() {
  return new Fault('UTR-385', 'Enter a valid secret name and value.')
}

function readEntry(input, origin, existing = null) {
  const name = input.name
  if (typeof name !== 'string' || !namePattern.test(name)) throw configError()
  if (input.kind === 'local') {
    const { command, args = [] } = input
    const env = input.env === undefined && existing?.kind === 'local' ? existing.env : (input.env ?? {})
    if (typeof command !== 'string' || !command.trim() || /[\0\r\n]/.test(command) || command.length > 1024 ||
        !Array.isArray(args) || args.some(arg => typeof arg !== 'string' || arg.includes('\0')) ||
        !env || typeof env !== 'object' || Array.isArray(env) || Object.entries(env).some(([key, value]) =>
          !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== 'string' || value.includes('\0'))) throw configError()
    return { name, kind: 'local', command: command.trim(), args, env }
  }
  if (input.kind !== 'remote' || typeof input.url !== 'string') throw configError()
  const clientId = input.clientId ?? ''
  const bearer = input.bearer ? input.bearer : (existing?.kind === 'remote' && !clientId ? existing.bearer : '')
  const clientSecret = input.clientSecret ? input.clientSecret
    : (existing?.kind === 'remote' && clientId && clientId === existing.clientId ? existing.clientSecret : '')
  if ([bearer, clientId, clientSecret].some(value => typeof value !== 'string' || value.length > 8192 || /[\x00-\x1f\x7f]/.test(value)) ||
      (clientSecret && !clientId) || (bearer && clientId)) throw configError()
  let url
  try { url = webUrl(input.url).href } catch { throw configError() }
  return { name, kind: 'remote', url, bearer, clientId, clientSecret, redirectUri: origin + callbackPath }
}

function readSshEntry(input, existing = null) {
  const name = typeof input?.name === 'string' ? input.name.trim() : ''
  let host = typeof input?.host === 'string' ? input.host.trim() : ''
  const username = typeof input?.username === 'string' ? input.username.trim() : ''
  const authType = input?.authType === 'key' ? 'key' : input?.authType === 'password' ? 'password' : null
  let port = input?.port === undefined || input?.port === '' ? 22 : Number(input.port)
  const hostPort = /^([A-Za-z0-9][A-Za-z0-9._-]{0,252}):([0-9]{1,5})$/.exec(host)
  if (hostPort) {
    host = hostPort[1]
    if (input?.port === undefined || input?.port === '' || port === 22 || (existing && port === existing.port)) {
      port = Number(hostPort[2])
    }
  } else if (host.includes(':') && (host.match(/:/g)?.length ?? 0) < 2) {
    throw sshConfigError()
  }
  const sameType = existing && existing.authType === authType
  const rawSecret = typeof input?.secret === 'string' ? input.secret : ''
  const secret = !rawSecret && sameType ? existing.secret : rawSecret
  const rawPassphrase = typeof input?.passphrase === 'string' ? input.passphrase : ''
  const passphrase = !rawPassphrase && !rawSecret && sameType ? (existing.passphrase || '') : rawPassphrase
  const description = typeof input?.description === 'string' ? input.description.trim() : ''
  if (!vaultNamePattern.test(name) || !hostPattern.test(host) || !userPattern.test(username) || !authType ||
      !Number.isInteger(port) || port < 1 || port > 65535 || description.length > 500 || /[\x00-\x1f\x7f]/.test(description)) {
    throw sshConfigError()
  }
  if (authType === 'password') {
    if (!secret || secret.length > 8192 || /[\x00\r\n]/.test(secret)) throw sshConfigError()
  } else {
    const trimmedKey = secret.replace(/\r\n/g, '\n').trim() + '\n'
    if (!trimmedKey.includes('PRIVATE KEY-----') || trimmedKey.length > 32768 || /\x00/.test(trimmedKey) ||
        passphrase.length > 4096 || /[\x00\r\n]/.test(passphrase)) {
      throw sshConfigError()
    }
    return { name, host, port, username, authType, secret: trimmedKey, passphrase, description }
  }
  return { name, host, port, username, authType, secret, passphrase: '', description }
}

function readSecretEntry(input, existing = null) {
  const name = typeof input?.name === 'string' ? input.name.trim() : ''
  const rawValue = typeof input?.value === 'string' ? input.value : ''
  const value = !rawValue && existing ? existing.value : rawValue
  const description = typeof input?.description === 'string' ? input.description.trim() : ''
  if (!vaultNamePattern.test(name) || !value || value.length > 32768 || /\x00/.test(value) ||
      description.length > 500 || /[\x00-\x1f\x7f]/.test(description)) {
    throw secretConfigError()
  }
  return { name, value, description }
}

function replaceMapEntry(map, previousKey, nextKey, nextValue) {
  const rebuilt = [...map.entries()].map(([key, value]) => key === previousKey ? [nextKey, nextValue] : [key, value])
  map.clear()
  for (const [key, value] of rebuilt) map.set(key, value)
}

function writePrivateJSON(path, value, mode) {
  const pending = path + '.pending'
  writeFileSync(pending, JSON.stringify(value) + '\n', { mode })
  if (mode === 0o640) chownSync(pending, rootUid, sharedGroup)
  chmodSync(pending, mode)
  renameSync(pending, path)
}

function scrubText(text, secrets) {
  let out = String(text)
  for (const secret of secrets) {
    if (!secret || secret.length < 3) continue
    for (const variant of new Set([secret, encodeURIComponent(secret), Buffer.from(secret).toString('base64')])) {
      if (variant.length >= 3 && out.includes(variant)) out = out.split(variant).join('[REDACTED]')
    }
  }
  return out
}

function isRecoverableMcpError(error) {
  const code = error?.code
  const message = String(error?.message || '')
  return code === 400 || code === 404 || code === 502 || code === 503 ||
    /session|sse stream|disconnected|fetch failed|econnreset|socket|terminated|404|400/i.test(message)
}

export class SharedAuth {
  #entries = new Map()
  #remotes = new Map()
  #ssh = new Map()
  #secrets = new Map()
  #sockets = new Set()

  constructor(data, runtime, github) {
    this.data = data
    this.runtime = runtime
    this.catalog = join(runtime, 'mcp.json')
    this.vaultCatalog = join(runtime, 'vault.json')
    this.socketPath = join(runtime, 'broker.sock')
    this.private = join(data, 'mcp.json')
    this.sshPrivate = join(data, 'ssh.json')
    this.secretsPrivate = join(data, 'secrets.json')
    this.knownHostsPath = join(data, 'known_hosts')
    prepareDirectory(data, { owner: rootUid, group: sharedGroup })
    prepareDirectory(runtime, { owner: rootUid, group: sharedGroup, mode: 0o750 })
    const githubDirectory = join(data, 'github')
    prepareDirectory(githubDirectory, { owner: rootUid, group: sharedGroup })
    this.github = github ?? new SharedGitHub(githubDirectory)
    try {
      for (const entry of JSON.parse(readFileSync(this.private, 'utf8'))) this.#register(entry)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    try {
      for (const entry of JSON.parse(readFileSync(this.sshPrivate, 'utf8'))) this.#ssh.set(entry.name, entry)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    try {
      for (const entry of JSON.parse(readFileSync(this.secretsPrivate, 'utf8'))) this.#secrets.set(entry.name, entry)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    this.#publish()
    this.#publishVault()
  }

  #save() {
    writePrivateJSON(this.private, [...this.#entries.values()], 0o600)
  }

  #saveSsh() {
    writePrivateJSON(this.sshPrivate, [...this.#ssh.values()], 0o600)
  }

  #saveSecrets() {
    writePrivateJSON(this.secretsPrivate, [...this.#secrets.values()], 0o600)
  }

  #publish() {
    writePrivateJSON(this.catalog, [...this.#entries.values()].map(({ name, kind }) => ({ name, kind })), 0o640)
  }

  #publicSsh() {
    return [...this.#ssh.values()].map(({ name, host, port, username, authType, passphrase, description }) => ({
      name, host, port, username, authType, hasPassphrase: Boolean(passphrase), description,
    }))
  }

  #publicSecrets() {
    return [...this.#secrets.values()].map(({ name, description }) => ({ name, description }))
  }

  #publishVault() {
    writePrivateJSON(this.vaultCatalog, { ssh: this.#publicSsh(), secrets: this.#publicSecrets() }, 0o640)
  }

  #register(entry) {
    this.#entries.set(entry.name, entry)
    if (entry.kind === 'remote') {
      this.#remotes.set(entry.name, new RemoteMcp(entry, () => {
        if (this.#entries.get(entry.name) === entry) this.#save()
      }))
    }
  }

  async status() {
    return {
      github: await this.github.status(),
      mcp: [...this.#entries.values()].map(item => ({
        name: item.name,
        kind: item.kind,
        status: this.#remotes.get(item.name)?.status ?? 'connected',
        ...(item.kind === 'remote'
          ? {
            url: item.url,
            clientId: item.clientId,
            hasBearer: Boolean(item.bearer),
            hasClientSecret: Boolean(item.clientSecret),
          }
          : {
            command: item.command,
            args: item.args,
            hasEnv: Object.keys(item.env || {}).length > 0,
          }),
      })),
      ssh: this.#publicSsh(),
      secrets: this.#publicSecrets(),
    }
  }

  add(input, origin) {
    const entry = readEntry(input, origin)
    if (this.#entries.has(entry.name)) throw new Fault('UTR-084', 'An MCP server with this name already exists.', 409)
    if (this.#entries.size >= 64) throw new Fault('UTR-092', 'Remove an MCP server before adding another.', 409)
    this.#register(entry)
    this.#save()
    this.#publish()
    return { name: entry.name, kind: entry.kind }
  }

  update(originalName, input, origin) {
    const previous = this.#entries.get(originalName)
    if (!previous) throw new Fault('UTR-091', 'This shared MCP server was not found.', 404)
    const entry = readEntry(input, origin, previous)
    if (entry.name !== originalName && this.#entries.has(entry.name)) {
      throw new Fault('UTR-084', 'An MCP server with this name already exists.', 409)
    }
    this.#remotes.get(originalName)?.close()
    this.#remotes.delete(originalName)
    replaceMapEntry(this.#entries, originalName, entry.name, entry)
    if (entry.kind === 'remote') {
      this.#remotes.set(entry.name, new RemoteMcp(entry, () => {
        if (this.#entries.get(entry.name) === entry) this.#save()
      }))
    }
    this.#save()
    this.#publish()
    return { name: entry.name, kind: entry.kind }
  }

  connect(name) {
    const remote = this.#remotes.get(name)
    if (!remote) throw new Fault('UTR-091', 'This shared MCP server was not found.', 404)
    return remote.check()
  }

  remove(name) {
    if (!this.#entries.delete(name)) throw new Fault('UTR-091', 'This shared MCP server was not found.', 404)
    this.#remotes.get(name)?.close()
    this.#remotes.delete(name)
    this.#save()
    this.#publish()
  }

  addSsh(input) {
    const entry = readSshEntry(input)
    if (this.#ssh.has(entry.name)) throw new Fault('UTR-383', 'An SSH entry with this name already exists.', 409)
    if (this.#ssh.size >= 128) throw new Fault('UTR-388', 'Remove a vault entry before adding another.', 409)
    this.#ssh.set(entry.name, entry)
    this.#saveSsh()
    this.#publishVault()
    return this.#publicSsh().find(item => item.name === entry.name)
  }

  updateSsh(originalName, input) {
    const previous = this.#ssh.get(originalName)
    if (!previous) throw new Fault('UTR-384', 'This SSH entry was not found.', 404)
    const entry = readSshEntry(input, previous)
    if (entry.name !== originalName && this.#ssh.has(entry.name)) {
      throw new Fault('UTR-383', 'An SSH entry with this name already exists.', 409)
    }
    replaceMapEntry(this.#ssh, originalName, entry.name, entry)
    this.#saveSsh()
    this.#publishVault()
    return this.#publicSsh().find(item => item.name === entry.name)
  }

  removeSsh(name) {
    if (!this.#ssh.delete(name)) throw new Fault('UTR-384', 'This SSH entry was not found.', 404)
    this.#saveSsh()
    this.#publishVault()
  }

  addSecret(input) {
    const entry = readSecretEntry(input)
    if (this.#secrets.has(entry.name)) throw new Fault('UTR-386', 'A secret with this name already exists.', 409)
    if (this.#secrets.size >= 128) throw new Fault('UTR-388', 'Remove a vault entry before adding another.', 409)
    this.#secrets.set(entry.name, entry)
    this.#saveSecrets()
    this.#publishVault()
    return { name: entry.name, description: entry.description }
  }

  updateSecret(originalName, input) {
    const previous = this.#secrets.get(originalName)
    if (!previous) throw new Fault('UTR-387', 'This secret was not found.', 404)
    const entry = readSecretEntry(input, previous)
    if (entry.name !== originalName && this.#secrets.has(entry.name)) {
      throw new Fault('UTR-386', 'A secret with this name already exists.', 409)
    }
    replaceMapEntry(this.#secrets, originalName, entry.name, entry)
    this.#saveSecrets()
    this.#publishVault()
    return { name: entry.name, description: entry.description }
  }

  removeSecret(name) {
    if (!this.#secrets.delete(name)) throw new Fault('UTR-387', 'This secret was not found.', 404)
    this.#saveSecrets()
    this.#publishVault()
  }

  async testSsh(name) {
    const entry = this.#ssh.get(name)
    if (!entry) throw new Fault('UTR-384', 'This SSH entry was not found.', 404)
    const { args, env, secretsToScrub, removeKey } = this.#prepareSsh(entry, 'true', 10)
    return new Promise(resolve => {
      const child = spawn('/usr/bin/ssh', args, { stdio: ['ignore', 'ignore', 'pipe'], env })
      let stderr = ''
      let settled = false
      const finish = result => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        removeKey()
        resolve(result)
      }
      const timer = setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGTERM')
        finish({ ok: false, error: 'SSH connection timed out.' })
      }, 15_000)
      child.stderr.on('data', chunk => {
        if (stderr.length < 4096) stderr += chunk.toString('utf8')
      })
      child.once('error', error => finish({ ok: false, error: scrubText(error.message, secretsToScrub) }))
      child.once('close', (code, signal) => {
        if (code === 0) return finish({ ok: true })
        const detail = scrubText(stderr, secretsToScrub).trim()
        finish({ ok: false, error: detail || (signal ? `Signal ${signal}` : `Exit code ${code ?? 1}`) })
      })
    })
  }

  async testMcp(name) {
    const entry = this.#entries.get(name)
    if (!entry) throw new Fault('UTR-091', 'This shared MCP server was not found.', 404)
    const client = new Client({ name: 'Utaru', version: '1' })
    if (entry.kind === 'remote') {
      const remote = this.#remotes.get(name)
      const transport = remote.transport()
      const secrets = [entry.bearer, entry.clientSecret].filter(Boolean)
      try {
        await client.connect(transport, { timeout: 10_000 })
        return { ok: true }
      } catch (error) {
        return { ok: false, error: scrubText(error?.message || 'Connection failed.', secrets) }
      } finally {
        if (transport.sessionId) await transport.terminateSession().catch(() => {})
        await transport.close().catch(() => {})
      }
    }
    const transport = new StdioClientTransport({
      command: entry.command,
      args: entry.args ?? [],
      env: { ...process.env, ...(entry.env ?? {}) },
      stderr: 'pipe',
    })
    const secrets = Object.values(entry.env ?? {}).filter(Boolean)
    try {
      await client.connect(transport, { timeout: 10_000 })
      return { ok: true }
    } catch (error) {
      return { ok: false, error: scrubText(error?.message || 'Connection failed.', secrets) }
    } finally {
      await transport.close().catch(() => {})
    }
  }

  async finish(state, code) {
    const remote = [...this.#remotes.values()].find(item => item.pending(state))
    if (!remote || !code) throw new Fault('UTR-087', 'The MCP authorization attempt expired or failed.', 400)
    try { await remote.finish(state, code) } catch {
      throw new Fault('UTR-087', 'The MCP authorization attempt expired or failed.', 400)
    }
  }

  async listen() {
    rmSync(this.socketPath, { force: true })
    this.listener = createServer(socket => this.#attach(socket))
    await new Promise((resolve, reject) => {
      this.listener.once('error', reject)
      this.listener.listen(this.socketPath, resolve)
    })
    chownSync(this.socketPath, rootUid, sharedGroup)
    chmodSync(this.socketPath, 0o660)
    this.listener.on('error', () => console.error('UTR-093: The shared integrations socket failed.'))
  }

  #attach(socket) {
    if (this.#sockets.size >= 256) { socket.destroy(); return }
    this.#sockets.add(socket)
    let route
    let pending = ''
    let session = null
    socket.setEncoding('utf8')
    socket.setTimeout(5000, () => socket.destroy())
    socket.on('error', () => {})
    socket.on('close', () => {
      this.#sockets.delete(socket)
      session?.close()
    })
    const send = message => {
      if (socket.destroyed) return
      const text = JSON.stringify(message) + '\n'
      if (socket.writableLength + Buffer.byteLength(text) > maxLine) socket.destroy()
      else socket.write(text)
    }
    socket.on('data', chunk => {
      pending += chunk
      if (pending.length > maxLine) { socket.destroy(); return }
      let end
      while ((end = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, end)
        pending = pending.slice(end + 1)
        if (!route) {
          route = line
          if (route === 'github') {
            void this.github.token().then(token => socket.end(JSON.stringify(token) + '\n'), () => socket.destroy())
            socket.pause()
            return
          }
          if (route.startsWith('ssh-exec ')) {
            socket.setTimeout(0)
            session = this.#attachSsh(route.slice('ssh-exec '.length), socket, send)
            if (!session) { socket.destroy(); return }
            continue
          }
          if (route.startsWith('secret-request ')) {
            socket.setTimeout(0)
            void this.#runSecretRequest(route.slice('secret-request '.length))
              .then(result => { if (!socket.destroyed) socket.end(JSON.stringify(result) + '\n') })
              .catch(() => { if (!socket.destroyed) socket.destroy() })
            socket.pause()
            return
          }
          const match = /^(local|remote) ([a-z0-9_-]+)$/.exec(route)
          const entry = this.#entries.get(match?.[2])
          if (!entry || entry.kind !== match[1]) { socket.destroy(); return }
          if (entry.kind === 'local') {
            const { command, args, env } = entry
            socket.end(JSON.stringify({ command, args, env }) + '\n')
            return
          }
          socket.setTimeout(0)
          session = this.#attachRemote(this.#remotes.get(entry.name), socket, send)
          continue
        }
        session?.onLine(line)
      }
    })
  }

  #attachRemote(remote, socket, send) {
    let transport = null
    let closing = false
    let reconnecting = null
    let initRequest = null
    let initializedNotification = null
    let reinitSeq = 0
    let unexpectedCloses = []
    let inFlight = 0
    const pendingRequests = new Map()
    const internalInits = new Map()

    const detachTransport = target => {
      if (!target) return
      target.onmessage = () => {}
      target.onerror = () => {}
      target.onclose = () => {}
    }

    const bindTransport = target => {
      target.onmessage = message => {
        if (message?.id !== undefined && internalInits.has(message.id)) {
          const resolver = internalInits.get(message.id)
          internalInits.delete(message.id)
          if (message.result?.protocolVersion) target.setProtocolVersion(message.result.protocolVersion)
          resolver.resolve(message)
          return
        }
        if (message?.result?.protocolVersion) target.setProtocolVersion(message.result.protocolVersion)
        if (message?.id !== undefined) pendingRequests.delete(message.id)
        send(message)
      }
      target.onerror = error => {
        if (closing || socket.destroyed) return
        if (initRequest && !reconnecting && isRecoverableMcpError(error)) {
          void reconnect()
        }
      }
      target.onclose = () => {
        if (closing || target !== transport || socket.destroyed) return
        const now = Date.now()
        unexpectedCloses = unexpectedCloses.filter(at => now - at < 15_000)
        unexpectedCloses.push(now)
        if (!initRequest || unexpectedCloses.length > 3) {
          socket.end()
          return
        }
        void reconnect().catch(() => { if (!closing) socket.end() })
      }
      return target
    }

    const reconnect = async () => {
      if (closing || socket.destroyed) return null
      if (reconnecting) return reconnecting
      reconnecting = (async () => {
        const previous = transport
        transport = null
        detachTransport(previous)
        if (previous) void previous.close().catch(() => {})
        const fresh = bindTransport(remote.transport())
        transport = fresh
        await fresh.start()
        if (initRequest) {
          const internalId = `__utaru_reinit_${++reinitSeq}`
          const ready = new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              internalInits.delete(internalId)
              reject(new Error('MCP re-initialize timed out.'))
            }, 20_000)
            internalInits.set(internalId, {
              resolve: msg => { clearTimeout(timer); resolve(msg) },
              reject: err => { clearTimeout(timer); reject(err) },
            })
          })
          await fresh.send({ ...initRequest, id: internalId })
          await ready
          await fresh.send(initializedNotification ?? { jsonrpc: '2.0', method: 'notifications/initialized' })
        }
        return fresh
      })().finally(() => { reconnecting = null })
      return reconnecting
    }

    transport = bindTransport(remote.transport())
    void transport.start().catch(() => { if (!closing) socket.end() })

    const deliver = async (message, attempts = 0) => {
      if (closing || socket.destroyed) return
      const active = reconnecting ? await reconnecting : transport
      if (!active) throw new Fault('UTR-094', 'The shared MCP connection closed.')
      try {
        await active.send(message)
      } catch (error) {
        if (!closing && !socket.destroyed && initRequest && attempts < 2 && isRecoverableMcpError(error)) {
          await reconnect()
          return deliver(message, attempts + 1)
        }
        throw error
      }
    }

    return {
      onLine(line) {
        let message
        try { message = JSONRPCMessageSchema.parse(JSON.parse(line)) } catch { socket.destroy(); return }
        if (message.method === 'initialize') initRequest = message
        else if (message.method === 'notifications/initialized') initializedNotification = message
        if (isJSONRPCRequest(message)) pendingRequests.set(message.id, message)
        if (++inFlight > 64) { socket.destroy(); return }
        void deliver(message).catch(error => {
          if (isJSONRPCRequest(message)) {
            pendingRequests.delete(message.id)
            send({
              jsonrpc: '2.0', id: message.id, error: {
                code: -32000, message: error instanceof Fault ? error.code + ': ' + error.message
                  : 'UTR-094: The shared MCP server could not complete the request.',
              },
            })
          }
        }).finally(() => { inFlight -= 1 })
      },
      close() {
        closing = true
        for (const { reject } of internalInits.values()) reject(new Error('Client closed.'))
        internalInits.clear()
        const target = transport
        transport = null
        detachTransport(target)
        if (target) {
          const finish = target.sessionId ? Promise.race([
            target.terminateSession().catch(() => {}),
            new Promise(resolve => setTimeout(resolve, 1000).unref()),
          ]) : Promise.resolve()
          void finish.then(() => target.close().catch(() => {}))
        }
      },
    }
  }

  #prepareSsh(entry, command = '', connectTimeout = 15) {
    let keyPath = null
    const args = [
      '-T',
      '-o', `BatchMode=${entry.authType === 'key' && !entry.passphrase ? 'yes' : 'no'}`,
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'NumberOfPasswordPrompts=1',
      '-o', `ConnectTimeout=${connectTimeout}`,
      '-o', 'ServerAliveInterval=30',
      '-o', 'IdentitiesOnly=yes',
      '-o', `UserKnownHostsFile=${this.knownHostsPath}`,
      '-p', String(entry.port),
    ]
    if (entry.authType === 'key') {
      keyPath = join(this.data, `.ssh-key-${randomUUID()}`)
      writeFileSync(keyPath, entry.secret, { mode: 0o400 })
      chmodSync(keyPath, 0o400)
      args.push('-i', keyPath)
    }
    args.push('--', `${entry.username}@${entry.host}`)
    if (command) args.push(command)
    const secretsToScrub = [entry.secret, entry.passphrase].filter(Boolean)
    const askpassSecret = entry.authType === 'password' ? entry.secret : entry.passphrase
    const env = {
      PATH: '/usr/local/bin:/usr/bin:/bin',
      HOME: this.data,
      LANG: 'C.UTF-8',
      ...(askpassSecret ? {
        SSH_ASKPASS: askpassScript,
        SSH_ASKPASS_REQUIRE: 'force',
        DISPLAY: 'utaru:0',
        UTARU_SSH_SECRET: askpassSecret,
      } : {}),
    }
    const removeKey = () => {
      if (!keyPath) return
      const target = keyPath
      keyPath = null
      try { unlinkSync(target) } catch { /* Ignore if already removed. */ }
    }
    return { args, env, secretsToScrub, removeKey }
  }

  #attachSsh(rawHeader, socket, send) {
    let payload
    try { payload = JSON.parse(rawHeader) } catch { return null }
    const entry = this.#ssh.get(payload?.name)
    if (!entry) {
      send({ t: 'e', d: Buffer.from(`UTR-384: SSH entry "${payload?.name ?? ''}" was not found.\n`).toString('base64') })
      send({ t: 'x', code: 1 })
      socket.end()
      return { onLine() {}, close() {} }
    }
    const command = typeof payload?.command === 'string' ? payload.command : ''
    const { args, env, secretsToScrub, removeKey } = this.#prepareSsh(entry, command, 15)
    const child = spawn('/usr/bin/ssh', args, { stdio: ['pipe', 'pipe', 'pipe'], env })
    const forward = (streamName, chunk) => {
      const cleaned = scrubText(chunk.toString('utf8'), secretsToScrub)
      send({ t: streamName, d: Buffer.from(cleaned, 'utf8').toString('base64') })
    }
    child.stdout.on('data', chunk => forward('o', chunk))
    child.stderr.on('data', chunk => forward('e', chunk))
    child.once('error', error => {
      removeKey()
      send({ t: 'e', d: Buffer.from(`SSH process error: ${error.message}\n`).toString('base64') })
      send({ t: 'x', code: 1 })
      socket.end()
    })
    child.once('close', (code, signal) => {
      removeKey()
      send({ t: 'x', code: code ?? (signal ? 1 : 0), signal: signal ?? null })
      socket.end()
    })
    return {
      onLine(line) {
        let frame
        try { frame = JSON.parse(line) } catch { return }
        if (frame?.t === 'i' && typeof frame.d === 'string' && !child.stdin.destroyed) {
          child.stdin.write(Buffer.from(frame.d, 'base64'))
        } else if (frame?.t === 'eof' && !child.stdin.destroyed) {
          child.stdin.end()
        }
      },
      close() {
        removeKey()
        if (!child.killed && child.exitCode === null) child.kill('SIGTERM')
      },
    }
  }

  async #runSecretRequest(rawPayload) {
    let payload
    try { payload = JSON.parse(rawPayload) } catch { return { ok: false, status: 400, error: 'Invalid request payload.' } }
    const entry = this.#secrets.get(payload?.name)
    if (!entry) return { ok: false, status: 404, error: `UTR-387: Secret "${payload?.name ?? ''}" was not found.` }
    const substitute = text => String(text).replaceAll('{{SECRET}}', entry.value)
    let url
    try { url = webUrl(substitute(payload.url)).href } catch {
      return { ok: false, status: 400, error: 'Invalid HTTP(S) URL.' }
    }
    const method = typeof payload.method === 'string' ? payload.method.trim().toUpperCase() : 'GET'
    if (!/^[A-Z]{2,16}$/.test(method)) return { ok: false, status: 400, error: 'Invalid HTTP method.' }
    const headers = new Headers()
    if (Array.isArray(payload.headers)) {
      for (const pair of payload.headers) {
        if (typeof pair !== 'string') continue
        const colon = pair.indexOf(':')
        if (colon <= 0) continue
        const key = pair.slice(0, colon).trim()
        const value = substitute(pair.slice(colon + 1).trim())
        if (key) headers.set(key, value)
      }
    }
    if (payload.bearer && !headers.has('authorization')) {
      headers.set('Authorization', 'Bearer ' + entry.value)
    }
    const init = {
      method,
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    }
    if (payload.body !== undefined && !['GET', 'HEAD'].includes(method)) {
      init.body = substitute(payload.body)
    }
    try {
      const response = await fetch(url, init)
      const text = scrubText(await response.text(), [entry.value])
      const outHeaders = {}
      for (const [k, v] of response.headers.entries()) outHeaders[k] = scrubText(v, [entry.value])
      return { ok: response.ok, status: response.status, headers: outHeaders, body: text }
    } catch (error) {
      return { ok: false, status: 502, error: scrubText(error.message, [entry.value]) }
    }
  }

  close() {
    for (const remote of this.#remotes.values()) remote.close()
    for (const socket of this.#sockets) socket.destroy()
    this.listener?.close()
    this.github.close()
  }
}
