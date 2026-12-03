import { createInterface } from 'node:readline'

export class CodexRPC {
  #pending = new Map()
  #sequence = 0

  constructor(sandbox, profile, options = {}, notify = () => {}) {
    const { name = 'utaru', title = 'Utaru', project, experimental = false } = options
    const clientInfo = { name, title, version: '1' }
    const args = ['app-server', '--listen', 'stdio://', '--startup-client-info', JSON.stringify(clientInfo)]
    if (project) args.push('-c', 'sandbox_mode="danger-full-access"', '-c', 'approval_policy="on-request"')
    this.child = sandbox.spawnCli(profile, args, options)
    this.closed = new Promise(resolve => this.child.once('close', resolve))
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
      if (message.error) pending.reject(new Error(message.error.message))
      else pending.resolve(message.result)
    })
    this.child.stdin.on('error', () => {})
    const fail = () => {
      for (const { reject, timer } of this.#pending.values()) {
        clearTimeout(timer)
        reject(new Error('The Codex app-server closed.'))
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
        reject(new Error('Codex did not answer ' + method + '.'))
      }, 15_000)
      timer.unref()
      this.#pending.set(id, { resolve, reject, timer })
      this.#send({ id, method, params })
    })
  }

  close() {
    this.child.kill()
    return this.closed
  }
}
