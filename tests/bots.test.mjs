import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { initializeBots } from '../scripts/bot-schema.mjs'
import { statSync, readdirSync, existsSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import { State } from '../scripts/state.mjs'
import { Bots, botConfig, cutoff, quotaScore } from '../scripts/bots.mjs'
import { GitHubMonitor, changes, nextRun, taskConfig } from '../scripts/bot-tasks.mjs'
import { filesystemArgs } from '../scripts/sandbox.mjs'

const balance = (week, five) => ({
  windows: [{ label: '1w', remaining: week }, ...(five == null ? [] : [{ label: '5h', remaining: five }])],
})
const config = { name: 'Alice', alias: 'monitor' }
const github = {
  project: 'one',
  name: 'Watch',
  message: '{{repository}} {{comment}} {{version}}',
  trigger: 'interval',
  every: 15,
  service: 'github',
  kind: 'releases',
  events: ['published'],
  repos: [{ name: 'test/lib', comment: 'sample' }],
}
function fixture(t, runner = async () => ({ response: 'done' })) {
  const root = mkdtempSync(join(tmpdir(), 'utaru-bots-'))
  const projects = join(root, 'projects')
  mkdirSync(projects)
  const sandbox = { metadata: async () => [] }
  const sessions = { list: () => [], forProject: () => false, prepare: async () => {} }
  const state = new State(root, projects, sandbox, sessions)
  const a = state.addProfile('codex', 'A'),
    b = state.addProfile('antigravity', 'B')
  state.create('one', a.id)
  const usage = { read: async (p) => (p.id === a.id ? balance(70, 50) : balance(90)) }
  const bots = new Bots({ state, sessions, sandbox, usage, runner })
  const id = bots.save({ ...config, accounts: [b.id] })
  t.after(() => {
    bots.close()
    state.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  return { bots, a, b, state, id }
}

async function until(fn) {
  for (let i = 0; i < 100; i++) {
    if (fn()) return
    await sleep(5)
  }
  assert.fail('timeout')
}

test('private file access requires an explicit bot grant and does not carry over to copies', async t => {
  const { bots, id } = fixture(t)
  const task = bots.addTask(id, taskConfig({ ...github, trigger: 'webhook' }))
  assert.equal(bots.effective(id, task).privateFiles, false)
  assert.equal(botConfig({ ...config, privateFiles: 'true' }).privateFiles, false)
  bots.save({ ...config, privateFiles: true }, id)
  assert.equal(bots.effective(id, task).privateFiles, true)
  const copy = await bots.api({ action: 'duplicate', id, config: { name: 'Copy', alias: 'copy' } })
  assert.equal(bots.get(copy.id).privateFiles, false)
})

test('bot thresholds include exact boundaries and ignore stale usage', () => {
  const settings = botConfig(config)
  assert.equal(settings.memory, 60)
  assert.equal(settings.retention, '6m')
  assert.equal(settings.policy, 'wait')
  assert.ok(quotaScore(settings, balance(5)))
  assert.ok(quotaScore(settings, balance(5, 15)))
  for (const data of [balance(4), balance(4, 100), balance(50, 14), { ...balance(90), unavailable: true }]) {
    assert.equal(quotaScore(settings, data), null)
  }
  assert.equal(cutoff('6m', Date.UTC(2024, 7, 31)), Date.UTC(2024, 1, 29))
})

test('paused webhook jobs survive reassignment and rename, token and retries are bot-scoped', async (t) => {
  const { bots, state, id, b } = fixture(t)
  const api = (action, opts = {}) => bots.api({ action, id, ...opts })
  await api('pause')
  const taskId = bots.addTask(id, taskConfig({ name: 'Webhook', project: 'one', trigger: 'webhook' }))
  const headers = { 'x-webhook-token': bots.task(id, taskId).token, 'idempotency-key': 'hi' }
  const payload = { project: 'one', bot: 'monitor', message: 'hello' }
  const job = bots.webhook(headers, payload).body
  assert.ok(bots.webhook(headers, payload).body.duplicate)
  assert.throws(() => bots.webhook(headers, { ...payload, message: 'other' }), { status: 409 })
  assert.throws(() => bots.webhook({}, payload), { status: 401 })
  await state.bind('one', null)
  await state.mutate('rename', 'one', 'new')
  await state.bind('new', b.id)
  assert.equal((await api('jobs')).length, 1)
  await api('pause')
  bots.tick()
  await until(() => bots.webhook(headers, null, job.jobId).body.status === 'succeeded')
  const result = await api('read')
  assert.equal(result.bot.project, 'new')
  assert.equal('token' in result.bot, false)
  assert.equal((await api('settings')).tasks[0].token, headers['x-webhook-token'])
  assert.equal(result.jobs[0].profile, b.id)
  const copy = await api('duplicate', { project: 'new', config: { alias: 'copy' } })
  assert.notEqual(bots.tasks(copy.id)[0].token, headers['x-webhook-token'])
  assert.deepEqual(bots.get(copy.id).grants, [])
  assert.equal(bots.get(copy.id).paused, 1)
  await api('rotate',{taskId})
  assert.throws(() => bots.webhook(headers, null, job.jobId), { status: 401 })
  await state.mutate('delete', 'new', 'new')
  assert.equal(bots.task(id,taskId).suspended,1)
  assert.equal((await api('read')).jobs.length,1)
})

test('primary first, quota failover once, memory window independent of retained transcript', async (t) => {
  const profiles = []
  const { bots, a, b, state, id } = fixture(t, async (_, bot, job, p) => {
    profiles.push(p.id)
    return profiles.length === 1 ? { error: 'usage_limit_exceeded' } : { response: 'ok' }
  })
  const bot = bots.effective(id,bots.addTask(id, taskConfig({ ...github, trigger: 'webhook' })))
  const { jobId } = bots.enqueue(bot, 'hello', 'user')
  await until(() => profiles.length === 2 && !bots.active.size)
  assert.deepEqual(profiles, [a.id, b.id])
  assert.equal(state.binding('one'), a.id)
  assert.equal(bots.context(bot, { id: 'next' }).length, 2)
  state.db.prepare('UPDATE bot_jobs SET created=0,finished=1 WHERE id=?').run(jobId)
  assert.deepEqual(bots.context(bot, { id: 'next' }), [])
  assert.equal((await bots.api({ id, action: 'read' })).jobs.length, 1)
  assert.equal(bots.context({ ...bot, memory: -1 }, { id: 'next' }).length, 2)
})

test('bot checks persist per-repository baselines, combine changes and avoid repeat calls', async (t) => {
  const { bots, id } = fixture(t)
  let entries = [{ id: 1, tag_name: 'v1' }]
  bots.monitor = new GitHubMonitor({ token: async () => 'token' }, async () => Response.json(entries))
  await bots.api({ action: 'pause', id })
  await bots.api({
    action: 'task',
    id,
    task: { ...github, combine: true, repos: [...github.repos, { name: 'test/lib2' }] },
  })
  const task = bots.tasks(id)[0]
  await bots.check(task.id, id, true)
  assert.equal((await bots.api({ action: 'jobs', id })).length, 0)
  entries = [{ id: 2, tag_name: 'v2' }, ...entries]
  bots.monitor = new GitHubMonitor({ token: async () => 'token' }, async () => Response.json(entries))
  await bots.check(task.id, id, true)
  await bots.check(task.id, id, true)
  const jobs = await bots.api({ action: 'jobs', id })
  assert.equal(jobs.length, 1)
  assert.match(jobs[0].message, /test\/lib sample v2/)
  assert.match(jobs[0].message, /test\/lib2/)
  assert.equal((await bots.api({ action: 'log', id, taskId: task.id })).length, 3)
})

test('issues exclude PRs, changes include reopen, schedules use server timezone', () => {
  const task = taskConfig({ ...github, kind: 'issues', events: ['opened', 'reopened', 'closed'] })
  const repo = task.repos[0]
  const first = changes(task, repo, [{ id: 1, state: 'closed' }])
  const data = changes(
    task,
    repo,
    [
      { id: 1, state: 'open' },
      { id: 2, pull_request: {} },
    ],
    first.checkpoint,
  )
  assert.deepEqual(
    data.events.map((e) => e.action),
    ['reopened'],
  )
  assert.equal(nextRun({ days: [1], time: '10:00' }, Date.UTC(2025, 0, 5), 'Europe/Moscow'), Date.UTC(2025, 0, 6, 7))
  assert.throws(() => taskConfig({ ...github, repos: [{ name: 'a/..' }] }))
})

test('bot sandbox restricts workspace reads and write access in worktree mode', () => {
  const shared = { projects: '/projects', skills: '/skills', utilities: '/utilities', fonts: '/fonts', cli: '/cli' }
  const args = filesystemArgs({
    shared,
    home: '/private',
    runtime: '/private',
    project: 'one',
    writable: true,
    bot: true,
    worktree: '/projects/one/.git/w',
  })
  assert.ok(!args.includes('/projects'))
  assert.ok(args.includes('/projects/one/.git'))
  assert.equal(args.at(-1), '/projects/one/.git/w')
})

test('unassigned or busy projects wait, expire old jobs and prune history and logs together', async (t) => {
  const { bots, state, id } = fixture(t)
  const bot = bots.effective(id,bots.addTask(id, taskConfig({ ...github, trigger: 'webhook' })))
  bots.save({ ...bot, ttl: 1, retention: '1d' }, id, bot)
  await state.bind('one', null)
  bots.enqueue(bots.effective(id,bot.task), 'queued', 'webhook')
  await until(() => bots.summaries()[0].status === 'waiting')
  const task = bots.addTask(id, taskConfig({ ...github, service: 'none' }))
  state.db.prepare('INSERT INTO bot_log VALUES(?,?,?)').run(task, Date.now(), 'baseline')
  const now = Date.now()
  bots.maintain(now + 3600001)
  assert.equal((await bots.api({ action: 'read', id })).jobs[0].status, 'expired')
  bots.maintain(now + 3 * 86400000)
  assert.deepEqual((await bots.api({ action: 'read', id })).jobs, [])
  assert.deepEqual(await bots.api({ action: 'log', id, taskId: task }), [])
})

test('approval belongs to one active bot, one-shot decisions do not become grants', async (t) => {
  const { bots, id } = fixture(t)
  const other = bots.save({ ...config, alias: 'another' })
  bots.active.set('one', { id: 'job', bot: id, controller: new AbortController(), task: bots.addTask(id,taskConfig({...github,trigger:'webhook'})) })
  const request = { chat: 'bot-job', kind: 'vault:ssh', title: 'SSH · test-server', text: 'pwd' }
  const pending = bots.authorize(request)
  const requestId = [...bots.approvals.keys()][0]
  await assert.rejects(bots.api({ action: 'permission', id: other, requestId, decision: 'always' }), { status: 404 })
  await bots.api({ action: 'permission', id, requestId, decision: 'once' })
  assert.equal(await pending, true)
  assert.deepEqual(bots.get(id).grants, [])
  const second = bots.authorize(request)
  await bots.api({ action: 'permission', id, requestId: [...bots.approvals.keys()][0], decision: 'always' })
  assert.equal(await second, true)
  assert.equal(bots.authorize(request), true)
  assert.deepEqual(bots.get(id).grants, [])
  bots.active.get('one').task = bots.addTask(id,taskConfig({...github,trigger:'webhook'}))
  const next = bots.authorize(request)
  assert.equal(bots.approvals.size,1)
  bots.approvals.values().next().value.respond('deny')
  assert.equal(await next,false)
  assert.deepEqual(bots.get(other).grants, [])
})

test('only the selected GitHub events run and a failed poll cannot advance checkpoints', async (t) => {
  const { bots, id } = fixture(t)
  await bots.api({ action: 'pause', id })
  const task = bots.addTask(id, taskConfig({ ...github, latest: true }))
  const setPoll = (entries) => {
    bots.monitor = new GitHubMonitor({ token: async () => 'fixture' }, async () =>
      entries ? Response.json(entries) : new Response('error', { status: 500 }),
    )
  }
  setPoll([
    { id: 1, tag_name: 'v1' },
    { id: 2, tag_name: 'v2', prerelease: true },
  ])
  await bots.check(task, id, true)
  setPoll(null)
  await assert.rejects(bots.check(task, id, true), { code: 'UTR-609' })
  setPoll([
    { id: 1, tag_name: 'v1' },
    { id: 2, tag_name: 'v2' },
    { id: 3, tag_name: 'v3' },
  ])
  await bots.check(task, id, true)
  assert.deepEqual(
    (await bots.api({ action: 'jobs', id })).map((j) => j.message.split(' ').pop()),
    ['v1', 'v2', 'v3'],
  )
})

test('restart cleans temporary bot credentials without replaying interrupted actions', async (t) => {
  const { bots, state, id, a } = fixture(t)
  bots.close()
  const { jobId } = bots.enqueue(bots.effective(id, bots.addTask(id,taskConfig({...github, trigger:'webhook'}))), 'publish', 'user')
  state.db.prepare("UPDATE bot_jobs SET status='running',profile=? WHERE id=?").run(a.id, jobId)
  const temp = join(state.data, 'bot-' + jobId)
  mkdirSync(join(temp, 'home', '.codex'), { recursive: true })
  const sandbox = { runtimePath: state.data }
  const restarted = new Bots({ state, sandbox, sessions: bots.sessions, usage: bots.usage, runner: bots.runner })
  t.after(() => restarted.close())
  restarted.start()
  assert.equal(existsSync(temp), false)
  const { jobs } = await restarted.api({ action: 'read', id })
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].status, 'failed')
  assert.match(jobs[0].error, /^UTR-611/)
  assert.deepEqual(await restarted.api({ action: 'jobs', id }), [])
})

test('a clock task queues once, pauses without losing work and persists across restart', async (t) => {
  const { bots, state, id } = fixture(t)
  const task = bots.addTask(id, taskConfig({ ...github, service: 'none', trigger: 'delay' }))
  const config = bots.task(id,task)
  bots.sessions.list = () => [{ project: 'one', mode: 'shell' }]
  await bots.check(task, id)
  assert.equal(bots.tasks(id)[0].next, null)
  await bots.api({ action: 'pause', id })
  bots.close()
  const restarted = new Bots({ state, sessions: bots.sessions, usage: bots.usage, runner: bots.runner })
  restarted.start()
  t.after(() => restarted.close())
  assert.equal((await restarted.api({ action: 'jobs', id })).length, 1)
  assert.equal(restarted.task(id,task).token, config.token)
  await restarted.api({ action: 'pause', id })
  restarted.tick()
  await sleep(12)
  assert.equal(restarted.summaries()[0].status, 'queued')
  restarted.sessions.list = () => []
  restarted.tick()
  await until(() => !restarted.summaries()[0].status)
})

test('cancelling a job during startup denies pending approvals and suppresses late replies and retries', async t => {
  const release = Promise.withResolvers()
  let runs = 0
  const { bots, state, id, b } = fixture(t, async () => {
    runs++
    await release.promise
    return { error: 'quota exceeded', response: 'late' }
  })
  await state.bind('one', b.id)
  const other = bots.save({ ...config, alias: 'another' })
  const taskId = bots.addTask(id, taskConfig({ ...github, trigger: 'webhook' }))
  const { jobId } = await bots.api({ action: 'send', taskId, id, message: 'work' })
  await until(() => bots.running('one'))
  const running = bots.running('one')
  const request = { chat: 'bot-' + jobId, kind: 'vault:ssh', title: 'SSH · example', text: 'pwd' }
  const approval = bots.authorize(request)
  assert.equal(bots.approvals.size, 1)
  await bots.api({ action: 'cancel', id: other, jobId })
  assert.equal(running.controller.signal.aborted, false)
  await bots.api({ action: 'cancel', id, jobId })
  assert.equal(running.controller.signal.aborted, true)
  assert.equal(bots.approvals.size, 0)
  assert.equal(await approval, false)
  assert.equal(bots.authorize(request), false)
  release.resolve()
  await until(() => !bots.running('one'))
  const { jobs } = await bots.api({ action: 'read', id, taskId })
  assert.equal(jobs[0].status, 'cancelled')
  assert.equal(jobs[0].response, null)
  assert.equal(jobs[0].error, null)
  assert.equal(runs, 1)
})

test('an interrupted Antigravity result cannot trigger quota failover', async t => {
  const { bots, state, id, b } = fixture(t, async () => ({ cancelled: true, error: 'quota exceeded' }))
  await state.bind('one', b.id)
  const taskId = bots.addTask(id, taskConfig({ ...github, trigger: 'webhook' }))
  await bots.api({ action: 'send', taskId, id, message: 'interrupt' })
  await until(() => !bots.summaries()[0].status)
  const { jobs } = await bots.api({ action: 'read', id, taskId })
  assert.equal(jobs[0].status, 'cancelled')
  assert.equal(jobs[0].profile, b.id)
})

test('bot tasks in separate projects run independently and security stops only one task', async t => {
  const {bots,state,id,a,b} = fixture(t, async (_,bot,job,p,signal) => {
    await new Promise(resolve => signal.addEventListener('abort',resolve,{once:true}))
    return {error:'quota exceeded'}
  })
  state.create('two',b.id)
  const create = async project => (await bots.api({action:'task',id,task:{...github,trigger:'webhook',project}})).taskId
  const first = await create('one'), second = await create('two')
  const send = taskId => bots.api({action:'send',id,taskId,message:'work'})
  await send(first)
  await send(second)
  await until(() => bots.active.size === 2)
  assert.equal(bots.running('one').profile,a.id)
  assert.equal(bots.running('two').profile,b.id)
  bots.suspend(first)
  bots.running('one').controller.abort()
  await until(() => !bots.running('one'))
  assert.match((await bots.api({action:'read',id,taskId:first})).jobs[0].error,/UTR-645/)
  assert.equal(bots.running('two').controller.signal.aborted,false)
  await assert.rejects(send(first),{code:'UTR-644'})
  await bots.api({action:'resumeTask',id,taskId:first})
  assert.equal(bots.task(id,first).suspended,0)
  bots.running('two').controller.abort()
  await until(() => !bots.active.size)
})

test('moving a task preserves its archive and isolates context, credentials and history', async t => {
  const {bots,state,id,b} = fixture(t)
  state.create('two',b.id)
  const task = {...github,trigger:'webhook',overrides:{instructions:'task',grants:['github']}}
  bots.save({...config,instructions:'base',grants:['github','ssh:prod']},id)
  const {taskId} = await bots.api({action:'task',id,task})
  const bot = bots.effective(id,taskId)
  assert.deepEqual(bot.grants,['github'])
  assert.equal(bot.instructions,'base\n\ntask')
  const headers = {authorization:'Bearer ' + bots.task(id,taskId).token}
  bots.webhook(headers,{task:taskId,message:'one only'})
  await until(() => bots.context(bot,{id:'next'}).length === 2)
  const {taskId:other} = await bots.api({action:'task',id,taskId,task:{...task,project:'two'}})
  assert.notEqual(taskId,other)
  assert.throws(() => bots.webhook(headers,{task:other,message:'cross'}),{status:401})
  assert.deepEqual(bots.context(bots.effective(id,other),{id:'next'}),[])
  const archived = await bots.api({action:'read',id,taskId})
  assert.equal(archived.selected.archived,1)
  assert.equal(archived.jobs[0].message,'one only')
  assert.deepEqual((await bots.api({action:'read',id,taskId:other})).jobs,[])
  await bots.api({action:'task',id,taskId:other,task:{...task,project:'two',enabled:false}})
  assert.throws(() => bots.webhook({authorization:'Bearer '+bots.task(id,other).token},{task:other,message:'blocked'}),{status:401})
})

test('bot migration rolls back invalid records, preserves a private backup, then runs once', t => {
  const data = mkdtempSync(join(tmpdir(),'utaru-legacy-'))
  const db = new DatabaseSync(join(data,'utaru.sqlite'))
  t.after(() => { db.close(); rmSync(data,{recursive:true,force:true}) })
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE preferences(key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE bots(id TEXT PRIMARY KEY, project, token, paused, updated, unread, config);
    CREATE TABLE bot_tasks(id TEXT PRIMARY KEY, bot REFERENCES bots(id), config, next, checked, checkpoint, result);
    CREATE TABLE bot_jobs(id TEXT PRIMARY KEY, bot REFERENCES bots(id), created, source, message, event, status,
      started, finished, response, error, profile, attempt, expires, retry_key);
    CREATE TABLE bot_log(task REFERENCES bot_tasks(id), at, result);
    INSERT INTO bots VALUES('b','one','old',0,1,1,'bad');
    INSERT INTO bot_tasks VALUES('t','b','{"name":"Watch"}',10,1,'baseline','ok');
    INSERT INTO bot_log VALUES('t',1,'ok');
    INSERT INTO bot_jobs(id,bot,source,created,finished) VALUES('u','b','user',1,2),('w','b','Watch',3,4),('h','b','webhook',5,null);`)
  assert.throws(() => initializeBots({db,data}), SyntaxError)
  assert.equal(db.prepare('SELECT project FROM bots').get().project,'one')
  const backups = () => readdirSync(data).filter(name => name.startsWith('before-task-chats-'))
  const backup = join(data,backups()[0])
  assert.equal(statSync(backup).mode & 0o777,0o600)
  const saved = new DatabaseSync(backup,{readOnly:true})
  assert.equal(saved.prepare('SELECT count(*) n FROM bot_jobs').get().n,3)
  saved.close()
  db.exec(`UPDATE bots SET config='{"name":"Alice","alias":"monitor","webhook":true}'`)
  initializeBots({db,data})
  initializeBots({db,data})
  assert.equal(backups().length,2)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  const task = job => db.prepare('SELECT t.* FROM bot_tasks t JOIN bot_jobs j ON j.task=t.id WHERE j.id=?').get(job)
  assert.equal(task('h').token,'old')
  assert.equal(task('h').unread,1)
  assert.equal(task('u').archived,1)
  assert.equal(task('w').checkpoint,'baseline')
  assert.equal(db.prepare('SELECT task FROM bot_log').get().task,'t')
})

test('bot and task model settings preserve legacy effort and allow independent provider overrides', async t => {
  const { bots, state, id } = fixture(t)
  const taskId = bots.addTask(id, taskConfig(github))
  const old = { ...bots.get(id), codex: 'gpt-6.1-sol', antigravity: 'gemini-4-neon', effort: 'high' }
  delete old.codexEffort
  delete old.antigravityEffort
  state.db.prepare('UPDATE bots SET config=? WHERE id=?').run(JSON.stringify(old), id)
  state.db.prepare('UPDATE bot_tasks SET config=? WHERE id=?')
    .run(JSON.stringify({ ...taskConfig(github), overrides: { effort: 'medium' } }), taskId)
  const settings = bots.get(id)
  assert.equal(settings.codexEffort, 'high')
  assert.equal(settings.antigravityEffort, 'high')
  assert.equal(bots.effective(id, taskId).codexEffort, 'medium')
  assert.equal(bots.effective(id, taskId).antigravityEffort, 'medium')
  assert.equal(bots.tasks(id)[0].overrides.codexEffort, 'medium')
  bots.save({ ...settings, codexEffort: 'minimal' }, id)
  const save = overrides => bots.api({ action: 'task', id, taskId, task: { ...github, enabled: false, overrides } })
  await save({ antigravity: 'gemini-5-neon', antigravityEffort: '' })
  const effective = bots.effective(id, taskId)
  assert.equal(effective.codexEffort, 'minimal')
  assert.equal(effective.antigravity, 'gemini-5-neon')
  assert.equal(effective.antigravityEffort, '')
  await save({})
  assert.equal(bots.effective(id, taskId).antigravityEffort, 'high')
  await assert.rejects(save({ antigravityEffort: 'minimal' }), { code: 'UTR-606' })
  assert.throws(() => botConfig({ ...config, codexEffort: 'invalid' }), { code: 'UTR-601' })
})

test('bot menus group variants and dispatch skips accounts without the chosen reasoning level', async t => {
  const calls = []
  const { bots, state, id, a, b } = fixture(t, async (_, bot, job, profile, signal, selection) => {
    calls.push([profile.id, selection])
    return { response: 'done' }
  })
  const c = state.addProfile('antigravity', 'C')
  bots.sandbox.bus = async () => {}
  bots.sandbox.runCli = async profile => ({ stdout: [
    'gemini-4-neon-low   Gemini 4 Neon (Low)',
    ...(profile.id === c.id ? ['gemini-4-neon-high   Gemini 4 Neon (High)'] : []),
  ].join('\n') })
  assert.deepEqual(await bots.api({ action: 'models', profile: c.id }), [
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'high'] },
  ])
  await assert.rejects(bots.api({ action: 'models', profile: 'missing' }), { code: 'UTR-012' })
  bots.usage.read = async profile => balance(profile.id === a.id ? 0 : profile.id === b.id ? 90 : 50)
  bots.save({ ...config, codex: 'gpt-6.1-sol', accounts: [b.id, c.id] }, id)
  const taskId = bots.addTask(id, taskConfig(github))
  assert.deepEqual(await bots.select(bots.effective(id, taskId), new Set()), {})
  bots.save({ ...bots.get(id), antigravity: 'gemini-4-neon', antigravityEffort: 'high' }, id)
  bots.enqueue(bots.effective(id, taskId), 'Check release', 'user')
  await until(() => calls.length && !bots.running('one'))
  assert.deepEqual(calls, [[c.id, { model: 'gemini-4-neon-high', effort: null, reasoning: 'high' }]])
  await state.bind('one', b.id)
  bots.save({ ...bots.get(id), accounts: [] }, id)
  const { jobId } = bots.enqueue(bots.effective(id, taskId), 'Check again', 'user')
  const result = () => state.db.prepare('SELECT * FROM bot_jobs WHERE id=?').get(jobId)
  await until(() => result().status === 'failed')
  assert.match(result().error, /^UTR-118/)
  assert.equal(calls.length, 1)
})

test('bot avatars use emoji, default to robot and migrate legacy portrait numbers', t => {
  assert.equal(botConfig({ ...config }).avatar, '🤖')
  assert.equal(botConfig({ ...config, avatar: 4 }).avatar, '🤖')
  assert.equal(botConfig({ ...config, avatar: '🦊' }).avatar, '🦊')
  assert.throws(() => botConfig({ ...config, avatar: 'not-an-emoji' }), { code: 'UTR-601' })
  const { bots, state, id } = fixture(t, async () => ({ response: 'ok' }))
  state.db.prepare("UPDATE bots SET config = json_set(config, '$.avatar', 7) WHERE id = ?").run(id)
  assert.equal(bots.get(id).avatar, '🤖')
  assert.equal(bots.summaries()[0].avatar, '🤖')
  bots.save({ ...bots.get(id), avatar: '🚀' }, id)
  assert.equal(bots.get(id).avatar, '🚀')
  assert.equal(bots.summaries()[0].avatar, '🚀')
})

test('clearing one bot task never clears another and retried sends are deduplicated', async t => {
  const { bots, id, state } = fixture(t)
  const taskId = bots.addTask(id, taskConfig({ ...github, trigger: 'webhook' }))
  const other = bots.addTask(id, taskConfig({ ...github, name: 'Other', trigger: 'webhook' }))
  const request = { action: 'send', id, taskId, message: 'one', idempotencyKey: crypto.randomUUID() }
  const first = await bots.api(request)
  assert.equal((await bots.api(request)).jobId, first.jobId)
  await bots.api({ action: 'send', id, taskId: other, message: 'two' })
  await until(() => state.db.prepare('SELECT count(*) AS n FROM bot_jobs WHERE finished IS NOT NULL').get().n === 2)
  await assert.rejects(bots.api({action:'clearTask', id}))
  await bots.api({action:'clearTask', id, taskId})
  assert.deepEqual(state.db.prepare('SELECT task FROM bot_jobs').all().map(row => row.task), [other])
  await bots.api({action:'clear', id, taskId})
  assert.equal((await bots.api({action:'read', id, taskId:other})).jobs.length, 1)
})

test('widening bot filters does not treat old GitHub issues as new jobs', async t => {
  const { bots, id, state } = fixture(t)
  const config = { ...github, kind:'issues', labels:'urgent', events:['opened'] }
  const taskId = bots.addTask(id, taskConfig(config))
  bots.monitor = new GitHubMonitor({token:async () => 'fixture'}, async () => Response.json([{id:1,state:'open',labels:[],title:'old'}]))
  await bots.check(taskId,id,true)
  const previous = state.db.prepare('SELECT * FROM bot_tasks WHERE id=?').get(taskId)
  assert.ok(previous.checkpoint)
  bots.addTask(id, taskConfig({...config,labels:''}), previous)
  await bots.check(taskId,id,true)
  assert.equal((await bots.api({action:'read',id,taskId})).jobs.length,0)
})
