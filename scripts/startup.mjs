import { readFileSync } from 'node:fs'
import '../terminal/ui/i18n.js'

const pages = new Map()

function startupPage(language) {
  if (!pages.has(language)) {
    const file = language === 'ru' ? 'Russian' : 'English'
    const { parseCatalog, translate } = globalThis.TerminalI18n
    const catalog = parseCatalog(readFileSync(new URL('../languages/' + file + '.ini', import.meta.url), 'utf8'))
    const message = translate(catalog, 1690).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    pages.set(language, `<!doctype html><html lang="${language}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark">
<meta http-equiv="refresh" content="5"><title>Utaru</title><main><h1>Utaru</h1><p>${message}</p></main></html>`)
  }
  return pages.get(language)
}

export function startingResponse(request, response, path) {
  response.setHeader('Retry-After', '5')
  response.setHeader('Cache-Control', 'no-store')
  if (request.method === 'GET' && path === '/') {
    response.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' })
    return response.end(startupPage(/^ru\b/i.test(request.headers['accept-language'] || '') ? 'ru' : 'en'))
  }
  response.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify({ code: 'UTR-690', message: 'Utaru is starting. Wait for data preparation to finish.' }))
}
