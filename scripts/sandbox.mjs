import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { chmodSync, chownSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { Fault } from './fault.mjs'
import { PROJECTS } from './paths.mjs'

const run = promisify(execFile)
const uid = 1000
const cliPath = '/cli'
const rootPath = '/opt/utaru'

export function filesystemArgs({ shared, home, runtime, project, writable, installer = false }) {
  const args = [
    '--unshare-user', '--unshare-pid', '--unshare-ipc', '--unshare-uts',
    '--die-with-parent', '--cap-drop', 'ALL', '--clearenv',
    '--ro-bind', '/usr', '/usr', '--ro-bind', '/etc', '/etc',
    '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/sbin', '/sbin',
    '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64',
    // Keep Docker's procfs masks when the kernel refuses a nested proc mount.
    '--dev', '/dev', '--ro-bind', '/proc', '/proc', '--tmpfs', '/tmp',
    '--ro-bind', rootPath, rootPath,
    installer ? '--bind' : '--ro-bind', shared.cli, cliPath,
    '--setenv', 'PATH', '/core/.local/bin:/utilities/bin:/utilities/mise/shims:/utilities/cargo/bin:/utilities/npm/bin:/utilities/uv/tools/bin:/usr/local/bin:/usr/bin:/bin',
    '--setenv', 'LANG', 'C.UTF-8',
    '--setenv', 'HOME', '/core', '--setenv', 'USER', 'coder',
    '--setenv', 'XDG_CONFIG_HOME', '/core/.config',
    '--setenv', 'XDG_DATA_HOME', '/core/.local/share',
    '--setenv', 'CODEX_HOME', '/core/.codex',
    '--setenv', 'TERM', 'xterm-256color',
    '--setenv', 'skip_global_compinit', '1',
  ]
  if (installer) return [...args, '--tmpfs', '/core', '--chdir', '/tmp']
  args.push(
    '--ro-bind', shared.projects, PROJECTS,
    '--ro-bind', shared.skills, '/skills',
    '--ro-bind', shared.utilities, '/utilities',
    '--ro-bind', shared.fonts, '/terminal/fonts',
    '--bind', home, '/core',
    '--bind', runtime, '/run/utaru-profile',
    '--setenv', 'XDG_RUNTIME_DIR', '/run/utaru-profile',
    '--setenv', 'DBUS_SESSION_BUS_ADDRESS', 'unix:path=/run/utaru-profile/bus',
    '--setenv', 'MISE_DATA_DIR', '/utilities/mise',
    '--setenv', 'CARGO_HOME', '/utilities/cargo',
    '--setenv', 'NPM_CONFIG_PREFIX', '/utilities/npm',
    '--setenv', 'UV_TOOL_DIR', '/utilities/uv/tools',
  )
  if (project && writable) args.push('--bind', join(shared.projects, project), join(PROJECTS, project))
  args.push('--chdir', project ? join(PROJECTS, project) : PROJECTS)
  return args
}

export function prepareDirectory(path, { mode = 0o700, owner = uid } = {}) {
  mkdirSync(path, { recursive: true, mode })
  chmodSync(path, mode)
  const info = statSync(path)
  if (info.uid !== owner || info.gid !== owner) chownSync(path, owner, owner)
}

export class Sandbox {
  #buses = new Map()
  #installing = new Map()

  constructor(shared, accountsPath, runtimePath) {
    this.shared = shared
    this.accountsPath = accountsPath
    this.runtimePath = runtimePath
  }

  createProfile(profile) {
    prepareDirectory(join(this.accountsPath, profile.folder))
  }

  #profileOptions(profile, options) {
    const home = join(this.accountsPath, profile.folder)
    const runtime = join(this.runtimePath, profile.id)
    this.createProfile(profile)
    prepareDirectory(runtime)
    return { shared: this.shared, home, runtime, ...options }
  }

  #arguments(options, command) {
    return ['--reuid=1000', '--regid=1000', '--clear-groups', '--no-new-privs',
      '/usr/bin/bwrap', ...filesystemArgs(options), '--', ...command]
  }

  async probe() {
    await run('/usr/bin/setpriv', this.#arguments({ shared: this.shared, installer: true }, ['/usr/bin/true']))
  }

  terminalArguments(profile, options, command) {
    return this.#arguments(this.#profileOptions(profile, options), command)
  }

  async metadata(profile, action, payload = {}) {
    const command = ['/usr/local/bin/node', '/opt/utaru/scripts/history.mjs', profile.provider, action, JSON.stringify(payload)]
    const { stdout } = await run('/usr/bin/setpriv', this.terminalArguments(profile, {}, command),
      { maxBuffer: 16 * 1024 * 1024, timeout: 45_000 })
    return JSON.parse(stdout)
  }

  async bus(profile) {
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
      const record = { process, ready }
      this.#buses.set(profile.id, record)
      process.once('close', () => {
        if (this.#buses.get(profile.id) === record) this.#buses.delete(profile.id)
      })
    }
    await this.#buses.get(profile.id).ready
  }

  async install(provider) {
    if (this.#installing.has(provider)) return this.#installing.get(provider)
    const command = ['/usr/bin/bash', '/opt/utaru/scripts/install-cli.sh', provider]
    const work = run('/usr/bin/setpriv', this.#arguments({ shared: this.shared, installer: true }, command),
      { timeout: 600_000, maxBuffer: 1024 * 1024 }).catch(error => {
      console.error('UTR-032', provider, error.stderr || error.message)
      throw new Fault('UTR-032', 'The official CLI could not be installed.', 503)
    }).finally(() => this.#installing.delete(provider))
    this.#installing.set(provider, work)
    return work
  }

  close() {
    for (const { process } of this.#buses.values()) process.kill()
  }
}
