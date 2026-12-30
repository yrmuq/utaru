import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { State } from '../scripts/state.mjs'
import { filesystemArgs } from '../scripts/sandbox.mjs'
import { migrateExchange, PrivateFiles, PublicFiles } from '../scripts/exchange.mjs'
import { ProjectUploads } from '../scripts/uploads.mjs'

test('preserves Utaru preferences and Antigravity turn timing across a restart', t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-chat-preferences-'))
  let state = new State(root, root, {}, {})
  t.after(() => {
    state.db.close()
    rmSync(root, { force: true, recursive: true })
  })
  const profile = state.addProfile('antigravity', 'Test account')
  const chat = { profile: profile.id, project: 'project', chat: 'test-chat' }
  const padding = {
    chatUserPaddingTop: 1, chatUserPaddingBottom: 2, chatUserPaddingLeft: 3, chatUserPaddingRight: 4,
    chatAgentPaddingTop: 5, chatAgentPaddingBottom: 6, chatAgentPaddingLeft: 7, chatAgentPaddingRight: 8,
  }
  const preferences = {
    chatDensity: 'minimal', chatTheme: 'auto', chatThemeLight: 'silver', chatThemeDark: 'custom:Forest', sidebarShowAddButtons: true, buildDays: 7, cacheDays: 14,
    headerHeightPx: 54, brandLogoSize: 41, chatWorkTitleOffset: 2, chatWorkCodeOffset: 1,
    chatWorkRowHeight: 34, chatUserWidth: 62, chatAgentWidth: 85,
    chatInputRadius: 16, chatInputBottomMargin: 20, chatInputTopGap: 18,
    chatInputToolbarGap: 12, chatInputSideGap: 24,
  }
  state.savePreferences({ ...preferences, ...padding })
  state.saveChatTiming(chat, 1, 'digest', 1_000)
  state.saveChatTiming(chat, 1, 'digest', 1_000, 2_000, true)
  state.saveChatMode(chat, 'never')
  state.db.close()
  state = new State(root, root, {}, {})
  assert.deepEqual(state.preferences(), { ...preferences, ...padding })
  state.savePreferences({ chatUserPaddingTop: -4, chatAgentPaddingRight: 200, chatAgentPaddingLeft: '18' })
  assert.deepEqual(state.preferences(), { ...preferences, ...padding, chatUserPaddingTop: 0, chatAgentPaddingRight: 80 })
  state.savePreferences(Object.fromEntries(Object.keys(padding).map(key => [key, null])))
  assert.deepEqual(state.preferences(), preferences)
  assert.equal(state.chatMode(chat), 'never')
  assert.deepEqual({ ...state.chatTimings(chat).get(1) },
    { ordinal: 1, digest: 'digest', sentAt: 1_000, durationMs: 2_000, completed: 1 })
  state.savePreferences({ buildDays: -1, cacheDays: -5, chatWorkRowHeight: 200, chatAgentWidth: 30, chatInputRadius: 90, chatUserWidth: '47', chatThemeLight: 'auto', chatThemeDark: 'auto' })
  assert.deepEqual(state.preferences(), { ...preferences, chatWorkRowHeight: 100, chatAgentWidth: 30, chatInputRadius: 48 })
  state.savePreferences({
    sidebarShowAddButtons: false, buildDays: 0, cacheDays: 0, headerHeightPx: 46, brandLogoSize: 39,
    chatWorkTitleOffset: -1, chatWorkCodeOffset: -2, chatWorkRowHeight: 28, chatUserWidth: 75, chatAgentWidth: 75,
    chatInputRadius: 10, chatInputBottomMargin: 13, chatInputTopGap: 14,
    chatInputToolbarGap: 10, chatInputSideGap: 18,
  })
  state.db.close()
  state = new State(root, root, {}, {})
  assert.deepEqual(state.preferences(), {
    chatDensity: 'minimal', chatTheme: 'auto', chatThemeLight: 'silver', chatThemeDark: 'custom:Forest', sidebarShowAddButtons: false, buildDays: 0, cacheDays: 0,
    headerHeightPx: 46, brandLogoSize: 39, chatWorkTitleOffset: -1, chatWorkCodeOffset: -2,
    chatWorkRowHeight: 28, chatUserWidth: 75, chatAgentWidth: 75,
    chatInputRadius: 10, chatInputBottomMargin: 13, chatInputTopGap: 14,
    chatInputToolbarGap: 10, chatInputSideGap: 18,
  })
  state.savePreferences({
    sidebarShowAddButtons: null, headerHeightPx: null, brandLogoSize: null,
    chatWorkTitleOffset: null, chatWorkCodeOffset: null, chatWorkRowHeight: null,
    chatUserWidth: null, chatAgentWidth: null, chatInputRadius: null,
    chatInputBottomMargin: null, chatInputTopGap: null, chatInputToolbarGap: null, chatInputSideGap: null,
  })
  state.db.close()
  state = new State(root, root, {}, {})
  assert.deepEqual(state.preferences(), { buildDays: 0, cacheDays: 0, chatDensity: 'minimal', chatTheme: 'auto', chatThemeLight: 'silver', chatThemeDark: 'custom:Forest' })
})

test('preserves the existing account order during migration and persists reordered accounts', t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-account-order-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const legacy = new DatabaseSync(join(root, 'utaru.sqlite'))
  legacy.exec(`
    CREATE TABLE profiles(id TEXT PRIMARY KEY, label TEXT, provider TEXT, folder TEXT, uid INTEGER, avatar TEXT);
    INSERT INTO profiles VALUES
      ('one', 'Zeta', 'codex', 'codex-1', 20001, 'fox'),
      ('two', 'Alpha', 'antigravity', 'agy-1', 20002, 'bear'),
      ('three', 'Delta', 'codex', 'codex-2', 20003, 'deer');
  `)
  legacy.close()
  const state = new State(root, root, {}, {})
  const order = current => current.profiles().map(profile => profile.id)
  assert.deepEqual(order(state), ['two', 'three', 'one'])
  // Legacy animal avatars migrate to hamster emoji.
  assert.deepEqual(state.profiles().map(profile => profile.avatar), ['🐹', '🐹', '🐹'])
  state.reorderProfile('one', 'two')
  state.reorderProfile('one', null)
  state.reorderProfile('three', 'two')
  assert.deepEqual(order(state), ['three', 'two', 'one'])
  assert.throws(() => state.reorderProfile('three', 'missing'), { code: 'UTR-012' })
  state.renameProfile('one', 'Aardvark')
  assert.equal(state.profile('one').accent, null)
  const plain = state.addProfile('codex', 'Plain')
  assert.equal(plain.avatar, null)
  const added = state.addProfile('codex', 'New', { avatar: '🚀', accent: '#A8396E' })
  assert.equal(added.avatar, '🚀')
  assert.equal(added.accent, '#a8396e')
  assert.throws(() => state.updateProfile(added.id, { avatar: 'fox' }), { code: 'UTR-081' })
  assert.throws(() => state.updateProfile(added.id, { label: 'Invalid edit', accent: 'red' }), { code: 'UTR-174' })
  assert.equal(state.profile(added.id).label, 'New')
  const edited = state.updateProfile(added.id, { label: 'Updated', avatar: '🔥', accent: '#2468ac' })
  state.db.close()
  const reopened = new State(root, root, {}, {})
  t.after(() => reopened.db.close())
  assert.deepEqual(order(reopened), ['three', 'two', 'one', plain.id, added.id])
  assert.deepEqual(reopened.profile(added.id), edited)
  assert.equal(reopened.updateProfile(added.id, { avatar: null, accent: null }).avatar, null)
})

test('persists project order by account through migration, rename and reassignment', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-project-order-'))
  const projects = join(root, 'projects')
  mkdirSync(projects)
  const legacy = new DatabaseSync(join(root, 'utaru.sqlite'))
  legacy.exec('CREATE TABLE projects(name TEXT PRIMARY KEY, profile TEXT REFERENCES profiles(id))')
  legacy.close()
  const sandbox = { metadata: async () => [] }
  const sessions = { forProject: () => false, list: () => [] }
  let state = new State(root, projects, sandbox, sessions)
  t.after(() => {
    state.db.close()
    rmSync(root, { force: true, recursive: true })
  })
  const first = state.addProfile('codex', 'Codex').id
  const second = state.addProfile('antigravity', 'Antigravity').id
  state.create('alpha', first)
  state.create('beta', first)
  state.create('gamma', first)
  state.create('other', second)
  const order = async profile => (await state.list()).projects.filter(project => project.profile === profile).map(project => project.name)
  assert.deepEqual(await order(first), ['alpha', 'beta', 'gamma'])

  state.reorderProject('gamma', first, 'alpha')
  state.reorderProject('alpha', first, null)
  assert.deepEqual(await order(first), ['gamma', 'beta', 'alpha'])
  assert.throws(() => state.reorderProject('other', second, 'beta'), { code: 'UTR-119' })

  await state.mutate('rename', 'gamma', 'renamed')
  await state.bind('alpha', second)
  assert.throws(() => state.reorderProject('alpha', first, null), { code: 'UTR-119' })
  state.db.close()
  state = new State(root, projects, sandbox, sessions)
  assert.deepEqual(await order(first), ['renamed', 'beta'])
  assert.deepEqual(await order(second), ['alpha', 'other'])
})

test('an unavailable build mount prevents moving projects and retrying an unfinished move', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-build-mount-'))
  const projects = join(root, 'projects')
  mkdirSync(projects)
  const shared = { buildsUnavailable: true }
  const state = new State(root, projects, { shared, metadata: async () => [] }, { list: () => [], forProject: () => false })
  t.after(() => {
    state.db.close()
    rmSync(root, { force: true, recursive: true })
  })
  await state.initializeAccounts()
  state.create('one', null)
  const profile = state.addProfile('codex', 'One')
  await state.bind('one', profile.id)
  const blocked = { code: 'UTR-681', status: 503 }
  await assert.rejects(state.mutate('rename', 'one', 'two'), blocked)
  await assert.rejects(state.mutate('delete', 'one', 'one'), blocked)
  assert.deepEqual((await state.list()).pending, [])
  state.db.prepare("INSERT INTO operations VALUES (?, 'rename', 'one', 'two')").run('retry-id')
  await assert.rejects(state.retry('retry-id'), blocked)
  assert.deepEqual(readdirSync(projects), ['one'])
  assert.equal((await state.list()).pending.length, 1)
  shared.buildsUnavailable = false
  await state.retry('retry-id')
  assert.deepEqual(readdirSync(projects), ['two'])
  assert.deepEqual((await state.list()).pending, [])
})

test('assigns a project once and recovers a cross-account rename before deleting it', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-state-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const projects = join(root, 'projects')
  mkdirSync(projects)
  const uploads = new ProjectUploads(join(root, 'uploads'))
  const chats = new Map()
  let locked = true
  let offlineOnce = true
  const privateFiles = new PrivateFiles(join(root, 'private'))
  const sandbox = { shared: { uploads, privateFiles }, async metadata(profile, action, { oldName, newName } = {}) {
    const rows = chats.get(profile.id)
    if (action === 'list') return rows
    if (action === 'rename' && profile.provider === 'codex' && offlineOnce) {
      offlineOnce = false
      throw new Error('test failure while updating the second account')
    }
    const next = action === 'rename' ? rows.map(chat => chat.project === oldName ? { ...chat, project: newName } : chat)
      : rows.filter(chat => chat.project !== oldName)
    chats.set(profile.id, next)
  } }
  const state = new State(root, projects, sandbox, { forProject: () => locked, list: () => [] })
  t.after(() => state.db.close())
  const agy = state.addProfile('antigravity', 'A')
  const codex = state.addProfile('codex', 'B')
  chats.set(agy.id, [{ project: 'mako', id: 'agy', archived: true }])
  chats.set(codex.id, [{ project: 'mako', id: 'codex', archived: false }])
  mkdirSync(join(projects, 'mako'))
  writeFileSync(join(privateFiles.ensure('mako'), 'private.key'), 'fixture')
  uploads.save('mako', [{ name: 'notes.txt', bytes: Buffer.from('keep') }])

  assert.equal((await state.list()).projects[0].profile, null)
  await assert.rejects(state.bind('mako', agy.id), { code: 'UTR-015' })
  locked = false
  await state.bind('mako', agy.id)
  await state.bind('mako', codex.id)
  const assigned = (await state.list()).projects
  assert.equal(assigned.length, 1)
  assert.equal(assigned[0].profile, codex.id)
  assert.deepEqual(assigned[0].chats.map(chat => chat.profile), [agy.id, codex.id])

  await assert.rejects(state.mutate('rename', 'mako', 'new name'), { code: 'UTR-020' })
  const pending = (await state.list()).pending
  assert.equal(pending.length, 1)
  assert.deepEqual(readdirSync(projects), ['new name'])
  assert.equal(readFileSync(join(uploads.path('new name'), 'notes.txt'), 'utf8'), 'keep')
  assert.equal(readFileSync(join(privateFiles.path('new name'), 'private.key'), 'utf8'), 'fixture')
  await state.initializeAccounts()
  assert.equal(privateFiles.exists('mako'), false)
  await state.retry(pending[0].id)
  const renamed = (await state.list()).projects
  assert.deepEqual(renamed[0].chats.map(chat => chat.project), ['new name', 'new name'])
  assert.equal(renamed[0].profile, codex.id)
  await assert.rejects(state.mutate('delete', 'new name', 'wrong'), { code: 'UTR-019' })
  await state.mutate('delete', 'new name', 'new name')
  assert.deepEqual(readdirSync(projects), [])
  assert.deepEqual(Array.from(chats.values()), [[], []])
  assert.equal(uploads.exists('new name'), false)
  const archive = join(uploads.root, '.archive')
  assert.equal(readFileSync(join(archive, readdirSync(archive)[0], 'new name', 'notes.txt'), 'utf8'), 'keep')
  assert.deepEqual(readdirSync(uploads.ensure('new name')), [])
  const privateArchive = join(privateFiles.root, '.archive')
  assert.equal(readFileSync(join(privateArchive, readdirSync(privateArchive)[0], 'new name', 'private.key'), 'utf8'), 'fixture')
  state.create('new name', codex.id)
  assert.deepEqual(readdirSync(privateFiles.path('new name')), [])
})

test('stores original attachment bytes without overwriting existing names or following links', t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-uploads-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const store = new ProjectUploads(join(root, 'uploads'))
  const folder = store.ensure('demo')
  const outside = join(root, 'protected.txt')
  const bytes = Buffer.from([0xef, 0xbb, 0xbf, 65, 13, 10, 0xff])
  writeFileSync(outside, 'unchanged')
  symlinkSync(outside, join(folder, 'source.txt'))
  symlinkSync(folder, join(store.root, 'alias'))
  const upload = { name: 'source.txt', bytes }
  const paths = store.save('demo', [upload, upload])
  assert.deepEqual(paths, ['source (2).txt', 'source (3).txt'].map(name => join(folder, name)))
  for (const path of paths) assert.deepEqual(readFileSync(path), bytes)
  assert.equal(readFileSync(outside, 'utf8'), 'unchanged')
  assert.throws(() => store.save('alias', [upload]), { code: 'UTR-377' })
  assert.throws(() => store.save('demo', [upload, { name: '../protected.txt', bytes }]), { code: 'UTR-245' })
  assert.deepEqual(readdirSync(folder).sort(), ['source (2).txt', 'source (3).txt', 'source.txt'])
  assert.equal(new ProjectUploads(store.root).ensure('demo'), folder)
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  store.save('demo', [{ name: 'pic.png', bytes: png }])
  symlinkSync(outside, join(folder, 'evil.png'))
  assert.deepEqual(store.readImage('demo', 'pic.png'), { bytes: png, type: 'image/png' })
  assert.equal(store.readImage('demo', 'source (2).txt'), null)
  assert.equal(store.readImage('demo', 'evil.png'), null)
  assert.equal(store.readImage('demo', '../pic.png'), null)
})

test('exchange migration retains private folders, avoids collisions and runs once', t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-migrate-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  mkdirSync(join(root, 'public'))
  mkdirSync(join(root, 'private'))
  writeFileSync(join(root, 'private', 'key'), 'hidden')
  writeFileSync(join(root, 'public', 'report'), 'current')
  writeFileSync(join(root, 'report'), 'legacy')
  mkdirSync(join(root, 'nested'))
  writeFileSync(join(root, 'nested', 'данные.txt'), 'data')
  const { publicDir, privateDir } = migrateExchange(root)
  assert.equal(readFileSync(join(publicDir, 'report'), 'utf8'), 'current')
  assert.equal(readFileSync(join(publicDir, 'report (1)'), 'utf8'), 'legacy')
  assert.equal(readFileSync(join(publicDir, 'nested', 'данные.txt'), 'utf8'), 'data')
  writeFileSync(join(root, 'late'), 'keep')
  migrateExchange(root)
  assert.equal(readFileSync(join(root, 'late'), 'utf8'), 'keep')
  assert.equal(readFileSync(join(privateDir, 'key'), 'utf8'), 'hidden')
  assert.deepEqual(readdirSync(publicDir).sort(), ['nested', 'report', 'report (1)'])
})

test('conflicting exchange files block only the affected project grants across restarts', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-exchange-start-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const projects = join(root, 'projects')
  for (const project of ['homepage', 'other', 'working']) mkdirSync(join(projects, project), { recursive: true })
  const { publicDir, privateDir } = migrateExchange(join(root, 'shared'))
  const shared = { projects, exchange: publicDir, publicFiles: new PublicFiles(publicDir), privateFiles: new PrivateFiles(privateDir) }
  const args = project => filesystemArgs({ shared, project, writable: true })
  writeFileSync(join(publicDir, 'homepage'), 'untouched')
  symlinkSync(publicDir, join(privateDir, 'other'))
  const warn = t.mock.method(console, 'warn', () => {})
  for (let i = 0; i < 2; i++) {
    const state = new State(root, projects, { shared }, {})
    try { await state.initializeAccounts() }
    finally { state.db.close() }
    assert.ok(args('working').includes(join(publicDir, 'working')))
    assert.ok(args('working').includes(join(privateDir, 'working')))
    assert.throws(() => args('homepage'), { code: 'UTR-655' })
    assert.throws(() => args('other'), { code: 'UTR-656' })
    assert.equal(readFileSync(join(publicDir, 'homepage'), 'utf8'), 'untouched')
    assert.deepEqual(readdirSync(join(privateDir, 'homepage')), [])
    assert.deepEqual(readdirSync(join(publicDir, 'other')), [])
  }
  assert.deepEqual(warn.mock.calls.map(call => call.arguments[0]).sort(), ['UTR-655', 'UTR-655', 'UTR-656', 'UTR-656'])
  rmSync(join(publicDir, 'homepage'))
  rmSync(join(privateDir, 'other'))
  assert.ok(args('homepage').includes(join(publicDir, 'homepage')))
  assert.ok(args('other').includes(join(privateDir, 'other')))
})

test('migration and private grants reject directory symlinks and can retry', t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-retry-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  writeFileSync(join(root, 'report'), 'untouched')
  symlinkSync(root, join(root, 'public'))
  assert.throws(() => migrateExchange(root))
  assert.equal(readFileSync(join(root, 'report'), 'utf8'), 'untouched')
  rmSync(join(root, 'public'))
  const { privateDir, publicDir } = migrateExchange(root)
  assert.equal(readFileSync(join(publicDir, 'report'), 'utf8'), 'untouched')
  const store = new PrivateFiles(privateDir)
  symlinkSync(publicDir, join(privateDir, 'one'))
  assert.throws(() => store.ensure('one'), { code: 'UTR-656' })
  assert.throws(() => store.ensure('../out'), { code: 'UTR-656' })
})

test('only the assigned current project has a writable Landlock rule', () => {
  const shared = {
    exchange: '/shared/public',
    publicFiles: { ensure: project => '/shared/public/' + project },
    privateFiles: { ensure: project => '/shared/private/' + project },
    projects: '/source/projects', cli: '/source/cli', skills: '/source/skills', utilities: '/source/utilities', fonts: '/source/fonts',
  }
  const args = { shared, home: '/source/account', runtime: '/source/runtime', project: 'my project' }
  const readOnly = filesystemArgs(args)
  const owned = filesystemArgs({ ...args, writable: true })
  for (const writable of [true, false]) {
    const managed = filesystemArgs({ ...args, writable, builds: { writable: ['/builds/output'] } })
    assert.equal(managed[managed.indexOf(args.home) - 1], '--account')
    assert.equal(managed[managed.indexOf('/builds/output') - 1], '--write')
    assert.equal(managed[managed.indexOf(shared.utilities) - 1], '--exec')
  }
  assert.equal(owned[owned.indexOf(args.home) - 1], '--write')
  for (const session of [readOnly, owned]) {
    const rules = session.flatMap((path, i) => /^\/var(\/|$)/.test(path) ? [[session[i - 1], path]] : [])
    assert.deepEqual(rules, [['--read', '/var/lib/dpkg']])
  }
  assert.ok(!filesystemArgs({ ...args, installer: true }).includes('/var/lib/dpkg'))
  assert.deepEqual(readOnly.slice(readOnly.indexOf('/source/projects') - 1, readOnly.indexOf('/source/projects') + 1), ['--exec', '/source/projects'])
  assert.deepEqual(readOnly.slice(-2), ['--cwd', '/source/projects/my project'])
  assert.deepEqual(owned.slice(-4), ['--write', '/source/projects/my project', '--cwd', '/source/projects/my project'])
  assert.ok(!owned.includes('/source'))
  assert.equal(readOnly[readOnly.indexOf('/shared/public') - 1], '--read')
  assert.ok(!readOnly.includes('/shared/public/my project'))
  for (const session of [owned, filesystemArgs({ ...args, writable: true, bot: true })]) {
    assert.equal(session[session.indexOf('/shared/public') - 1], '--read')
    assert.equal(session[session.indexOf('/shared/public/my project') - 1], '--write')
  }
  const own = '/shared/private/my project'
  const allowedBot = filesystemArgs({ ...args, writable: true, bot: true, privateFiles: true })
  for (const session of [owned, readOnly, allowedBot]) {
    assert.equal(session[session.indexOf(own) - 1], session === readOnly ? '--read' : '--write')
    assert.ok(!session.includes('/shared') && !session.includes('/shared/private'))
  }
  for (const privateFiles of [undefined, false, 'true']) {
    assert.ok(!filesystemArgs({ ...args, writable: true, bot: true, privateFiles }).includes(own))
  }
  for (const extra of [{ project: null }, { installer: true }]) {
    assert.ok(!filesystemArgs({ ...args, ...extra }).some(path => path.startsWith('/shared')))
  }
  const uploadArgs = filesystemArgs({ ...args, uploads: '/uploads/my project', writable: true })
  assert.deepEqual(uploadArgs.slice(uploadArgs.indexOf('/uploads/my project') - 1),
    ['--read', '/uploads/my project', '--write', '/source/projects/my project', '--cwd', '/source/projects/my project'])
})

test('moves existing account homes into provider-numbered folders without changing project links', t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-core-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const legacy = new DatabaseSync(join(root, 'utaru.sqlite'))
  legacy.exec(`
    CREATE TABLE profiles(id TEXT PRIMARY KEY, label TEXT NOT NULL, provider TEXT NOT NULL);
    CREATE TABLE projects(name TEXT PRIMARY KEY, profile TEXT REFERENCES profiles(id));
    INSERT INTO profiles VALUES ('old-google', 'Zebra', 'antigravity');
    INSERT INTO profiles VALUES ('old-codex', 'Apples', 'codex');
    INSERT INTO profiles VALUES ('other-google', 'First', 'antigravity');
    INSERT INTO projects VALUES ('yucha', 'old-google');
  `)
  legacy.close()
  mkdirSync(join(root, 'accounts', 'old-google'), { recursive: true })
  writeFileSync(join(root, 'accounts', 'old-google', 'example'), 'saved account')
  const sandbox = { createProfile: profile => mkdirSync(join(root, profile.folder)) }
  const state = new State(root, root, sandbox, {})
  assert.equal(state.profile('old-google').folder, 'agy-1')
  assert.equal(state.profile('other-google').folder, 'agy-2')
  assert.equal(state.profile('old-codex').folder, 'codex-1')
  assert.equal(state.binding('yucha'), 'old-google')
  assert.equal(readFileSync(join(root, 'agy-1', 'example'), 'utf8'), 'saved account')
  assert.equal(state.addProfile('antigravity', 'Third Google').folder, 'agy-3')
  assert.equal(state.addProfile('codex', 'Second OpenAI').folder, 'codex-2')
  state.db.close()
  const restarted = new State(root, root, sandbox, {})
  assert.equal(restarted.profile('old-google').folder, 'agy-1')
  restarted.db.close()
})

test('requires the current account name, preserves projects and removes account data on deletion', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-account-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const projects = join(root, 'projects')
  mkdirSync(projects)
  const access = []
  let sessions = []
  const sandbox = {
    createProfile: profile => mkdirSync(join(root, profile.folder)),
    assignAccess: (path, previous, next) => access.push([path, previous?.id, next?.id]),
    deleteProfile: async profile => rmSync(join(root, profile.folder), { recursive: true }),
    metadata: async () => [],
  }
  const state = new State(root, projects, sandbox, {
    forProject: () => false,
    list: () => sessions,
    stopAndWait: async id => { sessions = sessions.filter(session => session.id !== id) },
  })
  t.after(() => state.db.close())
  const agy = state.addProfile('antigravity', 'First account')
  const codex = state.addProfile('codex', 'Other account')
  const renamed = state.renameProfile(agy.id, 'Рабочий аккаунт')
  assert.equal(renamed.folder, agy.folder)
  assert.equal(renamed.uid, agy.uid)
  assert.throws(() => state.renameProfile(agy.id, codex.label), { code: 'UTR-011' })
  state.create('keep', agy.id)
  const preview = { profile: agy.id, project: 'keep', chat: 'test-chat' }
  state.savePreview(preview, [{ text: 'reply' }])
  const projectFile = join(projects, 'keep', 'source')
  writeFileSync(projectFile, 'preserved')
  writeFileSync(join(root, codex.folder, 'other-chat'), 'unrelated')
  state.db.prepare('INSERT INTO webhook_chats VALUES (?, ?, ?, ?)').run(agy.id, 'keep', 'chat', 'conversation')
  const save = state.db.prepare('INSERT INTO webhook_jobs (id, project, status, result) VALUES (?, ?, ?, ?)')
  save.run('account-job', 'keep', 'succeeded', JSON.stringify({ profile: agy.id }))
  save.run('other-job', 'keep', 'succeeded', JSON.stringify({ profile: codex.id }))
  sessions = [{ id: 'terminal', profile: agy.id, status: 'working' }]

  await assert.rejects(state.deleteProfile(agy.id, 'First account'), { code: 'UTR-073' })
  await assert.rejects(state.deleteProfile(agy.id, 'Рабочий аккаунт '), { code: 'UTR-073' })
  await assert.rejects(state.deleteProfile(agy.id, renamed.label), { code: 'UTR-074' })
  sessions[0].status = 'idle'
  await state.deleteProfile(agy.id, renamed.label)
  assert.deepEqual(state.readPreview(preview), [])
  assert.deepEqual(sessions, [])
  assert.equal(state.binding('keep'), null)
  assert.equal(readFileSync(projectFile, 'utf8'), 'preserved')
  assert.deepEqual(access.at(-1), [join(projects, 'keep'), agy.id, undefined])
  assert.equal(readFileSync(join(root, codex.folder, 'other-chat'), 'utf8'), 'unrelated')
  assert.ok(!readdirSync(root).includes(agy.folder))
  assert.throws(() => state.profile(agy.id), { code: 'UTR-012' })
  assert.equal(state.db.prepare('SELECT count(*) AS count FROM webhook_chats').get().count, 0)
  assert.deepEqual(state.db.prepare('SELECT id FROM webhook_jobs').all().map(row => row.id), ['other-job'])
  assert.ok(state.addProfile('antigravity', 'New account').uid > codex.uid)
})

test('resumes incomplete account deletion during startup', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-account-retry-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const projects = join(root, 'projects')
  mkdirSync(projects)
  let unavailable = true
  const sandbox = { async deleteProfile() {
    if (unavailable) throw new Error('test failure while removing account data')
  } }
  const state = new State(root, projects, sandbox, { list: () => [], forProject: () => false })
  const account = state.addProfile('antigravity', 'Account to remove')
  state.create('keep', account.id)
  try {
    await assert.rejects(state.deleteProfile(account.id, account.label), { code: 'UTR-076' })
    assert.throws(() => state.profile(account.id), { code: 'UTR-075' })
  } finally { state.db.close() }

  unavailable = false
  const restarted = new State(root, projects, sandbox, {})
  t.after(() => restarted.db.close())
  await restarted.initializeAccounts()
  assert.equal(restarted.binding('keep'), null)
  assert.deepEqual(restarted.profiles(), [])
  assert.deepEqual(readdirSync(projects), ['keep'])
})

test('closes idle open chats automatically on bind and rename unless work is running', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-autoclose-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const projects = join(root, 'projects')
  mkdirSync(projects)
  const stopped = []
  let activeSessions = []
  const sandbox = { async metadata() { return [] } }
  const sessions = {
    list: () => activeSessions,
    forProject: name => activeSessions.some(session => session.project === name),
    isBusy: session => session.busy ?? session.status !== 'idle',
    async stopAndWait(id) {
      stopped.push(id)
      activeSessions = activeSessions.filter(session => session.id !== id)
    },
  }
  const state = new State(root, projects, sandbox, sessions)
  t.after(() => state.db.close())
  const first = state.addProfile('codex', 'First').id
  const second = state.addProfile('antigravity', 'Second').id
  state.create('alpha', first)

  // Busy chat or open shell blocks bind without closing anything.
  activeSessions = [
    { id: 'c1', project: 'alpha', mode: 'resume', status: 'idle' },
    { id: 'c2', project: 'alpha', mode: 'new', status: 'working' },
  ]
  await assert.rejects(state.bind('alpha', second), { code: 'UTR-015' })
  assert.deepEqual(stopped, [])
  assert.equal(activeSessions.length, 2)

  // Active shell blocks rename without closing anything; idle shell closes alongside idle chats.
  activeSessions = [
    { id: 'c1', project: 'alpha', mode: 'resume', status: 'idle' },
    { id: 's1', project: 'alpha', mode: 'shell', status: 'working' },
  ]
  await assert.rejects(state.mutate('rename', 'alpha', 'beta'), { code: 'UTR-015' })
  assert.deepEqual(stopped, [])
  assert.equal(activeSessions.length, 2)

  // Idle open chats and idle shell auto-close cleanly during bind and rename.
  activeSessions = [
    { id: 'c1', project: 'alpha', mode: 'resume', status: 'idle' },
    { id: 'c3', project: 'alpha', mode: 'new', status: 'idle' },
    { id: 's1', project: 'alpha', mode: 'shell', status: 'idle' },
  ]
  await state.bind('alpha', second)
  assert.deepEqual(stopped, ['c1', 'c3', 's1'])
  assert.equal(state.binding('alpha'), second)
  assert.equal(activeSessions.length, 0)

  stopped.length = 0
  activeSessions = [{ id: 'c4', project: 'alpha', mode: 'resume', status: 'idle' }]
  const preview = { profile: first, project: 'alpha', chat: 'test-chat' }
  state.savePreview(preview, [{ text: 'reply' }])
  await state.mutate('rename', 'alpha', 'beta')
  assert.deepEqual(state.readPreview(preview), [])
  assert.deepEqual(state.readPreview({ ...preview, project: 'beta' }), [{ text: 'reply' }])
  assert.deepEqual(stopped, ['c4'])
  assert.equal(state.binding('beta'), second)
  assert.deepEqual(readdirSync(projects), ['beta'])

  // Delete still refuses while chats remain open.
  stopped.length = 0
  activeSessions = [{ id: 'c5', project: 'beta', mode: 'resume', status: 'idle' }]
  await assert.rejects(state.mutate('delete', 'beta', 'beta'), { code: 'UTR-015' })
  assert.deepEqual(stopped, [])
})

test('persists project notes through migration, bind, reorder, rename, clear and restart', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-project-note-'))
  const projects = join(root, 'projects')
  mkdirSync(projects)
  const legacy = new DatabaseSync(join(root, 'utaru.sqlite'))
  legacy.exec('CREATE TABLE projects(name TEXT PRIMARY KEY, profile TEXT REFERENCES profiles(id), position INTEGER)')
  legacy.close()
  const sandbox = { metadata: async () => [] }
  const sessions = { forProject: () => false, list: () => [] }
  let state = new State(root, projects, sandbox, sessions)
  t.after(() => {
    state.db.close()
    rmSync(root, { force: true, recursive: true })
  })
  const first = state.addProfile('codex', 'Codex').id
  const second = state.addProfile('antigravity', 'Antigravity').id
  state.create('alpha', null)
  state.create('beta', first)

  // Works on unbound projects and trims/normalizes newlines.
  assert.equal(state.setProjectNote('alpha', '  staging\nbackend  '), 'staging backend')
  assert.equal((await state.list()).projects.find(p => p.name === 'alpha').note, 'staging backend')
  assert.deepEqual(readdirSync(projects).sort(), ['alpha', 'beta'])

  // Preserved across bind, reorder, rename and restart.
  await state.bind('alpha', first)
  assert.equal((await state.list()).projects.find(p => p.name === 'alpha').note, 'staging backend')
  state.reorderProject('beta', first, 'alpha')
  assert.equal((await state.list()).projects.find(p => p.name === 'alpha').note, 'staging backend')
  await state.mutate('rename', 'alpha', 'alpha-next')
  assert.equal((await state.list()).projects.find(p => p.name === 'alpha-next').note, 'staging backend')
  await state.bind('alpha-next', second)

  state.db.close()
  state = new State(root, projects, sandbox, sessions)
  assert.equal((await state.list()).projects.find(p => p.name === 'alpha-next').note, 'staging backend')

  // Validation and clearing.
  assert.throws(() => state.setProjectNote('alpha-next', 'x'.repeat(161)), { code: 'UTR-648' })
  assert.throws(() => state.setProjectNote('alpha-next', 123), { code: 'UTR-648' })
  assert.equal(state.setProjectNote('alpha-next', '   '), '')
  assert.equal((await state.list()).projects.find(p => p.name === 'alpha-next').note, '')
})

test('manages project lists, unassigned list moves, ordering, rename and deletion to Purgatory', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-project-lists-'))
  const projects = join(root, 'projects')
  mkdirSync(projects)
  const legacy = new DatabaseSync(join(root, 'utaru.sqlite'))
  legacy.exec('CREATE TABLE projects(name TEXT PRIMARY KEY, profile TEXT REFERENCES profiles(id), position INTEGER, note TEXT)')
  legacy.close()
  const sandbox = { metadata: async () => [] }
  const sessions = { forProject: () => false, list: () => [] }
  let state = new State(root, projects, sandbox, sessions)
  t.after(() => {
    state.db.close()
    rmSync(root, { force: true, recursive: true })
  })
  const acc = state.addProfile('codex', 'Codex').id

  // Create, validate and rename lists (including optional emoji).
  const firstList = state.addProjectList('Архив', '📦')
  const secondList = state.addProjectList('Личное')
  assert.equal(firstList.emoji, '📦')
  assert.equal(secondList.emoji, null)
  assert.throws(() => state.addProjectList('  архив  '), { code: 'UTR-651' })
  assert.throws(() => state.addProjectList('   '), { code: 'UTR-650' })
  assert.throws(() => state.addProjectList('a'.repeat(65)), { code: 'UTR-650' })
  assert.throws(() => state.renameProjectList('missing', 'New'), { code: 'UTR-649' })
  const renamed = state.renameProjectList(firstList.id, 'На паузе')
  assert.equal(renamed.name, 'На паузе')
  assert.equal(renamed.emoji, '📦')
  assert.equal(state.renameProjectList(firstList.id, 'На паузе', '🔥').emoji, '🔥')
  assert.equal(state.renameProjectList(firstList.id, 'На паузе', '').emoji, null)

  // Create directly in list, bind from account to list, reorder inside list, rename project.
  state.create('alpha', null, firstList.id)
  state.create('beta', acc)
  state.setProjectNote('beta', 'staging')
  await state.bind('beta', null, firstList.id)
  let listed = await state.list()
  assert.deepEqual(listed.projectLists.map(item => item.name), ['На паузе', 'Личное'])
  assert.equal(listed.projects.find(p => p.name === 'alpha').profile, null)
  assert.equal(listed.projects.find(p => p.name === 'alpha').list, firstList.id)
  assert.equal(listed.projects.find(p => p.name === 'beta').profile, null)
  assert.equal(listed.projects.find(p => p.name === 'beta').list, firstList.id)
  assert.equal(listed.projects.find(p => p.name === 'beta').note, 'staging')

  state.reorderProject('beta', null, 'alpha', firstList.id)
  assert.deepEqual(
    (await state.list()).projects.filter(p => p.list === firstList.id).map(p => p.name),
    ['beta', 'alpha'],
  )
  assert.throws(() => state.reorderProject('beta', null, 'alpha', secondList.id), { code: 'UTR-119' })

  await state.mutate('rename', 'alpha', 'alpha-2')
  assert.equal((await state.list()).projects.find(p => p.name === 'alpha-2').list, firstList.id)

  // Move to another list and then back to account clears list.
  await state.bind('alpha-2', null, secondList.id)
  assert.equal((await state.list()).projects.find(p => p.name === 'alpha-2').list, secondList.id)
  await state.bind('alpha-2', acc)
  assert.equal((await state.list()).projects.find(p => p.name === 'alpha-2').profile, acc)
  assert.equal((await state.list()).projects.find(p => p.name === 'alpha-2').list, null)

  // Persistence across restart.
  state.db.close()
  state = new State(root, projects, sandbox, sessions)
  assert.deepEqual((await state.list()).projectLists.map(item => item.name), ['На паузе', 'Личное'])
  assert.equal((await state.list()).projects.find(p => p.name === 'beta').list, firstList.id)

  // Deleting a non-empty list moves projects to Purgatory (profile=null, list=null) without removing folders or notes.
  state.deleteProjectList(firstList.id)
  listed = await state.list()
  assert.deepEqual(listed.projectLists.map(item => item.name), ['Личное'])
  const moved = listed.projects.find(p => p.name === 'beta')
  assert.equal(moved.profile, null)
  assert.equal(moved.list, null)
  assert.equal(moved.note, 'staging')
  assert.deepEqual(readdirSync(projects).sort(), ['alpha-2', 'beta'])
})

test('every script and stylesheet in terminal/index.html is registered in scripts/server.mjs', () => {
  const html = readFileSync(new URL('../terminal/index.html', import.meta.url), 'utf8')
  const server = readFileSync(new URL('../scripts/server.mjs', import.meta.url), 'utf8')
  const registered = new Set()
  for (const match of server.matchAll(/\[\s*'(\/[^']+)'\s*,/g)) registered.add(match[1])
  for (const match of server.matchAll(/assets\.set\(\s*'(\/[^']+)'\s*,/g)) registered.add(match[1])
  const uiLoop = /for\s*\(\s*const name of \[([^\]]+)\]\s*\)\s*assets\.set\(`\/ui\/\$\{name\}\.js`/.exec(server)
  assert.ok(uiLoop, 'Expected /ui/*.js registration loop in scripts/server.mjs')
  for (const match of uiLoop[1].matchAll(/'([^']+)'/g)) registered.add(`/ui/${match[1]}.js`)

  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="(\/[^"]+)"/g)].map(match => match[1])
  const styles = [...html.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*\bhref="(\/[^"]+)"/g)].map(match => match[1])
  for (const asset of [...scripts, ...styles]) {
    assert.ok(registered.has(asset), `Missing static asset registration in scripts/server.mjs: ${asset}`)
  }
})

test('chat drafts persist across restarts, reject stale writes, clear with tombstones, and follow project rename/delete', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-drafts-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const projects = join(root, 'projects')
  mkdirSync(projects)
  const domains = []
  const sandbox = {
    createProfile: () => {},
    assignAccess: () => {},
    metadata: async () => [],
  }
  let state = new State(root, projects, sandbox, { forProject: () => false, list: () => [] })
  state.onNativeChange = d => domains.push(d)
  const acc = state.addProfile('antigravity', 'Main')
  state.create('alpha', acc.id)
  const chatUuid = '108c3875-3305-4591-aca9-623933b0d517'

  // Empty initially
  assert.deepEqual(state.readDraft({ profile: acc.id, project: 'alpha', chat: 'new' }), { text: '', skills: [], updatedAt: 0 })

  // Save draft for new chat and existing UUID chat
  const t1 = Date.now() - 10_000
  const saved = state.saveDraft({
    profile: acc.id, project: 'alpha', chat: chatUuid,
    text: 'Draft started in web', skills: ['/skills/a', '/skills/a', '/skills/b'], updatedAt: t1,
  })
  assert.equal(saved.text, 'Draft started in web')
  assert.deepEqual(saved.skills, ['/skills/a', '/skills/b'])
  assert.equal(saved.updatedAt, t1)
  assert.ok(domains.includes('drafts'))

  // Stale older write does not overwrite newer draft
  const stale = state.saveDraft({
    profile: acc.id, project: 'alpha', chat: chatUuid,
    text: 'Old stale text', skills: [], updatedAt: t1 - 5_000,
  })
  assert.equal(stale.text, 'Draft started in web')
  assert.equal(stale.updatedAt, t1)

  // Persists across server DB reopen (container restart)
  state.db.close()
  state = new State(root, projects, sandbox, { forProject: () => false, list: () => [] })
  t.after(() => state.db.close())
  assert.deepEqual(state.readDraft({ profile: acc.id, project: 'alpha', chat: chatUuid }), {
    text: 'Draft started in web', skills: ['/skills/a', '/skills/b'], updatedAt: t1,
  })

  // Project rename moves drafts along with the project
  await state.mutate('rename', 'alpha', 'beta')
  assert.equal(state.readDraft({ profile: acc.id, project: 'alpha', chat: chatUuid }).text, '')
  assert.equal(state.readDraft({ profile: acc.id, project: 'beta', chat: chatUuid }).text, 'Draft started in web')

  // Clear writes a tombstone with a strictly newer updatedAt so other clients clear stale local copies
  state.clearDraft({ profile: acc.id, project: 'beta', chat: chatUuid })
  const cleared = state.readDraft({ profile: acc.id, project: 'beta', chat: chatUuid })
  assert.equal(cleared.text, '')
  assert.deepEqual(cleared.skills, [])
  assert.ok(cleared.updatedAt > t1)

  // Project delete removes drafts
  state.saveDraft({ profile: acc.id, project: 'beta', chat: 'new', text: 'Temp', skills: [] })
  await state.mutate('delete', 'beta', 'beta')
  assert.deepEqual(state.readDraft({ profile: acc.id, project: 'beta', chat: 'new' }), { text: '', skills: [], updatedAt: 0 })
})

test('sent revisions, future clocks and deleted or renamed projects cannot overwrite a newer draft', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-draft-'))
  const state = new State(root, root, { metadata: async () => [] }, { list: () => [], forProject: () => false })
  t.after(() => { state.db.close(); rmSync(root, { recursive: true, force: true }) })
  const profile = state.addProfile('codex', 'Drafts').id
  for (const name of ['alpha', 'beta']) state.create(name, profile)
  const key = { profile, project: 'alpha', chat: 'new' }
  const now = Date.now()
  state.clearDraft(key, now)
  assert.equal(state.saveDraft({ ...key, text: 'late', updatedAt: now }).text, '')
  state.saveDraft({ ...key, text: 'next', updatedAt: now + 30_000 })
  state.clearDraft(key, now + 15_000)
  assert.equal(state.readDraft(key).text, 'next')
  state.clearDraft(key, now + 30_000)
  assert.ok(state.readDraft(key).updatedAt > now + 30_000)
  assert.equal(state.saveDraft({ ...key, text: 'previous', updatedAt: now + 15_000 }).text, '')
  await state.mutate('rename', 'alpha', 'moved')
  assert.throws(() => state.saveDraft({ ...key, text: 'arrived after rename' }), { code: 'UTR-014' })
  state.db.prepare("INSERT INTO chat_drafts VALUES(?, 'alpha', 'new', 'legacy', '[]', ?)").run(profile, now)
  state.saveDraft({ ...key, project: 'beta', text: 'keep this' })
  await state.mutate('rename', 'beta', 'alpha')
  assert.equal(state.readDraft(key).text, 'keep this')
  assert.equal(state.db.prepare('SELECT text FROM retired_drafts').get().text, 'legacy')
  assert.equal((await state.list()).pending.length, 0)
  state.db.exec('BEGIN')
  for (let i = 0; i < 513; i++) state.saveDraft({ ...key, chat: crypto.randomUUID(), text: 'other', updatedAt: now + 60_000 })
  state.db.exec('COMMIT')
  assert.equal(state.readDraft(key).text, 'keep this')
})

test('recovery moves related chat data together, reports partial failures and scans only once per batch', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-recovery-'))
  let scans = 0, moves = 0
  const sandbox = { metadata: async (account, action, payload) => {
    if (action === 'diagnose') {
      scans++
      if (account.label === 'Unavailable') throw new Error('test failure')
    }
    if (action === 'recover') {
      moves++
      if (payload.project === 'bad') throw new Error('test failure')
    }
    return []
  } }
  const state = new State(root, root, sandbox, { list: () => [], forProject: () => false })
  t.after(() => { state.db.close(); rmSync(root, { recursive: true, force: true }) })
  const profile = state.addProfile('codex', 'Main').id
  const offline = state.addProfile('codex', 'Unavailable').id
  for (const name of ['a','b','bad']) state.create(name, profile)
  const id = crypto.randomUUID()
  const old = { profile, project: 'a', chat: id }
  const dest = { ...old, project: 'b' }
  state.saveDraft({ ...old, text: 'writing' })
  state.saveQueue(old, [{ text: 'queued' }])
  state.addScheduled({ ...old, text: 'scheduled', runAt: Date.now() + 60_000 })
  const failed = crypto.randomUUID()
  const result = await state.recoverAll([{ profile, project: 'b', id }, { profile, project: 'bad', id: failed }])
  assert.equal(scans, 2)
  assert.deepEqual(result.unavailable, [offline])
  assert.deepEqual(result.failures, [{ profile, id: failed, code: 'UTR-018' }])
  assert.equal(state.readDraft(dest).text, 'writing')
  assert.equal(state.readQueue(dest)[0].text, 'queued')
  assert.equal(state.listScheduled(dest)[0].text, 'scheduled')
  assert.equal(state.listScheduled(old).length, 0)
  state.saveDraft({ ...old, text: 'conflict' })
  await assert.rejects(state.recoverChat({ profile, id, project: 'a' }), { code: 'UTR-017' })
  assert.equal(moves, 2)
  assert.equal(state.readDraft(dest).text, 'writing')
  assert.equal(state.readDraft(old).text, 'conflict')
})
