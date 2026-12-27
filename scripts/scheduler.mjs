export class MessageScheduler {
  #timer = null
  #running = false

  constructor({ state, webChats, openChat, intervalMs = 5_000 }) {
    this.state = state
    this.webChats = webChats
    this.openChat = openChat
    this.intervalMs = intervalMs
  }

  start() {
    this.state.markOverdueScheduled()
    if (this.#timer) return
    this.#timer = setInterval(() => void this.tick(), this.intervalMs)
    this.#timer.unref()
  }

  stop() {
    clearInterval(this.#timer)
    this.#timer = null
  }

  notifyChat(profile, project, chat) {
    this.webChats.findByChat(profile, project, chat)?.notifyScheduledChanged()
  }

  async tick(now = Date.now()) {
    if (this.#running) return
    this.#running = true
    try {
      const due = this.state.claimDueScheduled(now)
      for (const item of due) {
        try {
          let chat = this.webChats.findByChat(item.profile, item.project, item.chat)
          if (!chat) {
            const opened = await this.openChat({
              profile: item.profile,
              project: item.project,
              mode: 'resume',
              view: 'utaru',
              chat: item.chat,
            })
            chat = this.webChats.get(opened.id)
          }
          if (!chat) throw new Error('Chat session could not be opened.')
          if (!chat.loaded && chat.ready) await chat.ready
          await chat.enqueueScheduled({
            text: item.text,
            mode: item.mode,
            model: item.model,
            effort: item.effort,
            ...this.state.scheduledAssets(item.id),
          })
          this.state.completeScheduled(item.id)
          chat.notifyScheduledChanged()
          this.state.onStatusChanged?.()
        } catch (error) {
          console.error('UTR-258', item.id, error.message)
          this.state.failScheduled(item.id)
          this.notifyChat(item.profile, item.project, item.chat)
        } finally {
          this.state.onNativeChange?.('schedule')
        }
      }
    } finally {
      this.#running = false
    }
  }
}
