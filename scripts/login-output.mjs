const terminalControl = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[()][A-Za-z0-9]/g
const codePattern = /^[A-Za-z0-9._~+/%=-]{6,2048}$/

export function accountLoginMethod(provider, view, requested) {
  if (provider === 'codex' && view === 'utaru') return 'code'
  return requested ?? (view === 'utaru' || provider !== 'antigravity' ? 'code' : 'oauth')
}

function officialUrl(provider, value) {
  if (!value || value.length > 8192) return null
  let url
  try { url = new URL(value) } catch { return null }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
  if (provider === 'codex') {
    return url.hostname === 'auth.openai.com' && url.pathname === '/codex/device' ? url : null
  }
  return url.hostname === 'accounts.google.com' ||
    (['antigravity.google', 'antigravity.google.com'].includes(url.hostname) && /\b(?:oauth|auth)\b/i.test(url.pathname)) ? url : null
}

export function loginChallenge(provider, method, capturedUrl, output) {
  const text = output.replace(terminalControl, '').replace(/\r\n?/g, '\n')
  let url = officialUrl(provider, capturedUrl)
  if (!url) {
    for (const [candidate] of text.matchAll(/https:\/\/[^\s<>│]+/g)) {
      const verified = officialUrl(provider, candidate)
      if (verified && (!url || verified.href.length > url.href.length)) url = verified
    }
  }
  if (!url) return provider === 'antigravity' && method === 'oauth' && /Select login method:\s*>\s*1\. Google OAuth(?:\s|2\.|$)/.test(text)
    ? { selectGoogle: true } : {}
  if (provider === 'codex') {
    const tail = text.slice(text.lastIndexOf(url.origin + url.pathname) + url.origin.length + url.pathname.length)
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
