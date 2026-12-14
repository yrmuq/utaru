import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs'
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
  const sessions = { list: () => [], forProject: () => false }
  const state = new State(root, projects, sandbox, sessions)
  const a = state.addProfile('codex', 'A'),
    b = state.addProfile('antigravity', 'B')
  state.create('one', a.id)
  const usage = { read: async (p) => (p.id === a.id ? balance(70, 50) : balance(90)) }
  const bots = new Bots({ state, sessions, sandbox, usage, runner })
  const id = bots.save('one', { ...config, accounts: [b.id] })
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
  const headers = { 'x-webhook-token': bots.get(id).token, 'idempotency-key': 'hi' }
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
  assert.equal((await api('settings')).bot.token, headers['x-webhook-token'])
  assert.equal(result.jobs[0].profile, b.id)
  const copy = await api('duplicate', { project: 'new', config: { alias: 'copy' } })
  assert.notEqual(bots.get(copy.id).token, headers['x-webhook-token'])
  assert.deepEqual(bots.get(copy.id).grants, [])
  assert.equal(bots.get(copy.id).paused, 1)
  await api('rotate')
  assert.throws(() => bots.webhook(headers, null, job.jobId), { status: 401 })
  await state.mutate('delete', 'new', 'new')
  assert.deepEqual(bots.summaries(), [])
})

test('primary first, quota failover once, memory window independent of retained transcript', async (t) => {
  const profiles = []
  const { bots, a, b, state, id } = fixture(t, async (_, bot, job, p) => {
    profiles.push(p.id)
    return profiles.length === 1 ? { error: 'usage_limit_exceeded' } : { response: 'ok' }
  })
  const bot = bots.get(id)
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
  const bot = bots.get(id)
  bots.save('one', { ...bot, ttl: 1, retention: '1d' }, id, bot)
  await state.bind('one', null)
  bots.enqueue(bots.get(id), 'queued', 'webhook')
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
  const other = bots.save('one', { ...config, alias: 'another' })
  bots.active.set('one', { id: 'job', bot: id })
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
  assert.deepEqual(bots.get(id).grants, ['ssh:test-server'])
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
  const { jobId } = bots.enqueue(bots.get(id), 'publish', 'user')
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
  const config = bots.get(id)
  bots.sessions.list = () => [{ project: 'one', mode: 'shell' }]
  await bots.check(task, id)
  assert.equal(bots.tasks(id)[0].next, null)
  await bots.api({ action: 'pause', id })
  bots.close()
  const restarted = new Bots({ state, sessions: bots.sessions, usage: bots.usage, runner: bots.runner })
  restarted.start()
  t.after(() => restarted.close())
  assert.equal((await restarted.api({ action: 'jobs', id })).length, 1)
  assert.equal(restarted.get(id).token, config.token)
  await restarted.api({ action: 'pause', id })
  restarted.tick()
  await sleep(12)
  assert.equal(restarted.summaries()[0].status, 'queued')
  restarted.sessions.list = () => []
  restarted.tick()
  await until(() => !restarted.summaries()[0].status)
})
