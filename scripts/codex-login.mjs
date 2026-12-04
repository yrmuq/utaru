import { Fault } from './fault.mjs'

function parseUrl(value) {
  if (typeof value !== 'string' || value.length > 8192) return null
  let url
  try { url = new URL(value) } catch { return null }
  return url.username || url.password || url.hash ? null : url
}

function callbackUrl(value) {
  const url = parseUrl(value)
  return url?.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname) &&
    ['1455', '1457'].includes(url.port) && url.pathname === '/auth/callback' ? url : null
}

export function authorizationUrl(value) {
  const url = parseUrl(value)
  if (url?.origin !== 'https://auth.openai.com' || url.pathname !== '/oauth/authorize') return null
  return callbackUrl(url.searchParams.get('redirect_uri')) && url.searchParams.get('state') ? url : null
}

export async function forwardOAuthCallback(authUrl, value) {
  const authorization = authorizationUrl(authUrl)
  const redirect = callbackUrl(authorization?.searchParams.get('redirect_uri'))
  const callback = callbackUrl(value)
  if (!redirect || !callback || callback.origin !== redirect.origin ||
      callback.searchParams.get('state') !== authorization.searchParams.get('state') ||
      callback.searchParams.getAll('state').length !== 1 ||
      callback.searchParams.getAll('code').length !== 1 || !callback.searchParams.get('code')) {
    throw new Fault('UTR-114', 'Paste the full callback address for this Codex sign-in.')
  }
  try {
    const local = new URL(callback.href)
    local.hostname = '127.0.0.1'
    const options = { redirect: 'manual', signal: AbortSignal.timeout(30_000) }
    const response = await fetch(local, options)
    const location = response.headers.get('location')
    await response.body?.cancel()
    if (response.status !== 302 || !location) throw new Error()
    const success = new URL(location, local)
    if (success.origin === callback.origin || success.origin === local.origin) {
      if (success.pathname !== '/success') throw new Error()
      success.hostname = '127.0.0.1'
      const finished = await fetch(success, options)
      await finished.body?.cancel()
      if (!finished.ok) throw new Error()
    } else if (success.protocol !== 'https:') {
      throw new Error()
    }
  } catch {
    throw new Fault('UTR-115', 'Codex could not complete the browser sign-in. Check its terminal or start again.', 502)
  }
}
