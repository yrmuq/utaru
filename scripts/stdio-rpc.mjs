import { createInterface } from 'node:readline'

export class StdioRPC {
  #pending = new Map()
  #sequence = 0
  #stderr = ''

  constructor(child, { jsonrpc, label, notify = () => {}, respond } = {}) {
    this.child = child
    this.jsonrpc = jsonrpc
    this.label = label
    this.closed = new Promise(resolve => child.once('close', resolve))
    child.stderr?.setEncoding('utf8').on('data', chunk => { this.#stderr = (this.#stderr + chunk).slice(-16_384) })
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', line => {
      let message
      try { message = JSON.parse(line) } catch { return }
      if (!message || typeof message !== 'object') return
      if (typeof message.method === 'string') {
        if (message.id !== undefined) {
          if (!respond) this.reply(message.id, undefined, { code: -32601, message: 'Client method not supported.' })
          else respond(message.method, message.params, message.id)
        } else notify(message.method, message.params)
        return
      }
      const pending = this.#pending.get(message.id)
      if (!pending) return
      this.#pending.delete(message.id)
      clearTimeout(pending.timer)
      if (message.error) pending.reject(Object.assign(new Error(message.error.message), {
        code: message.error.code, rpcMethod: pending.method, stderr: this.#stderr, rpcData: JSON.stringify(message.error.data),
      }))
      else pending.resolve(message.result)
    })
    child.stdin.on('error', () => {})
    const fail = code => {
      for (const { reject, timer, method } of this.#pending.values()) {
        clearTimeout(timer)
        reject(Object.assign(new Error(`The ${label} closed.`), { code, rpcMethod: method, stderr: this.#stderr }))
      }
      this.#pending.clear()
    }
    child.once('error', error => fail(error.code))
    child.once('close', (code, signal) => fail(signal ?? code))
  }

  #send(message) {
    this.child.stdin.write(JSON.stringify(this.jsonrpc ? { jsonrpc: '2.0', ...message } : message) + '\n')
  }

  notify(method, params) {
    this.#send({ method, params })
  }

  reply(id, result, error) {
    this.#send(error ? { id, error } : { id, result })
  }

  request(method, params, timeout = 15_000) {
    const id = ++this.#sequence
    return new Promise((resolve, reject) => {
      const timer = timeout ? setTimeout(() => {
        this.#pending.delete(id)
        reject(Object.assign(new Error(`${this.label} did not answer ${method}.`),
          { code: 'ETIMEDOUT', rpcMethod: method, stderr: this.#stderr }))
      }, timeout) : undefined
      timer?.unref()
      this.#pending.set(id, { resolve, reject, timer, method })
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
