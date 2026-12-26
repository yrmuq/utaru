import assert from 'node:assert/strict'
import { test } from 'node:test'
import '../terminal/ui/model-label.js'

test('formats Codex and Antigravity model names into short readable labels', () => {
  const format = globalThis.UtaruModelLabel
  assert.equal(format('Gemini 4 Neon'), 'Neon 4')
  assert.equal(format('gemini-4-neon'), 'Neon 4')
  assert.equal(format('GPT-6.2-Sol'), 'Sol 6.2')
  assert.equal(format('gpt-6.2-sol'), 'Sol 6.2')
  assert.equal(format('GPT-5.3-Codex-Spark'), 'Codex Spark 5.3')
  assert.equal(format('gpt-5.1-codex-mini'), 'Codex Mini 5.1')
  assert.equal(format('Gemini 2.5 Flash Lite'), 'Flash Lite 2.5')
  assert.equal(format('gemini-3-1-pro'), 'Pro 3.1')
  assert.equal(format('Claude Sonnet 4.5'), 'Sonnet 4.5')
  assert.equal(format('claude-sonnet-4-5'), 'Sonnet 4.5')
  assert.equal(format('Claude 3.5 Sonnet'), 'Sonnet 3.5')
  assert.equal(format('GPT-5'), 'GPT 5')
  assert.equal(format('gpt-next'), 'Next')
  assert.equal(format('o3'), 'o3')
})

test('sorts models and reasoning levels from strongest at top to weakest at bottom', () => {
  const sortedModels = globalThis.UtaruSortModels([
    { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash Lite' },
    { id: 'gemini-3-flash', label: 'Gemini 3 Flash' },
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
    { id: 'gemini-3.5-pro', label: 'Gemini 3.5 Pro' },
    { id: 'gemini-3.1-pro', label: 'Gemini 3.1 Pro' },
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
  ])
  assert.deepEqual(sortedModels.map(m => m.id), [
    'gemini-4-hydrogen',
    'gemini-3.5-pro',
    'gemini-3.1-pro',
    'gemini-4-neon',
    'gemini-3-flash',
    'gemini-2.5-flash-lite',
  ])

  const sortedEfforts = globalThis.UtaruSortEfforts([
    { id: 'low', label: 'low' },
    { id: 'high', label: 'high' },
    { id: 'persistent', label: 'persistent' },
    { id: 'ultra', label: 'ultra' },
    { id: 'medium', label: 'medium' },
    { id: 'xhigh', label: 'xhigh' },
  ])
  assert.deepEqual(sortedEfforts.map(e => e.id), ['persistent', 'ultra', 'xhigh', 'high', 'medium', 'low'])
})
