import { execFile, execFileSync, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { chmodSync, chownSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { withPluginRules } from './plugins.mjs'
import { Fault } from './fault.mjs'
import { CodexRPC } from './codex-rpc.mjs'
import { privateAccess } from './exchange.mjs'
import { PROVIDERS } from './paths.mjs'
import { assignAccess } from './project-access.mjs'

const run = promisify(execFile)
const installerUid = 1000
const rootPath = '/opt/utaru'
const isolation = '/usr/local/libexec/utaru-landlock'

export function installationEvent(line) {
  if (!line.startsWith('UTARU_INSTALL ')) return null
  try {
    const event = JSON.parse(line.slice('UTARU_INSTALL '.length))
    if (!['checking', 'bootstrap', 'download', 'installing'].includes(event.stage) ||
        !Number.isFinite(event.percent) || event.percent < 0 || event.percent > 98) return null
    return { stage: event.stage, percent: event.percent,
      speed: Number.isFinite(event.speed) && event.speed > 0 ? event.speed : undefined }
  } catch { return null }
}

export function filesystemArgs({ shared, home, runtime, project, uploads, builds, writable, installer = false, authSocketDir, bot, privateFiles, worktree, pluginRules, pluginExtensions, grokHome }) {
  const args = [
    '--exec', '/usr', '--read', '/etc', '--read', '/proc', '--read', '/sys',
    '--exec', rootPath, '--read', '/dev',
    '--write', '/dev/null', '--write', '/dev/zero', '--write', '/dev/full',
    '--write', '/dev/tty', '--write', '/dev/ptmx', '--write', '/dev/pts',
  ]
  if (installer) return [...args, '--write', home, '--write', runtime, '--cwd', home]

  args.push(
    '--read', '/var/lib/dpkg',
    '--exec', bot ? join(shared.projects,project) : shared.projects,
    ...(shared.policy ? shared.policy.paths(project, { writable, bot }) : ['--exec', shared.skills]),
    '--exec', shared.utilities,
    '--read', shared.fonts,
    '--exec', shared.cli,
    builds && !bot ? '--account' : '--write', home,
    '--write', runtime,
  )
  if (shared.plugins && !shared.policy) args.push('--read', shared.plugins)
  if (pluginRules) args.push('--read', pluginRules)
  if (pluginExtensions) args.push('--read', pluginExtensions)
  if (grokHome) args.push('--write', grokHome)
  if (shared.auth) args.push('--read', shared.auth)
  const socketDir = authSocketDir || shared.authCliDir
  if (socketDir) args.push('--read', socketDir)
  if (project && shared.exchange) {
    if (writable && shared.publicFiles) {
      args.push('--read', shared.exchange, '--write', shared.publicFiles.ensure(project))
    } else {
      args.push(writable ? '--write' : '--read', shared.exchange)
    }
  }
  if (project && shared.privateFiles && privateAccess({ bot, privateFiles })) {
    args.push(writable ? '--write' : '--read', shared.privateFiles.ensure(project))
  }
  for (const dir of builds?.writable ?? []) args.push('--write', dir)
  if (project && uploads) args.push('--read', uploads)
  if (project && writable) args.push('--write', worktree ? join(shared.projects,project,'.git') : join(shared.projects, project))
  args.push('--cwd', worktree || (project ? join(shared.projects, project) : shared.projects))
  return args
}

export function prepareDirectory(path, { mode = 0o700, owner = installerUid, group = owner } = {}) {
  mkdirSync(path, { recursive: true, mode })
  const info = lstatSync(path)
  if (!info.isDirectory()) throw new Fault('UTR-030', 'An isolation directory is invalid.', 500)
  if (info.uid !== owner || info.gid !== group) chownSync(path, owner, group)
  chmodSync(path, mode)
}

export class Sandbox {
  assignAccess = assignAccess

  #buses = new Map()
  #installing = new Map()
  #installProgress = new Map()
  #retired = new Set()
  #unprepared = new Set()
  #sidebarHistory = new Map()
  #skillsAccess

  constructor(shared, accountsPath, runtimePath) {
    this.shared = shared
    this.accountsPath = accountsPath
    this.runtimePath = runtimePath
  }

  createProfile(profile) {
    const home = join(this.accountsPath, profile.folder)
    const account = execFileSync('/usr/bin/getent', ['passwd'], { encoding: 'utf8' })
      .split('\n').map(line => line.split(':')).find(row => row[0] === profile.folder)
    if (account && (Number(account[2]) !== profile.uid || account[5] !== home)) {
      throw new Fault('UTR-030', 'A Linux user conflicts with this account.', 500)
    }
    if (!account) {
      execFileSync('/usr/sbin/useradd', ['--no-create-home', '--no-log-init',
        '--uid', String(profile.uid), '--gid', String(installerUid), '--home-dir', home,
        '--shell', '/usr/bin/zsh', profile.folder])
    }
    try {
      const info = lstatSync(home)
      if (info.isDirectory() && info.uid === installerUid) {
        // Keep the directory's old owner until its contents have been migrated.
        execFileSync('/usr/bin/find', [home, '-mindepth', '1', '-user', String(installerUid),
          '-exec', '/usr/bin/chown', '-h', String(profile.uid), '--', '{}', '+'])
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    prepareDirectory(home, { owner: profile.uid, group: installerUid })
    try {
      const report = execFileSync('/usr/bin/python3', ['-IB', rootPath + '/scripts/account_storage.py', profile.folder, String(profile.uid)],
        { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] })
      if (Object.values(JSON.parse(report)).some(Boolean)) console.log('Personal account data cleaned:', profile.folder, report.trim())
      this.#unprepared.delete(profile.id)
    } catch {
      this.#unprepared.add(profile.id)
      console.error('UTR-060: Check personal skill and memory directories for', profile.folder)
    }
  }

  retireProfile(profile) {
    this.invalidateHistory(profile.id)
    this.#retired.add(profile.id)
  }

  async deleteProfile(profile) {
    this.retireProfile(profile)
    if (!/^(?:agy|codex|grok)-[1-9]\d*$/.test(profile.folder) ||
        !/^[a-z0-9_-]+$/i.test(profile.id) ||
        !Number.isInteger(profile.uid) || profile.uid < 20001 || profile.uid > 59999) throw new Error('Invalid account identity.')
    const home = join(this.accountsPath, profile.folder)
    const account = execFileSync('/usr/bin/getent', ['passwd'], { encoding: 'utf8' })
      .split('\n').map(line => line.split(':')).find(row => row[0] === profile.folder)
    if (account && (Number(account[2]) !== profile.uid || account[5] !== home)) throw new Error('The system account does not match.')
    const bus = this.#buses.get(profile.id)
    bus?.process.kill()
    try { await run('/usr/bin/pkill', ['-KILL', '-u', String(profile.uid)]) } catch (error) {
      if (error.code !== 1) throw error
    }
    await bus?.closed
    if (account) {
      for (let attempt = 0; ; attempt += 1) {
        try {
          await run('/usr/sbin/userdel', [profile.folder])
          break
        } catch (error) {
          if (error.code !== 8 || attempt >= 20) throw error
          await delay(100)
        }
      }
    }
    rmSync(home, { recursive: true, force: true })
    rmSync(join(this.runtimePath, profile.id), { recursive: true, force: true })
  }

  #profileOptions(profile, options) {
    if (this.#retired.has(profile.id)) throw new Fault('UTR-075', 'Account deletion is in progress. Retry it from the account menu.', 409)
    const home = join(this.accountsPath, profile.folder)
    const runtime = join(this.runtimePath, profile.id)
    prepareDirectory(runtime, { owner: profile.uid, group: installerUid })
    return { shared: this.shared, home, runtime, uid: profile.uid, user: profile.folder, ...options }
  }

  #arguments(options, command) {
    const { home, runtime, uid, user } = options
    const uploads = !options.installer && options.project ? this.shared.uploads?.ensure(options.project) : undefined
    const builds = options.project && !options.installer && this.shared.builds?.prepare(options.project, uid, options.bot, options.writable && !options.worktree, command.includes(rootPath + '/scripts/session.sh'))
    const sharedAuth = !options.installer && options.shared.auth
    const sharedBin = sharedAuth ? rootPath + '/scripts/shared-bin:' : ''
    const environment = [
      `PATH=${sharedBin}${builds ? rootPath + '/scripts/build-bin:' : ''}${home}/.local/bin:${home}/.cargo/bin:/utilities/bin:/utilities/mise/shims:/utilities/cargo/bin:/utilities/npm/bin:/utilities/uv/tools/bin:/usr/local/bin:/usr/bin:/bin`,
      'LANG=C.UTF-8', `HOME=${home}`, `USER=${user}`, `LOGNAME=${user}`,
      `XDG_CONFIG_HOME=${home}/.config`, `XDG_DATA_HOME=${home}/.local/share`,
      `CODEX_HOME=${home}/.codex`, ...(builds ? builds.env : [`TMPDIR=${runtime}`, `TMPPREFIX=${join(runtime, 'zsh')}`,
        `XDG_CACHE_HOME=${join(runtime, 'cache')}`, 'CARGO_HOME=/utilities/cargo']),
      `XDG_RUNTIME_DIR=${runtime}`, `DBUS_SESSION_BUS_ADDRESS=unix:path=${options.bus || join(runtime,'bus')}`,
      'TERM=xterm-256color', 'skip_global_compinit=1',
      'AGY_CLI_DISABLE_AUTO_UPDATE=true',
      'MISE_DATA_DIR=/utilities/mise',
      'NPM_CONFIG_PREFIX=/utilities/npm', 'UV_TOOL_DIR=/utilities/uv/tools',
      `TZ=${process.env.TZ || 'UTC'}`,
      'PLAYWRIGHT_BROWSERS_PATH=/usr/local/share/ms-playwright',
      'CHROME_EXECUTABLE_PATH=/usr/local/bin/chromium',
      'PUPPETEER_EXECUTABLE_PATH=/usr/local/bin/chromium',
    ]
    if (options.bot) environment.push('UTARU_BOT_SESSION=1')
    if (user.startsWith('grok-')) environment.push('GROK_MEMORY=0', 'GROK_CURSOR_SKILLS_ENABLED=false', 'GROK_CLAUDE_SKILLS_ENABLED=false')
    if (options.grokHome) environment.push(`GROK_HOME=${options.grokHome}`, `GROK_AUTH_PATH=${home}/.grok/auth.json`)
    if (options.pluginRules) environment.push(`UTARU_PLUGIN_RULES=${options.pluginRules}`)
    if (options.pluginExtensions) environment.push(`UTARU_PLUGIN_EXTENSIONS=${options.pluginExtensions}`)
    const gitConfig = []
    if (options.project) {
      gitConfig.push(['safe.directory', join(this.shared.projects, options.project)])
      if (options.worktree) gitConfig.push(['safe.directory', options.worktree])
    }
    if (uploads) environment.push(`UTARU_UPLOADS_DIR=${uploads}`)
    if (sharedAuth) {
      environment.push(`UTARU_SHARED_AUTH_DIR=${sharedAuth}`)
      const authSocketPath = options.authSocketPath || this.shared.authCliSocket || ''
      if (authSocketPath) environment.push(`UTARU_SHARED_AUTH_SOCK=${authSocketPath}`)
      if (options.authSocketPath) environment.push('UTARU_SHARED_AUTH_CHAT=1')
      const key = 'credential.https://github.com.helper'
      gitConfig.push([key, ''], [key, '!/opt/utaru/scripts/shared-bin/gh auth git-credential'])
    }
    if (gitConfig.length) environment.push(`GIT_CONFIG_COUNT=${gitConfig.length}`,
      ...gitConfig.flatMap(([key, value], index) => [`GIT_CONFIG_KEY_${index}=${key}`, `GIT_CONFIG_VALUE_${index}=${value}`]))
    return [`--reuid=${uid}`, `--regid=${installerUid}`, '--clear-groups', '--no-new-privs',
      '/usr/bin/env', '-i', ...environment, isolation, ...filesystemArgs({ ...options, uploads, builds }), '--',
      ...(builds ? ['/usr/bin/flock', '--shared', '--no-fork', builds.dir, rootPath + '/scripts/build-env.sh'] : []), ...command]
  }

  #installerOptions() {
    const home = this.shared.cli
    const runtime = join(this.runtimePath, 'installer')
    prepareDirectory(runtime)
    return { home, runtime, uid: installerUid, user: 'coder', installer: true }
  }

  async probe() {
    await run('/usr/bin/setpriv', this.#arguments(this.#installerOptions(), ['/usr/bin/true']))
    const codexPackage = join(this.shared.cli, 'codex/.local/share/codex-package')
    try { chmodSync(codexPackage, 0o755) } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    if (lstatSync(this.binary('codex'), { throwIfNoEntry: false })) await this.#bundledSkills()
  }

  async #bundledSkills() {
    // Let the installed CLI unpack its own system skills under the installer identity, without account data.
    const command = ['/usr/bin/bash', rootPath + '/scripts/codex-skills.sh']
    try {
      await run('/usr/bin/setpriv', this.#arguments(this.#installerOptions(), command), { timeout: 15000 })
    } catch {
      console.warn('UTR-060: Could not refresh the bundled Codex skills.')
    }
  }

  #managedStorage(profile) {
    // A user with write access to the parent could have renamed a protected directory.
    const directories = profile.provider === 'codex'
      ? ['.codex/skills', '.codex/memories']
      : profile.provider === 'grok' ? ['.grok/skills']
      : ['.gemini/skills', '.gemini/config/skills', '.gemini/antigravity-cli/skills', '.gemini/antigravity-cli/memory']
    try {
      return ['.agents/skills', ...directories].every(relative => {
        const path = join(this.accountsPath, profile.folder, relative)
        const info = lstatSync(path)
        return info.isDirectory() && info.uid === 0 && (info.mode & 0o777) === 0o555 && realpathSync(path) === path
      })
    } catch { return false }
  }

  terminalArguments(profile, options, command) {
    if (this.#unprepared.has(profile.id) || (options.project && !options.bot && !this.#managedStorage(profile))) {
      throw new Fault('UTR-060', 'Could not isolate personal skills and memories.', 503)
    }
    return this.#arguments(this.#profileOptions(profile, options), command)
  }

  binary(provider) {
    if (!PROVIDERS.has(provider)) throw new TypeError('Unknown CLI provider')
    return join(this.shared.cli, provider, '.local', 'bin', provider === 'antigravity' ? 'agy' : provider)
  }

  sessionBinary(provider) {
    if (!PROVIDERS.has(provider)) throw new TypeError('Unknown CLI provider')
    if (!this.shared.auth) return this.binary(provider)
    return rootPath + '/scripts/shared-bin/' + (provider === 'antigravity' ? 'agy' : provider)
  }

  runCli(profile, args, options = {}) {
    return run('/usr/bin/setpriv', this.terminalArguments(profile, options, [this.binary(profile.provider), ...(profile.provider === 'grok' ? ['--no-auto-update'] : []), ...args]),
      { timeout: 15_000, maxBuffer: 1024 * 1024 })
  }

  async #refreshPackageDirAccess(dir, writerUids, allUids) {
    if (!dir) return
    const { stdout } = await run('/usr/bin/findmnt', ['-n', '-o', 'VFS-OPTIONS', '-T', dir], { timeout: 5000 })
    if (stdout.trim().split(',').includes('ro')) return
    for (const uid of allUids) {
      if (writerUids.has(uid)) continue
      await run('/usr/bin/find', [dir, '-uid', String(uid), '-exec', '/usr/bin/chown', '-h', String(installerUid), '--', '{}', '+'], { timeout: 10_000 }).catch(() => {})
      await run('/usr/bin/setfacl', ['-R', '-P', '-x', `u:${uid}`, '--', dir], { timeout: 10_000 }).catch(() => {})
      await run('/usr/bin/find', [dir, '-type', 'd', '-exec', '/usr/bin/setfacl', '-x', `d:u:${uid}`, '--', '{}', '+'], { timeout: 10_000 }).catch(() => {})
    }
    if (!writerUids.size) {
      await run('/usr/bin/setfacl', ['-R', '-P', '-x', `u:${installerUid}`, '--', dir], { timeout: 10_000 }).catch(() => {})
      await run('/usr/bin/find', [dir, '-type', 'd', '-exec', '/usr/bin/setfacl', '-x', `d:u:${installerUid}`, '--', '{}', '+'], { timeout: 10_000 }).catch(() => {})
      await run('/usr/bin/setfacl', ['-R', '-P', '-m', `g:${installerUid}:rX`, '--', dir], { timeout: 10_000 })
      return
    }
    const grant = [`g:${installerUid}:rX`, `u:${installerUid}:rwX`, ...[...writerUids].map(uid => `u:${uid}:rwX`)]
    const inherit = [`d:g:${installerUid}:rx`, `d:u:${installerUid}:rwx`, ...[...writerUids].map(uid => `d:u:${uid}:rwx`)]
    await run('/usr/bin/setfacl', ['-R', '-P', '-m', grant.join(','), '--', dir], { timeout: 10_000 })
    await run('/usr/bin/find', [dir, '-type', 'd', '-exec', '/usr/bin/setfacl', '-m', inherit.join(','), '--', '{}', '+'], { timeout: 10_000 })
  }

  refreshSharedPackageAccess() {
    this.#skillsAccess ??= (async () => {
      const { skills = new Set(), plugins = new Set(), all = [] } = this.shared.policy?.writerUids?.() ?? {}
      await this.#refreshPackageDirAccess(this.shared.skills, skills, all)
      if (this.shared.plugins) await this.#refreshPackageDirAccess(this.shared.plugins, plugins, all)
    })().catch(error => {
      console.warn('UTR-570: Could not refresh shared skills permissions:', error.stderr || error.message)
    }).finally(() => { this.#skillsAccess = undefined })
    return this.#skillsAccess
  }

  refreshSkillsAccess() {
    return this.refreshSharedPackageAccess()
  }

  async prepareSkills(profile) {
    await this.refreshSkillsAccess()
    const command = ['/usr/bin/python3', rootPath + '/scripts/session-hook.py', 'skills', profile.provider]
    try {
      await run('/usr/bin/setpriv', this.terminalArguments(profile, {}, command), { timeout: 5000 })
    } catch (error) {
      console.error('UTR-060', profile.folder, error.stderr || error.message)
    }
  }

  async theme(profile, value) {
    if (profile.provider === 'codex' && value !== undefined) {
      const server = new CodexRPC(this, profile)
      try {
        await server.ready
        await server.request('config/value/write', { keyPath: 'tui.theme', value, mergeStrategy: 'replace' })
      } finally {
        await server.close()
      }
    }
    const args = profile.provider === 'antigravity' && value !== undefined ? [JSON.stringify(value)] : []
    const command = ['/usr/bin/python3', rootPath + '/scripts/session-hook.py', 'theme', profile.provider, ...args]
    const { stdout } = await run('/usr/bin/setpriv', this.terminalArguments(profile, {}, command), { timeout: 5000 })
    return JSON.parse(stdout)
  }

  async orchestrator(profile, value) {
    if (profile.provider !== 'antigravity') return { orchestrator: {} }
    const args = value !== undefined ? [JSON.stringify(value)] : []
    const command = ['/usr/bin/python3', rootPath + '/scripts/session-hook.py', 'orchestrator', ...args]
    const { stdout } = await run('/usr/bin/setpriv', this.terminalArguments(profile, {}, command), { timeout: 5000 })
    return JSON.parse(stdout)
  }

  antigravityToken(profile) {
    try {
      const info = statSync(join(this.accountsPath, profile.folder, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'))
      return info.isFile() && info.size > 0 ? { present: true, mtimeMs: info.mtimeMs } : null
    } catch {
      return null
    }
  }

  async hasAntigravityKeyring(profile) {
    let hasKeyrings = false
    try {
      hasKeyrings = readdirSync(join(this.accountsPath, profile.folder, '.local', 'share', 'keyrings')).some(name => name.endsWith('.keyring'))
    } catch {}
    if (!hasKeyrings) return false
    for (const service of ['antigravity-acp', 'antigravity-cli']) {
      const command = ['/usr/bin/dbus-send', '--session', '--print-reply', '--reply-timeout=2000',
        '--dest=org.freedesktop.secrets', '/org/freedesktop/secrets',
        'org.freedesktop.Secret.Service.SearchItems', `dict:string:string:service,${service}`]
      const { stdout } = await run('/usr/bin/setpriv', this.terminalArguments(profile, {}, command), { timeout: 3000 })
      if (/object path "\/org\/freedesktop\/secrets\/[^"]+"/.test(stdout)) return true
    }
    return false
  }

  spawnCli(profile, args, options = {}) {
    const { captureStderr = false, prepareChat = false, ...launchOptions } = options
    const command = prepareChat
      ? ['/usr/bin/bash', rootPath + '/scripts/session.sh', profile.provider, 'protocol', '', '', ...args]
      : [this.sessionBinary(profile.provider), ...args]
    const start = settings => {
      const launch = this.terminalArguments(profile, settings, command)
      const grokRules = profile.provider === 'grok' && settings.pluginRules ? readFileSync(settings.pluginRules, 'utf8') : null
      const child = spawn('/usr/bin/python3', [rootPath + '/scripts/headless.py', '/usr/bin/setpriv', ...launch],
        { stdio: ['pipe', 'pipe', captureStderr ? 'pipe' : 'ignore'], env: { PATH: '/usr/bin:/bin' } })
      if (grokRules) child.grokRules = grokRules
      this.shared.builds?.care?.watch(launch, child, settings.storageSession)
      return child
    }
    return prepareChat ? withPluginRules(this, launchOptions, start) : start(launchOptions)
  }

  invalidateHistory(id) {
    this.#sidebarHistory.delete(id)
  }

  async metadata(profile, action, payload = {}) {
    if (action === 'list' && payload.sidebar && !payload.id) {
      // Only the sidebar may use a recent result. Chat ownership checks always read provider storage.
      const current = this.#sidebarHistory.get(profile.id)
      if (current && (!current.until || Date.now() < current.until)) return current.rows
      const entry = {}
      entry.rows = this.#readHistory(profile, 'list', {}).then(rows => {
        entry.until = Date.now() + (rows.length ? 10_000 : 1000)
        return rows
      }).catch(error => {
        if (this.#sidebarHistory.get(profile.id) === entry) this.invalidateHistory(profile.id)
        throw error
      })
      this.#sidebarHistory.set(profile.id, entry)
      return entry.rows
    }
    const invalidate = !['list', 'chat-times', 'diagnose'].includes(action)
    try { return await this.#readHistory(profile, action, payload) }
    finally { if (invalidate) this.invalidateHistory(profile.id) }
  }

  async #readHistory(profile, action, payload) {
    const command = ['/usr/local/bin/node', '/opt/utaru/scripts/history.mjs', profile.provider, action, JSON.stringify(payload)]
    const { stdout } = await run('/usr/bin/setpriv', this.#arguments(this.#profileOptions(profile, {}), command),
      { maxBuffer: 16 * 1024 * 1024, timeout: 45_000 })
    return JSON.parse(stdout)
  }

  async bus(profile) {
    if (this.#retired.has(profile.id)) throw new Fault('UTR-075', 'Account deletion is in progress. Retry it from the account menu.', 409)
    if (!this.#buses.has(profile.id)) {
      const command = ['/usr/bin/bash', '/opt/utaru/scripts/keyring.sh']
      const args = this.terminalArguments(profile, {}, command)
      const socket = join(this.runtimePath, profile.id, 'bus')
      rmSync(socket, { force: true })
      const process = spawn('/usr/bin/setpriv', args, { stdio: ['ignore', 'pipe', 'inherit'] })
      const ready = new Promise((resolve, reject) => {
        let output = ''
        const timer = setTimeout(() => {
          process.kill()
          reject(new Fault('UTR-031', 'The account keyring did not start.', 503))
        }, 12_000)
        timer.unref()
        process.stdout.on('data', bytes => {
          output += bytes
          if (output.includes('UTARU_KEYRING_READY\n')) {
            clearTimeout(timer)
            resolve()
          }
        })
        process.once('error', () => {
          clearTimeout(timer)
          reject(new Fault('UTR-031', 'The account keyring did not start.', 503))
        })
        process.once('exit', () => {
          clearTimeout(timer)
          reject(new Fault('UTR-031', 'The account keyring did not start.', 503))
        })
      })
      const record = { process, ready, closed: new Promise(resolve => process.once('close', resolve)) }
      this.#buses.set(profile.id, record)
      process.once('close', () => {
        if (this.#buses.get(profile.id) === record) this.#buses.delete(profile.id)
      })
    }
    await this.#buses.get(profile.id).ready
  }

  installProgress(provider) {
    return this.#installProgress.get(provider)
  }

  async install(provider, { update = false } = {}) {
    if (this.#installing.has(provider)) return this.#installing.get(provider)
    const command = ['/usr/bin/bash', '/opt/utaru/scripts/install-cli.sh', provider, update ? 'update' : 'install']
    this.#installProgress.set(provider, { stage: 'checking', percent: 5 })
    const execution = run('/usr/bin/setpriv', this.#arguments(this.#installerOptions(), command),
      { timeout: provider === 'grok' ? 900_000 : 600_000, maxBuffer: 1024 * 1024 })
    const lines = createInterface({ input: execution.child.stderr })
    lines.on('line', line => {
      const step = installationEvent(line)
      if (step) {
        step.percent = Math.max(this.#installProgress.get(provider).percent, step.percent)
        this.#installProgress.set(provider, step)
      }
    })
    const work = execution.then(async result => {
      if (provider === 'codex') await this.#bundledSkills()
      this.onInstall?.(provider)
      return result
    }).catch(error => {
      console.error('UTR-032', provider, error.stderr || error.message)
      throw new Fault('UTR-032', 'The official CLI could not be installed.', 503)
    }).finally(() => {
      lines.close()
      this.#installing.delete(provider)
      this.#installProgress.delete(provider)
    })
    this.#installing.set(provider, work)
    return work
  }

  async versions(provider) {
    const command = ['/usr/bin/bash', rootPath + '/scripts/install-cli.sh', provider, 'versions']
    const { stdout } = await run('/usr/bin/setpriv', this.#arguments(this.#installerOptions(), command), { timeout: 100_000 })
    return JSON.parse(stdout)
  }

  close() {
    for (const { process } of this.#buses.values()) process.kill()
  }
}
