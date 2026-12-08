'use strict'

window.UtaruIntegrations = function ({ api, t, errorText, openVaultTab, confirmDelete }) {
  const id = name => document.getElementById(name)
  const settingsDialog = id('settings-dialog')
  const mcpForm = id('integration-form')
  const sshForm = id('vault-ssh-form')
  const secretForm = id('vault-secret-form')
  const mcpDetails = id('vault-mcp-details')
  const sshDetails = id('vault-ssh-details')
  const secretDetails = id('vault-secret-details')
  const mcpSubmit = id('vault-mcp-submit')
  const mcpCancel = id('vault-mcp-cancel')
  const sshSubmit = id('vault-ssh-submit')
  const sshCancel = id('vault-ssh-cancel')
  const secretSubmit = id('vault-secret-submit')
  const secretCancel = id('vault-secret-cancel')
  const errorMessage = id('integration-error')
  const mcpList = id('integration-servers')
  const sshList = id('vault-ssh-list')
  const secretList = id('vault-secrets-list')
  let timer, openedFromCallback, busy = false, previousKey, vaultActive = false
  let editingMcp = null, editingSsh = null, editingSecret = null
  const authorizationLinks = new Map()

  function button(label, action, extraClass = '') {
    const node = document.createElement('button')
    node.type = 'button'
    node.className = extraClass ? `action ${extraClass}` : 'action'
    node.textContent = t(label)
    node.onclick = () => void run(action)
    return node
  }

  function rowActions(...buttons) {
    const group = document.createElement('div')
    group.className = 'vault-row-actions'
    group.append(...buttons)
    return group
  }

  function removeButton(name, action) {
    return button(242, () => new Promise((resolve, reject) => {
      if (!confirmDelete) return action().then(resolve, reject)
      confirmDelete(t(331, { name }), t(602), async () => {
        try {
          await action()
          previousKey = undefined
          await refresh()
          resolve()
        } catch (error) {
          reject(error)
        }
      })
      resolve()
    }), 'danger')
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

  function updateMcpFormMode() {
    const editing = Boolean(editingMcp)
    mcpDetails.querySelector(':scope > summary').textContent = t(editing ? 598 : 240)
    mcpSubmit.textContent = t(editing ? 14 : 240)
    mcpCancel.hidden = !editing
    const keepHint = t(601)
    mcpForm.elements.bearer.placeholder = editing && editingMcp.hasBearer ? keepHint : ''
    mcpForm.elements.clientSecret.placeholder = editing && editingMcp.hasClientSecret ? keepHint : ''
    mcpForm.elements.env.placeholder = editing && editingMcp.hasEnv ? keepHint : '{}'
  }

  function resetMcpForm(collapse = false) {
    editingMcp = null
    mcpForm.reset()
    setKind()
    updateMcpFormMode()
    if (collapse) mcpDetails.open = false
  }

  function editMcp(item) {
    editingMcp = item
    mcpForm.elements.name.value = item.name
    mcpForm.elements.kind.value = item.kind
    setKind()
    if (item.kind === 'remote') {
      mcpForm.elements.url.value = item.url || ''
      mcpForm.elements.bearer.value = ''
      mcpForm.elements.clientId.value = item.clientId || ''
      mcpForm.elements.clientSecret.value = ''
    } else {
      mcpForm.elements.command.value = item.command || ''
      mcpForm.elements.args.value = item.args?.length ? JSON.stringify(item.args) : ''
      mcpForm.elements.env.value = ''
    }
    updateMcpFormMode()
    mcpDetails.open = true
    mcpForm.elements.name.focus()
  }

  function updateSshFormMode() {
    const editing = Boolean(editingSsh)
    sshDetails.querySelector(':scope > summary').textContent = t(editing ? 599 : 587)
    sshSubmit.textContent = t(editing ? 14 : 587)
    sshCancel.hidden = !editing
    const sameType = Boolean(editing && editingSsh.authType === sshForm.elements.authType.value)
    const passInput = id('vault-ssh-password-box').querySelector('input[name="secret"]')
    const keyInput = id('vault-ssh-key-box').querySelector('textarea[name="secret"]')
    const passPhraseInput = id('vault-ssh-key-box').querySelector('input[name="passphrase"]')
    passInput.required = !sameType
    keyInput.required = !sameType
    const keepHint = t(601)
    passInput.placeholder = sameType && sshForm.elements.authType.value === 'password' ? keepHint : ''
    keyInput.placeholder = sameType && sshForm.elements.authType.value === 'key'
      ? keepHint : '-----BEGIN OPENSSH PRIVATE KEY-----'
    passPhraseInput.placeholder = sameType && editingSsh.hasPassphrase ? keepHint : ''
  }

  function resetSshForm(collapse = false) {
    editingSsh = null
    sshForm.reset()
    setSshAuth()
    updateSshFormMode()
    if (collapse) sshDetails.open = false
  }

  function editSsh(item) {
    editingSsh = item
    sshForm.elements.name.value = item.name
    sshForm.elements.host.value = item.host
    sshForm.elements.port.value = String(item.port ?? 22)
    sshForm.elements.username.value = item.username
    sshForm.elements.authType.value = item.authType
    id('vault-ssh-password-box').querySelector('input[name="secret"]').value = ''
    id('vault-ssh-key-box').querySelector('textarea[name="secret"]').value = ''
    id('vault-ssh-key-box').querySelector('input[name="passphrase"]').value = ''
    sshForm.elements.description.value = item.description || ''
    setSshAuth()
    updateSshFormMode()
    sshDetails.open = true
    sshForm.elements.host.focus()
  }

  function updateSecretFormMode() {
    const editing = Boolean(editingSecret)
    secretDetails.querySelector(':scope > summary').textContent = t(editing ? 600 : 590)
    secretSubmit.textContent = t(editing ? 14 : 590)
    secretCancel.hidden = !editing
    secretForm.elements.value.required = !editing
    secretForm.elements.value.placeholder = editing ? t(601) : ''
  }

  function resetSecretForm(collapse = false) {
    editingSecret = null
    secretForm.reset()
    updateSecretFormMode()
    if (collapse) secretDetails.open = false
  }

  function editSecret(item) {
    editingSecret = item
    secretForm.elements.name.value = item.name
    secretForm.elements.value.value = ''
    secretForm.elements.description.value = item.description || ''
    updateSecretFormMode()
    secretDetails.open = true
    secretForm.elements.value.focus()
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
      if (!github.connected) {
        await api('/integrations/github/login', {})
        return
      }
      if (!confirmDelete) {
        await api('/integrations/github/logout', {})
        return
      }
      confirmDelete(t(331, { name: 'GitHub' }), t(603), async () => {
        await api('/integrations/github/logout', {})
        previousKey = undefined
        await refresh()
      })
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
        const buttons = []
        const authorization = authorizationLinks.get(item.name)
        if (item.status === 'authorization' && authorization) {
          const link = document.createElement('a')
          link.href = authorization
          link.textContent = t(241)
          row.append(link)
        } else if (item.kind === 'remote' && item.status !== 'connected') {
          buttons.push(button(241, async () => {
            const result = await api('/integrations/mcp/connect', { name: item.name })
            if (result.url) authorizationLinks.set(item.name, result.url)
          }))
        }
        buttons.push(button(597, () => editMcp(item)))
        buttons.push(removeButton(item.name, async () => {
          await api('/integrations/mcp/remove', { name: item.name })
          authorizationLinks.delete(item.name)
          if (editingMcp?.name === item.name) resetMcpForm(true)
        }))
        row.append(rowActions(...buttons))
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
        row.append(meta, rowActions(
          button(597, () => editSsh(item)),
          removeButton(item.name, async () => {
            await api('/integrations/ssh/remove', { name: item.name })
            if (editingSsh?.name === item.name) resetSshForm(true)
          }),
        ))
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
        row.append(meta, rowActions(
          button(597, () => editSecret(item)),
          removeButton(item.name, async () => {
            await api('/integrations/secrets/remove', { name: item.name })
            if (editingSecret?.name === item.name) resetSecretForm(true)
          }),
        ))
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
    if (vaultActive) {
      updateMcpFormMode()
      updateSshFormMode()
      updateSecretFormMode()
      startPolling()
    } else {
      clearInterval(timer)
    }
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
    updateSshFormMode()
  }

  mcpForm.elements.kind.onchange = () => { setKind(); updateMcpFormMode() }
  mcpDetails.addEventListener('toggle', () => { if (!mcpDetails.open && editingMcp) resetMcpForm(false) })
  mcpCancel.onclick = () => resetMcpForm(true)
  mcpForm.onsubmit = event => {
    event.preventDefault()
    void run(async () => {
      const payload = Object.fromEntries(new FormData(mcpForm))
      if (payload.kind === 'local') {
        try {
          payload.args = JSON.parse(payload.args || '[]')
          payload.env = editingMcp && !String(payload.env || '').trim() ? undefined : JSON.parse(payload.env || '{}')
        } catch { throw Object.assign(new Error(), { code: 'UTR-083' }) }
      }
      if (editingMcp) payload.originalName = editingMcp.name
      const result = await api(editingMcp ? '/integrations/mcp/update' : '/integrations/mcp/add', payload)
      if (result.url) authorizationLinks.set(payload.name, result.url)
      resetMcpForm(true)
    })
  }

  sshForm.elements.authType.onchange = setSshAuth
  sshDetails.addEventListener('toggle', () => { if (!sshDetails.open && editingSsh) resetSshForm(false) })
  sshCancel.onclick = () => resetSshForm(true)
  sshForm.onsubmit = event => {
    event.preventDefault()
    void run(async () => {
      const payload = Object.fromEntries(new FormData(sshForm))
      if (editingSsh) payload.originalName = editingSsh.name
      await api(editingSsh ? '/integrations/ssh/update' : '/integrations/ssh/add', payload)
      resetSshForm(true)
    })
  }

  secretDetails.addEventListener('toggle', () => { if (!secretDetails.open && editingSecret) resetSecretForm(false) })
  secretCancel.onclick = () => resetSecretForm(true)
  secretForm.onsubmit = event => {
    event.preventDefault()
    void run(async () => {
      const payload = Object.fromEntries(new FormData(secretForm))
      if (editingSecret) payload.originalName = editingSecret.name
      await api(editingSecret ? '/integrations/secrets/update' : '/integrations/secrets/add', payload)
      resetSecretForm(true)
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
