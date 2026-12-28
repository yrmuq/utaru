import { readFileSync } from 'node:fs'
import '../terminal/ui/i18n.js'

import { importStatus } from './builds.mjs'

const catalogs = new Map()
const phases = { scan: 1743, copy: 1744, verify: 1745, done: 1746, error: 1747, failed: 1747 }
const kinds = { cache: 1755, tools: 1756, gradle: 1757, cargo: 1757, appimage: 1757 }
const duration = s => [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
  .map(part => String(part).padStart(2, '0')).join(':')

function startupPage(language, progress) {
  const { parseCatalog, translate } = globalThis.TerminalI18n
  if (!catalogs.has(language)) {
    const file = language === 'ru' ? 'Russian' : 'English'
    catalogs.set(language, parseCatalog(readFileSync(new URL('../languages/' + file + '.ini', import.meta.url), 'utf8')))
  }
  const t = (id, vars) => translate(catalogs.get(language), id, vars).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  let details = ''
  if (progress) {
    const p = importStatus(progress)
    const mib = n => (n / 1048576).toFixed(1)
    const count = p.phase === 'scan' ? t(1748, p) : t(1749, { bytes: mib(p.bytes), total: mib(p.totalBytes) })
    const eta = p.eta ? t(1751, { time: duration(p.eta) }) : t(1753)
    const title = t(phases[p.phase]) + (p.kind ? ' · ' + t(kinds[p.kind]) : '')
    details = `<section><strong>${title}</strong> ${p.percent === null ? '' : p.percent + '%'}
      <progress max="100" ${p.percent === null ? '' : 'value="' + p.percent + '"'}></progress>
      <p>${count}</p><p>${t(1752, p)}</p><p>${t(1750, { time: duration(p.elapsed) })} · ${eta}</p></section>`
  }
  return `<!doctype html><html lang="${language}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark">
<meta http-equiv="refresh" content="5"><title>Utaru</title>
<style>body{font:1rem/1.5 system-ui;margin:0}main{max-width:31rem;margin:10vh auto;padding:1.5rem}
section{padding:1.25rem;border-radius:1rem;background:#8882;font-variant-numeric:tabular-nums}
p{margin:.5rem 0}progress{width:100%;display:block;accent-color:#568d79;margin-top:.75rem}</style>
<main><h1>Utaru</h1>${details}<p>${t(1690)}</p></main></html>`
}

export function startingResponse(request, response, path, progress) {
  response.setHeader('Retry-After', '5')
  response.setHeader('Cache-Control', 'no-store')
  if (request.method === 'GET' && path === '/') {
    response.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' })
    return response.end(startupPage(/^ru\b/i.test(request.headers['accept-language'] || '') ? 'ru' : 'en', progress))
  }
  response.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify({ code: 'UTR-690', message: 'Utaru is starting. Wait for data preparation to finish.' }))
}
