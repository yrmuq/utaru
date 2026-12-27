import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Fault } from './fault.mjs'

const worker = fileURLToPath(new URL('./package-files.py', import.meta.url))
const errors = {
  620: 'Missing or invalid plugin.json.',
  621: 'Add a Markdown rule, a hook or an MCP definition.',
  622: 'Plugin rules exceed 1 MiB.',
  661: 'Invalid portable hook configuration.',
  662: 'Invalid package path, link or file.',
  663: 'A package can contain up to 1,500 entries and 24 MiB of data.',
  664: 'Add a SKILL.md with a valid YAML name.',
  665: 'Invalid, encrypted or unsupported ZIP archive.',
  666: 'The package changed, already exists or was removed. Reload the list.',
  667: 'The package folder is read-only. Check the mount and permissions.',
  668: 'Cannot import this GitHub link. Check the repository, ref, folder and GitHub access.',
  669: 'Could not process package files. Check folder permissions and free space.',
  670: 'This folder contains other skills. Manage each skill separately.',
  671: 'The GitHub repository archive exceeds 48 MiB.',
}
const failure = code => new Fault('UTR-' + code, errors[code], code === 666 ? 409 : code === 669 ? 500 : 400)

export function packageFiles(root, kind, payload) {
  if (!['skills', 'plugins'].includes(kind)) throw failure(662)
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/python3', ['-I', worker, kind, root], {
      stdio: ['pipe', 'pipe', 'ignore'], timeout: 30000, env: { LANG: 'C.UTF-8' },
    })
    let size = 0
    const chunks = []
    child.stdout.on('data', chunk => {
      size += chunk.length
      if (size > 38 * 1024 * 1024) child.kill()
      else chunks.push(chunk)
    })
    child.on('error', () => reject(failure(669)))
    child.stdin.on('error', () => reject(failure(669)))
    child.on('close', code => {
      if (code !== 0) return reject(failure(669))
      try {
        const result = JSON.parse(Buffer.concat(chunks).toString())
        if (result.error) reject(failure(result.error))
        else resolve(result)
      } catch { reject(failure(669)) }
    })
    child.stdin.end(JSON.stringify(payload))
  })
}

// Resolve repository archives only through GitHub. Never forward account credentials to the download host.
export async function githubPackage(value, github, request = fetch) {
  try {
    if (typeof value !== 'string' || value.length > 2000) throw failure(668)
    const url = new URL(value)
    const [owner, repo, type, ref, ...parts] = url.pathname.replace(/\/$/, '').slice(1).split('/').map(decodeURIComponent)
    if (url.origin !== 'https://github.com' || url.username || url.password ||
        ![owner, repo].every(s => s && /^[\w.-]+$/.test(s) && !/^\.+$/.test(s)) ||
        (type !== undefined && (!['tree', 'blob'].includes(type) || !ref)) ||
        parts.some(part => !part || part.includes('/') || part === '..')) throw failure(668)
    if (type === 'blob' && !['SKILL.md', 'plugin.json'].includes(parts.pop())) throw failure(668)
    const token = await github?.token()
    const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'Utaru',
      ...(token && { Authorization: 'Bearer ' + token }) }
    const options = { signal: AbortSignal.timeout(60000), redirect: 'manual' }
    const api = 'https://api.github.com/repos/' + owner + '/' + repo.replace(/\.git$/, '') + '/zipball'
    let branch = ref
    let response
    for (let attempt = 0; attempt < 5; attempt++) {
      response = await request(api + (branch ? '/' + encodeURIComponent(branch) : ''), { ...options, headers })
      if (response.status === 302) {
        const location = new URL(response.headers.get('location'))
        if (location.origin !== 'https://codeload.github.com' || location.username || location.password) throw failure(668)
        response = await request(location, options)
      }
      if (response.status !== 404 || !branch || !parts.length) break
      branch += '/' + parts.shift()
    }
    if (!response.ok) throw failure(668)
    let size = 0
    const chunks = []
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > 48 * 1024 * 1024) throw failure(671)
      chunks.push(chunk)
    }
    return { action: 'unpack', suggested: parts.at(-1) || repo.replace(/\.git$/, ''), folder: parts.join('/'), data: Buffer.concat(chunks).toString('base64') }
  } catch (error) {
    if (error instanceof Fault) throw error
    throw failure(668)
  }
}

export class Packages {
  constructor(state, shared, github) {
    Object.assign(this, { state, shared, github })
  }

  owners(kind) {
    const byId = new Map()
    for (const { project, policy } of this.state.db.prepare('SELECT project, policy FROM project_policy').all()) {
      for (const key of JSON.parse(policy)[kind] || []) {
        const id = kind === 'plugins' ? key : key.slice(this.shared.skills.length + 1, -'/SKILL.md'.length)
        if (!byId.has(id)) byId.set(id, [])
        byId.get(id).push(project)
      }
    }
    return byId
  }

  async api(payload) {
    const { kind, action } = payload ?? {}
    if (!['plugins', 'skills'].includes(kind)) throw failure(662)
    const run = input => packageFiles(this.shared[kind], kind, input)
    if (action === 'github') {
      const input = await githubPackage(payload.url, this.github)
      const { files } = await run(input)
      if (input.folder) return { files, suggested: input.suggested }
      return { files: files.filter(file => file.path.includes('/')).map(file =>
        ({ ...file, path: file.path.slice(file.path.indexOf('/') + 1) })), suggested: input.suggested }
    }
    if (action === 'list') {
      const result = await run({ action })
      if (kind === 'plugins') result.items = await this.shared.pluginIndex.api({ action })
      const owners = this.owners(kind)
      for (const item of result.items) item.projects = owners.get(item.id) ?? []
      return result
    }
    if (['open', 'export', 'unpack', 'trash'].includes(action)) return run(payload)
    if (!['save', 'delete', 'restore', 'purge'].includes(action)) throw failure(662)
    return this.state.serial(async () => {
      const result = await run(payload)
      if (action === 'purge') return result
      const { id } = result
      const key = kind === 'plugins' ? id : this.shared.skills + '/' + id + '/SKILL.md'
      const affected = this.owners(kind).get(id) || []
      const replacing = action === 'save' && payload.version != null
      if (!replacing) {
        for (const project of affected) {
          const policy = this.state.policy.read(project)
          policy[kind] = policy[kind].filter(item => item !== key)
          this.state.policy.write(project, policy)
        }
      }
      if (kind === 'skills') await this.shared.skillIndex.reload()
      else {
        await this.shared.pluginIndex.pending
        await this.shared.pluginIndex.refresh()
      }
      for (const project of affected) this.state.policy.onChange?.(project, [], true)
      return result
    })
  }

  async prune() {
    for (const kind of ['skills', 'plugins']) {
      try { await packageFiles(this.shared[kind], kind, { action: 'prune' }) }
      catch (error) { if (error.code !== 'UTR-667') console.warn('UTR-672: Could not clean the package trash.') }
    }
  }
}
