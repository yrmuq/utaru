(function () {
  window.UtaruAccountLogin = function ({ api, t, errorText, providerLabel, changed, refresh }) {
    const byId = id => document.getElementById(id)
    const pane = byId('login-view')
    const title = byId('login-title')
    const methods = byId('login-methods')
    const codeButton = byId('login-code')
    const oauthButton = byId('login-oauth')
    const meter = byId('login-progress')
    const message = byId('login-stage')
    const link = byId('login-link')
    const device = byId('login-device')
    const copy = byId('login-copy-code')
    const entry = byId('login-entry')
    const value = byId('login-value')
    const submit = entry.querySelector('button')
    const error = byId('login-error')
    const help = byId('login-device-help')
    const dismiss = byId('login-dismiss')
    const stages = { lookup: 520, checking: 80, bootstrap: 81, download: 82, installing: 83,
      starting: 84, ready: 521, verifying: 525, complete: 523 }
    let active

    function text(node, value) {
      if (node.textContent !== value) node.textContent = value
    }

    function render() {
      if (!active) return
      const { account, progress, busy, sending, copied } = active
      const submitted = active.submitted || progress.submitted
      const stage = progress.stage
      const codex = account.provider === 'codex'
      const grok = account.provider === 'grok'
      const retrying = stage === 'choose' || stage === 'failed'
      text(title, t(88, { name: providerLabel(account.provider) }))
      methods.hidden = !retrying
      oauthButton.hidden = !grok && account.provider !== 'antigravity'
      text(codeButton, grok ? 'Grok' : t(codex ? 527 : 250))
      text(oauthButton, grok ? 'Grok Build' : t(252))
      meter.hidden = typeof progress.percent !== 'number' || ['ready', 'complete', 'failed'].includes(stage)
      if (!meter.hidden) meter.value = progress.percent
      let label = t(stages[stage])
      if (stage === 'ready' && progress.authUrl) {
        label = submitted ? t(525) : progress.deviceCode ? t(522) : grok ? '' : t(524)
      }
      if (progress.speed && !meter.hidden) {
        const large = progress.speed >= 1024 * 1024
        const speed = new Intl.NumberFormat(document.documentElement.lang, { maximumFractionDigits: 1 })
          .format(progress.speed / (large ? 1024 * 1024 : 1024))
        label += ' · ' + t(large ? 86 : 87, { value: speed })
      }
      message.hidden = !label
      text(message, label)
      link.hidden = !progress.authUrl
      if (progress.authUrl) link.href = progress.authUrl
      else link.removeAttribute('href')
      device.hidden = !progress.deviceCode
      text(byId('login-device-code'), progress.deviceCode || '')
      copy.title = t(copied ? 43 : 526)
      copy.setAttribute('aria-label', copy.title)
      copy.toggleAttribute('data-copied', Boolean(copied))
      entry.hidden = progress.input !== 'code' || submitted
      if (entry.hidden) entry.reset()
      submit.disabled = Boolean(busy || sending)
      error.hidden = !active.error
      text(error, active.error ? errorText(active.error) : '')
      help.hidden = !codex || stage !== 'failed'
      dismiss.disabled = Boolean(busy)
    }

    function close() {
      if (!active) return
      clearTimeout(active.timer)
      clearTimeout(active.closeTimer)
      active = null
      pane.hidden = true
      entry.reset()
      link.removeAttribute('href')
      byId('login-device-code').textContent = ''
      changed()
    }

    function begin(flow) {
      if (flow.account.provider !== 'grok') return start('code')
      flow.progress = { stage: 'choose' }
      render()
    }

    async function poll(flow, opening = false) {
      try {
        const progress = await api('/profiles/' + flow.account.id + '/login')
        if (active !== flow || flow.busy) return
        if (opening && (progress.view !== 'utaru' || progress.stage === 'failed' || progress.stage === 'complete')) {
          return begin(flow)
        }
        flow.progress = progress
        flow.unconfirmed = null
        flow.error = null
        flow.failures = 0
        if (progress.stage === 'failed') flow.error = { code: progress.code }
        else if (progress.stage === 'complete') {
          flow.error = null
          void refresh()
          flow.closeTimer ??= setTimeout(() => { if (active === flow) close() }, 1500)
        } else flow.timer = setTimeout(() => void poll(flow), 550)
      } catch (failure) {
        if (active !== flow || flow.busy) return
        if (opening && failure.code === 'UTR-078') return begin(flow)
        if (flow.progress.attempt && failure.code !== 'UTR-078') {
          flow.failures = (flow.failures || 0) + 1
          if (flow.failures < 3) {
            flow.timer = setTimeout(() => void poll(flow), flow.failures * 750)
            return
          }
          flow.unconfirmed = flow.progress.attempt
        }
        flow.progress = { stage: 'failed' }
        flow.error = failure
      }
      render()
    }

    async function cancelAttempt(flow, attempt) {
      try {
        await api('/profiles/login/cancel', { profile: flow.account.id, attempt })
      } catch (error) {
        if (error.code !== 'UTR-078') throw error
      }
      flow.unconfirmed = null
    }

    async function start(loginMethod) {
      const flow = active
      if (!flow || flow.busy) return
      flow.error = null
      flow.submitted = flow.copied = false
      flow.progress = { stage: 'checking', percent: 5 }
      flow.busy = true
      flow.failures = 0
      render()
      try {
        if (flow.unconfirmed) {
          await cancelAttempt(flow, flow.unconfirmed)
          if (active !== flow) return
        }
        const { attempt } = await api('/profiles/login', { profile: flow.account.id, loginMethod, view: 'utaru' })
        if (active !== flow) return
        flow.progress.attempt = attempt
        flow.busy = false
        void poll(flow)
      } catch (failure) {
        if (active !== flow) return
        flow.busy = false
        flow.progress = { stage: 'failed' }
        flow.error = failure
      }
      render()
    }

    async function cancel() {
      const flow = active
      if (!flow || flow.busy) return
      const { attempt, stage } = flow.progress
      if (!flow.unconfirmed && (!attempt || stage === 'complete' || stage === 'failed')) return close()
      flow.busy = true
      clearTimeout(flow.timer)
      render()
      try {
        await cancelAttempt(flow, flow.unconfirmed || attempt)
        if (active === flow) close()
        await refresh()
      } catch (failure) {
        if (active !== flow) return
        if (failure.code === 'UTR-078') return close()
        flow.busy = false
        flow.error = failure
        render()
        void poll(flow)
      }
    }

    entry.onsubmit = async event => {
      event.preventDefault()
      const flow = active
      if (!flow || entry.hidden || submit.disabled) return
      const { session } = flow.progress
      const secret = value.value.trim()
      flow.sending = true
      flow.error = null
      render()
      try {
        await api('/sessions/login-code', { id: session.id, code: secret })
        entry.reset()
        flow.submitted = true
      } catch (failure) { flow.error = failure }
      flow.sending = false
      if (active === flow) render()
    }

    copy.onclick = async () => {
      const flow = active
      if (!flow?.progress.deviceCode || !await window.TerminalClipboard.copy(flow.progress.deviceCode) || active !== flow) return
      flow.copied = true
      render()
    }
    codeButton.onclick = () => void start('code')
    oauthButton.onclick = () => void start('oauth')
    dismiss.onclick = () => void cancel()
    pane.addEventListener('keydown', event => { if (event.key === 'Escape') void cancel() })

    return {
      open(account) {
        if (!account || active?.account.id === account.id) return
        if (active) {
          clearTimeout(active.timer)
          clearTimeout(active.closeTimer)
        }
        entry.reset()
        active = { account, progress: { stage: 'lookup' } }
        pane.hidden = false
        changed()
        render()
        requestAnimationFrame(() => { if (!pane.hidden && methods.hidden) title.focus() })
        void poll(active, true)
      },
      close,
      render,
      profile: () => active?.account.id,
    }
  }
})()
