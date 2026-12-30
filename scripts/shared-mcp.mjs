import { randomBytes } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { auth, extractWWWAuthenticateParams } from '@modelcontextprotocol/sdk/client/auth.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Fault } from './fault.mjs'

const oauthLifetime = 10 * 60_000

export function webUrl(value) {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) throw new TypeError('Invalid URL')
  return url
}

export class RemoteMcp {
  #pending
  #authorizing
  #stopped = new AbortController()

  constructor(entry, save, fetchFn = fetch) {
    this.entry = entry
    this.save = save
    this.fetchFn = fetchFn
  }

  get name() {
    return this.entry.name
  }

  get signal() {
    return this.#stopped.signal
  }

  get status() {
    return this.#active()?.url ? 'authorization' : this.entry.connected ? 'connected' : 'idle'
  }

  #active() {
    return this.#pending?.expires > Date.now() ? this.#pending : undefined
  }

  pending(state) {
    return this.#active()?.state === state
  }

  close() {
    this.#stopped.abort()
    this.#pending = undefined
  }

  #provider(attempt) {
    const entry = this.entry
    const update = (key, value) => { entry[key] = value; this.save() }
    return {
      redirectUrl: entry.redirectUri,
      clientMetadata: {
        client_name: 'Utaru',
        redirect_uris: [entry.redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: entry.clientSecret ? 'client_secret_basic' : 'none',
      },
      state: () => attempt.state,
      clientInformation: () => entry.clientId ? {
        client_id: entry.clientId, client_secret: entry.clientSecret || undefined, issuer: entry.clientIssuer,
      } : entry.client,
      saveClientInformation: value => {
        if (entry.clientId) update('clientIssuer', value.issuer)
        else update('client', value)
      },
      tokens: () => entry.tokens,
      saveTokens: value => {
        if (!value.refresh_token && value.issuer === entry.tokens?.issuer) value = { ...value, refresh_token: entry.tokens?.refresh_token }
        update('tokens', value)
      },
      saveCodeVerifier: value => { attempt.verifier = value },
      codeVerifier: () => attempt.verifier,
      redirectToAuthorization: url => { attempt.url = webUrl(url).href },
      saveDiscoveryState: value => update('discovery', value),
      discoveryState: () => entry.discovery,
      invalidateCredentials: scope => {
        if (scope === 'all' || scope === 'tokens') delete entry.tokens
        if (scope === 'all' || scope === 'client') delete entry.client
        if (scope === 'all' || scope === 'discovery') delete entry.discovery
        if (scope === 'all' || scope === 'verifier') delete attempt.verifier
        this.save()
      },
    }
  }

  #fetch(url, init, signal) {
    return this.fetchFn(url, {
      ...init,
      signal: AbortSignal.any([this.#stopped.signal, ...[init?.signal, signal].filter(Boolean)]),
    })
  }

  async #authorize(challenge, usedToken) {
    if (this.#authorizing) {
      const outcome = await this.#authorizing
      if (outcome === 'AUTHORIZED') return 'AUTHORIZED'
    }
    if (this.entry.tokens?.access_token && this.entry.tokens.access_token !== usedToken) return 'AUTHORIZED'
    if (this.#active()?.url) return 'REDIRECT'
    this.#authorizing ??= (async () => {
      const attempt = { state: randomBytes(32).toString('base64url'), expires: Date.now() + oauthLifetime, challenge }
      const result = await this.#auth(attempt)
      if (result === 'REDIRECT' && !this.#stopped.signal.aborted) this.#pending = attempt
      return result
    })().finally(() => { this.#authorizing = undefined })
    return this.#authorizing
  }

  #auth(attempt, authorizationCode) {
    const timeout = AbortSignal.timeout(20_000)
    return auth(this.#provider(attempt), {
      ...attempt.challenge, serverUrl: this.entry.url, authorizationCode,
      fetchFn: (url, init) => this.#fetch(url, init, timeout),
    })
  }

  #authorizedFetch = async (url, init) => {
    const entry = this.entry
    const request = token => {
      const headers = new Headers(init?.headers)
      if (token) headers.set('Authorization', 'Bearer ' + token)
      if (!headers.has('mcp-protocol-version') && typeof init?.body === 'string') {
        try {
          const payload = JSON.parse(init.body)
          const bodyVersion = typeof payload?.params?.protocolVersion === 'string'
            ? payload.params.protocolVersion
            : typeof payload?.protocolVersion === 'string'
              ? payload.protocolVersion
              : null
          if (payload?.method && payload.method !== 'initialize' && bodyVersion && /^\d{4}-\d{2}-\d{2}$/.test(bodyVersion)) {
            headers.set('MCP-Protocol-Version', bodyVersion)
          }
        } catch { /* Ignore non-JSON bodies. */ }
      }
      return this.#fetch(url, { ...init, headers })
    }
    const token = entry.bearer || entry.tokens?.access_token
    const response = await request(token)
    if (entry.bearer) return response
    const challenge = extractWWWAuthenticateParams(response)
    if (response.status !== 401 && !(response.status === 403 && challenge.error === 'insufficient_scope')) return response
    await response.body?.cancel()
    if (await this.#authorize(challenge, token) === 'AUTHORIZED') {
      const retry = await request(entry.tokens?.access_token)
      if (retry.status !== 401 && !(retry.status === 403 && extractWWWAuthenticateParams(retry).error === 'insufficient_scope')) return retry
      await retry.body?.cancel()
    }
    if (entry.connected) { entry.connected = false; this.save() }
    throw new Fault('UTR-085', 'Authorize this MCP server in Integrations.', 401)
  }

  transport() {
    return new StreamableHTTPClientTransport(new URL(this.entry.url), { fetch: this.#authorizedFetch })
  }

  async check() {
    const client = new Client({ name: 'Utaru', version: '1' })
    const transport = this.transport()
    try {
      await client.connect(transport, { timeout: 35_000 })
      this.entry.connected = true
      this.save()
      return { status: 'connected' }
    } catch {
      this.entry.connected = false
      this.save()
      const url = this.#active()?.url
      if (url) return { status: 'authorization', url }
      throw new Fault('UTR-086', 'Could not connect to the MCP server. Check its URL and credentials.', 502)
    } finally {
      if (transport.sessionId) await transport.terminateSession().catch(() => {})
      await transport.close()
    }
  }

  async finish(state, code) {
    const attempt = this.#active()
    if (!attempt || attempt.state !== state || this.#authorizing) throw new Fault('UTR-087', 'The MCP authorization attempt expired or failed.', 400)
    this.#pending = undefined
    this.#authorizing = this.#auth(attempt, code).finally(() => { this.#authorizing = undefined })
    if (await this.#authorizing !== 'AUTHORIZED') throw new Fault('UTR-087', 'The MCP authorization attempt expired or failed.', 400)
    return this.check()
  }
}
