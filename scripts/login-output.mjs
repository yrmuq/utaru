const ansiControl = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[([0-?]*[ -/]*([@-~]))|\x1b([()][A-Za-z0-9]|[DEM])/g
const horizontalCsi = new Set(['C', 'G'])
const verticalCsi = new Set(['A', 'B', 'D', 'E', 'F', 'H', 'J', 'd', 'f'])
const codePattern = /^[A-Za-z0-9._~+/%=-]{6,2048}$/

export function stripLoginAnsi(output) {
  return String(output || '')
    .replace(ansiControl, (_match, _csi, csiFinal, escCode) => {
      if (csiFinal) {
        if (horizontalCsi.has(csiFinal)) return ' '
        if (verticalCsi.has(csiFinal)) return '\n'
        return ''
      }
      if (escCode && ['D', 'E', 'M'].includes(escCode)) return '\n'
      return ''
    })
    .replace(/\r\n?/g, '\n')
}

export function accountLoginMethod(provider, view, requested) {
  if (provider === 'grok') return 'code'
  if (provider === 'codex' && view === 'utaru') return 'code'
  return requested ?? (view === 'utaru' || provider !== 'antigravity' ? 'code' : 'oauth')
}

function officialUrl(provider, value) {
  if (!value || value.length > 8192) return null
  let url
  try { url = new URL(value) } catch { return null }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
  if (provider === 'grok') {
    return url.hostname === 'accounts.x.ai' && url.pathname === '/oauth2/device' ? url : null
  }
  if (provider === 'codex') {
    return url.hostname === 'auth.openai.com' && url.pathname === '/codex/device' ? url : null
  }
  return url.hostname === 'accounts.google.com' ||
    (['antigravity.google', 'antigravity.google.com'].includes(url.hostname) && /\b(?:oauth|auth)\b/i.test(url.pathname)) ? url : null
}

export function loginChallenge(provider, method, capturedUrl, output) {
  const text = stripLoginAnsi(output)
  let url = officialUrl(provider, capturedUrl)
  if (!url) {
    for (const [candidate] of text.matchAll(/https:\/\/[^\s<>│─╮╯╭╰"'`]+/g)) {
      const verified = officialUrl(provider, candidate)
      if (verified && (!url || verified.href.length > url.href.length)) url = verified
    }
  }
  if (!url) return provider === 'antigravity' && method === 'oauth' && /Select login method:\s*>\s*1\. Google OAuth(?:\s|2\.|$)/.test(text)
    ? { selectGoogle: true } : {}
  if (provider === 'grok') {
    const code = url.searchParams.get('user_code') ?? /\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/.exec(text)?.[1]
    if (!code || !/^[A-Z0-9]{3,8}-?[A-Z0-9]{3,8}$/.test(code)) return {}
    const target = new URL('/oauth2/device', url.origin)
    target.searchParams.set('user_code', code)
    return { authUrl: target.href, deviceCode: code }
  }
  if (provider === 'codex') {
    const marker = url.origin + url.pathname
    const at = text.lastIndexOf(marker)
    const tail = at >= 0 ? text.slice(at + marker.length) : text
    const deviceCode = /\b([A-Z0-9]{3,8}-[A-Z0-9]{3,8})\b/.exec(tail)?.[1]
    return deviceCode ? { authUrl: url.href, deviceCode } : {}
  }
  return { authUrl: url.href, input: 'code' }
}

export function loginCode(value) {
  if (typeof value !== 'string' || value.length > 8192) return null
  let code = value.replace(/\s/g, '')
  if (/^https?:\/\//i.test(code)) {
    try {
      const candidates = new URL(code).searchParams.getAll('code')
      code = candidates.length === 1 ? candidates[0] : ''
    } catch { return null }
  }
  return codePattern.test(code) ? code : null
}
