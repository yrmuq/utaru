import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { listNotificationSounds, validSoundChoice } from '../scripts/chat-appearance.mjs'
import { WebChats } from '../scripts/web-chats.mjs'
import { State } from '../scripts/state.mjs'
import '../terminal/ui/chat-sounds.js'

function mockClient() {
  return Object.assign(new EventEmitter(), {
    readyState: 1,
    bufferedAmount: 0,
    send() {},
    close() {},
  })
}

function fakeSandbox(directory) {
  return {
    shared: { projects: directory, downloads: null },
    spawnCli() {
      const stdin = new PassThrough()
      const stdout = new PassThrough()
      let buf = ''
      stdin.on('data', chunk => {
        buf += chunk.toString('utf8')
        let nl
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (!line) continue
          const msg = JSON.parse(line)
          if (msg.id === undefined) continue
          const result = msg.method === 'thread/start' ? { thread: { id: '93e8c472-cfee-40dc-bba0-719abcbc53f9' } }
            : msg.method === 'model/list' ? { data: [{ model: 'gpt-test', displayName: 'Codex test', isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [] }], nextCursor: null }
            : {}
          stdout.write(JSON.stringify({ id: msg.id, result }) + '\n')
        }
      })
      return Object.assign(new EventEmitter(), {
        stdin,
        stdout,
        stderr: new PassThrough(),
        kill() {},
      })
    },
  }
}

test('lists packaged notification sounds and validates sound choices', () => {
  const sounds = listNotificationSounds(new URL('../terminal/sounds', import.meta.url).pathname)
  for (const category of ['done', 'attention', 'error']) {
    assert.equal(sounds[category].length, 10, `Expected 10 sounds for ${category}`)
  }
  assert.ok(sounds.done.includes('notifications/done/chime.wav'))
  assert.ok(sounds.attention.includes('notifications/attention/bell.wav'))
  assert.ok(sounds.error.includes('notifications/error/error.wav'))
  assert.equal(validSoundChoice('none'), true)
  assert.equal(validSoundChoice('notifications/done/chime.wav'), true)
  assert.equal(validSoundChoice('../chime.wav'), false)
  assert.equal(validSoundChoice('/notifications/done/chime.wav'), false)
  assert.equal(validSoundChoice('notifications/../chime.wav'), false)
  assert.equal(validSoundChoice('evil.js'), false)
})

test('WebChat emits sound events for edits, approvals, and non-cancelled failures', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'utaru-sound-chat-'))
  const state = { completeChat() {}, markChatRead() {} }
  const chats = new WebChats(fakeSandbox(directory), state)
  try {
    const info = await chats.start({ id: 'p1', provider: 'codex' }, { project: 'demo', writable: true, mode: 'new' })
    const chat = chats.get(info.id)
    chat.attach(mockClient())

    // Approval/question emits waiting.
    chat.working()
    chat.approve('req-1', { title: 'Question?' }, () => {}, () => {})
    assert.deepEqual(chat.info.soundEvent, { seq: 1, kind: 'waiting' })

    // Turn completing without file edits does not emit done.
    chat.resolved('req-1')
    chat.item('msg-1', { role: 'agent', text: 'Answer only' })
    chat.finish(true)
    assert.deepEqual(chat.info.soundEvent, { seq: 1, kind: 'waiting' })

    // Turn completing with at least one file edit emits done.
    chat.working()
    chat.item('tool-1', { role: 'tool', kind: 'edit', title: 'app.js' })
    chat.finish(true)
    assert.deepEqual(chat.info.soundEvent, { seq: 2, kind: 'done' })

    // Agent failure without user cancellation emits error.
    chat.working()
    chat.finish(false)
    assert.deepEqual(chat.info.soundEvent, { seq: 3, kind: 'error' })

    // User cancellation followed by failure does not emit a sound.
    chat.working()
    chat.act('cancel')
    chat.finish(false)
    assert.deepEqual(chat.info.soundEvent, { seq: 3, kind: 'error' })
  } finally {
    chats.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('UtaruChatSounds deduplicates background and foreground events and saves sound preferences', () => {
  const elements = new Map()
  const makeElement = id => {
    const el = {
      id,
      value: '',
      textContent: '',
      children: [],
      replaceChildren(...nodes) { this.children = nodes },
    }
    elements.set(id, el)
    return el
  }
  for (const id of [
    'sound-done', 'sound-done-volume', 'sound-done-volume-value',
    'sound-waiting', 'sound-waiting-volume', 'sound-waiting-volume-value',
    'sound-error', 'sound-error-volume', 'sound-error-volume-value',
  ]) makeElement(id)

  const prevDoc = globalThis.document
  globalThis.document = {
    getElementById: id => elements.get(id) ?? null,
    createElement: () => ({ value: '', textContent: '' }),
  }

  try {
    const played = []
    const savedPatches = []
    const sounds = globalThis.UtaruChatSounds({
      t: id => (id === 531 ? 'Off' : String(id)),
      updatePreferences: patch => savedPatches.push(patch),
      playAudio: (file, volume) => {
        played.push({ file, volume })
        return { pause() {} }
      },
    })

    sounds.setSounds({
      done: ['notifications/done/chime.wav'],
      attention: ['notifications/attention/bell.wav'],
      error: ['notifications/error/error.wav'],
    })
    sounds.applyPreferences({
      soundWorkDone: 'notifications/done/chime.wav',
      soundWorkDoneVolume: 80,
      soundNeedsInput: 'notifications/attention/bell.wav',
      soundNeedsInputVolume: 50,
      soundTaskError: 'notifications/error/error.wav',
      soundTaskErrorVolume: 100,
    })

    // Initial priming ignores pre-existing events.
    sounds.observeSessions([{ id: 's1', soundEvent: { seq: 2, kind: 'done' } }])
    assert.equal(played.length, 0)

    // Same seq via WS does not replay.
    sounds.notify({ id: 's1', soundEvent: { seq: 2, kind: 'done' } })
    assert.equal(played.length, 0)

    // New background event plays once; duplicate poll is ignored.
    sounds.observeSessions([{ id: 's1', soundEvent: { seq: 3, kind: 'waiting' } }])
    sounds.notify({ id: 's1', soundEvent: { seq: 3, kind: 'waiting' } })
    assert.deepEqual(played, [{ file: 'notifications/attention/bell.wav', volume: 0.5 }])

    // Changing selection and volume saves preferences and plays a preview.
    elements.get('sound-error-volume').value = '40'
    elements.get('sound-error-volume').onchange()
    elements.get('sound-done').value = 'none'
    elements.get('sound-done').onchange()
    sounds.observeSessions([{ id: 's2', soundEvent: { seq: 1, kind: 'done' } }])
    assert.deepEqual(played, [
      { file: 'notifications/attention/bell.wav', volume: 0.5 },
      { file: 'notifications/error/error.wav', volume: 0.4 },
    ])
    assert.deepEqual(savedPatches, [
      { soundTaskErrorVolume: 40 },
      { soundWorkDone: 'none' },
    ])
  } finally {
    globalThis.document = prevDoc
  }
})

test('State.savePreferences validates and stores sound preferences', () => {
  const directory = mkdtempSync(join(tmpdir(), 'utaru-sound-prefs-'))
  try {
    const state = new State(directory, directory, { refreshSkillsAccess: async () => {} }, { list: () => [] })
    const saved = state.savePreferences({
      soundWorkDone: 'notifications/done/chime.wav',
      soundNeedsInput: 'none',
      soundTaskError: '../bad.wav',
      soundWorkDoneVolume: 150,
      soundNeedsInputVolume: -10,
      soundTaskErrorVolume: 42.6,
    })
    assert.equal(saved.soundWorkDone, 'notifications/done/chime.wav')
    assert.equal(saved.soundNeedsInput, 'none')
    assert.equal(saved.soundTaskError, undefined)
    assert.equal(saved.soundWorkDoneVolume, 100)
    assert.equal(saved.soundNeedsInputVolume, 0)
    assert.equal(saved.soundTaskErrorVolume, 43)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
