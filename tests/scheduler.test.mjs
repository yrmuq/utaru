import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import { computeNextTimeMs, computeTimerMs, formatWallTime, resolveScheduledRunAt } from '../scripts/schedule-time.mjs'
import { MessageScheduler } from '../scripts/scheduler.mjs'
import { Sessions } from '../scripts/sessions.mjs'
import { State } from '../scripts/state.mjs'
import { WebChats } from '../scripts/web-chats.mjs'

const chatId = '93e8c472-cfee-40dc-bba0-719abcbc53f9'

async function until(check, timeout = 2000) {
  const deadline = Date.now() + timeout
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Condition timed out')
    await sleep(15)
  }
}

test('schedule-time computes 24-hour times in server timezone and validates timer inputs', () => {
  // 2026-12-10 10:00:00Z = 13:00:00 Europe/Moscow (UTC+3).
  const now = Date.UTC(2026, 11, 10, 10, 0, 0)
  const laterToday = computeNextTimeMs(15, 30, now, 'Europe/Moscow')
  assert.deepEqual(formatWallTime(laterToday, 'Europe/Moscow'), {
    time: '15:30', date: '10.12', isoDate: '2026-12-10', hour: 15, minute: 30,
  })
  assert.equal(laterToday, Date.UTC(2026, 11, 10, 12, 30, 0))

  // 09:15 MSK already passed at 13:00 MSK -> schedules for tomorrow 2026-12-11 09:15 MSK.
  const tomorrow = computeNextTimeMs(9, 15, now, 'Europe/Moscow')
  assert.deepEqual(formatWallTime(tomorrow, 'Europe/Moscow'), {
    time: '09:15', date: '11.12', isoDate: '2026-12-11', hour: 9, minute: 15,
  })
  assert.equal(tomorrow, Date.UTC(2026, 11, 11, 6, 15, 0))

  // Timer adds hours and minutes accurately.
  assert.equal(computeTimerMs(1, 30, now), now + 90 * 60_000)
  assert.equal(resolveScheduledRunAt({ kind: 'timer', hours: 0, minutes: 5 }, now, 'UTC'), now + 5 * 60_000)

  // Rejects invalid hours/minutes and zero timer.
  assert.throws(() => computeNextTimeMs(24, 0, now, 'UTC'), { code: 'UTR-255' })
  assert.throws(() => computeNextTimeMs(10, 60, now, 'UTC'), { code: 'UTR-255' })
  assert.throws(() => computeTimerMs(0, 0, now), { code: 'UTR-255' })
})

test('State persists scheduled messages, flags overdue messages on startup, and updates on edit/delete', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-sched-state-'))
  const sandbox = { shared: { projects: root }, async metadata() { return [] } }
  const sessions = new Sessions(sandbox)
  let state = new State(root, root, sandbox, sessions)
  t.after(() => {
    sessions.close()
    state.db.close()
    rmSync(root, { force: true, recursive: true })
  })

  const profile = state.addProfile('antigravity', 'Agy')
  state.create('alpha', profile.id)
  const scope = { profile: profile.id, project: 'alpha', chat: chatId }
  const now = Date.now()

  const first = state.addScheduled({ ...scope, text: 'Run nightly check', mode: 'turbo', runAt: now + 60_000 })
  const second = state.addScheduled({ ...scope, text: 'Follow-up summary', mode: 'auto', runAt: now + 120_000 })
  assert.deepEqual(state.scheduledSummary(scope), { pending: 2, missed: 0 })

  // Reopen a pre-attachment database, then restart with an attached file.
  state.db.exec('ALTER TABLE scheduled_messages DROP COLUMN assets')
  state.db.close()
  state = new State(root, root, sandbox, sessions)
  assert.deepEqual(state.scheduledAssets(first.id), {})
  const assets = { files: [{ name: 'note.txt', text: 'ready' }], labels: ['note.txt'] }
  state.updateScheduled({ id: second.id, text: '', runAt: second.runAt, assets })
  state.db.close()
  state = new State(root, root, sandbox, sessions)
  assert.deepEqual(state.scheduledAssets(second.id), assets)
  assert.equal(state.getScheduled(first.id).text, 'Run nightly check')

  // Simulate container downtime past first.runAt -> startup marks first as missed.
  const marked = state.markOverdueScheduled(now + 90_000)
  assert.equal(marked, 1)
  assert.deepEqual(state.scheduledSummary(scope), { pending: 1, missed: 1 })
  const listed = state.listScheduled(scope)
  assert.equal(listed[0].id, first.id)
  assert.equal(listed[0].status, 'missed')

  // Editing an overdue entry reschedules it back to pending.
  const edited = state.updateScheduled({ id: first.id, text: 'Run check later', mode: 'ask', runAt: now + 300_000 })
  assert.equal(edited.status, 'pending')
  assert.equal(edited.mode, 'ask')
  assert.deepEqual(state.scheduledSummary(scope), { pending: 2, missed: 0 })

  // Deleting removes it cleanly.
  state.deleteScheduled(second.id)
  assert.deepEqual(state.scheduledSummary(scope), { pending: 1, missed: 0 })
})

test('MessageScheduler queues due messages without interrupting active turns, applies shield mode, and reopens closed chats', async t => {
  const root = mkdtempSync(join(tmpdir(), 'utaru-sched-run-'))
  const prompts = []
  const blocks = []
  let activePromptResolver = null
  const spawnFakeAgy = () => {
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stdin = new PassThrough()
    child.kill = () => { child.stdout.end(); child.emit('close', 0) }
    const send = msg => child.stdout.write(JSON.stringify(msg) + '\n')
    child.stdin.on('data', data => {
      for (const line of data.toString().trim().split('\n')) {
        const { id, method, params } = JSON.parse(line)
        const reply = result => send({ id, result })
        if (method === 'initialize') {
          reply({ protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } })
        } else if (method === 'session/load') {
          reply({
            models: { availableModels: [{ modelId: 'm1', name: 'M1' }], currentModelId: 'm1' },
            modes: { currentModeId: 'ask', availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'auto', name: 'Auto' }] },
          })
        } else if (method === 'session/set_mode') {
          reply({})
        } else if (method === 'session/prompt') {
          const text = params.prompt?.[0]?.text || ''
          prompts.push(text)
          blocks.push(params.prompt)
          if (text === 'Live work') {
            activePromptResolver = () => reply({ stopReason: 'end_turn' })
          } else {
            reply({ stopReason: 'end_turn' })
          }
        }
      }
    })
    return child
  }

  const sandbox = { shared: { projects: root }, async metadata() { return [] }, spawnCli: spawnFakeAgy }
  const sessions = new Sessions(sandbox)
  const state = new State(root, root, sandbox, sessions)
  const webChats = new WebChats(sandbox, state)
  const profile = state.addProfile('antigravity', 'Agy')
  state.create('alpha', profile.id)
  let openCalls = 0
  const scheduler = new MessageScheduler({
    state,
    webChats,
    openChat: async payload => {
      openCalls++
      return webChats.start(state.profile(payload.profile), {
        project: payload.project,
        writable: true,
        mode: 'resume',
        chat: payload.chat,
      })
    },
    intervalMs: 60_000,
  })
  t.after(() => {
    scheduler.stop()
    webChats.close()
    sessions.close()
    state.db.close()
    rmSync(root, { force: true, recursive: true })
  })

  const scope = { profile: profile.id, project: 'alpha', chat: chatId }

  // 1. Open chat, start live work, schedule a message with turbo mode, tick when due -> queues cleanly without interrupting.
  const liveInfo = await webChats.start(profile, { project: 'alpha', writable: true, mode: 'resume', chat: chatId })
  const liveChat = webChats.get(liveInfo.id)
  const packets = []
  liveChat.attach(new class extends EventEmitter {
    readyState = 1
    send(msg) { packets.push(JSON.parse(msg)) }
    close() { this.readyState = 3; this.emit('close') }
  }())

  await liveChat.act('prompt', { text: 'Live work' })
  await until(() => liveInfo.status === 'working' && activePromptResolver)

  const due1 = state.addScheduled({ ...scope, text: 'Scheduled after live', mode: 'turbo', runAt: Date.now() + 1000 })
  liveChat.notifyScheduledChanged()
  await until(() => packets.some(p => p.scheduled?.pending === 1))

  await scheduler.tick(due1.runAt + 1)
  assert.equal(state.scheduledSummary(scope).pending, 0)
  assert.deepEqual(prompts, ['Live work']) // Did NOT interrupt live work!
  await until(() => packets.some(p => p.queued?.some(q => q.text === 'Scheduled after live')))

  // Finish live work -> queued scheduled message runs automatically with turbo mode applied!
  activePromptResolver()
  await until(() => prompts.includes('Scheduled after live'))
  await until(() => liveInfo.status === 'idle')
  assert.equal(liveChat.agent.turbo, true)

  // 2. Close chat completely -> scheduler reopens chat in background and delivers due message!
  await liveChat.close()
  await until(() => !webChats.findByChat(profile.id, 'alpha', chatId))
  sandbox.shared.skillIndex = { list: async () => [{ path: '/skills/review/SKILL.md', name: 'review' }] }
  const due2 = state.addScheduled({ ...scope, text: 'Background wake prompt', mode: 'auto', runAt: Date.now() + 1000 })
  await scheduler.tick(due2.runAt + 1)
  await until(() => prompts.includes('Background wake prompt'))
  assert.equal(openCalls, 1)
  assert.equal(state.scheduledSummary(scope).pending, 0)
  const reopened = webChats.findByChat(profile.id, 'alpha', chatId)
  await until(() => reopened.info.status === 'idle')
  assert.equal(reopened.agent.options.mode.current, 'auto')
  const assets = { files: [{ name: 'note.txt', kind: 'text', data: Buffer.from('hi').toString('base64') }],
    skills: ['/skills/review/SKILL.md'], labels: ['skill: review', 'note.txt'] }
  const pending = state.addScheduled({ ...scope, text: '', assets, runAt: Date.now() + 10_000 })
  state.updateScheduled({ id: pending.id, text: 'Read', runAt: pending.runAt })
  assert.deepEqual(state.scheduledAssets(pending.id), assets)
  assert.deepEqual(state.listScheduled(scope)[0].labels, assets.labels)
  await scheduler.tick(pending.runAt + 1)
  await until(() => blocks.length === 4)
  assert.match(blocks.at(-1)[0].text, /Use skill "review".*SKILL.md"\nRead/)
  assert.equal(blocks.at(-1)[1].text, 'note.txt:\nhi')
  assert.equal(state.getScheduled(pending.id), null)
})
