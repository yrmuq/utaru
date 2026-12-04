import { execFile, spawn } from 'node:child_process'
import { promisify, stripVTControlCharacters } from 'node:util'
import { Fault } from './fault.mjs'

const run = promisify(execFile)
const githubHost = 'github.com'
const deviceUrl = 'https://github.com/login/device'

export class SharedGitHub {
  #login
  #readToken

  constructor(directory, { gh = '/usr/bin/gh', pty = '/opt/utaru/scripts/pty-bridge.py' } = {}) {
    this.gh = gh
    this.pty = pty
    this.env = {
      PATH: '/usr/bin:/bin', HOME: directory, GH_CONFIG_DIR: directory,
      GH_HOST: githubHost, LANG: 'C.UTF-8', TERM: 'dumb',
      BROWSER: '/bin/true', NO_COLOR: '1', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1',
    }
  }

  token() {
    this.#readToken ??= run(this.gh, ['auth', 'token', '--hostname', githubHost], {
      env: this.env, timeout: 5000, maxBuffer: 4096,
    }).then(({ stdout }) => stdout.trim()).catch(() => '').finally(() => { this.#readToken = undefined })
    return this.#readToken
  }

  async status() {
    const connected = Boolean(await this.token())
    const { state, code, error } = this.#login ?? {}
    return { connected, state: state ?? 'idle', ...(state === 'pending' && code ? { code, url: deviceUrl } : {}),
      ...(state === 'failed' && error ? { error } : {}) }
  }

  login() {
    if (this.#login?.state === 'pending') return
    const process = spawn('/usr/bin/python3', [this.pty, this.gh, 'auth', 'login',
      '--hostname', githubHost, '--git-protocol', 'https', '--web', '--insecure-storage'], {
      env: this.env, cwd: this.env.HOME, stdio: ['pipe', 'pipe', 'ignore'],
    })
    const login = { process, state: 'pending' }
    this.#login = login
    let output = ''
    let continued = false
    const codeTimeout = setTimeout(() => {
      login.error = 'UTR-116'
      process.kill()
    }, 30_000)
    const timeout = setTimeout(() => process.kill(), 15 * 60_000)
    codeTimeout.unref()
    timeout.unref()
    process.stdin.on('error', () => {})
    process.stdout.setEncoding('utf8').on('data', chunk => {
      output = (output + chunk).slice(-4096)
      const plain = stripVTControlCharacters(output)
      const code = /(?:one-time code|code)\s*[:(]\s*([A-Z0-9]{4}-[A-Z0-9]{4})\b/i.exec(plain)?.[1]
      if (code) {
        login.code = code
        clearTimeout(codeTimeout)
      }
      if (!continued && /press enter/i.test(plain)) {
        continued = true
        process.stdin.write(JSON.stringify({ input: 'DQ==' }) + '\n')
      }
    })
    process.once('error', () => { login.state = 'failed' })
    process.once('close', async code => {
      clearTimeout(codeTimeout)
      clearTimeout(timeout)
      login.state = code === 0 && await this.token() ? 'idle' : 'failed'
    })
  }

  close() {
    this.#login?.process.kill()
  }

  async logout() {
    if (this.#login?.state === 'pending') throw new Fault('UTR-088', 'Finish the GitHub sign-in before disconnecting.', 409)
    if (!await this.token()) { this.#login = undefined; return }
    try {
      await run(this.gh, ['auth', 'logout', '--hostname', githubHost], { env: this.env, timeout: 5000 })
      this.#login = undefined
    } catch {
      throw new Fault('UTR-089', 'Could not disconnect the shared GitHub account.', 502)
    }
  }
}
