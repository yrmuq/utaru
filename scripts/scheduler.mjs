export class MessageScheduler {
  #timer = null
  #workers = 0
  #startupCutoff = null
  #failedClaims = new Set()

  constructor({ state, webChats, openChat, intervalMs = 5_000, timeoutMs = 90_000 }) {
    this.state = state
    this.webChats = webChats
    this.openChat = openChat
    this.intervalMs = intervalMs
    this.timeoutMs = timeoutMs
  }

  start() {
    if (this.#timer) return
    this.#startupCutoff = Date.now()
    try { this.#markOverdue() }
    catch (error) { console.error('UTR-258', error.message) }
    this.#timer = setInterval(() => void this.tick(), this.intervalMs)
    this.#timer.unref()
  }

  #markOverdue() {
    if (this.#startupCutoff === null) return
    // On a storage failure, retry with the original cutoff before claiming work.
    // Messages due while the server is already running should still be delivered.
    this.state.markOverdueScheduled(this.#startupCutoff)
    this.#startupCutoff = null
  }

  stop() {
    clearInterval(this.#timer)
    this.#timer = null
  }

  notifyChat(profile, project, chat) {
    this.webChats.findByChat(profile, project, chat)?.notifyScheduledChanged()
  }

  async #deliver(item, signal) {
    let chat = this.webChats.findByChat(item.profile, item.project, item.chat)
    if (!chat) {
      const opened = await this.openChat({
        profile: item.profile, project: item.project, mode: 'resume', view: 'utaru', chat: item.chat,
      })
      signal.throwIfAborted()
      chat = this.webChats.get(opened.id)
    }
    if (!chat) throw new Error('Chat session could not be opened.')
    if (!chat.loaded && chat.ready) await chat.ready
    signal.throwIfAborted()
    await chat.enqueueScheduled({
      text: item.text, mode: item.mode, model: item.model, effort: item.effort,
      ...this.state.scheduledAssets(item.id),
    }, item.id, signal)
  }

  async #worker(now) {
    for (;;) {
      const item = this.state.claimDueScheduled(now)
      if (!item) return
      const controller = new AbortController()
      let timeout
      try {
        const deadline = new Promise((_, reject) => {
          timeout = setTimeout(() => {
            controller.abort()
            reject(new Error('Scheduled chat took too long to open.'))
          }, this.timeoutMs)
        })
        await Promise.race([this.#deliver(item, controller.signal), deadline])
        this.state.completeScheduled(item.id)
      } catch (error) {
        console.error('UTR-258', item.id, error.message)
        this.#failedClaims.add(item.id)
        this.state.failScheduled(item.id)
        this.#failedClaims.delete(item.id)
      } finally {
        clearTimeout(timeout)
        this.notifyChat(item.profile, item.project, item.chat)
        this.state.onStatusChanged?.()
        this.state.onNativeChange?.('schedule')
      }
    }
  }

  async tick(now = Date.now()) {
    try {
      this.#markOverdue()
      for (const id of this.#failedClaims) {
        this.state.failScheduled(id)
        this.#failedClaims.delete(id)
      }
      const workers = await Promise.allSettled(Array.from({ length: 4 - this.#workers }, async () => {
        this.#workers++
        try { await this.#worker(now) }
        finally { this.#workers-- }
      }))
      const failed = workers.find(result => result.status === 'rejected')
      if (failed) throw failed.reason
    } catch (error) {
      console.error('UTR-258', error.message)
    }
  }
}
