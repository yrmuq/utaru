import { UUID } from './paths.mjs'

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
  if (provider === 'grok') return view === 'utaru' && requested === 'oauth' ? 'oauth' : 'code'
  if (provider === 'codex' && view === 'utaru') return 'code'
  return requested ?? (view === 'utaru' || provider !== 'antigravity' ? 'code' : 'oauth')
}

// Grok 2 prompts even with --device-auth. The two routes share Cursor's CLI callback.
function grokBrowserUrl(url, method) {
  if (url.hostname !== 'cursor.com' || url.hash) return false
  let query = url.searchParams
  const fields = { mode: 'login', redirectTarget: 'cli', surface: 'grok-build', supportsSelectedTeamLogin: 'true' }
  if (url.pathname === '/api/auth/login') {
    const build = method === 'oauth'
    if (query.size !== 2 || (build ? query.get('force_authkit') !== '1' : query.get('force_login') !== 'true')) return false
    const target = query.get('redirect_uri')
    if (!target?.startsWith('/loginDeepControl?') || target.includes('#')) return false
    query = new URLSearchParams(target.slice(target.indexOf('?') + 1))
    fields.signInStarted = '1'
    if (!build) fields.unified_login = '1'
  } else if (url.pathname !== '/loginDeepControl') return false
  return query.size === Object.keys(fields).length + 2 && UUID.test(query.get('uuid')) &&
    /^[\w-]{43}$/.test(query.get('challenge') ?? '') &&
    Object.entries(fields).every(([key, value]) => query.get(key) === value)
}

function officialUrl(provider, value, method) {
  if (!value || value.length > 8192) return null
  let url
  try { url = new URL(value) } catch { return null }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
  if (provider === 'grok') {
    if (grokBrowserUrl(url, method)) return url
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
  let url = officialUrl(provider, capturedUrl, method)
  if (!url) {
    for (const [candidate] of text.matchAll(/https:\/\/[^\s<>│─╮╯╭╰"'`]+/g)) {
      const verified = officialUrl(provider, candidate, method)
      if (verified && (!url || verified.href.length > url.href.length)) url = verified
    }
  }
  if (!url && provider === 'grok') {
    const menu = text.replace(/\s+/g, ' ')
    if (/Choose a sign-in method [▶>] Sign in with Grok Build Sign in with Grok Select [^|]{1,24}\| Continue Enter/.test(menu)) {
      return { selectGrok: method === 'oauth' ? '\r' : '\x1b[B\r' }
    }
    return {}
  }
  if (!url) return provider === 'antigravity' && method === 'oauth' && /Select login method:\s*>\s*1\. Google OAuth(?:\s|2\.|$)/.test(text)
    ? { selectGoogle: true } : {}
  if (provider === 'grok') {
    if (url.hostname === 'cursor.com') return { authUrl: url.href }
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
