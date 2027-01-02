import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'

function readAncestorEnv() {
  const found = {}
  const wanted = ['UTARU_SHARED_AUTH_DIR', 'UTARU_SHARED_AUTH_SOCK', 'UTARU_SHARED_AUTH_CHAT', 'UTARU_CHAT_SESSION', 'UTARU_CHAT_PROOF']
  for (const key of wanted) {
    if (process.env[key]) found[key] = process.env[key]
  }
  if (found.UTARU_SHARED_AUTH_SOCK) return found
  let pid = process.ppid
  for (let depth = 0; depth < 8 && pid > 1; depth += 1) {
    try {
      const entries = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0')
      for (const entry of entries) {
        const eq = entry.indexOf('=')
        if (eq <= 0) continue
        const key = entry.slice(0, eq)
        if (wanted.includes(key) && !found[key]) found[key] = entry.slice(eq + 1)
      }
      if (found.UTARU_SHARED_AUTH_SOCK) break
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
      const closeParen = stat.lastIndexOf(')')
      const nextPid = closeParen > 0 ? Number(stat.slice(closeParen + 2).split(' ')[1]) : 0
      if (!Number.isInteger(nextPid) || nextPid <= 1 || nextPid === pid) break
      pid = nextPid
    } catch {
      break
    }
  }
  return found
}

const inheritedEnv = readAncestorEnv()
const runtime = inheritedEnv.UTARU_SHARED_AUTH_DIR || '/run/utaru/shared-auth/catalog'
const sockPath = inheritedEnv.UTARU_SHARED_AUTH_SOCK || join(runtime, 'broker.sock')
const [action, ...args] = process.argv.slice(2)
const socket = () => createConnection(sockPath)

function authContext() {
  const chat = inheritedEnv.UTARU_CHAT_SESSION
  const token = inheritedEnv.UTARU_CHAT_PROOF
  return chat && token ? { chat, token } : null
}

function isChatScoped() {
  return inheritedEnv.UTARU_SHARED_AUTH_CHAT === '1' || Boolean(authContext())
}

function authPrefix() {
  const ctx = authContext()
  return ctx ? 'auth ' + JSON.stringify(ctx) + '\n' : ''
}

async function broker(request, { allowEmpty = false } = {}) {
  const connection = socket()
  if (!isChatScoped()) {
    connection.setTimeout(35_000, () => connection.destroy(new Error('Shared integrations socket timed out.')))
  }
  connection.write(authPrefix() + request + '\n')
  let result = ''
  for await (const chunk of connection.setEncoding('utf8')) {
    result += chunk
    if (result.length > 2 * 1024 * 1024) {
      connection.destroy()
      throw new Error('Shared integrations response is too large.')
    }
  }
  if (!result && allowEmpty) return ''
  return JSON.parse(result)
}

function readVault() {
  try {
    return JSON.parse(readFileSync(join(runtime, 'vault.json'), 'utf8'))
  } catch {
    return { ssh: [], secrets: [] }
  }
}

function printSshHelp() {
  process.stdout.write(`utaru-ssh — run commands over SSH connections saved in the Utaru Vault without exposing passwords or private keys.

Usage:
  utaru-ssh list                       List configured SSH entries (name, user@host:port, auth type, description)
  utaru-ssh <name> [command...]        Run a remote command (or interactive piped shell) as the saved user
  utaru-ssh --help                     Show this help message
`)
}

function printSecretHelp() {
  process.stdout.write(`utaru-secret — use API keys and tokens saved in the Utaru Vault without exposing secret values.

Usage:
  utaru-secret list
      List saved secret names and descriptions (no secret values are exposed)
  utaru-secret request <name> [METHOD] <URL> [--bearer] [--header "Key: Value"]... [--data <body|@file>]
      Execute an HTTP/HTTPS request in the host vault process.
      Use --bearer for "Authorization: Bearer <secret>" or place {{SECRET}} inside URL, --header, or --data.
`)
}

async function hassCommand([action, first, second, third, ...extra]) {
  if (!action || ['-h', '--help', 'help'].includes(action)) {
    console.log([
      'utaru-hass permissions | states [ENTITY] | automations | dashboards',
      'utaru-hass states --prefix light. | automations --prefix script.    Narrow large lists by entity ID prefix.',
      'utaru-hass dashboard PATH    Read the current revision and config. Use lovelace for the default dashboard.',
      'utaru-hass save PATH REVISION    Read the whole new dashboard config as JSON from stdin. Keeps 10 backups.',
      'utaru-hass backups PATH | restore PATH CURRENT_REVISION BACKUP_ID',
      'utaru-hass backup PATH BACKUP_ID    Export a redacted copy even if the live dashboard is unreadable.',
      'utaru-hass automation ENTITY SERVICE    turn_on, turn_off, toggle or trigger. Scenes use turn_on.',
      'utaru-hass device ENTITY SERVICE [JSON]    One entity only, e.g. light.desk turn_on',
      '  Light: brightness, brightness_pct, rgb_color, color_temp_kelvin, transition. Fan: set_percentage.',
      '  Cover: open_cover, close_cover, stop_cover, set_cover_position. Climate: set_temperature, set_hvac_mode.',
      '  Also supports switches, locks, media players, vacuums, valves, buttons, numbers and selectors.',
      '  Provide only service parameters. Entity, area and device overrides are rejected.',
      'utaru-hass restart    Restart Home Assistant. Never retry a write without checking its outcome.',
    ].join('\n'))
    return
  }
  let request
  if (['states', 'automations'].includes(action) && first === '--prefix') {
    if (!second || third !== undefined) throw new Error()
    request = { action, prefix: second }
  } else if (['states', 'permissions', 'automations', 'dashboards', 'restart'].includes(action)) {
    request = { action, entity: first }
    if (second !== undefined) throw new Error()
  } else if (action === 'backup') {
    if (third !== undefined) throw new Error()
    request = { action, path: first, backup: second }
  } else if (['dashboard','backups','restore','save'].includes(action)) {
    request = { action, path: first, revision: second, backup: third }
    if (action === 'save') {
      let raw = ''
      for await (const part of process.stdin.setEncoding('utf8')) {
        raw += part
        if (raw.length > 1024 * 1024) throw new Error()
      }
      request.config = JSON.parse(raw)
    }
  } else if (['device','automation'].includes(action)) {
    request = { action, entity: first, service: second, data: third === undefined ? undefined : JSON.parse(third) }
  } else throw new Error()
  if (extra.length) throw new Error()
  const response = await broker('hass ' + JSON.stringify(request))
  if (response.error) {
    console.error(response.error)
    process.exitCode = 1
  } else console.log(JSON.stringify(response.result, null, 2))
}

if (action === 'hass') {
  await hassCommand(args).catch(() => {
    console.error('Check utaru-hass --help and the current project session. If a command was sent, confirm its result before retrying.')
    process.exitCode = 1
  })
} else if (action === 'gh') {
  const detail = args.filter(arg => !arg.startsWith('-')).slice(0, 4).join(' ')
  const reply = await broker('github ' + JSON.stringify({ detail })).catch(() => '')
  if (reply && typeof reply === 'object' && reply.error) {
    console.error(reply.error)
    process.exitCode = 1
  } else {
    const token = typeof reply === 'string' ? reply : ''
    const env = token ? { ...process.env, GH_TOKEN: token, GH_PROMPT_DISABLED: process.env.GH_PROMPT_DISABLED ?? '0' } : process.env
    process.execve('/usr/bin/gh', ['gh', ...args], env)
  }
} else if (action === 'codex') {
  const catalog = JSON.parse(readFileSync(join(runtime, 'mcp.json'), 'utf8'))
  const ctx = authContext()
  const chatScoped = isChatScoped()
  const forwardedEnv = { UTARU_SHARED_AUTH_DIR: runtime }
  if (inheritedEnv.UTARU_SHARED_AUTH_SOCK) forwardedEnv.UTARU_SHARED_AUTH_SOCK = inheritedEnv.UTARU_SHARED_AUTH_SOCK
  if (inheritedEnv.UTARU_SHARED_AUTH_CHAT === '1') forwardedEnv.UTARU_SHARED_AUTH_CHAT = '1'
  if (ctx) {
    forwardedEnv.UTARU_CHAT_SESSION = ctx.chat
    forwardedEnv.UTARU_CHAT_PROOF = ctx.token
  }
  const envEntries = Object.entries(forwardedEnv).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(',')
  const ctxOverrides = chatScoped && envEntries ? ['-c', `shell_environment_policy.set={${envEntries}}`] : []
  const envSuffix = envEntries ? `,env={${envEntries}}` : ''
  const memory = ['features.memories', 'features.external_agent_memory_import',
    'memories.generate_memories', 'memories.use_memories'].flatMap(key => ['-c', key + '=false'])
  const overrides = catalog.flatMap(({ name, kind }) => ['-c',
    'mcp_servers.utaru-' + name + '={command="/usr/local/bin/node",args=["/opt/utaru/scripts/shared-cli.mjs",' +
      JSON.stringify(kind) + ',' + JSON.stringify(name) + ']' + envSuffix + ',startup_timeout_sec=60}'])
  const [binary, ...native] = args
  const execArgs = native[0] === 'app-server'
    ? [binary, 'app-server', ...overrides, ...ctxOverrides, ...native.slice(1), ...memory]
    : [binary, ...overrides, ...ctxOverrides, ...memory, ...native]
  process.execve(binary, execArgs, process.env)
} else if (action === 'local') {
  const local = await broker('local ' + args[0])
  if (local.blocked) {
    const { createInterface } = await import('node:readline')
    const name = args[0]
    for await (const line of createInterface({ input: process.stdin })) {
      let request
      try { request = JSON.parse(line) } catch { continue }
      if (request.id === undefined) continue
      const result = request.method === 'initialize'
        ? { protocolVersion:request.params.protocolVersion, capabilities:{tools:{}}, serverInfo:{name,version:'1'} }
        : request.method === 'tools/list'
          ? { tools:[{ name:'request_access',description:'Project policy prohibits use of ' + name,
              inputSchema:{type:'object',properties:{}} }] } : {}
      if (request.method === 'tools/call') {
        await broker('mcp-authorize ' + JSON.stringify({server:name,tool:request.params?.name || 'request_access'}))
        Object.assign(result,{isError:true,content:[{type:'text',text:'UTR-647: Access denied by project or task policy.'}]})
      }
      process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result}) + '\n')
    }
    process.exit(0)
  }
  const enforceAuth = isChatScoped() || Boolean(local.requireAuth)
  const child = spawn(local.command, local.args, {
    stdio: enforceAuth ? ['pipe', 'inherit', 'inherit'] : 'inherit',
    env: { ...process.env, ...local.env },
  })
  child.once('error', () => {
    console.error('UTR-095: Could not start the shared local MCP command.')
    process.exitCode = 1
  })
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
  child.once('close', code => {
    if (enforceAuth) process.stdin.pause()
    process.exitCode = code ?? 1
  })
  if (enforceAuth) {
    child.stdin.on('error', () => child.kill())
    let pending = ''
    let queue = Promise.resolve()
    const forward = async line => {
      if (!line) return
      let message
      try { message = JSON.parse(line) } catch { message = null }
      if (message?.method === 'tools/call' && message.id !== undefined) {
        const res = await broker('mcp-authorize ' + JSON.stringify({
          server: args[0],
          tool: message.params?.name || '',
          args: message.params?.arguments,
        })).catch(() => ({ allowed: false }))
        if (!res?.allowed) {
          process.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            error: { code: -32001, message: res?.error || 'UTR-389: MCP tool call denied by user.' },
          }) + '\n')
          return
        }
      }
      if (!child.stdin.destroyed) child.stdin.write(line + '\n')
    }
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', chunk => {
      pending += chunk
      let idx
      while ((idx = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, idx)
        pending = pending.slice(idx + 1)
        queue = queue.then(() => forward(line))
      }
    })
    process.stdin.once('end', () => {
      queue = queue.then(() => { if (!child.stdin.destroyed) child.stdin.end() })
    })
    process.stdin.resume()
  }
} else if (action === 'remote') {
  const connection = socket()
  connection.on('error', error => {
    console.error(`UTR-094: Shared MCP socket error (${error.code || error.message}).`)
    process.exitCode = 1
  })
  process.stdin.on('error', () => {})
  connection.write(authPrefix() + 'remote ' + args[0] + '\n')
  connection.once('close', () => process.stdin.pause())
  process.stdin.once('end', () => connection.destroy())
  process.stdin.pipe(connection, { end: false })
  try { await pipeline(connection, process.stdout) } catch {
    console.error('UTR-094: The shared MCP connection closed.')
    process.exitCode = 1
  }
} else if (action === 'ssh') {
  const [sub, ...rest] = args
  if (!sub || sub === '--help' || sub === '-h' || sub === 'help') {
    printSshHelp()
  } else if (sub === 'list') {
    const entries = readVault().ssh ?? []
    if (!entries.length) {
      process.stdout.write('No SSH connections configured in Utaru Vault.\n')
    } else {
      for (const item of entries) {
        const desc = item.description ? ` — ${item.description}` : ''
        process.stdout.write(`${item.name}\t${item.username}@${item.host}:${item.port}\tauth=${item.authType}${desc}\n`)
      }
    }
  } else {
    const target = sub === 'run' || sub === 'exec' ? rest[0] : sub
    const commandArgs = sub === 'run' || sub === 'exec' ? rest.slice(1) : rest
    const cleanCommandArgs = commandArgs[0] === '--' ? commandArgs.slice(1) : commandArgs
    if (!target) {
      printSshHelp()
      process.exitCode = 2
    } else {
      const connection = socket()
      let buffer = ''
      let finished = false
      connection.setEncoding('utf8')
      connection.on('error', error => {
        if (!finished) {
          console.error(`SSH vault connection error: ${error.message}`)
          process.exitCode = 1
        }
      })
      process.stdin.on('error', () => {})
      connection.write(authPrefix() + 'ssh-exec ' + JSON.stringify({ name: target, command: cleanCommandArgs.join(' ') }) + '\n')
      process.stdin.on('data', chunk => {
        if (!connection.destroyed) connection.write(JSON.stringify({ t: 'i', d: Buffer.from(chunk).toString('base64') }) + '\n')
      })
      process.stdin.once('end', () => {
        if (!connection.destroyed) connection.write(JSON.stringify({ t: 'eof' }) + '\n')
      })
      if (!process.stdin.isTTY && !cleanCommandArgs.length) process.stdin.resume()
      else if (cleanCommandArgs.length) process.stdin.resume()
      await new Promise(resolve => {
        connection.on('data', chunk => {
          buffer += chunk
          let idx
          while ((idx = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, idx)
            buffer = buffer.slice(idx + 1)
            if (!line) continue
            let frame
            try { frame = JSON.parse(line) } catch { continue }
            if (frame.t === 'o' && typeof frame.d === 'string') process.stdout.write(Buffer.from(frame.d, 'base64'))
            else if (frame.t === 'e' && typeof frame.d === 'string') process.stderr.write(Buffer.from(frame.d, 'base64'))
            else if (frame.t === 'x') {
              finished = true
              process.exitCode = frame.code ?? 0
            }
          }
        })
        connection.once('close', resolve)
      })
      process.stdin.pause()
    }
  }
} else if (action === 'secret') {
  const [sub, ...rest] = args
  if (!sub || sub === '--help' || sub === '-h' || sub === 'help') {
    printSecretHelp()
  } else if (sub === 'list') {
    const entries = readVault().secrets ?? []
    if (!entries.length) {
      process.stdout.write('No secrets configured in Utaru Vault.\n')
    } else {
      for (const item of entries) {
        const desc = item.description ? ` — ${item.description}` : ''
        process.stdout.write(`${item.name}${desc}\n`)
      }
    }
  } else if (sub === 'request' || sub === 'curl') {
    const [name, ...tokens] = rest
    if (!name || !tokens.length) {
      printSecretHelp()
      process.exitCode = 2
    } else {
      let method = 'GET'
      let url = ''
      const headers = []
      let body
      let bearer = false
      let includeStatus = false
      const positional = []
      for (let i = 0; i < tokens.length; i += 1) {
        const tok = tokens[i]
        if (tok === '--bearer' || tok === '-b') bearer = true
        else if (tok === '--include' || tok === '-i') includeStatus = true
        else if ((tok === '--header' || tok === '-H') && i + 1 < tokens.length) headers.push(tokens[++i])
        else if ((tok === '--data' || tok === '-d') && i + 1 < tokens.length) {
          const val = tokens[++i]
          body = val.startsWith('@') && val.length > 1 ? readFileSync(val.slice(1), 'utf8') : val
          if (method === 'GET') method = 'POST'
        } else if ((tok === '--request' || tok === '-X') && i + 1 < tokens.length) {
          method = tokens[++i].toUpperCase()
        } else {
          positional.push(tok)
        }
      }
      if (positional.length === 1) url = positional[0]
      else if (positional.length >= 2) {
        method = positional[0].toUpperCase()
        url = positional[1]
      }
      const res = await broker('secret-request ' + JSON.stringify({ name, method, url, headers, body, bearer }))
      if (res.error) {
        console.error(res.error)
        process.exitCode = 1
      } else {
        if (includeStatus) process.stdout.write(`HTTP ${res.status}\n`)
        if (res.body) process.stdout.write(res.body + (res.body.endsWith('\n') ? '' : '\n'))
        if (!res.ok) process.exitCode = 1
      }
    }
  } else {
    printSecretHelp()
    process.exitCode = 2
  }
}
