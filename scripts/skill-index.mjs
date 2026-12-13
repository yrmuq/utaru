import { watch } from 'node:fs'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const scanner = fileURLToPath(new URL('./skill-index.py', import.meta.url))

export function skillIndex(directory, refreshAccess) {
  let skills = [], pending, timer, watcher, dirty = true
  let accessChanged = true
  async function refresh() {
    if (pending) return pending
    pending = (async () => {
      do {
        dirty = false
        if (accessChanged) {
          accessChanged = false
          await refreshAccess?.()
        }
        const { stdout } = await run('/usr/bin/python3', ['-I', scanner, directory], {
          timeout: 10_000, ...(process.getuid() === 0 && { uid: 1000, gid: 1000 }),
        })
        skills = JSON.parse(stdout)
      } while (dirty)
    })().catch(() => console.warn('UTR-567: Shared skills scan failed.')).finally(() => { pending = null })
    return pending
  }
  function changed(event) {
    if (event === 'rename') accessChanged = true
    dirty = true
    clearTimeout(timer)
    timer = setTimeout(refresh, 300)
    timer.unref()
  }
  function fallback() {
    watcher?.close()
    console.warn('UTR-568: Shared skills will refresh on the periodic scan.')
  }
  try {
    watcher = watch(directory, { recursive: true, persistent: false }, changed)
    watcher.on('error', fallback)
  } catch { fallback() }
  const interval = setInterval(refresh, 60_000)
  interval.unref()
  void refresh()
  return {
    async list() { if (dirty || pending) await refresh(); return skills },
    close() { watcher?.close(); clearInterval(interval); clearTimeout(timer) },
  }
}
