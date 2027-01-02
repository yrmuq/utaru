'use strict'

window.hassLabel = (t, key) => {
  const part = key.startsWith('hass:') && key.slice(5)
  const id = { states:1820, dashboards:1821, edit:1822, automations:1823, devices:1824, restart:1825 }
  return Object.hasOwn(id, part) ? t(id[part]) : key
}

window.UtaruIntegrations = function ({ api, t, errorText, openVaultTab, confirmDelete }) {
  const id = name => document.getElementById(name)
  const settingsDialog = id('settings-dialog')
  const vaultModal = id('vault-modal')
  const modalTitle = id('vault-modal-title')
  const modalClose = id('vault-modal-close')
  const modalError = id('vault-modal-error')
  const hassForm = id('vault-hass-form')
  const mcpForm = id('integration-form')
  const sshForm = id('vault-ssh-form')
  const secretForm = id('vault-secret-form')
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
  const githubStatus = id('github-status')
  const githubAction = id('github-action')
  const githubDisconnect = id('github-disconnect')
  const checkDurationMs = 10_000
  let timer, openedFromCallback, busy = false, previousKey, vaultActive = false
  let editingMcp = null, editingSsh = null, editingSecret = null
  let checkSeq = 0
  let hassConnection, hassResult
  const authorizationLinks = new Map()
  const checks = new Map()
  const checkButtons = new Map()

  function button(label, action, extraClass = '') {
    const node = document.createElement('button')
    node.type = 'button'
    node.className = extraClass ? `action ${extraClass}` : 'action'
    node.textContent = t(label)
    node.onclick = () => void run(action)
    return node
  }

  function iconButton(glyph, label, action, extraClass = '') {
    const node = document.createElement('button')
    node.type = 'button'
    node.className = extraClass ? `icon-btn ${extraClass}` : 'icon-btn'
    node.textContent = glyph
    node.title = label
    node.setAttribute('aria-label', label)
    node.onclick = () => void run(action)
    return node
  }

  function statusCircle(kind, label) {
    const dot = document.createElement('span')
    dot.className = 'vault-status-dot'
    dot.dataset.status = kind
    if (label) dot.setAttribute('aria-label', label)
    else dot.setAttribute('aria-hidden', 'true')
    return dot
  }

  function rowActions(...buttons) {
    const group = document.createElement('div')
    group.className = 'vault-row-actions'
    group.append(...buttons)
    return group
  }

  function removeButton(name, action) {
    return iconButton('×', t(242), () => new Promise((resolve, reject) => {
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

  function editButton(action) {
    return iconButton('✎', t(597), action)
  }

  function clearCheck(key) {
    const entry = checks.get(key)
    if (!entry) return
    clearTimeout(entry.timer)
    checks.delete(key)
  }

  function clearAllChecks() {
    for (const entry of checks.values()) clearTimeout(entry.timer)
    checks.clear()
    checkButtons.clear()
  }

  function paintCheckButton(node, key) {
    const entry = checks.get(key)
    delete node.dataset.state
    node.disabled = false
    if (!entry) {
      node.textContent = '↻'
      node.title = t(612)
      node.setAttribute('aria-label', t(612))
      return
    }
    node.dataset.state = entry.state
    if (entry.state === 'checking') {
      node.disabled = true
      node.textContent = '↻'
      node.title = t(612)
      node.setAttribute('aria-label', t(612))
      return
    }
    const label = entry.state === 'ok' ? t(221) : (entry.message || t(612))
    node.title = label
    node.setAttribute('aria-label', label)
    node.replaceChildren(statusCircle(entry.state === 'ok' ? 'ok' : 'fail'))
  }

  function updateCheckButton(key) {
    const node = checkButtons.get(key)
    if (node && node.isConnected) paintCheckButton(node, key)
    if (key === 'hass:home') {
      const indicator = id('hass-row').querySelector('[data-hass-check]')
      if (indicator) indicator.replaceChildren(...hassStatus())
    }
  }

  function hassStatus() {
    if (!hassResult || checks.has('hass:home')) return []
    const label = hassResult.state === 'ok' ? t(221) : hassResult.message
    const dot = statusCircle(hassResult.state, label)
    dot.title = label
    return [dot]
  }

  async function runCheck(kind, name) {
    const key = `${kind}:${name}`
    clearCheck(key)
    const seq = ++checkSeq
    checks.set(key, { state: 'checking', seq })
    updateCheckButton(key)
    let state = 'fail'
    let message = ''
    try {
      const result = kind === 'hass' ? await api('/integrations/hass/test', {}) : await api(kind === 'ssh' ? '/integrations/ssh/test' : '/integrations/mcp/test', { name })
      state = result?.ok ? 'ok' : 'fail'
      message = result?.error || ''
    } catch (error) {
      state = 'fail'
      message = errorText(error)
    }
    if (checks.get(key)?.seq !== seq) return
    if (kind === 'hass') hassResult = { state, message }
    const expire = setTimeout(() => {
      if (checks.get(key)?.seq !== seq) return
      checks.delete(key)
      updateCheckButton(key)
    }, checkDurationMs)
    checks.set(key, { state, message, seq, timer: expire })
    updateCheckButton(key)
  }

  function checkButton(kind, name) {
    const key = `${kind}:${name}`
    const node = document.createElement('button')
    node.type = 'button'
    node.className = 'icon-btn vault-check-btn'
    checkButtons.set(key, node)
    paintCheckButton(node, key)
    node.onclick = () => { void runCheck(kind, name) }
    return node
  }

  function showError(text) {
    errorMessage.textContent = text
    errorMessage.hidden = !text
  }

  function showModalError(text) {
    modalError.textContent = text
    modalError.hidden = !text
  }

  function emptyNote(textId) {
    const note = document.createElement('div')
    note.className = 'vault-empty'
    note.textContent = t(textId)
    return note
  }

  function openFormModal(kind, titleId) {
    hassForm.hidden = kind !== 'hass'
    mcpForm.hidden = kind !== 'mcp'
    sshForm.hidden = kind !== 'ssh'
    secretForm.hidden = kind !== 'secret'
    modalTitle.textContent = t(titleId)
    showModalError('')
    if (!vaultModal.open) vaultModal.showModal()
    vaultModal.querySelector('form:not([hidden]) .dialog-scroll').scrollTop = 0
  }

  function closeVaultModal() {
    editingMcp = null
    editingSsh = null
    editingSecret = null
    mcpForm.reset()
    sshForm.reset()
    secretForm.reset()
    setKind()
    setSshAuth()
    hassForm.reset()
    hassForm.hidden = mcpForm.hidden = sshForm.hidden = secretForm.hidden = true
    showModalError('')
    if (vaultModal.open) vaultModal.close()
  }

  function updateMcpFormMode() {
    const editing = Boolean(editingMcp)
    mcpSubmit.textContent = t(editing ? 14 : 240)
    const keepHint = t(601)
    mcpForm.elements.bearer.placeholder = editing && editingMcp.hasBearer ? keepHint : ''
    mcpForm.elements.clientSecret.placeholder = editing && editingMcp.hasClientSecret ? keepHint : ''
    mcpForm.elements.env.placeholder = editing && editingMcp.hasEnv ? keepHint : '{}'
  }

  function addMcp() {
    editingMcp = null
    mcpForm.reset()
    setKind()
    updateMcpFormMode()
    openFormModal('mcp', 240)
    mcpForm.elements.name.focus()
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
    openFormModal('mcp', 598)
    mcpForm.elements.name.focus()
  }

  function updateSshFormMode() {
    const editing = Boolean(editingSsh)
    sshSubmit.textContent = t(editing ? 14 : 587)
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

  function addSsh() {
    editingSsh = null
    sshForm.reset()
    setSshAuth()
    updateSshFormMode()
    openFormModal('ssh', 587)
    sshForm.elements.name.focus()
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
    openFormModal('ssh', 599)
    sshForm.elements.host.focus()
  }

  function updateSecretFormMode() {
    const editing = Boolean(editingSecret)
    secretSubmit.textContent = t(editing ? 14 : 590)
    secretForm.elements.value.required = !editing
    secretForm.elements.value.placeholder = editing ? t(601) : ''
  }

  function addSecret() {
    editingSecret = null
    secretForm.reset()
    updateSecretFormMode()
    openFormModal('secret', 590)
    secretForm.elements.name.focus()
  }

  function editSecret(item) {
    editingSecret = item
    secretForm.elements.name.value = item.name
    secretForm.elements.value.value = ''
    secretForm.elements.description.value = item.description || ''
    updateSecretFormMode()
    openFormModal('secret', 600)
    secretForm.elements.value.focus()
  }

  function renderHass(hass) {
    const row = id('hass-row')
    const connection = hass?.connected ? hass.generation || hass.url : null
    if (hassConnection !== connection) {
      clearCheck('hass:home')
      hassResult = null
      hassConnection = connection
    }
    row.hidden = !hass
    if (!hass) return
    const open = () => {
      hassForm.reset()
      hassForm.elements.url.value = hass.url || ''
      id('hass-revoke-note').hidden = !hass.connected
      openFormModal('hass', 1814)
      hassForm.elements[hass.connected ? 'token' : 'url'].focus()
    }
    const meta = document.createElement('div')
    meta.className = 'vault-item-meta'
    const title = document.createElement('strong')
    title.textContent = t(1814)
    meta.append(title)
    if (!hass.connected) {
      row.replaceChildren(meta, button(1817, open))
      return
    }
    const url = document.createElement('span')
    url.className = 'vault-item-sub'
    url.textContent = hass.url
    meta.append(url)
    const disconnect = iconButton('×', t(223), () => {
      confirmDelete(t(1814), t(1819), async () => {
        await api('/integrations/hass/disconnect', {})
        clearCheck('hass:home')
        previousKey = undefined
        await refresh()
      })
    }, 'danger')
    const status = document.createElement('span')
    status.dataset.hassCheck = ''
    status.replaceChildren(...hassStatus())
    row.replaceChildren(meta, status, rowActions(checkButton('hass','home'), editButton(open), disconnect))
  }

  async function refresh() {
    if (!settingsDialog.open || !vaultActive) return
    const { github, hass, mcp = [], ssh = [], secrets = [] } = await api('/integrations')
    if (!settingsDialog.open || !vaultActive) return
    const key = JSON.stringify([github, hass, mcp, ssh, secrets, [...authorizationLinks], document.documentElement.lang])
    if (key === previousKey) return
    previousKey = key
    checkButtons.clear()

    renderHass(hass)
    const signingIn = github.state === 'pending'
    if (github.connected) {
      githubStatus.replaceChildren(statusCircle('ok', t(221)))
      githubStatus.hidden = false
      githubAction.hidden = true
      githubAction.classList.remove('danger')
      githubDisconnect.hidden = false
    } else if (signingIn) {
      githubStatus.textContent = t(github.code ? 224 : 261)
      githubStatus.hidden = false
      githubAction.hidden = false
      githubAction.textContent = t(313)
      githubAction.disabled = false
      githubAction.classList.add('danger')
      githubDisconnect.hidden = true
    } else {
      githubStatus.replaceChildren()
      githubStatus.hidden = true
      githubAction.hidden = false
      githubAction.textContent = t(225)
      githubAction.disabled = false
      githubAction.classList.remove('danger')
      githubDisconnect.hidden = true
    }
    githubAction.onclick = () => void run(async () => {
      if (signingIn) {
        await api('/integrations/github/cancel', {})
      } else {
        await api('/integrations/github/login', {})
        setTimeout(() => { if (!busy) void refresh().catch(() => {}) }, 1100)
      }
    })
    githubDisconnect.onclick = () => void run(async () => {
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
    const deviceCodeEl = id('github-device-code')
    id('github-device').hidden = !github.code
    if (deviceCodeEl.value !== (github.code ?? '')) {
      deviceCodeEl.value = github.code ?? ''
    }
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
        row.append(name)
        const buttons = []
        const authorization = authorizationLinks.get(item.name)
        if (item.status === 'connected') {
          buttons.push(checkButton('mcp', item.name))
        } else if (item.status === 'authorization' && authorization) {
          const link = document.createElement('a')
          link.href = authorization
          link.target = '_blank'
          link.rel = 'noopener noreferrer'
          link.textContent = t(241)
          row.append(link)
        } else if (item.kind === 'remote') {
          buttons.push(button(241, async () => {
            const result = await api('/integrations/mcp/connect', { name: item.name })
            if (result.url) authorizationLinks.set(item.name, result.url)
          }))
        }
        buttons.push(editButton(() => editMcp(item)))
        buttons.push(removeButton(item.name, async () => {
          await api('/integrations/mcp/remove', { name: item.name })
          authorizationLinks.delete(item.name)
          clearCheck(`mcp:${item.name}`)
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
          checkButton('ssh', item.name),
          editButton(() => editSsh(item)),
          removeButton(item.name, async () => {
            await api('/integrations/ssh/remove', { name: item.name })
            clearCheck(`ssh:${item.name}`)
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
          editButton(() => editSecret(item)),
          removeButton(item.name, async () => {
            await api('/integrations/secrets/remove', { name: item.name })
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

  async function submitModal(action) {
    if (busy) return
    busy = true
    showModalError('')
    try {
      const afterRefresh = await action()
      closeVaultModal()
      previousKey = undefined
      await refresh()
      afterRefresh?.()
    } catch (error) {
      showModalError(errorText(error))
    } finally {
      busy = false
    }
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
      clearAllChecks()
      closeVaultModal()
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

  id('vault-mcp-add').onclick = addMcp
  id('vault-ssh-add').onclick = addSsh
  id('vault-secret-add').onclick = addSecret
  id('vault-hass-cancel').onclick = closeVaultModal
  hassForm.onsubmit = event => {
    event.preventDefault()
    void submitModal(async () => {
      const body = Object.fromEntries(new FormData(hassForm))
      await api('/integrations/hass/connect', body)
      hassResult = null
      clearCheck('hass:home')
    })
  }
  modalClose.onclick = closeVaultModal
  mcpCancel.onclick = closeVaultModal
  sshCancel.onclick = closeVaultModal
  secretCancel.onclick = closeVaultModal
  vaultModal.addEventListener('cancel', event => { event.preventDefault(); closeVaultModal() })

  mcpForm.elements.kind.onchange = () => { setKind(); updateMcpFormMode() }
  mcpForm.onsubmit = event => {
    event.preventDefault()
    void submitModal(async () => {
      const payload = Object.fromEntries(new FormData(mcpForm))
      if (payload.kind === 'local') {
        try {
          payload.args = JSON.parse(payload.args || '[]')
          payload.env = editingMcp && !String(payload.env || '').trim() ? undefined : JSON.parse(payload.env || '{}')
        } catch { throw Object.assign(new Error(), { code: 'UTR-083' }) }
      }
      const prevName = editingMcp?.name
      if (prevName) payload.originalName = prevName
      const result = await api(prevName ? '/integrations/mcp/update' : '/integrations/mcp/add', payload)
      if (prevName && prevName !== payload.name) clearCheck(`mcp:${prevName}`)
      if (result.url) authorizationLinks.set(payload.name, result.url)
      if (result.status === 'connected') return () => { void runCheck('mcp', payload.name) }
    })
  }

  sshForm.elements.authType.onchange = setSshAuth
  sshForm.onsubmit = event => {
    event.preventDefault()
    void submitModal(async () => {
      const payload = Object.fromEntries(new FormData(sshForm))
      const prevName = editingSsh?.name
      if (prevName) payload.originalName = prevName
      const saved = await api(prevName ? '/integrations/ssh/update' : '/integrations/ssh/add', payload)
      const targetName = saved?.name || payload.name
      if (prevName && prevName !== targetName) clearCheck(`ssh:${prevName}`)
      return () => { void runCheck('ssh', targetName) }
    })
  }

  secretForm.onsubmit = event => {
    event.preventDefault()
    void submitModal(async () => {
      const payload = Object.fromEntries(new FormData(secretForm))
      if (editingSecret) payload.originalName = editingSecret.name
      await api(editingSecret ? '/integrations/secrets/update' : '/integrations/secrets/add', payload)
    })
  }

  settingsDialog.addEventListener('close', () => {
    clearInterval(timer)
    clearAllChecks()
    closeVaultModal()
  })
  id('integration-callback').value = location.origin + '/api/integrations/oauth/callback'
  const deviceCodeInput = id('github-device-code')
  const deviceCopyBtn = id('github-device-copy')
  let deviceCopyTimer
  deviceCodeInput?.addEventListener('focus', () => deviceCodeInput.select())
  deviceCopyBtn && (deviceCopyBtn.onclick = async () => {
    const value = deviceCodeInput?.value || ''
    if (!value) return
    const copied = window.TerminalClipboard?.copy
      ? await window.TerminalClipboard.copy(value, deviceCopyBtn)
      : await navigator.clipboard.writeText(value).then(() => true, () => false)
    if (!copied) return
    clearTimeout(deviceCopyTimer)
    deviceCopyBtn.dataset.copied = 'true'
    deviceCopyTimer = setTimeout(() => { delete deviceCopyBtn.dataset.copied }, 1500)
  })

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
