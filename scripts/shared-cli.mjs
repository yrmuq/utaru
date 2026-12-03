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
  connection.setTimeout(5000, () => connection.destroy(new Error('Shared integrations socket timed out.')))
  connection.write(request + '\n')
  let result = ''
  for await (const chunk of connection.setEncoding('utf8')) {
    result += chunk
    if (result.length > 65536) {
      connection.destroy()
      throw new Error('Shared integrations response is too large.')
    }
  }
  return JSON.parse(result)
}

if (action === 'gh') {
  const token = await broker('github').catch(() => '')
  const env = token ? { ...process.env, GH_TOKEN: token, GH_PROMPT_DISABLED: process.env.GH_PROMPT_DISABLED ?? '0' } : process.env
  process.execve('/usr/bin/gh', ['gh', ...args], env)
} else if (action === 'codex') {
  const catalog = JSON.parse(readFileSync(join(runtime, 'mcp.json'), 'utf8'))
  const overrides = catalog.flatMap(({ name, kind }) => ['-c',
    'mcp_servers.utaru-' + name + '={command="/usr/local/bin/node",args=["/opt/utaru/scripts/shared-cli.mjs",' +
      JSON.stringify(kind) + ',' + JSON.stringify(name) + '],startup_timeout_sec=45}'])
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
  connection.write('remote ' + args[0] + '\n')
  connection.once('close', () => process.stdin.pause())
  process.stdin.once('end', () => connection.destroy())
  process.stdin.pipe(connection, { end: false })
  try { await pipeline(connection, process.stdout) } catch {
    console.error('UTR-094: The shared MCP connection closed.')
    process.exitCode = 1
  }
}
