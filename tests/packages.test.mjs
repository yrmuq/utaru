import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { githubPackage, packageFiles, Packages } from '../scripts/packages.mjs'
import { Plugins } from '../scripts/plugins.mjs'
import { ProjectPolicy } from '../scripts/project-policy.mjs'
import { skillIndex } from '../scripts/skill-index.mjs'
import { State } from '../scripts/state.mjs'

const file = (path, text) => ({ path, data: Buffer.from(text).toString('base64') })
const skill = file('SKILL.md', '---\nname: Greeting\ndescription: Hello\n---\n# Hi\n')
const plugin = file('plugin.json', '{"name":"Example"}')
function directory(t) {
  const root = mkdtempSync(join(tmpdir(), 'utaru-packages-'))
  chmodSync(root, 0o755)
  t.after(() => rmSync(root, { force: true, recursive: true }))
  return root
}

test('editing both catalogs preserves explicit grants, deleting and restoring revokes them', async t => {
  const root = directory(t)
  const shared = { projects: join(root, 'projects'), skills: join(root, 'skills'), plugins: join(root, 'plugins') }
  for (const dir of Object.values(shared)) mkdirSync(dir)
  const state = new State(root, shared.projects, { shared, metadata: async () => [] }, { list: () => [], forProject: () => false })
  state.create('one', null)
  shared.skillIndex = skillIndex(shared.skills)
  shared.pluginIndex = new Plugins(state, shared.plugins, root)
  t.after(() => { state.db.close(); shared.skillIndex.close() })
  const integrations = { status: async () => ({ github: {}, mcp: [], ssh: [], secrets: [] }) }
  const policy = new ProjectPolicy(state, integrations, shared.skillIndex, shared.pluginIndex)
  await policy.initialize()
  const changes = []
  policy.onChange = project => changes.push(project)
  const manager = new Packages(state, shared)
  for (const kind of ['skills', 'plugins']) {
    const api = (action, input = {}) => manager.api({ action, kind, id: 'example', ...input })
    const files = kind === 'skills' ? [skill] : [plugin, file('rules/AGENTS.md', 'Example')]
    const { version } = await api('save', { files })
    const key = (await policy.catalog())[kind][0].key
    assert.deepEqual(policy.paths('one'), [])
    assert.deepEqual((await api('list')).items[0].projects, [])
    policy.write('one', { ...policy.read('one'), [kind]: [key] })
    const edited = await api('save', { version, files: [...files, file('note.txt', 'ok')] })
    assert.deepEqual((await api('list')).items[0].projects, ['one'])
    assert.ok(policy.paths('one').includes(kind === 'skills' ? '--exec' : '--read'))
    await assert.rejects(api('save', { version, files }), { code: 'UTR-666' })
    await assert.rejects(api('delete', { version }), { code: 'UTR-666' })
    await api('delete', { version: edited.version })
    assert.deepEqual(policy.read('one')[kind], [])
    assert.deepEqual((await policy.catalog())[kind], [])
    const [{ ticket }] = (await api('trash')).items
    await api('restore', { ticket })
    assert.equal((await api('open')).version, edited.version)
    assert.deepEqual(policy.paths('one'), [])
    await api('delete', { version: edited.version })
    await api('purge', { ticket: (await api('trash')).items[0].ticket })
    assert.deepEqual((await api('trash')).items, [])
  }
  assert.deepEqual(changes, Array(4).fill('one'))
})

test('ZIP round trip preserves binary data, executable flags and empty folders', async t => {
  const root = directory(t)
  const run = (action, data) => packageFiles(root, 'skills', { action, id: 'example', ...data })
  const files = [skill, { path: 'empty' }, { ...file('scripts/run.sh', 'echo hi'), executable: true }, file('кот.png', [0, 255])]
  const { version } = await run('save', { files })
  const zip = await run('export')
  const { files: imported } = await run('unpack', zip)
  assert.deepEqual(imported.map(item => ({ ...item, path: item.path.slice(8) })), (await run('open')).files)
  await assert.rejects(run('save', { version, files: [file('SKILL.md', 'name: invalid')] }), { code: 'UTR-664' })
  assert.equal((await run('open')).version, version)
  await run('delete', { version })
  const [{ ticket }] = (await run('trash')).items
  await run('save', { files })
  await assert.rejects(run('restore', { ticket }), { code: 'UTR-666' })
  const expired = join(root, '.utaru-trash', '1000000000' + ticket.slice(10))
  renameSync(join(root, '.utaru-trash', ticket), expired)
  await run('prune')
  assert.equal(existsSync(expired), false)
  assert.equal((await run('open')).version, version)
})

test('unsafe packages, links and nested skill replacement fail without writing files', async t => {
  const root = directory(t)
  const save = (extra, kind = 'skills') => packageFiles(root, kind, { action: 'save', id: 'test', files: [skill], ...extra })
  for (const id of ['../away', '.utaru-trash', '/root', 'x/y']) await assert.rejects(save({ id }), { code: 'UTR-662' })
  for (const path of ['../file', 'foo\\bar', 'nested/.git/config', '/var/file']) {
    await assert.rejects(save({ files: [skill, file(path, 'x')] }), { code: 'UTR-662' })
  }
  await assert.rejects(save({ files: [skill, file('two/SKILL.md', 'x')] }), { code: 'UTR-670' })
  await assert.rejects(save({ files: [plugin] }, 'plugins'), { code: 'UTR-621' })
  await assert.rejects(save({ files: [file('plugin.json', '{}')] }, 'plugins'), { code: 'UTR-620' })
  await assert.rejects(save({ files: Array(1501).fill(skill) }), { code: 'UTR-663' })
  assert.equal(existsSync(join(root, 'test')), false)
  mkdirSync(join(root, 'group/nested'), { recursive: true })
  writeFileSync(join(root, 'group/nested/SKILL.md'), Buffer.from(skill.data, 'base64'))
  await save({ id: 'group/nested', version: (await packageFiles(root, 'skills', { action: 'open', id: 'group/nested' })).version })
  const group = await packageFiles(root, 'skills', { action: 'open', id: 'group' })
  await assert.rejects(save({ id: 'group', version: group.version }), { code: 'UTR-670' })
  symlinkSync(root, join(root, 'test'))
  await assert.rejects(packageFiles(root, 'skills', { action: 'open', id: 'test' }), { code: 'UTR-662' })
})

test('GitHub archives are limited to the requested folder and credentials stay at the API', async t => {
  const root = directory(t)
  const archive = execFileSync('/usr/bin/python3', ['-c', [
    'import zipfile, sys', 'with zipfile.ZipFile(sys.stdout.buffer, "w") as z:',
    '    z.writestr("source/one/SKILL.md","x")', '    z.writestr("source/two/SKILL.md","y")',
  ].join('\n')])
  const calls = []
  const github = { token: async () => 'fixture' }
  const result = await githubPackage('https://github.com/user/repo/tree/dev/one', github, async (url, opts) => {
    calls.push([String(url), opts.headers?.Authorization])
    if (calls.length === 1) return Response.redirect('https://codeload.github.com/user/repo/zip/dev', 302)
    return new Response(archive)
  })
  assert.deepEqual(calls, [
    ['https://api.github.com/repos/user/repo/zipball/dev', 'Bearer fixture'],
    ['https://codeload.github.com/user/repo/zip/dev', undefined],
  ])
  assert.deepEqual((await packageFiles(root, 'skills', result)).files, [file('SKILL.md', 'x')])
  await assert.rejects(githubPackage('https://example.org/user/repo', github), { code: 'UTR-668' })
  await assert.rejects(githubPackage('https://github.com/user/repo', github, async () =>
    Response.redirect('https://example.org/', 302)), { code: 'UTR-668' })
  await assert.rejects(packageFiles(root, 'skills', { action: 'unpack', data: skill.data }), { code: 'UTR-665' })
})
