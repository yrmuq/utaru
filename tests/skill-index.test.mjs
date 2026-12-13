import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { skillIndex } from '../scripts/skill-index.mjs'

test('indexes nested shared skills by YAML name and ignores links and malformed files', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'shared-skills-'))
  chmodSync(dir, 0o755)
  const nested = join(dir, 'group', 'folder')
  mkdirSync(nested, { recursive: true })
  const file = join(nested, 'SKILL.md')
  writeFileSync(file, '---\nname: "Friendly name"\n---\ntext')
  writeFileSync(join(dir, 'group', 'SKILL.md'), '---\nname: [\n---')
  symlinkSync(file, join(dir, 'SKILL.md'))
  const index = skillIndex(dir)
  t.after(() => { index.close(); rmSync(dir, { recursive: true, force: true }) })
  assert.deepEqual(await index.list(), [{ name: 'Friendly name', path: file }])
  writeFileSync(file, '---\nname: updated\n---')
  for (let i = 0; i < 40 && (await index.list())[0]?.name !== 'updated'; i++) await sleep(50)
  assert.equal((await index.list())[0].name, 'updated')
})
