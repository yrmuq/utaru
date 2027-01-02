import { CodexRPC } from './codex-rpc.mjs'
import { Fault } from './fault.mjs'

export const modelPattern = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/
const antigravityEfforts = ['low', 'medium', 'high', 'xhigh', 'max']
const grokEfforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const reasoningEfforts = [...antigravityEfforts, 'none', 'minimal', 'ultra']
const variantPattern = new RegExp(`-(${antigravityEfforts.join('|')})$`)
const versionOrder = new Intl.Collator('en', { numeric: true })

export function supportsReasoning(provider, value) {
  if (provider === 'grok') return grokEfforts.includes(value)
  return (provider === 'codex' ? reasoningEfforts : antigravityEfforts).includes(value)
}

export function antigravityModelVariant(id) {
  return { base: id.replace(variantPattern, ''), variant: variantPattern.exec(id)?.[1] ?? null }
}

function familyOf(id) {
  const gptOrGemini = /^(?:gpt|gemini)-(\d+(?:[.-]\d+)*)-([a-z][a-z-]*)$/.exec(id)
  if (gptOrGemini) return { family: gptOrGemini[2], version: gptOrGemini[1].replaceAll('-', '.') }
  const claude = /^claude-([a-z]+)-(\d+(?:[.-]\d+)*)(?:-thinking)?$/.exec(id)
  if (claude) return { family: claude[1], version: claude[2].replaceAll('-', '.') }
  const grok = /^grok-(\d+(?:[.-]\d+)*)(-[a-z][a-z-]*)?$/.exec(id)
  if (grok) return { family: 'grok' + (grok[2] ?? ''), version: grok[1].replaceAll('-', '.') }
  return { family: null, version: '' }
}

async function codexCatalog(sandbox, profile, project) {
  const rpc = new CodexRPC(sandbox, profile, { project })
  try {
    await rpc.ready
    const models = []
    const cursors = new Set()
    let cursor = null
    do {
      const { data, nextCursor } = await rpc.request('model/list', { cursor, limit: 100 })
      for (const { model, displayName, hidden, supportedReasoningEfforts } of data) {
        if (typeof model !== 'string' || !modelPattern.test(model)) continue
        models.push({ id: model, label: displayName || model, hidden, base: model, ...familyOf(model), variant: null,
          efforts: (supportedReasoningEfforts ?? []).map(option => option.reasoningEffort) })
      }
      cursor = nextCursor
      if (cursors.has(cursor)) throw new Error('Repeated Codex model cursor.')
      cursors.add(cursor)
    } while (cursor)
    return models
  } finally {
    await rpc.close()
  }
}

async function antigravityCatalog(sandbox, profile, project) {
  const { stdout } = await sandbox.runCli(profile, ['models'], { project })
  return stdout.split('\n').flatMap(line => {
    const [id, title] = line.trim().split(/ {2,}|\t+/)
    if (!modelPattern.test(id)) return []
    const { variant, base } = antigravityModelVariant(id)
    const label = variant ? title?.replace(/\s+\(?(?:low|medium|high|xhigh|max)\)?$/i, '') : title
    return [{ id, label: label || base, base, ...familyOf(base), variant, efforts: variant ? [variant] : [] }]
  })
}

export function grokCatalog(text) {
  // The model list is account-specific. Do not offer a beta or a paid model by assumption.
  const entries = new Map()
  const lines = text.replace(/\x1b\[[\d;]*m/g, '').split(/\r?\n/)
  const start = lines.findIndex(line => /^\s*Available models:\s*$/i.test(line))
  if (start < 0 || lines.some(line => /you are not authenticated/i.test(line))) return []
  for (const line of lines.slice(start + 1)) {
    const row = /^\s*(?:[*•-]\s+)?([a-z0-9][a-z0-9._:@/-]*)(?:\s+(.*))?$/i.exec(line)
    if (!row || !modelPattern.test(row[1]) || row[1].endsWith(':')) continue
    const id = row[1]
    const label = row[2]?.replace(/\(default\)/ig, '').replace(/^[-–—]\s*/, '').trim() || id
    entries.set(id, { id, label, base: id, ...familyOf(id), variant: null,
      efforts: /^grok-/i.test(id) ? [...grokEfforts] : [] })
  }
  return [...entries.values()]
}

async function readCatalog(sandbox, profile, project) {
  try {
    if (profile.provider === 'grok') {
      const { stdout } = await sandbox.runCli(profile, ['models'], { project })
      return grokCatalog(stdout)
    }
    return profile.provider === 'codex' ? await codexCatalog(sandbox, profile, project) :
      await antigravityCatalog(sandbox, profile, project)
  } catch {
    throw new Fault('UTR-117', `Could not read the model catalog for account "${profile.label}".`)
  }
}

export async function modelOptions(sandbox, profile) {
  const groups = new Map()
  for (const { base, label, hidden, efforts } of await readCatalog(sandbox, profile)) {
    if (hidden) continue
    if (!groups.has(base)) groups.set(base, { id: base, label, efforts: [] })
    const group = groups.get(base)
    for (const level of efforts) {
      if (supportsReasoning(profile.provider, level) && !group.efforts.includes(level)) group.efforts.push(level)
    }
  }
  return [...groups.values()]
}

export async function resolveWebhookModel(sandbox, profile, { project, model, effort }) {
  if (model === null) return { model, effort, reasoning: effort }
  const candidates = Array.isArray(model) ? model : [model]
  const catalog = await readCatalog(sandbox, profile, project)
  for (const candidate of candidates) {
    const matches = catalog.filter(row => (row.id === candidate || row.base === candidate || row.family === candidate) &&
      (effort === null || row.efforts.includes(effort)))
    matches.sort((a, b) => versionOrder.compare(b.version, a.version) ||
      Number(b.id === candidate) - Number(a.id === candidate) ||
      Number(b.variant === 'high') - Number(a.variant === 'high') ||
      Number(b.variant === 'medium') - Number(a.variant === 'medium'))
    const selected = matches[0]
    if (selected) {
      return { model: selected.id, effort: selected.variant ? null : effort, reasoning: selected.variant ?? effort }
    }
  }

  const level = effort === null ? '' : ` with ${effort} reasoning`
  throw new Fault('UTR-118', `No requested model${level} is available for account "${profile.label}" (${profile.provider}): ${candidates.join(', ')}.`)
}
