import { execFile } from 'node:child_process'
import { join, relative } from 'node:path'
import { promisify } from 'node:util'
import { recoveryId } from './builds.mjs'

const run = promisify(execFile)
const groups = [
  [1, ['core', 'projects']],
  [3, ['builds']],
  [0, ['utilities', 'terminal', 'shared', 'uploads', 'skills', 'plugins']],
]

// Measure allocated space without following symlinks. No paths come from the request.
// Keep only totals in the response, even if du reported private files on stderr.
export async function measureStorage(profiles, projects, root = '/') {
  const values = new Map()
  let partial = false
  for (const [depth, names] of groups) {
    const paths = names.map(name => join(root, name))
    const { stdout } = await run('/usr/bin/du', ['-0', '-B1', '--max-depth=' + depth, '--', ...paths],
      { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 }).catch(error => {
      partial = true
      return { stdout: error.stdout || '' }
    })
    for (const record of stdout.split('\0')) {
      const match = /^(\d+)\t(.+)$/s.exec(record)
      if (match) values.set(relative(root, match[2]), Number(match[1]))
    }
  }
  const sizes = Object.fromEntries(groups.flatMap(([, names]) => names.map(name => [name, values.get(name) ?? null])))
  const accounts = new Map(profiles.filter(p => !p.deleting).map(p => [String(p.uid),
    { id: p.id, home: values.get('core/' + p.folder) ?? null, builds: 0, cache: 0 }]))
  for (const [path, bytes] of values) {
    const match = /^builds\/(apps|cache)\/[^/]+\/(\d+)$/.exec(path)
    const account = match && accounts.get(match[2])
    if (account) account[match[1] === 'apps' ? 'builds' : 'cache'] += bytes
  }
  return {
    sizes, partial, accounts: [...accounts.values()],
    apps: values.get('builds/apps') ?? null, cache: values.get('builds/cache') ?? null,
    projects: projects.map(name => {
      const id = recoveryId(join(root, 'builds/apps'), name)
      const recovered = id ? values.get('builds/apps/.recovered/' + id) ?? 0 : 0
      return { name, folder: values.get('projects/' + name) ?? null,
        builds: (values.get('builds/apps/' + name) ?? 0) + recovered }
    }),
  }
}
