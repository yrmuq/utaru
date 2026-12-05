import { createInterface } from 'node:readline'

export class CodexRPC {
  #pending = new Map()
  #sequence = 0
  #stderr = ''

  constructor(sandbox, profile, options = {}, notify = () => {}) {
    const { name = 'utaru', title = 'Utaru', project, experimental = false } = options
    const clientInfo = { name, title, version: '1' }
    const args = ['app-server', '--listen', 'stdio://']
    if (project) args.push('-c', 'sandbox_mode="danger-full-access"', '-c', 'approval_policy="on-request"')
    this.child = sandbox.spawnCli(profile, args, options)
    this.closed = new Promise(resolve => this.child.once('close', resolve))
    this.child.stderr?.setEncoding('utf8').on('data', chunk => { this.#stderr = (this.#stderr + chunk).slice(-16_384) })
    const input = createInterface({ input: this.child.stdout, crlfDelay: Infinity })
    input.on('line', line => {
      let message
      try { message = JSON.parse(line) } catch { return }
      if (!message || typeof message !== 'object') return
      if (message.method) {
        notify(message.method, message.params)
        return
      }
      const pending = this.#pending.get(message.id)
      if (!pending) return
      this.#pending.delete(message.id)
      clearTimeout(pending.timer)
      if (message.error) pending.reject(Object.assign(new Error(message.error.message), {
        code: message.error.code, stderr: this.#stderr, rpcData: JSON.stringify(message.error.data),
      }))
      else pending.resolve(message.result)
    })
    this.child.stdin.on('error', () => {})
    const fail = failure => {
      for (const { reject, timer } of this.#pending.values()) {
        clearTimeout(timer)
        reject(Object.assign(new Error('The Codex app-server closed.'), { code: failure?.code, stderr: this.#stderr }))
      }
      this.#pending.clear()
    }
    this.child.once('error', fail)
    this.child.once('close', fail)
    this.ready = this.request('initialize', { clientInfo,
      capabilities: { experimentalApi: experimental } }).then(() => this.#send({ method: 'initialized' }))
  }

  #send(message) {
    this.child.stdin.write(JSON.stringify(message) + '\n')
  }

  request(method, params) {
    const id = ++this.#sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(Object.assign(new Error('Codex did not answer ' + method + '.'), { code: 'ETIMEDOUT', stderr: this.#stderr }))
      }, 15_000)
      timer.unref()
      this.#pending.set(id, { resolve, reject, timer })
      this.#send({ id, method, params })
    })
  }

  close() {
    this.child.kill()
    const timer = setTimeout(() => this.child.kill('SIGKILL'), 1000)
    timer.unref()
    return this.closed.finally(() => clearTimeout(timer))
  }
}
