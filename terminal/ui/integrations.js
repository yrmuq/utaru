'use strict'

window.UtaruIntegrations = function ({ api, t, errorText, openVaultTab }) {
  const id = name => document.getElementById(name)
  const settingsDialog = id('settings-dialog')
  const mcpForm = id('integration-form')
  const sshForm = id('vault-ssh-form')
  const secretForm = id('vault-secret-form')
  const errorMessage = id('integration-error')
  const mcpList = id('integration-servers')
  const sshList = id('vault-ssh-list')
  const secretList = id('vault-secrets-list')
  let timer, openedFromCallback, busy = false, previousKey, vaultActive = false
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

  function emptyNote(textId) {
    const note = document.createElement('div')
    note.className = 'vault-empty'
    note.textContent = t(textId)
    return note
  }

  async function refresh() {
    if (!settingsDialog.open || !vaultActive) return
    const { github, mcp = [], ssh = [], secrets = [] } = await api('/integrations')
    if (!settingsDialog.open || !vaultActive) return
    const key = JSON.stringify([github, mcp, ssh, secrets, [...authorizationLinks], document.documentElement.lang])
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

    if (!mcp.length) {
      mcpList.replaceChildren(emptyNote(593))
    } else {
      mcpList.replaceChildren(...mcp.map(item => {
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

    if (!ssh.length) {
      sshList.replaceChildren(emptyNote(591))
    } else {
      sshList.replaceChildren(...ssh.map(item => {
        const row = document.createElement('div')
        row.className = 'integration-row'
        const meta = document.createElement('div')
        meta.className = 'vault-item-meta'
        const title = document.createElement('strong')
        title.textContent = `${item.name} · ${item.username}@${item.host}:${item.port}`
        const sub = document.createElement('span')
        sub.className = 'vault-item-sub'
        const authLabel = t(item.authType === 'key' ? 595 : 594)
        sub.textContent = item.description ? `${authLabel} · ${item.description}` : authLabel
        meta.append(title, sub)
        row.append(meta, button(242, async () => {
          await api('/integrations/ssh/remove', { name: item.name })
        }))
        return row
      }))
    }

    if (!secrets.length) {
      secretList.replaceChildren(emptyNote(592))
    } else {
      secretList.replaceChildren(...secrets.map(item => {
        const row = document.createElement('div')
        row.className = 'integration-row'
        const meta = document.createElement('div')
        meta.className = 'vault-item-meta'
        const title = document.createElement('strong')
        title.textContent = item.name
        const sub = document.createElement('span')
        sub.className = 'vault-item-sub'
        sub.textContent = item.description ? `${t(596)} · ${item.description}` : t(596)
        meta.append(title, sub)
        row.append(meta, button(242, async () => {
          await api('/integrations/secrets/remove', { name: item.name })
        }))
        return row
      }))
    }
  }

  async function run(action) {
    if (busy) return
    busy = true
    showError('')
    try { await action() } catch (error) { showError(errorText(error)) }
    try { await refresh() } catch (error) { showError(errorText(error)) }
    busy = false
  }

  function startPolling() {
    clearInterval(timer)
    if (!settingsDialog.open || !vaultActive) return
    previousKey = undefined
    showError('')
    void refresh().catch(error => showError(errorText(error)))
    timer = setInterval(() => {
      if (!busy) void refresh().catch(error => showError(errorText(error)))
    }, 2500)
  }

  function setActive(active) {
    vaultActive = Boolean(active)
    if (vaultActive) startPolling()
    else clearInterval(timer)
  }

  function setKind() {
    const local = mcpForm.elements.kind.value === 'local'
    const remoteFields = id('integration-remote')
    const localFields = id('integration-local')
    remoteFields.disabled = remoteFields.hidden = local
    localFields.disabled = localFields.hidden = !local
  }

  function setSshAuth() {
    const isKey = sshForm.elements.authType.value === 'key'
    const passBox = id('vault-ssh-password-box')
    const keyBox = id('vault-ssh-key-box')
    passBox.disabled = passBox.hidden = isKey
    keyBox.disabled = keyBox.hidden = !isKey
  }

  mcpForm.elements.kind.onchange = setKind
  mcpForm.onsubmit = event => {
    event.preventDefault()
    void run(async () => {
      const payload = Object.fromEntries(new FormData(mcpForm))
      if (payload.kind === 'local') {
        try {
          payload.args = JSON.parse(payload.args || '[]')
          payload.env = JSON.parse(payload.env || '{}')
        } catch { throw Object.assign(new Error(), { code: 'UTR-083' }) }
      }
      const result = await api('/integrations/mcp/add', payload)
      if (result.url) authorizationLinks.set(payload.name, result.url)
      mcpForm.reset()
      setKind()
      id('vault-mcp-details').open = false
    })
  }

  sshForm.elements.authType.onchange = setSshAuth
  sshForm.onsubmit = event => {
    event.preventDefault()
    void run(async () => {
      const payload = Object.fromEntries(new FormData(sshForm))
      await api('/integrations/ssh/add', payload)
      sshForm.reset()
      setSshAuth()
      id('vault-ssh-details').open = false
    })
  }

  secretForm.onsubmit = event => {
    event.preventDefault()
    void run(async () => {
      const payload = Object.fromEntries(new FormData(secretForm))
      await api('/integrations/secrets/add', payload)
      secretForm.reset()
      id('vault-secret-details').open = false
    })
  }

  settingsDialog.addEventListener('close', () => clearInterval(timer))
  id('integration-callback').value = location.origin + '/api/integrations/oauth/callback'

  return {
    setActive,
    checkCallback() {
      if (openedFromCallback) return
      const callback = new URLSearchParams(location.search).get('integrations')
      if (!callback) return
      openedFromCallback = true
      history.replaceState(null, '', location.pathname + location.hash)
      openVaultTab()
      if (callback === 'failed') showError(errorText({ code: 'UTR-087' }))
    },
  }
}
