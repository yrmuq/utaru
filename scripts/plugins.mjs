import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, chownSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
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

function formatCommand(command, args) {
  const base = typeof command === 'string' ? command.trim() : ''
  const extra = Array.isArray(args) ? args.map(a => String(a)).filter(Boolean).join(' ') : ''
  return [base, extra].filter(Boolean).join(' ')
}

export function summarizePluginExtensions(hooks, mcp) {
  const hookCommands = []
  if (hooks && typeof hooks === 'object') {
    const source = hooks.hooks && typeof hooks.hooks === 'object' ? hooks.hooks : hooks
    for (const [event, entries] of Object.entries(source)) {
      if (!Array.isArray(entries)) continue
      for (const entry of entries) {
        if (!entry || typeof entry !== 'object') continue
        const matcher = typeof entry.matcher === 'string' ? entry.matcher.trim() : ''
        if (Array.isArray(entry.hooks)) {
          for (const nested of entry.hooks) {
            if (!nested || typeof nested !== 'object') continue
            const cmd = formatCommand(nested.command, nested.args)
            if (cmd) hookCommands.push({ event, ...(matcher && { matcher }), command: cmd })
          }
        } else {
          const cmd = formatCommand(entry.command, entry.args)
          if (cmd) hookCommands.push({ event, ...(matcher && { matcher }), command: cmd })
        }
      }
    }
  }
  const mcpServers = []
  if (mcp && typeof mcp === 'object') {
    for (const [name, cfg] of Object.entries(mcp)) {
      if (!cfg || typeof cfg !== 'object') continue
      const command = formatCommand(cfg.command, cfg.args)
      const url = typeof cfg.url === 'string' ? cfg.url.trim() : ''
      if (command || url) mcpServers.push({ name, ...(command && { command }), ...(url && { url }) })
    }
  }
  return { hookCommands, mcpServers }
}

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
      if (UUID.test(name.replace(/\.json$/, ''))) rmSync(join(this.runtime, name), { force: true })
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
      const extra = []
      if (entry.hooks) extra.push({ path: entry.hooksFile || 'hooks.json', text: JSON.stringify(entry.hooks, null, 2), kind: 'hooks' })
      if (entry.mcp) extra.push({ path: entry.mcpFile || 'mcp.json', text: JSON.stringify(entry.mcp, null, 2), kind: 'mcp' })
      const { hookCommands, mcpServers } = summarizePluginExtensions(entry.hooks, entry.mcp)
      return {
        files: [...entry.files, ...extra],
        portableHooks: entry.portableHooks,
        hasHooks: Boolean(entry.hasHooks),
        hasMcp: Boolean(entry.hasMcp),
        mcpNames: entry.mcpNames || [],
        hookCommands,
        mcpServers,
      }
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
    return this.resolve(project).map(({ files, rules, hooks, mcp, ...entry }) => ({
      ...entry, count: files?.length || 0, choice: enabled(settings.overrides, entry.id, project ? null : true),
    }))
  }

  activePlugins(project, overrides) {
    const policy = this.state.policy
    const allowed = policy?.read(project).plugins
    return this.resolve(project, overrides).filter(p => p.active && (!allowed || allowed.includes(p.id)))
  }

  snapshotBundle(project, overrides, session) {
    const active = this.activePlugins(project, overrides)
    const policy = this.state.policy
    const content = [...active.map(p => p.rules), policy?.instructions(project, session)].filter(Boolean).join('\n\n')
    const hooks = Object.create(null)
    const portable = []
    const mcp = {}
    for (const p of active) {
      if (p.portableHooks && p.hooks) portable.push({ root: join(this.directory, p.id), hooks: p.hooks })
      else if (p.hooks && Object.keys(p.hooks).length) hooks[p.id] = p.hooks
      if (p.mcp && Object.keys(p.mcp).length) {
        for (const [name, cfg] of Object.entries(p.mcp)) {
          mcp[`utaru-plugin-${p.id}-${name}`] = { plugin: p.id, name, ...cfg }
        }
      }
    }
    const hasExt = portable.length > 0 || Object.keys(hooks).length > 0 || Object.keys(mcp).length > 0
    if (!content && !hasExt) return null
    let rulesPath = null
    let extPath = null
    try {
      if (content) {
        rulesPath = join(this.runtime, randomUUID())
        writeFileSync(rulesPath, content, { flag: 'wx' })
        chmodSync(rulesPath, 0o444)
      }
      if (hasExt) {
        extPath = join(this.runtime, randomUUID() + '.json')
        writeFileSync(extPath, JSON.stringify({ hooks, mcp, portable }), { flag: 'wx' })
        chmodSync(extPath, 0o444)
      }
      return { rulesPath, extPath }
    } catch {
      if (rulesPath) rmSync(rulesPath, { force: true })
      if (extPath) rmSync(extPath, { force: true })
      throw new Fault('UTR-625', 'Could not prepare plugin rules for this session.', 500)
    }
  }

  snapshot(project, overrides) {
    return this.snapshotBundle(project, overrides)?.rulesPath ?? undefined
  }
}

// A concurrent session on the same account may have different project or bot rules.
export function withPluginRules(sandbox, options, start, cliProfile) {
  const bundle = options.project && sandbox.shared?.pluginIndex?.snapshotBundle(options.project, options.pluginOverrides, options)
  // ACP receives MCP through its protocol. Terminal and webhook launches need a private config.
  const isolated = cliProfile?.provider === 'grok' && !options.bot && (options.terminal || bundle?.extPath)
  if (!bundle && !isolated) return start(options)
  let grokHome
  const clean = () => {
    if (bundle?.rulesPath) rmSync(bundle.rulesPath, { force: true })
    if (bundle?.extPath) rmSync(bundle.extPath, { force: true })
    if (grokHome) rmSync(grokHome, { recursive: true, force: true })
  }
  try {
    if (isolated) {
      grokHome = mkdtempSync(join(sandbox.runtimePath, 'grok-'))
      chownSync(grokHome, cliProfile.uid, -1)
    }
    const child = start({
      ...options,
      ...(grokHome ? { grokHome } : {}),
      ...(bundle?.rulesPath ? { pluginRules: bundle.rulesPath } : {}),
      ...(bundle?.extPath ? { pluginExtensions: bundle.extPath } : {}),
    })
    child.once('close', clean)
    return child
  } catch (error) {
    clean()
    throw error
  }
}
