import assert from 'node:assert/strict'
import { test } from 'node:test'
import '../terminal/ui/chat-table.js'

test('reads Markdown table headers, alignment, escaped pipes and uneven rows', () => {
  const { read } = globalThis.UtaruChatTable
  const lines = [
    'Text before the table.',
    '| Name | Value | Notes |',
    '| :--- | ---: | :---: |',
    '| **Quoted** | a\\|b | ' + '\x60c|d\x60' + ' |',
    'Short | 2',
    '| Extra | 3 | shown | ignored |',
    'Text after the table.',
  ]
  assert.deepEqual(read(lines, 1), {
    headers: ['Name', 'Value', 'Notes'], alignment: ['left', 'right', 'center'],
    rows: [['**Quoted**', 'a|b', '\x60c|d\x60'], ['Short', '2', ''], ['Extra', '3', 'shown']], end: 6,
  })
  assert.equal(read(['Name | Value', '| --- |'], 0), null)
  assert.equal(read(['Name | Value', 'Just prose'], 0), null)
})
