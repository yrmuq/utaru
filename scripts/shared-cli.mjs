import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'

const runtime = process.env.UTARU_SHARED_AUTH_DIR || '/run/utaru/shared-auth'
const [action, ...args] = process.argv.slice(2)
const socket = () => createConnection(join(runtime, 'broker.sock'))

async function broker(request) {
  const connection = socket()
  connection.setTimeout(35_000, () => connection.destroy(new Error('Shared integrations socket timed out.')))
  connection.write(request + '\n')
  let result = ''
  for await (const chunk of connection.setEncoding('utf8')) {
    result += chunk
    if (result.length > 2 * 1024 * 1024) {
      connection.destroy()
      throw new Error('Shared integrations response is too large.')
    }
  }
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

if (action === 'gh') {
  const token = await broker('github').catch(() => '')
  const env = token ? { ...process.env, GH_TOKEN: token, GH_PROMPT_DISABLED: process.env.GH_PROMPT_DISABLED ?? '0' } : process.env
  process.execve('/usr/bin/gh', ['gh', ...args], env)
} else if (action === 'codex') {
  const catalog = JSON.parse(readFileSync(join(runtime, 'mcp.json'), 'utf8'))
  const overrides = catalog.flatMap(({ name, kind }) => ['-c',
    'mcp_servers.utaru-' + name + '={command="/usr/local/bin/node",args=["/opt/utaru/scripts/shared-cli.mjs",' +
      JSON.stringify(kind) + ',' + JSON.stringify(name) + '],startup_timeout_sec=60}'])
  const [binary, ...native] = args
  process.execve(binary, [binary, ...overrides, ...native], process.env)
} else if (action === 'local') {
  const local = await broker('local ' + args[0])
  const child = spawn(local.command, local.args, { stdio: 'inherit', env: { ...process.env, ...local.env } })
  child.once('error', () => {
    console.error('UTR-095: Could not start the shared local MCP command.')
    process.exitCode = 1
  })
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
  child.once('close', code => { process.exitCode = code ?? 1 })
} else if (action === 'remote') {
  const connection = socket()
  connection.on('error', () => { process.exitCode = 1 })
  process.stdin.on('error', () => {})
  connection.write('remote ' + args[0] + '\n')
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
      connection.write('ssh-exec ' + JSON.stringify({ name: target, command: cleanCommandArgs.join(' ') }) + '\n')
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
