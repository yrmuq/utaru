import { chmodSync, chownSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { JSONRPCMessageSchema, isJSONRPCRequest } from '@modelcontextprotocol/sdk/types.js'
import { Fault } from './fault.mjs'
import { prepareDirectory } from './sandbox.mjs'
import { RemoteMcp, webUrl } from './shared-mcp.mjs'
import { SharedGitHub } from './shared-github.mjs'

const group = 1000
const maxLine = 16 * 1024 * 1024
const namePattern = /^[a-z0-9][a-z0-9_-]{0,47}$/
const callbackPath = '/api/integrations/oauth/callback'

function configError() {
  return new Fault('UTR-083', 'Enter a valid MCP name and server configuration.')
}

function readEntry(input, origin) {
  const name = input.name
  if (typeof name !== 'string' || !namePattern.test(name)) throw configError()
  if (input.kind === 'local') {
    const { command, args = [], env = {} } = input
    if (typeof command !== 'string' || !command.trim() || /[\0\r\n]/.test(command) || command.length > 1024 ||
        !Array.isArray(args) || args.some(arg => typeof arg !== 'string' || arg.includes('\0')) ||
        !env || typeof env !== 'object' || Array.isArray(env) || Object.entries(env).some(([key, value]) =>
          !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== 'string' || value.includes('\0'))) throw configError()
    return { name, kind: 'local', command: command.trim(), args, env }
  }
  if (input.kind !== 'remote' || typeof input.url !== 'string') throw configError()
  const { bearer = '', clientId = '', clientSecret = '' } = input
  if ([bearer, clientId, clientSecret].some(value => typeof value !== 'string' || value.length > 8192 || /[\x00-\x1f\x7f]/.test(value)) ||
      (clientSecret && !clientId) || (bearer && clientId)) throw configError()
  let url
  try { url = webUrl(input.url).href } catch { throw configError() }
  return { name, kind: 'remote', url, bearer, clientId, clientSecret, redirectUri: origin + callbackPath }
}

function writePrivateJSON(path, value, mode) {
  const pending = path + '.pending'
  writeFileSync(pending, JSON.stringify(value) + '\n', { mode })
  if (mode === 0o640) chownSync(pending, 0, group)
  chmodSync(pending, mode)
  renameSync(pending, path)
}

export class SharedAuth {
  #entries = new Map()
  #remotes = new Map()
  #sockets = new Set()

  constructor(data, runtime, github) {
    this.runtime = runtime
    this.catalog = join(runtime, 'mcp.json')
    this.socketPath = join(runtime, 'broker.sock')
    this.private = join(data, 'mcp.json')
    prepareDirectory(data, { owner: 0 })
    prepareDirectory(runtime, { owner: 0, group, mode: 0o750 })
    const githubDirectory = join(data, 'github')
    prepareDirectory(githubDirectory, { owner: 0 })
    this.github = github ?? new SharedGitHub(githubDirectory)
    try {
      for (const entry of JSON.parse(readFileSync(this.private, 'utf8'))) this.#register(entry)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    this.#publish()
  }

  #save() {
    writePrivateJSON(this.private, [...this.#entries.values()], 0o600)
  }

  #publish() {
    writePrivateJSON(this.catalog, [...this.#entries.values()].map(({ name, kind }) => ({ name, kind })), 0o640)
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
      mcp: [...this.#entries.values()].map(({ name, kind }) => ({
        name, kind, status: this.#remotes.get(name)?.status ?? 'connected',
      })),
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
    chownSync(this.socketPath, 0, group)
    chmodSync(this.socketPath, 0o660)
    this.listener.on('error', () => console.error('UTR-093: The shared integrations socket failed.'))
  }

  #attach(socket) {
    if (this.#sockets.size >= 256) { socket.destroy(); return }
    this.#sockets.add(socket)
    let transport
    let route
    let pending = ''
    let inFlight = 0
    socket.setEncoding('utf8')
    socket.setTimeout(5000, () => socket.destroy())
    socket.on('error', () => {})
    socket.on('close', () => {
      this.#sockets.delete(socket)
      if (transport) {
        const finish = transport.sessionId ? Promise.race([
          transport.terminateSession().catch(() => {}),
          new Promise(resolve => setTimeout(resolve, 2000).unref()),
        ]) : Promise.resolve()
        void finish.then(() => transport.close())
      }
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
          const match = /^(local|remote) ([a-z0-9_-]+)$/.exec(route)
          const entry = this.#entries.get(match?.[2])
          if (!entry || entry.kind !== match[1]) { socket.destroy(); return }
          if (entry.kind === 'local') {
            const { command, args, env } = entry
            socket.end(JSON.stringify({ command, args, env }) + '\n')
            return
          }
          socket.setTimeout(0)
          transport = this.#remotes.get(entry.name).transport()
          transport.onmessage = message => {
            if (message.result?.protocolVersion) transport.setProtocolVersion(message.result.protocolVersion)
            send(message)
          }
          transport.onclose = () => socket.end()
          void transport.start().catch(() => socket.destroy())
          continue
        }
        let message
        try { message = JSONRPCMessageSchema.parse(JSON.parse(line)) } catch { socket.destroy(); return }
        if (++inFlight > 64) { socket.destroy(); return }
        void transport.send(message).catch(error => {
          if (isJSONRPCRequest(message)) send({
            jsonrpc: '2.0', id: message.id, error: {
              code: -32000, message: error instanceof Fault ? error.code + ': ' + error.message
                : 'UTR-094: The shared MCP server could not complete the request.',
            },
          })
        }).finally(() => { inFlight -= 1 })
      }
    })
  }

  close() {
    for (const remote of this.#remotes.values()) remote.close()
    for (const socket of this.#sockets) socket.destroy()
    this.listener?.close()
    this.github.close()
  }
}
