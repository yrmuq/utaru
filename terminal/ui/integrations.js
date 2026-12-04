'use strict'

window.UtaruIntegrations = function ({ api, t, errorText }) {
  const id = name => document.getElementById(name)
  const dialog = id('integrations-dialog')
  const trigger = id('open-integrations')
  const form = id('integration-form')
  const errorMessage = id('integration-error')
  const list = id('integration-servers')
  let timer, openedFromCallback, busy = false, previousKey
  const authorizationLinks = new Map()

  function button(label, action) {
    const node = document.createElement('button')
    node.type = 'button'
    node.className = 'action'
    node.textContent = t(label)
    node.onclick = () => void run(action)
    return node
  }

  function showError(text) {
    errorMessage.textContent = text
    errorMessage.hidden = !text
  }

  async function refresh() {
    const { github, mcp } = await api('/integrations')
    if (!dialog.open) return
    const key = JSON.stringify([github, mcp, [...authorizationLinks], document.documentElement.lang])
    if (key === previousKey) return
    previousKey = key
    const signingIn = github.state === 'pending'
    id('github-status').textContent = t(signingIn ? (github.code ? 224 : 261) : github.connected ? 221 : 222)
    const gh = id('github-action')
    gh.textContent = t(github.connected ? 223 : 225)
    gh.disabled = signingIn
    gh.onclick = () => void run(async () => {
      await api('/integrations/github/' + (github.connected ? 'logout' : 'login'), {})
    })
    id('github-device').hidden = !github.code
    id('github-device-code').textContent = github.code ?? ''
    if (github.state === 'failed' && !github.connected) {
      showError(github.error ? errorText({ code: github.error }) : t(243))
    }

    list.replaceChildren(...mcp.map(item => {
      const row = document.createElement('div')
      row.className = 'integration-row'
      const name = document.createElement('strong')
      name.textContent = item.name
      const status = document.createElement('span')
      status.textContent = t(item.status === 'connected' ? 221 : item.status === 'authorization' ? 224 : 222)
      row.append(name, status)
      const authorization = authorizationLinks.get(item.name)
      if (item.status === 'authorization' && authorization) {
        const link = document.createElement('a')
        link.href = authorization
        link.textContent = t(241)
        row.append(link)
      } else if (item.kind === 'remote' && item.status !== 'connected') {
        row.append(button(241, async () => {
          const result = await api('/integrations/mcp/connect', { name: item.name })
          if (result.url) authorizationLinks.set(item.name, result.url)
        }))
      }
      row.append(button(242, async () => {
        await api('/integrations/mcp/remove', { name: item.name })
        authorizationLinks.delete(item.name)
      }))
      return row
    }))
  }

  async function run(action) {
    if (busy) return
    busy = true
    showError('')
    try { await action() } catch (error) { showError(errorText(error)) }
    try { await refresh() } catch (error) { showError(errorText(error)) }
    busy = false
  }

  function open() {
    if (dialog.open) return
    dialog.showModal()
    previousKey = undefined
    showError('')
    void refresh().catch(error => showError(errorText(error)))
    timer = setInterval(() => {
      if (!busy) void refresh().catch(error => showError(errorText(error)))
    }, 2500)
  }

  function setKind() {
    const local = form.elements.kind.value === 'local'
    const remoteFields = id('integration-remote')
    const localFields = id('integration-local')
    remoteFields.disabled = remoteFields.hidden = local
    localFields.disabled = localFields.hidden = !local
  }

  form.elements.kind.onchange = setKind
  form.onsubmit = event => {
    event.preventDefault()
    void run(async () => {
      const payload = Object.fromEntries(new FormData(form))
      if (payload.kind === 'local') {
        try {
          payload.args = JSON.parse(payload.args || '[]')
          payload.env = JSON.parse(payload.env || '{}')
        } catch { throw Object.assign(new Error(), { code: 'UTR-083' }) }
      }
      const result = await api('/integrations/mcp/add', payload)
      if (result.url) authorizationLinks.set(payload.name, result.url)
      form.reset()
      setKind()
    })
  }
  trigger.onclick = open
  id('close-integrations').onclick = () => dialog.close()
  dialog.addEventListener('close', () => clearInterval(timer))
  id('integration-callback').value = location.origin + '/api/integrations/oauth/callback'

  return enabled => {
    trigger.hidden = !enabled
    if (!enabled || openedFromCallback) return
    const callback = new URLSearchParams(location.search).get('integrations')
    if (!callback) return
    openedFromCallback = true
    history.replaceState(null, '', location.pathname + location.hash)
    open()
    if (callback === 'failed') showError(errorText({ code: 'UTR-087' }))
  }
}
