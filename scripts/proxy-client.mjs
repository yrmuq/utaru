import { createConnection } from 'node:net'
import { Fault } from './fault.mjs'

const errors = {
  630: 'The Utaru proxy service is unavailable. Check the proxy Compose configuration.',
  631: 'Check the proxy profile, format and required fields.',
  632: 'Check the proxy interval, exclusions and selection policy.',
  633: 'Could not download or verify the official Xray-core release.',
  634: 'Install Xray-core or select an available version.',
  635: 'Xray-core rejected the client configuration or could not start.',
  636: 'The connection did not pass the network check.',
  637: 'Could not refresh the HTTPS subscription. The previous list was kept.',
  638: 'Disconnect before changing the active connection or core version.',
  639: 'Another proxy operation is in progress.',
  640: 'Could not apply the proxy configuration. Check TUN and network permissions.',
  641: 'The proxy operation timed out. Check the connection status.',
}

function fault(code) {
  const number = Number(code?.slice(4))
  return errors[number] ? new Fault(code, errors[number], number === 639 ? 409 : 400)
    : new Fault('UTR-630', errors[630], 503)
}

export function proxyRequest(body, path = '/run/utaru-proxy/control.sock', internal = false) {
  return new Promise((resolve, reject) => {
    const client = createConnection(path)
    client.setTimeout(body.action === 'status' || body.action === 'inspect' ? 4000 : 140000, () => client.destroy(fault('UTR-641')))
    let text = ''
    client.setEncoding('utf8')
    client.on('connect', () => client.write(JSON.stringify(body) + '\n'))
    client.on('error', error => reject(error instanceof Fault ? error : fault()))
    client.on('data', chunk => {
      text += chunk
      if (text.length > 4 * 1024 * 1024) client.destroy(fault())
    })
    client.on('end', () => {
      try {
        const value = JSON.parse(text)
        if (value.error) return reject(fault(value.error))
        if (!internal) delete value.events
        resolve(value)
      } catch { reject(fault()) }
    })
  })
}

export function watchProxy(db, notifications, onChange, path, onPhase) {
  let initialized = false
  let warned = false
  let checking = false
  let lastPhase = null
  async function poll() {
    if (checking) return
    checking = true
    try {
      if (!initialized) {
        db.exec('CREATE TABLE IF NOT EXISTS proxy_events (slot INTEGER PRIMARY KEY, last TEXT)')
        initialized = true
      }
      const { events, phase, settings } = await proxyRequest({ action: 'status' }, path, true)
      onPhase?.(phase)
      if (phase !== lastPhase) {
        if (lastPhase !== null) onChange?.()
        lastPhase = phase
      }
      // Keep alerts pending until a network path is available again.
      if (settings.block && ['connecting', 'failed'].includes(phase)) return
      const last = db.prepare('SELECT last FROM proxy_events WHERE slot=1').get()?.last
      const index = events.findIndex(e => e.id === last)
      const fresh = events.slice(0, index < 0 ? events.length : index).reverse()
      for (const event of fresh) {
        await notifications.notify({ event: 'proxy', kind: event.kind, name: event.name }).catch(() => {})
        db.prepare('INSERT OR REPLACE INTO proxy_events VALUES (1,?)').run(event.id)
      }
      if (fresh.length) onChange?.()
      warned = false
    } catch (error) {
      if (error.code !== 'ERR_SQLITE_ERROR') onPhase?.('failed')
      if (error.code === 'ERR_SQLITE_ERROR' && !warned) {
        console.warn('UTR-693: Proxy notification history unavailable. Retrying later.')
        warned = true
      }
    }
    finally { checking = false }
  }
  void poll()
  const timer = setInterval(poll, 5000)
  timer.unref()
  return timer
}
