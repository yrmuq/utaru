import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Fault } from './fault.mjs'
import { UUID } from './paths.mjs'

const run = promisify(execFile)
const scanner = fileURLToPath(new URL('./plugin-index.py', import.meta.url))
const invalid = () => { throw new Fault('UTR-623', 'Check the plugin selection and order.') }
const validId = id => typeof id === 'string' && id && !/[\/\0]/.test(id) && id.length <= 255

export function pluginOverrides(value = {}) {
  if (!value || Array.isArray(value) || typeof value !== 'object' ||
      Object.entries(value).some(([id, enabled]) => !validId(id) || typeof enabled !== 'boolean')) invalid()
  return value
}

const enabled = (choices, id, inherited) => Object.hasOwn(choices, id) ? choices[id] : inherited

export class Plugins {
  entries = []
  pending = null

  constructor(state, directory, runtime) {
    this.state = state
    this.directory = directory
    this.runtime = join(runtime, 'plugin-rules')
    mkdirSync(this.runtime, { recursive: true })
    chmodSync(this.runtime, 0o711)
    for (const name of readdirSync(this.runtime)) {
      if (UUID.test(name)) rmSync(join(this.runtime, name), { force: true })
    }
  }

  refresh() {
    this.pending ??= run('/usr/bin/python3', ['-I', scanner, this.directory], {
      timeout: 10000, maxBuffer: 32 * 1024 * 1024, ...(process.getuid() === 0 && { uid: 1000, gid: 1000 }),
    }).then(({ stdout }) => {
      this.entries = JSON.parse(stdout).map(entry => {
        if (entry.error) return entry
        const rules = entry.files.map(file => `## ${entry.id}/${file.path}\n${file.text}`).join('\n\n')
        return { ...entry, rules, tokens: Math.ceil(Buffer.byteLength(rules) / 4) }
      })
    }).catch(() => {
      throw new Fault('UTR-624', 'Could not scan the shared plugins directory.', 503)
    }).finally(() => { this.pending = null })
    return this.pending
  }

  settings(project = '') {
    const row = this.state.db.prepare('SELECT config FROM plugin_settings WHERE project=?').get(project)
    return row ? JSON.parse(row.config) : { order: [], overrides: {} }
  }

  resolve(project, bot = {}) {
    const global = this.settings()
    const local = project ? this.settings(project).overrides : {}
    const ranks = new Map(global.order.map((id, i) => [id, i]))
    const rank = id => ranks.get(id) ?? ranks.size
    return this.entries.map(entry => {
      const inherited = enabled(global.overrides, entry.id, true)
      const active = enabled(bot, entry.id, enabled(local, entry.id, inherited))
      return { ...entry, inherited, active: active && !entry.error }
    }).sort((a, b) => rank(a.id) - rank(b.id))
  }

  async api({ action, project, id, value, order }) {
    await this.refresh()
    if (project !== undefined) {
      this.state.project(project)
      this.state.ensureAvailable(project)
    }
    const settings = this.settings(project)
    if (action === 'preview') {
      const entry = this.entries.find(p => p.id === id)
      if (!entry?.files) invalid()
      return { files: entry.files }
    }
    if (action !== 'list') {
      const ids = new Set(this.entries.map(p => p.id))
      if (action === 'set' && ids.has(id) && (typeof value === 'boolean' || (project && value === null))) {
        if (value === null) delete settings.overrides[id]
        else settings.overrides = { ...settings.overrides, [id]: value }
      } else if (action === 'order' && !project && Array.isArray(order) && order.length === ids.size &&
          new Set(order).size === ids.size && order.every(key => ids.has(key))) {
        settings.order = order
      } else invalid()
      this.state.db.prepare('INSERT OR REPLACE INTO plugin_settings(project,config) VALUES(?,?)')
        .run(project ?? '', JSON.stringify(settings))
    }
    return this.resolve(project).map(({ files, rules, ...entry }) => ({
      ...entry, count: files?.length || 0, choice: enabled(settings.overrides, entry.id, project ? null : true),
    }))
  }

  snapshot(project, overrides) {
    const policy = this.state.policy
    const allowed = policy?.read(project).plugins
    const rules = this.resolve(project, overrides).filter(p => p.active && (!allowed || allowed.includes(p.id)))
    const content = [...rules.map(p => p.rules), policy?.instructions(project)].filter(Boolean).join('\n\n')
    if (!content) return
    const path = join(this.runtime, randomUUID())
    try {
      writeFileSync(path, content, { flag: 'wx' })
      chmodSync(path, 0o444)
      return path
    } catch {
      rmSync(path, { force: true })
      throw new Fault('UTR-625', 'Could not prepare plugin rules for this session.', 500)
    }
  }
}

// A concurrent session on the same account may have different project or bot rules.
export function withPluginRules(sandbox, options, start) {
  const path = options.project && sandbox.shared?.pluginIndex?.snapshot(options.project, options.pluginOverrides)
  if (!path) return start(options)
  const clean = () => rmSync(path, { force: true })
  try {
    const child = start({ ...options, pluginRules: path })
    child.once('close', clean)
    return child
  } catch (error) {
    clean()
    throw error
  }
}
