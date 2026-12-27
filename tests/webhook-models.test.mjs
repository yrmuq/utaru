import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import test from 'node:test'
import { modelOptions, resolveWebhookModel } from '../scripts/webhook-models.mjs'

const codex = { provider: 'codex', label: 'Codex' }
const antigravity = { provider: 'antigravity', label: 'Antigravity' }
const project = 'example'
const sandbox = {
  spawnCli(profile, args, options) {
    assert.equal(profile, codex)
    assert.equal(args[0], 'app-server')
    assert.ok(options.project === project || options.project === undefined)
    return spawn(process.execPath, ['--input-type=module', '-e', `
      import { createInterface } from 'node:readline'
      const model = (model, ...levels) => ({
        model, displayName: model.toUpperCase(), supportedReasoningEfforts: levels.map(reasoningEffort => ({ reasoningEffort })),
      })
      for await (const line of createInterface({ input: process.stdin })) {
        const { id, method, params } = JSON.parse(line)
        if (id === undefined) continue
        let result = {}
        if (method === 'model/list') {
          result = params.cursor === 'next'
            ? { data: [model('gpt-6.10-sol', 'high'), model('gpt-7-sol', 'low'), {model:'internal', hidden:true}], nextCursor: null }
            : { data: [model('gpt-6.9-sol', 'high'), model('gpt-6.9-astra', 'high')], nextCursor: 'next' }
        }
        console.log(JSON.stringify({ id, result }))
      }
    `], { stdio: ['pipe', 'pipe', 'inherit'] })
  },
  async runCli(profile, args, options) {
    assert.equal(profile, antigravity)
    assert.deepEqual(args, ['models'])
    assert.equal(options.project, project)
    return { stdout: [
      'gemini-9-neon-high      Gemini 9 Neon (High)',
      'gemini-11-neon-medium   Gemini 11 Neon (Medium)',
      'gemini-10-neon-high     Gemini 10 Neon (High)',
      'claude-sonnet-5-5-max   Claude Sonnet 5.5 (Max)',
    ].join('\n') }
  },
}

test('bot catalog reads visible Codex names and supported effort levels from all pages', async () => {
  const models = await modelOptions(sandbox, codex)
  assert.deepEqual(models.map(m => m.id), ['gpt-6.9-sol', 'gpt-6.9-astra', 'gpt-6.10-sol', 'gpt-7-sol'])
  assert.deepEqual(models.at(-1), { id: 'gpt-7-sol', label: 'GPT-7-SOL', efforts: ['low'] })
  await assert.rejects(modelOptions({}, codex), { code: 'UTR-117' })
})

test('resolves ordered model families using account catalog versions and reasoning', async () => {
  const options = { project, model: ['sol', 'neon'], effort: 'high' }
  assert.deepEqual(await resolveWebhookModel(sandbox, codex, options), {
    model: 'gpt-6.10-sol', effort: 'high', reasoning: 'high',
  })
  assert.deepEqual(await resolveWebhookModel(sandbox, antigravity, options), {
    model: 'gemini-10-neon-high', effort: null, reasoning: 'high',
  })
  assert.deepEqual(await resolveWebhookModel(sandbox, antigravity, {
    ...options, model: ['neon', 'sonnet'], effort: 'max',
  }), { model: 'claude-sonnet-5-5-max', effort: null, reasoning: 'max' })
  assert.deepEqual(await resolveWebhookModel(sandbox, antigravity, { ...options, model: 'gemini-9-neon-high' }), {
    model: 'gemini-9-neon-high', effort: null, reasoning: 'high',
  })
  await assert.rejects(resolveWebhookModel(sandbox, antigravity, { ...options, model: 'gemini-11-neon-medium' }), {
    code: 'UTR-118',
  })
})
