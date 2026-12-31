'use strict'

const byId = id => document.getElementById(id)
const layout = byId('sidebar-scroll')
const workspace = byId('terminal-view')
const terminalPane = byId('terminal-pane')
const terminalAuth = byId('terminal-auth')
const chatTheme = window.UtaruChatTheme
const fontButton = byId('font')
const fontMenu = byId('font-menu')
const chatDensityPreference = byId('chat-density-preference')
const chatDensityMenu = byId('chat-density-menu')
const sidebar = byId('sidebar')
const languageButton = byId('language')
const languageMenu = byId('language-menu')
const interfaceScaleSelect = byId('interface-scale')
const interfaceScaleMenu = byId('interface-scale-menu')
const soundDoneMenu = byId('sound-done-menu')
const soundWaitingMenu = byId('sound-waiting-menu')
const soundErrorMenu = byId('sound-error-menu')
const scaleChoices = ['80', '90', '100', '110', '120', '130', '150']
const chatViewValue = 'utaru'
let chatDensityValue = 'compact'
let languageValue = localStorage.getItem('utaru.language') || 'auto'
let interfaceScaleValue = scaleChoices.includes(localStorage.getItem('utaru.interfaceScale')) ? localStorage.getItem('utaru.interfaceScale') : '100'
const topbar = byId('topbar')
const brandLogo = byId('brand-logo')
const chatSplitLayout = byId('chat-split-layout')
const webChatPane = byId('web-chat')
const webChatEdit = byId('web-chat-edit')
const headerHeightInput = byId('header-height')
const logoSizeInput = byId('brand-logo-size')
const dialog = byId('dialog')
const dialogClose = byId('dialog-close')
const dialogCancel = byId('dialog-cancel')
const dialogSave = byId('dialog-save')
const sidebarModeBtn = byId('sidebar-title')
const sidebarModeLabel = byId('sidebar-mode-label')
const sidebarModeMenu = byId('sidebar-mode-menu')
const sidebarModeChats = byId('sidebar-mode-chats')
const sidebarModeProjects = byId('sidebar-mode-projects')
const githubRepoFilterBtn = byId('github-repo-filter')
const githubRepoFilterMenu = byId('github-repo-filter-menu')
const addButton = byId('new-account')
const addMenu = byId('add-menu')
const accountMenu = byId('account-menu')
const listMenu = byId('list-menu')
const projectMenu = byId('project-menu')
const projectRemoteToggle = byId('project-remote-toggle')
const projectRemoteLink = byId('project-remote-link')
const settingsButton = byId('open-settings')
const settingsDialog = byId('settings-dialog')
const settingsHandle = byId('settings-dialog-handle')
const settingsBody = byId('settings-dialog-body')
const settingsTabMain = byId('settings-tab-main')
const settingsTabVault = byId('settings-tab-vault')
const settingsTabSecurity = byId('settings-tab-security')
const settingsTabNotifications = byId('settings-tab-notifications')
const settingsTabData = byId('settings-tab-data')
const settingsTabUpdates = byId('settings-tab-updates')
const settingsTabAbout = byId('settings-tab-about')
const settingsTabDev = byId('settings-tab-dev')
const settingsPanelMain = byId('settings-panel-main')
const settingsPanelVault = byId('settings-panel-vault')
const settingsPanelSecurity = byId('settings-panel-security')
const settingsPanelNotifications = byId('settings-panel-notifications')
const settingsPanelData = byId('settings-panel-data')
const settingsPanelUpdates = byId('settings-panel-updates')
const settingsPanelAbout = byId('settings-panel-about')
const settingsPanelDev = byId('settings-panel-dev')
const settingsClose = byId('settings-dialog-close')
const devInputs = [...settingsPanelDev.querySelectorAll('input[name]')]
const activeSessionTools = byId('active-session-tools')
const activeSessionBotActions = byId('active-session-bot-actions')
const webChatCommandList = byId('web-chat-command-list')
const webChatMode = byId('web-chat-mode')
const webChatModeList = byId('web-chat-mode-list')
const webChatAttach = byId('web-chat-attach')
const webChatAddList = byId('web-chat-add-list')
const webChatSkillsTrigger = byId('web-chat-skills-trigger')
const webChatSkillsList = byId('web-chat-skills-list')
const webChatModel = byId('web-chat-model')
const webChatModelList = byId('web-chat-model-list')
const webChatEffortTrigger = byId('web-chat-effort-trigger')
const webChatEffortList = byId('web-chat-effort-list')
const webChatSummaryTrigger = byId('web-chat-summary-trigger')
const webChatSummaryList = byId('web-chat-summary-list')
const scheduleModeBtn = byId('schedule-mode-btn')
const scheduleModeList = byId('schedule-mode-list')
const scheduleModelBtn = byId('schedule-model-btn')
const scheduleModelList = byId('schedule-model-list')
const scheduleEffortTrigger = byId('schedule-effort-trigger')
const scheduleEffortList = byId('schedule-effort-list')
const chatSearchToggle = byId('chat-search-toggle')
const chatSearchBar = byId('chat-search-bar')
const chatSearchInput = byId('chat-search-input')
const chatSearchClear = byId('chat-search-clear')
const projectDiffDialog = byId('project-diff-dialog')
const agyStorageDialog = byId('agy-storage-dialog')
const chatStatusInfoBtn = byId('chat-status-info')
const chatStatusDialog = byId('chat-status-dialog')
const orchestratorDialog = byId('orchestrator-dialog')
const voiceEngineSelect = byId('voice-engine')
const voiceCustomFields = byId('voice-custom-fields')
const voiceUrlInput = byId('voice-url')
const voiceModelInput = byId('voice-model')
const voiceLanguageInput = byId('voice-language')
const voiceApiKeyInput = byId('voice-api-key')
const voiceSaveBtn = byId('voice-save')
let voiceConfig = { engine: 'browser', url: '', model: 'whisper-1', language: '', hasApiKey: false }
let orchestratorProfileId = ''
const statusText = byId('status-text')
const copyStatusButton = byId('copy-status')
const usageStrip = byId('usage-strip')
const usageIssuePopover = byId('usage-issue-popover')
const usageIssueCopy = copyStatusButton.cloneNode(true)
usageIssueCopy.id = 'usage-issue-copy'
usageIssueCopy.hidden = false
usageIssuePopover.prepend(usageIssueCopy)
const usageIssueRetry = byId('usage-issue-retry')
const usagePolicy = import('/ui/usage-policy.js').catch(() => null)
const dark = matchMedia('(prefers-color-scheme: dark)')
const narrow = matchMedia('(max-width: 680px)')
const coarse = matchMedia('(pointer: coarse)')
const expanded = new Set(JSON.parse(localStorage.getItem('utaru.expanded') || '[]'))
const archives = new Set()
const quotas = new Map()
const quotaRequests = new Map()
let openUsageIssue, usageIssueTimer, usageReadyTimer
let sessionToolsExpanded = false
let sessionToolsSessionId = null
let expandedChatActions = null
const providerColors = { antigravity: '#3B82F6', codex: '#10A37F' }
let snapshot = { profiles: [], projects: [], projectLists: [], pending: [], unavailable: [], sessions: [], jobs: [], remote: [], releases: [] }
let english, russianCatalog, catalog, languageRequest = 0
let active, terminal, fit, socket, reconnect, drag, snapshotKey, dialogAction
let socketPingTimer, socketPongTimer, socketSyncTimer
let disposeTerminalAuth, authPositionFrame, terminalScreen
let switchingChat, pendingChatSwitch
localStorage.removeItem('utaru.chatViewOverrides')
const chatNativeFallback = new Set()
let pollRequested = false
let loading = false
let statePollTimer
let statusMessage, statusError
let sidebarWidth = Number(localStorage.getItem('utaru.sidebarWidth')) || 306
let sidebarOpen = (localStorage.getItem('utaru.sidebarOpen') ?? String(!narrow.matches)) === 'true'
const previousHeaderInset = Number(localStorage.getItem('utaru.headerHeight'))
let preferredHeaderHeight = localStorage.getItem('utaru.headerHeightPx') ??
  (previousHeaderInset >= 1 && previousHeaderInset <= 18 ? 54 + 2 * (previousHeaderInset - 7) : headerHeightInput.defaultValue)
let preferenceTimer, savingPreferences, preferenceDraft = {}, preferenceLoaded = false
let font = localStorage.getItem('utaru.font') || ''
let fontSize = Math.max(8, Math.min(32, Number(localStorage.getItem('utaru.fontSize')) || 15))
let fontFace, fontRequest = 0, fontSelection = 0, appliedFont = '', previewFontName = null, availableFonts = []
const fontFaces = new Map()
let selectedAccount
let selectedList
let selectedProject
let chatSearchQuery = ''
let chatSearchOpen = false
const remoteRequests = new Set()
let accountDrag
let listDrag
let projectDropTarget
let showAllChats = localStorage.getItem('utaru.showAllChats') === 'true'
const themeButton = byId('theme')
const themeMenu = byId('theme-menu')
const themeLightRow = byId('theme-light-row')
const themeLightButton = byId('theme-light')
const themeLightMenu = byId('theme-light-menu')
const themeDarkRow = byId('theme-dark-row')
const themeDarkButton = byId('theme-dark')
const themeDarkMenu = byId('theme-dark-menu')
const accountThemes = new Map()
const themeReads = new Map()
const themeWrites = new Set()
let themeCatalog = {}, themeOptionsKey, themeLightOptionsKey, themeDarkOptionsKey, themePreview = null
let globalTheme = localStorage.getItem('utaru.theme') || 'auto'
const lastChatThemeKey = 'utaru.lastChatTheme'
let lastChatTheme = readLastChatTheme()
let rememberedUtaruTheme = chatTheme.initialTheme
let rememberedUtaruLightTheme = chatTheme.initialLightTheme || 'light'
let rememberedUtaruDarkTheme = chatTheme.initialDarkTheme || 'dark'
let builtInChatThemes, customChatThemes, appearanceRequest = 0, appearanceDemo

function readLastChatTheme() {
  try {
    const saved = JSON.parse(localStorage.getItem(lastChatThemeKey))
    if (!saved || !['dark', 'light'].includes(saved.mode)) return null
    const { palette } = saved
    if (palette === null || (Array.isArray(palette) && palette.length === 3 &&
        palette.every(color => typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)))) return saved
  } catch { /* Ignore a malformed browser preference. */ }
  return null
}

function t(id, vars) {
  const language = catalog?.entries[id] ? catalog : english
  return window.TerminalI18n.translate(language, id, vars)
}
window.terminalText = t

function element(tag, className = '', label = '') {
  const node = document.createElement(tag)
  node.className = className
  node.textContent = label
  return node
}

function control(symbol, title, action, className = 'icon-btn', label = title) {
  const node = element('button', className, symbol)
  node.type = 'button'
  node.title = title
  node.setAttribute('aria-label', label)
  node.addEventListener('click', action)
  return node
}

function interfaceScale() {
  return Number(interfaceScaleValue) / 100
}

function applyInterfaceScale() {
  document.documentElement.style.setProperty('--interface-scale', interfaceScale())
  applyHeaderHeight()
  positionSettingsPopovers()
  if (typeof webChat !== 'undefined') webChat.sizeDock()
}

function settingNumber(input, value) {
  const parsed = Number(value)
  const number = value !== '' && Number.isFinite(parsed) ? parsed : Number(input.defaultValue)
  return Math.round(Math.max(Number(input.min), Math.min(Number(input.max), number)))
}

function applyHeaderHeight() {
  // Shrinking the live header even for one layout pass clamps the transcript's scrollTop.
  const style = getComputedStyle(topbar)
  const inset = ['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth']
    .reduce((sum, prop) => sum + parseFloat(style[prop]), 0)
  const content = Math.max(...Array.from(topbar.children, el => el.getBoundingClientRect().height))
  headerHeightInput.min = Math.max(34, Math.ceil(content / interfaceScale() + inset))
  const height = settingNumber(headerHeightInput, preferredHeaderHeight)
  topbar.style.setProperty('--header-height', height + 'px')
  if (document.activeElement !== headerHeightInput) headerHeightInput.value = height
  return height
}

function devValue(input, value) {
  if (input.type === 'checkbox') return value === true || value === 'true'
  const parsed = Number(value)
  const number = value !== '' && Number.isFinite(parsed) ? Math.round(parsed) : Number(input.defaultValue)
  const min = input === headerHeightInput ? 34 : Number(input.min || Number.MIN_SAFE_INTEGER)
  return Math.max(min, Math.min(Number(input.max || Number.MAX_SAFE_INTEGER), number))
}

function setChatDimension(input, value) {
  const target = input.id.includes('-padding-') ? chatSplitLayout : webChatPane
  target.style.setProperty('--' + input.id, value + (input.id.endsWith('-width') ? '%' : 'px'))
}

function applyDevPreferences(values) {
  let resizeHeader = false
  for (const input of devInputs) {
    if (!Object.hasOwn(values, input.name)) continue
    const reset = values[input.name] === null
    const fallback = input.type === 'checkbox' ? input.defaultChecked : input.defaultValue
    const value = devValue(input, reset ? fallback : values[input.name])
    if (reset) localStorage.removeItem('utaru.' + input.name)
    else localStorage.setItem('utaru.' + input.name, String(value))
    if (input.type === 'checkbox') input.checked = value
    else {
      input.value = value
      if (input === headerHeightInput) {
        preferredHeaderHeight = value
        resizeHeader = true
      } else if (input === logoSizeInput) {
        topbar.style.setProperty('--brand-logo-size', value + 'px')
        resizeHeader = true
      } else {
        setChatDimension(input, value)
      }
    }
  }
  if (resizeHeader) applyHeaderHeight()
  if (typeof webChat !== 'undefined') {
    webChat.fitDraft()
    webChat.sizeDock()
  }
  const modifiedDevCount = devInputs.filter(input =>
    input.type === 'checkbox'
      ? input.checked !== input.defaultChecked
      : Number(input.value) !== Number(input.defaultValue)
  ).length
  settingsTabDev.classList.toggle('is-dev-modified', modifiedDevCount > 0)
  const devBadge = byId('settings-dev-badge')
  if (devBadge) {
    devBadge.hidden = modifiedDevCount === 0
    devBadge.textContent = modifiedDevCount > 0 ? String(modifiedDevCount) : ''
  }
}

function setSidebarWidth(width) {
  sidebarWidth = Math.max(200, Math.min(560, Math.round(width)))
  document.documentElement.style.setProperty('--sidebar-w', sidebarWidth + 'px')
}

function status(message, error = false) {
  statusMessage = message
  statusError = error
  renderStatus()
}

function renderStatus() {
  const text = statusMessage?.() ?? ''
  if (statusText.textContent !== text) delete copyStatusButton.dataset.copied
  statusText.textContent = text
  byId('status').dataset.error = String(statusError)
  byId('status').hidden = !text
  copyStatusButton.hidden = !statusError || !text
}

function errorText(error) {
  if (!error.code) return t(13)
  const message = t(window.TerminalI18n.errorId(error.code)) || error.message
  return `${error.code} · ${message}${error.detail ? ` (${error.detail})` : ''}`
}

function report(error) {
  if (error.code === 'UTR-020') void refresh()
  status(() => errorText(error), true)
}

async function api(path, body, signal) {
  const response = await fetch('/api' + path, body === undefined ? { signal } : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  })
  const value = await response.json()
  if (response.status === 401 && value.code === 'UTR-006' && !path.startsWith('/auth/')) {
    authUi?.requireLogin()
  }
  if (!response.ok) throw Object.assign(new Error(value.message), { code: value.code, detail: value.detail })
  return value
}

// Only retry startup reads. Never replay a login, setup or chat request.
async function startupRead(url, attempts = 6) {
  for (let delay = 1000; ; delay = Math.min(delay * 2, 10_000)) {
    let response
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(15_000), cache: 'no-store' })
      if (response.ok) return await response.text()
    } catch (error) {
      if (!(error instanceof TypeError) && !['TimeoutError', 'NetworkError'].includes(error.name)) throw error
    }
    if (--attempts <= 0 || (response && !response.ok && ![408, 429, 500, 502, 503, 504].includes(response.status))) {
      throw new Error('Could not connect to Utaru.')
    }
    await new Promise(resolve => setTimeout(resolve, delay))
  }
}

const authUi = window.UtaruAuthUi({
  t, api, errorText, startupRead,
  onLanguage: value => {
    languageValue = value
    languagePicker.select(value)
    localStorage.setItem('utaru.language', value)
    void applyLanguage().catch(report)
  },
  onSignedOut: () => {
    stopStorage()
    stopCare()
    showDiskWarning(null)
    storageReading = null
    storageResult.replaceChildren()
    storageSpace.hidden = true
    setSidebarMode('chats')
    botUi.close(true)
    splitChat?.close()
    clearTimeout(statePollTimer)
    clearSocketTimers()
    clearTimeout(reconnect)
    socket?.close()
    socket = null
    if (settingsDialog.open) settingsDialog.close()
    snapshotKey = ''
  },
  onAuthenticated: async () => {
    await Promise.all([loadAppearance(), loadThemeCatalog(), loadVoiceConfig(), refresh()])
    if (authUi.isAuthenticated() && activeSession() && !socket) reconnectActiveSocket()
  },
})

let pendingDeepLink = (() => {
  const params = new URLSearchParams(location.search)
  const project = params.get('project') || ''
  const chat = params.get('chat') || ''
  const profileId = params.get('profile') || ''
  return project || chat ? { project, chat, profile: profileId } : null
})()

function handleDeepLink() {
  if (!pendingDeepLink) return
  const target = pendingDeepLink
  pendingDeepLink = null
  try { history.replaceState(null, '', location.pathname) } catch {}
  if (!target.project) return
  expanded.add(target.project)
  saveExpanded()
  render()
  const live = snapshot.sessions.find(s => s.project === target.project && (!target.chat || s.chat === target.chat))
  if (live) {
    selectSavedChat(live)
    return
  }
  if (target.chat) {
    const bot = snapshot.bots?.find(b => b.id === target.chat || b.tabs?.includes(target.chat))
    if (bot) return botUi.open(bot.id, bot.id === target.chat ? undefined : target.chat)
    const project = snapshot.projects.find(p => p.name === target.project)
    const saved = project?.chats?.find(c => c.id === target.chat && (!target.profile || c.profile === target.profile))
    const ownerId = saved?.profile || target.profile || project?.profile
    if (ownerId) {
      void start({ profile: ownerId, project: target.project, chat: target.chat, mode: 'resume' })
    }
  }
}

const integrationsUi = window.UtaruIntegrations({
  api, t, errorText,
  openVaultTab: () => openSettingsDialog('vault'),
  confirmDelete: (title, message, action) => ask(title, [element('p', '', message)], action, { main: t(29), danger: true }),
})
const proxyPanel = byId('settings-panel-proxy')
const proxyTab = byId('settings-tab-proxy')
const proxyUi = window.UtaruProxy({ api, t, errorText, element, control, root: proxyPanel })
const projectsUi = window.UtaruGitHubProjects({
  api, t, errorText, element, control,
  renderApp: render,
  openVault: () => openSettingsDialog('vault'),
  onSelect: () => { if (narrow.matches) setSidebar(false) },
})
function setSidebarMode(mode) {
  const projects = mode === 'projects'
  sidebarModeLabel.dataset.text = projects ? '8' : '1178'
  sidebarModeLabel.textContent = t(projects ? 8 : 1178)
  sidebarModeChats.setAttribute('aria-checked', String(!projects))
  sidebarModeProjects.setAttribute('aria-checked', String(projects))
  layout.hidden = projects
  byId('chat-filter').hidden = projects
  chatSearchToggle.hidden = projects
  chatSearchBar.hidden = projects || !chatSearchOpen
  addButton.hidden = projects
  githubRepoFilterBtn.hidden = !projects
  sidebarModeMenu.hidePopover()
  githubRepoFilterMenu.hidePopover()
  addMenu.hidePopover()
  if (projects) projectsUi.enter()
  else projectsUi.leave()
  render()
  sendChatViewing()
}
const pluginUi = window.UtaruPlugins({ api, t, errorText, element, control })
const skillPanel = byId('settings-panel-skills')
const skillTab = byId('settings-tab-skills')
const globalSkills = pluginUi.panel(skillPanel, null, null, 'skills')
const pluginPanel = byId('settings-panel-plugins')
const pluginTab = byId('settings-tab-plugins')
const globalPlugins = pluginUi.panel(pluginPanel)
const botUi = window.UtaruBots({
  pluginUi,
  api, t, report, errorText, element, control, activityDot, refresh, render,
  state: () => snapshot, quota: id => quotas.get(id),
  activate: () => {
    if (selectSession(null) === false) return false
    if (narrow.matches) setSidebar(false)
  },
})
byId('build-days').onchange = event => {
  const buildDays = Number(event.target.value)
  snapshot.preferences.buildDays = buildDays
  updatePreferences({ buildDays })
}
byId('cache-days').onchange = event => {
  const cacheDays = Number(event.target.value)
  snapshot.preferences.cacheDays = cacheDays
  updatePreferences({ cacheDays })
}
byId('subagent-days').onchange = event => {
  const subagentDays = Number(event.target.value)
  snapshot.preferences.subagentDays = subagentDays
  updatePreferences({ subagentDays })
}
const policyUi = window.UtaruPolicy({ api,t,report,element,control,state:() => snapshot,refresh,plugins:pluginUi,
  go(event,live) {
    if (event.bot) return botUi.open(event.bot,event.task)
    if (live) return selectSavedChat(live)
    pendingDeepLink = event
    handleDeepLink()
  },
})
byId('bot-layout').onchange = event => {
  const botLayout = event.target.value
  snapshot.preferences.botLayout = botLayout
  updatePreferences({ botLayout })
  render()
}
const chatSounds = window.UtaruChatSounds({ t, updatePreferences, positionMenu: positionAppearanceMenu })
const accountLogin = window.UtaruAccountLogin({ api, t, errorText, providerLabel,
  changed: () => { render(); sendChatViewing() }, refresh })
const webChat = window.UtaruWebChat({ api, t, report, errorText, activityDot,
  switchToCli: () => appearanceDemo ? closeAppearanceDemo() : void switchChat('cli'),
  initialDensity: chatDensityValue,
  viewing: () => chatVisible(webChatPane),
  serverChanged: () => void refresh(),
  onSoundEvent: session => chatSounds.notify(session),
  onOpenDiff: project => void openProjectDiff(project),
  getVoiceConfig: () => voiceConfig,
  onOpenFork: async ({ chat, profile: ownerId, project, text }, source) => {
    const started = await api('/sessions/start', {
      profile: ownerId, project, view: 'utaru',
      mode: chat ? 'resume' : 'new',
      ...(chat ? { chat } : {}),
    })
    if (started.view !== 'utaru') throw Object.assign(new Error(t(1679)), { code: 'UTR-679' })
    if (text) await api('/chat/prompt', { id: started.id, text, files: [], skills: [] })
    if (active === source) showSession(started)
    await refresh()
  } })
const splitChat = window.UtaruSplitChat({
  pane: byId('split-chat-pane'),
  resizer: byId('split-resizer'),
  t, api, report, activityDot, avatar:owner=>avatar(owner?.id ? profile(owner.id) || owner : owner),
  getTitle: session => sessionLabel(session, true),
  getScale: interfaceScale,
  onPromote: id => selectSession(id),
  viewing: chatVisible,
  onClose: () => { render(); webChat.sizeDock() },
})

async function refresh() {
  if (loading) {
    pollRequested = true
    return
  }
  clearTimeout(statePollTimer)
  loading = true
  try {
    const next = await api('/state', undefined, AbortSignal.timeout(30_000))
    if (!authUi.isAuthenticated()) return
    const key = JSON.stringify(next)
    if (key !== snapshotKey) {
      snapshotKey = key
      const previous = snapshot
      snapshot = next
      showDiskWarning(next.diskWarning)
      if (previous.storageGeneration !== next.storageGeneration) storageReading = null
      document.querySelector('.contour-proxy').dataset.phase = next.proxyPhase || 'off'
      if (previous.usageGeneration !== next.usageGeneration) {
        quotas.clear()
        quotaRequests.clear()
        closeUsageIssue()
      }
      applyPreferences(next.preferences)
      chatSounds.observeSessions(next.sessions)
      refreshUsage(previous)
      render()
      maybePromptStartupRecovery(next)
      syncActiveWebChat(next)
    } else {
      refreshUsage(snapshot)
      syncActiveWebChat(snapshot)
    }
    handleDeepLink()
  } catch (error) {
    if (error.code === 'UTR-006') return
    if (error instanceof TypeError) refreshUsage(snapshot)
    report(error)
  } finally {
    loading = false
    if (!authUi.isAuthenticated()) return
    if (pollRequested) {
      pollRequested = false
      void refresh()
    } else {
      statePollTimer = setTimeout(refresh, snapshot.releases.some(release => release.updating) ? 1000 : 4500)
    }
  }
}

function providerLabel(provider) {
  return provider === 'antigravity' ? 'Antigravity' : 'Codex'
}

function profile(id) {
  return snapshot.profiles.find(item => item.id === id)
}

function badge(account) {
  const node = element('span', 'badge', account ? providerLabel(account.provider)[0] : '·')
  if (account) {
    node.dataset.provider = account.provider
    node.title = `${providerLabel(account.provider)} · ${account.label}`
  }
  node.setAttribute('aria-hidden', 'true')
  return node
}

function listBadge(emoji = null) {
  if (emoji) {
    const node = element('span', 'badge list-badge emoji-badge', emoji)
    node.setAttribute('aria-hidden', 'true')
    return node
  }
  const node = element('span', 'badge list-badge')
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 12 12')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', 'M2 3h8M2 6h8M2 9h6')
  path.setAttribute('fill', 'none')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', '1.4')
  path.setAttribute('stroke-linecap', 'round')
  svg.append(path)
  node.append(svg)
  node.setAttribute('aria-hidden', 'true')
  return node
}

function avatar(account) {
  if (!account) return badge(account)
  if (!account.avatar) account={...account,avatar:'👤'}
  const node = element('span', 'avatar emoji-avatar', account.avatar)
  node.setAttribute('aria-hidden', 'true')
  return node
}

function updatePreferences(patch) {
  Object.assign(preferenceDraft, patch)
  clearTimeout(preferenceTimer)
  preferenceTimer = setTimeout(async () => {
    preferenceTimer = null
    if (savingPreferences) {
      updatePreferences({})
      return
    }
    const sent = preferenceDraft
    preferenceDraft = {}
    savingPreferences = true
    try { await api('/preferences', sent) } catch (error) { report(error) }
    finally { savingPreferences = false }
  }, 240)
}

function applyPreferences(prefs = {}) {
  byId('build-days').value = preferenceDraft.buildDays ?? prefs.buildDays ?? 7
  byId('cache-days').value = preferenceDraft.cacheDays ?? prefs.cacheDays ?? 7
  byId('subagent-days').value = prefs.subagentDays ?? 2
  byId('bot-layout').value = prefs.botLayout || 'vertical'
  if (preferenceTimer || savingPreferences || byId('sidebar-resizer').classList.contains('dragging')) return
  if (Array.isArray(prefs.expanded)) {
    expanded.clear()
    for (const project of prefs.expanded) expanded.add(project)
    localStorage.setItem('utaru.expanded', JSON.stringify([...expanded]))
  }
  if (Number.isFinite(prefs.sidebarWidth)) {
    setSidebarWidth(prefs.sidebarWidth)
    localStorage.setItem('utaru.sidebarWidth', String(sidebarWidth))
  }
  if (typeof prefs.sidebarOpen === 'boolean' && !narrow.matches) {
    if (prefs.sidebarOpen !== sidebarOpen) setSidebar(prefs.sidebarOpen, false)
    localStorage.setItem('utaru.sidebarOpen', String(sidebarOpen))
  }
  if (typeof prefs.showAllChats === 'boolean') {
    showAllChats = prefs.showAllChats
    localStorage.setItem('utaru.showAllChats', String(showAllChats))
    byId('chat-filter')?.setAttribute('aria-pressed', String(showAllChats))
  }
  if (isValidUtaruTheme(prefs.chatTheme)) {
    rememberUtaruTheme(prefs.chatTheme)
  }
  if (isValidUtaruThemeChoice(prefs.chatThemeLight)) {
    rememberUtaruLightTheme(prefs.chatThemeLight)
  }
  if (isValidUtaruThemeChoice(prefs.chatThemeDark)) {
    rememberUtaruDarkTheme(prefs.chatThemeDark)
  }
  if (['full', 'compact', 'minimal'].includes(prefs.chatDensity)) {
    chatDensityValue = prefs.chatDensity
    chatDensityPicker.select(chatDensityValue)
    webChat.setDensity(prefs.chatDensity)
  }
  applyDevPreferences(prefs)
  chatSounds.applyPreferences(prefs)
  if (!preferenceLoaded) {
    preferenceLoaded = true
    const saved = {}
    if (prefs.expanded === undefined && localStorage.getItem('utaru.expanded')) saved.expanded = [...expanded]
    if (prefs.sidebarWidth === undefined && localStorage.getItem('utaru.sidebarWidth')) saved.sidebarWidth = sidebarWidth
    if (prefs.sidebarOpen === undefined && localStorage.getItem('utaru.sidebarOpen')) saved.sidebarOpen = sidebarOpen
    for (const [key, value] of Object.entries(legacyDevPreferences)) {
      if (prefs[key] === undefined) saved[key] = value
    }
    if (Object.keys(saved).length) updatePreferences(saved)
  }
}

async function loadQuota(account, force = false) {
  if (quotaRequests.has(account.id)) return
  const request = Symbol()
  quotaRequests.set(account.id, request)
  const old = quotas.get(account.id)
  try {
    const data = await api('/usage/' + account.id + (force ? '?refresh=1' : ''), undefined, AbortSignal.timeout(35_000))
    if (quotaRequests.get(account.id) === request) quotas.set(account.id, data)
  } catch (error) {
    const policy = await usagePolicy
    const issue = error instanceof TypeError || ['TimeoutError', 'NetworkError'].includes(error.name) ? 'network' :
      error instanceof SyntaxError ? 'invalid-response' : 'unknown'
    const failure = policy?.usageFailure(old, issue) ?? { at: Date.now(), issue, unavailable: true, retryAt: Date.now() + 60_000 }
    if (quotaRequests.get(account.id) === request) quotas.set(account.id, { ...failure, windows: old?.windows ?? [] })
  } finally {
    if (quotaRequests.get(account.id) === request) {
      quotaRequests.delete(account.id)
      renderUsage()
    }
  }
}

function refreshUsage(previous) {
  const now = Date.now()
  const priorVersion = previous !== snapshot && previous.releases?.find(row => row.provider === 'antigravity')?.current
  const updated = priorVersion && snapshot.releases?.some(row =>
    row.provider === 'antigravity' && row.current && row.current !== priorVersion)
  for (const profile of snapshot.profiles) {
    if (updated && profile.provider === 'antigravity') {
      quotaRequests.delete(profile.id)
      void loadQuota(profile)
      continue
    }
    if (profile.provider === 'codex' && profile.signedIn === false) {
      quotas.delete(profile.id)
      quotaRequests.delete(profile.id)
      continue
    }
    const quota = quotas.get(profile.id)
    if (quota?.unavailable) {
      const signedIn = ['setup', 'auth'].includes(quota.issue) && profile.signedIn && previous.profiles.some(account => account.id === profile.id && !account.signedIn)
      if (signedIn || (!quota.manualOnly && quota.issue !== 'setup' && quota.retryAt != null && now >= quota.retryAt)) void loadQuota(profile)
      continue
    }
    const finished = previous !== snapshot && (previous.sessions.some(session => session.profile === profile.id &&
      ['working', 'waiting'].includes(session.status) && snapshot.sessions.find(next => next.id === session.id)?.status === 'idle') ||
      (previous.jobs?.some(job => job.profile === profile.id) && !snapshot.jobs.some(job => job.profile === profile.id)))
    const reset = quota?.windows.some(window => window.resetAt && quota.at < window.resetAt && window.resetAt <= now)
    if (finished || reset || !quota || now - quota.at >= 300_000) void loadQuota(profile, Boolean(finished))
  }
}

function recoverQuota(account) {
  const quota = quotas.get(account.id)
  if (quota?.manualOnly && quota.issue !== 'unknown' && Date.now() >= quota.retryAt) void loadQuota(account, true)
}

function recoverVisibleQuotas() {
  if (document.visibilityState === 'visible') snapshot.profiles.forEach(recoverQuota)
}

const usageIssueLabels = { flags: 265, auth: 268, 'rate-limit': 269, service: 270, 'no-quota': 271, 'invalid-response': 272, network: 1682, 'cli-empty': 1742 }

function positionUsageIssue() {
  const anchor = [...usageStrip.querySelectorAll('[data-usage-issue]')].find(
    (button) => button.dataset.usageIssue === openUsageIssue?.id,
  )
  if (!anchor) return closeUsageIssue()
  const quota = quotas.get(openUsageIssue.id)
  const text = t(usageIssueLabels[quota?.issue] ?? 267)
  byId('usage-issue-text').textContent = text
  const detail = byId('usage-issue-detail')
  if (detail) {
    detail.textContent = quota?.detail || ''
    detail.hidden = !quota?.detail
  }
  byId('usage-issue-link').hidden = quota?.issue !== 'flags'
  usageIssuePopover.setAttribute('aria-label', text)
  usageIssueRetry.hidden = quota?.retryAt === null
  usageIssueRetry.disabled = quotaRequests.has(openUsageIssue.id) || quota?.retryAt > Date.now()
  usageIssueRetry.textContent = t(54)
  let next = byId('usage-next-time')
  if (!next) {
    next = element('p', '')
    next.id = 'usage-next-time'
    usageIssueRetry.before(next)
  }
  next.textContent = quotaRetryText(quota)
  next.hidden = false
  const stale = document.querySelector('#usage-last-values') || element('p', '')
  if (!stale.id) {
    stale.id = 'usage-last-values'
    next.before(stale)
  }
  stale.hidden = !quota?.windows?.length
  if (!stale.hidden)
    stale.textContent = t(1730) + ' · ' + quota.windows.map((w) => w.label + ' ' + w.remaining + '%').join(' · ')
  const scale = interfaceScale()
  const bounds = anchor.closest('.usage-card').getBoundingClientRect()
  usageIssuePopover.style.maxWidth = `${Math.min(340, (innerWidth - 16) / scale)}px`
  if (narrow.matches) return centerPopover(usageIssuePopover)
  const width = usageIssuePopover.getBoundingClientRect().width
  usageIssuePopover.dataset.from = 'top'
  const left = Math.max(8, Math.min(bounds.right - width, innerWidth - width - 8))
  usageIssuePopover.style.left = `${left / scale}px`
  usageIssuePopover.style.top = `${(bounds.bottom + 5) / scale}px`
}

function closeUsageIssue() {
  clearTimeout(usageIssueTimer)
  delete usageIssueCopy.dataset.copied
  usageStrip.querySelector('[aria-expanded="true"]')?.setAttribute('aria-expanded', 'false')
  usageIssuePopover.hidePopover()
  openUsageIssue = null
}

function hideUsageIssueSoon() {
  clearTimeout(usageIssueTimer)
  if (!openUsageIssue?.pinned) usageIssueTimer = setTimeout(closeUsageIssue, 190)
}

function usageIssueButton(account, issue) {
  const text = t(usageIssueLabels[issue] ?? 267)
  const show = pinned => {
    if (openUsageIssue?.pinned && !pinned) return
    closeUsageIssue()
    openUsageIssue = { id: account.id, pinned }
    button.setAttribute('aria-expanded', 'true')
    usageIssuePopover.showPopover()
    positionUsageIssue()
  }
  const button = control(issue === 'flags' ? '!' : '?', text, () => {
    if (openUsageIssue?.id === account.id && openUsageIssue.pinned) closeUsageIssue()
    else show(true)
  }, 'icon-btn usage-action usage-issue')
  button.removeAttribute('title')
  button.dataset.usageIssue = account.id
  button.dataset.severity = issue === 'flags' ? 'error' : 'warning'
  button.setAttribute('aria-controls', usageIssuePopover.id)
  button.setAttribute('aria-expanded', String(openUsageIssue?.id === account.id))
  button.addEventListener('pointerenter', event => {
    if (event.pointerType !== 'mouse') return
    clearTimeout(usageIssueTimer)
    show(false)
  })
  button.addEventListener('pointerleave', event => {
    if (event.pointerType === 'mouse') hideUsageIssueSoon()
  })
  button.addEventListener('blur', event => {
    if (!usageIssuePopover.contains(event.relatedTarget)) hideUsageIssueSoon()
  })
  return button
}

function resetTime(value) {
  const minutes = Math.max(0, Math.ceil((value - Date.now()) / 60_000))
  if (minutes >= 1440) return t(71, { days: Math.floor(minutes / 1440), hours: Math.floor(minutes / 60) % 24 })
  if (minutes >= 60) return t(72, { hours: Math.floor(minutes / 60), minutes: String(minutes % 60).padStart(2,"0") })
  return t(73, { minutes })
}

function quotaRetryText(data) {
  if (data?.retryAt === null) return t(1739)
  if (!Number.isFinite(data?.retryAt) || data.retryAt <= Date.now()) return data?.manualOnly ? t(1731) : t(1732)
  const time = new Date(data.retryAt).toLocaleTimeString(document.documentElement.lang, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
  return t(data.manualOnly ? 1740 : 1729, { time })
}
function renderUsage() {
  clearTimeout(usageReadyTimer)
  const now = Date.now()
  let nextReady = Infinity
  usageStrip.hidden = !snapshot.profiles.length
  const cards = snapshot.profiles.map((account) => {
    const data = quotas.get(account.id)
    const needsLogin = account.signedIn === false && (account.provider === 'codex' ||
      (data?.signedIn === false && ['auth', 'setup'].includes(data.issue)))
    const card = needsLogin
      ? control('', t(88, { name: account.label }), () => chooseLogin(account), 'usage-card')
      : data?.unavailable
        ? element('div', 'usage-card')
        : control(
            '',
            `${providerLabel(account.provider)} · ${account.label} · ${t(54)}`,
            () => void updateCardQuota(account),
            'usage-card',
          )
    if (!data?.unavailable) card.removeAttribute('title')
    card.dataset.usageAccount = account.id
    card.style.setProperty('--provider', account.accent ?? providerColors[account.provider])
    if (!needsLogin && !data?.unavailable) {
      attachUsageReset(card, account)
    } else if (data?.unavailable && !needsLogin) {
      card.tabIndex = 0
      card.setAttribute('role', 'group')
      const retry = (event) => {
        if (!event.target.closest('button')) void updateCardQuota(account)
      }
      card.addEventListener('click', retry)
      card.addEventListener('keydown', (e) => {
        if (e.target === card && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          retry(e)
        }
      })
    }
    const identity = element('span', 'usage-identity')
    identity.append(
      avatar(account),
      element('span', 'usage-name', account.label),
      element('small', 'provider-label', providerLabel(account.provider)),
    )
    const badge = identity.querySelector('.badge[data-provider]')
    if (badge) badge.innerHTML = UtaruLayout.icon(account.provider === 'codex' ? 'codex' : 'spark', 16)
    card.append(identity)
    if (!needsLogin && (data?.unavailable || data?.issue)) {
      card.classList.add('limits-problem')
      if (data.retryAt > now) nextReady = Math.min(nextReady, data.retryAt)
      const issue = usageIssueButton(account, data.issue || 'unknown')
      const retry = control('', t(54), () => void updateCardQuota(account), 'icon-btn usage-action usage-reload')
      retry.innerHTML = UtaruLayout.icon('refresh', 15)
      retry.disabled = quotaRequests.has(account.id) || data.retryAt > now
      retry.hidden = data.retryAt === null
      const details = element('span', 'limits-issue-label')
      const stale = Boolean(data.windows?.length)
      details.append(element('strong', '', t(stale ? 752 : 1733)), element('small', '', quotaRetryText(data)))
      card.append(details, issue, retry)
      if (!stale) return card
      card.dataset.stale = ''
    }
    const windows = data?.windows ?? []
    const weeklyEmpty = windows.some(
      (w) => /(?:w|d)$|^weekly$/i.test(String(w.label ?? '').trim()) && w.remaining <= 0,
    )
    const meters = element('span', 'usage-meters')
    for (const window of windows) {
      const meter = element('span', 'usage-meter')
      const head = element('span', 'usage-meter-label')
      const duration = /^(\d+)([hwdm])$/.exec(window.label ?? '')
      const label = duration
        ? t({ h: 382, w: 383, d: 394, m: 395 }[duration[2]], { count: duration[1] })
        : window.label || t(53)
      head.append(
        element('span', '', label.replace(/^(\d+)([а-яa-z])$/, '$1 $2')),
        element('strong', '', window.remaining + '%'),
      )
      const track = element('span', 'usage-track')
      const level = element('span', 'usage-level')
      const isShort = /(?:h|m)$/i.test(String(window.label ?? '').trim())
      level.style.width = (weeklyEmpty && isShort ? 0 : window.remaining) + '%'
      track.append(level)
      meter.append(head, track)
      if (window.resetAt) meter.append(element('span', 'usage-reset', resetTime(window.resetAt)))
      meters.append(meter)
    }
    if (!meters.childElementCount)
      meters.append(element('span', 'usage-unavailable', needsLogin ? t(37) : data ? t(52) : '…'))
    card.append(meters)
    return card
  })
  const activeCard = document.activeElement?.closest('[data-usage-account]')?.dataset.usageAccount
  usageStrip.replaceChildren(...cards)
  applyHeaderHeight()
  const target = cards.find((card) => card.dataset.usageAccount === activeCard)
  const focus = target?.querySelector('button') ?? target
  focus?.focus({ preventScroll: true })
  if (openUsageIssue) positionUsageIssue()
  if (Number.isFinite(nextReady)) usageReadyTimer = setTimeout(renderUsage, Math.max(0, nextReady - Date.now()))
}

async function updateCardQuota(account) {
  if (quotaRequests.has(account.id)) return
  const previous = quotas.get(account.id)
  if (previous?.unavailable && (previous.retryAt === null || previous.retryAt > Date.now())) {
    const issue = [...usageStrip.querySelectorAll('[data-usage-issue]')].find(
      (button) => button.dataset.usageIssue === account.id,
    )
    if (!openUsageIssue?.pinned) issue?.click()
    return
  }
  await loadQuota(account, true)
  const updated = quotas.get(account.id)
  if (!updated) return
  if (updated.unavailable) {
    const button = [...usageStrip.querySelectorAll('[data-usage-issue]')].find(
      (e) => e.dataset.usageIssue === account.id,
    )
    if (button && !openUsageIssue?.pinned) button.click()
  } else UtaruLayout.usageNotice(account.id)
}

function attachUsageReset(card, account) {
  card.setAttribute('aria-keyshortcuts', 'Shift+Enter')
  card.setAttribute('aria-label', (card.getAttribute('aria-label') || '') + ' · ' + t(289))
}
function openCardReset(id) {
  const account = profile(id),
    data = quotas.get(id)
  if (!account || account.signedIn === false || data?.unavailable || dialog.open) return false
  const count =
    account.provider === 'codex' && Number.isSafeInteger(data?.availableResets)
      ? Math.max(0, data.availableResets)
      : 0
  showUsageReset(account, count)
  return true
}
;(() => {
  let hold = null,
    suppress = null
  const stop = () => {
    clearTimeout(hold?.timer)
    hold = null
  }
  const target = (e) => e.target.closest('button.usage-card[aria-keyshortcuts]')
  usageStrip.addEventListener('pointerdown', (e) => {
    stop()
    suppress = null
    const card = target(e)
    if (!card || e.button !== 0 || !e.isPrimary) return
    const id = card.dataset.usageAccount
    hold = {
      pointer: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      id,
      timer: setTimeout(() => {
        stop()
        if (openCardReset(id)) suppress = id
      }, 650),
    }
  })
  usageStrip.addEventListener('pointermove', (e) => {
    if (hold && (hold.pointer !== e.pointerId || Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 8)) stop()
  })
  for (const name of ['pointerup', 'pointercancel', 'pointerleave', 'scroll'])
    usageStrip.addEventListener(name, stop)
  window.addEventListener('blur', stop)
  document.addEventListener('visibilitychange', stop)
  usageStrip.addEventListener('contextmenu', (e) => {
    if (hold || suppress) e.preventDefault()
  })
  usageStrip.addEventListener(
    'click',
    (e) => {
      if (suppress && e.detail && target(e)?.dataset.usageAccount === suppress) {
        e.preventDefault()
        e.stopImmediatePropagation()
      }
      suppress = null
    },
    true,
  )
  usageStrip.addEventListener('keydown', (e) => {
    const card = target(e)
    if (card && !e.repeat && e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault()
      openCardReset(card.dataset.usageAccount)
    }
  })
})()

function resetRequestId() {
  if (crypto.randomUUID) return crypto.randomUUID()
  const numbers = crypto.getRandomValues(new Uint16Array(8))
  numbers[3] = (numbers[3] & 0x0fff) | 0x4000
  numbers[4] = (numbers[4] & 0x3fff) | 0x8000
  const [a, b, c, d, e, f, g, h] = Array.from(numbers, part => part.toString(16).padStart(4, '0'))
  return `${a}${b}-${c}-${d}-${e}-${f}${g}${h}`
}

function showUsageReset(account, count) {
  const use = control(t(285), t(285), () => {
    ask(t(285), [element('p', '', t(286, { name: account.label }))],
      () => redeemUsageReset(account), { main: t(287), danger: true })
    byId('dialog-cancel').focus()
  }, 'action primary')
  use.disabled = count === 0
  const remaining = new Intl.NumberFormat(document.documentElement.lang).format(count)
  ask(t(283, { name: account.label }), [element('p', '', t(284, { count: remaining })), use], null, { main: null })
}

async function redeemUsageReset(account) {
  const storageKey = 'utaru.usageReset.' + account.id
  const idempotencyKey = sessionStorage.getItem(storageKey) ?? resetRequestId()
  sessionStorage.setItem(storageKey, idempotencyKey)
  const cancel = byId('dialog-cancel')
  const keepOpen = event => event.preventDefault()
  cancel.disabled = true
  dialog.addEventListener('cancel', keepOpen)
  try {
    let response
    try { response = await api('/usage/' + account.id + '/reset', { idempotencyKey }) }
    catch (error) {
      if (error.code) throw error
      throw Object.assign(error, { code: 'UTR-182' })
    }
    sessionStorage.removeItem(storageKey)
    quotaRequests.delete(account.id)
    quotas.set(account.id, response.usage)
    renderUsage()
    if (response.outcome === 'noCredit' || response.outcome === 'nothingToReset') {
      status(() => t(response.outcome === 'noCredit' ? 290 : 291), true)
    } else {
      status(() => t(288))
    }
  } finally {
    cancel.disabled = false
    dialog.removeEventListener('cancel', keepOpen)
  }
}

function field(name, label, options = {}) {
  const container = element('label', '', label)
  const input = element(options.values ? 'select' : 'input')
  input.name = name
  input.required = Boolean(options.required)
  if (options.values) {
    const appendOption = (parent, [value, text]) => {
      const option = element('option', '', text)
      option.value = value
      parent.append(option)
    }
    for (const entry of options.values) {
      if (Array.isArray(entry)) appendOption(input, entry)
      else if (entry?.items?.length) {
        const group = element('optgroup')
        group.label = entry.group
        for (const item of entry.items) appendOption(group, item)
        input.append(group)
      }
    }
  } else {
    input.type = 'text'
    input.autocomplete = 'off'
    input.maxLength = options.limit || 160
  }
  if (options.value !== undefined) input.value = options.value
  container.append(input)
  return container
}

function ask(title, fields, action, { main = t(14), danger = false, accountForm = false } = {}) {
  byId('dialog-title').textContent = title
  byId('dialog-fields').replaceChildren(...fields)
  byId('dialog-error').hidden = true
  dialogSave.textContent = main
  dialogSave.hidden = main === null
  dialogSave.classList.toggle('danger', danger)
  dialog.toggleAttribute('data-account-form', accountForm)
  dialogCancel.hidden = accountForm
  dialogClose.hidden = false
  dialogAction = form => action(form)
  dialogSave.disabled = dialogClose.disabled = false
  dialog.showModal()
  byId('dialog-fields').scrollTop = 0
  dialog.querySelector('input, select')?.focus()
}

function accountForm(account) {
  let provider = account?.provider || 'antigravity'
  const fields = []
  const block = (name, ...nodes) => {
    const node = element('div', 'edit-group')
    node.append(element('span', 'edit-label', name), ...nodes)
    return node
  }
  const line = (...children) => {
    const l = element('div', 'edit-line')
    l.append(...children)
    return l
  }
  const defaultColor = () => providerColors[provider].toLowerCase()
  const providerPick = element('div', 'provider-pick')
  providerPick.setAttribute('role','group')
  providerPick.setAttribute('aria-label',t(15))
  const providerField = element('input')
  providerField.type = 'hidden'
  providerField.name = 'provider'
  providerPick.onkeydown = event => {
    const index = ['End', 'ArrowRight'].includes(event.key) ? 1 : ['Home', 'ArrowLeft'].includes(event.key) ? 0 : -1
    if (index < 0) return
    event.preventDefault()
    const target = providerPick.children[index]
    target.focus()
    target.click()
  }
  if (!account) {
    for (const [key, title] of [
      ['antigravity', 'Antigravity'],
      ['codex', 'ChatGPT (Codex)'],
    ]) {
      const button = control(
        '',
        title,
        () => {
          const custom = hex.value.toLowerCase() !== defaultColor()
          provider = key
          if (!custom) hex.value = defaultColor()
          sync()
        },
        'edit-provider',
      )
      button.dataset.key = key
      button.innerHTML = UtaruLayout.icon(key === 'codex' ? 'codex' : 'spark', 17)
      button.append(element('span', '', title))
      providerPick.append(button)
    }
    fields.push(block(t(15), providerPick), providerField)
  }
  const label = element('input')
  label.name = 'label'
  label.value = account?.label || ''
  label.maxLength = 64
  label.required = true
  label.autocomplete = 'off'
  label.placeholder = t(16)
  label.setAttribute('aria-label', t(16))
  const avatarTitle = t(1724)
  let picture = account?.avatar || ''
  const pick = control(
    '',
    avatarTitle,
    () =>
      window.UtaruEmojiPicker.open({
        current: picture || null,
        language: document.documentElement.lang,
        onSelect(value) {
          picture = value || ''
          sync()
        },
      }),
    'edit-picture',
  )
  pick.setAttribute('aria-haspopup', 'dialog')
  fields.push(block(t(1174), line(pick, label)))
  const hex = element('input', 'hex-field')
  hex.name = 'hex'
  hex.autocomplete = 'off'
  hex.spellcheck = false
  hex.maxLength = 7
  hex.value = account?.accent || defaultColor()
  hex.setAttribute('aria-label', t(277))
  const color = element('input')
  color.type = 'color'
  color.name = 'accent'
  color.setAttribute('aria-label', t(1725))
  const swatch = element('label', 'edit-swatch')
  swatch.append(color)
  const reset = control(
    '',
    t(278),
    () => {
      hex.value = defaultColor()
      sync()
    },
    'edit-reset',
  )
  reset.innerHTML = UtaruLayout.icon('trash', 17)
  const error = element('small', 'edit-invalid', t(1726))
  fields.push(block(t(1727), line(swatch, hex, reset), error))
  if (account) {
    const ops = line()
    ops.classList.add('account-ops')
    const action = (key, title, symbol) => {
      const b = control(
        '',
        title,
        () => {
          selectedAccount = account.id
          dialog.close()
          accountAction(key)
        },
        'edit-operation ' + key,
      )
      b.innerHTML = UtaruLayout.icon(symbol, 16)
      b.append(title)
      ops.append(b)
    }
    if (account.signedIn) action('logout', t(617), 'logout')
    action('delete', t(1069), 'trash')
    fields.push(ops)
  }
  const normal = () => {
    const v = hex.value.trim().toLowerCase()
    return v.startsWith('#') ? v : '#' + v
  }
  function sync() {
    const value = normal(),
      valid = /^#[0-9a-f]{6}$/.test(value)
    const changed =
      !account ||
      label.value.trim() !== account.label ||
      picture !== (account.avatar || '') ||
      value !== (account.accent || defaultColor()).toLowerCase()
    providerField.value = provider
    for (const btn of providerPick.children) btn.setAttribute('aria-pressed', String(btn.dataset.key === provider))
    pick.replaceChildren()
    if (picture) pick.append(avatar({ avatar: picture }))
    else pick.innerHTML = UtaruLayout.icon(provider === 'codex' ? 'codex' : 'spark', 24)
    if (valid) color.value = value
    error.hidden = valid
    hex.setAttribute('aria-invalid', String(!valid))
    reset.hidden = value === defaultColor()
    dialogSave.hidden = !changed
    dialogSave.disabled = !valid || !label.value.trim() || !changed
  }
  label.oninput = hex.oninput = sync
  hex.onchange = () => {
    if (/^#[0-9a-f]{6}$/.test(normal())) hex.value = normal()
    sync()
  }
  color.oninput = color.onchange = () => {
    hex.value = color.value
    sync()
  }
  ask(
    t(account ? 275 : 10),
    fields,
    async () => {
      const details = {
        label: label.value.trim(),
        avatar: picture || null,
        accent: normal() === defaultColor() ? null : normal(),
      }
      let created
      if (account) await api('/profiles/edit', { profile: account.id, ...details })
      else created = await api('/profiles', { provider, ...details })
      await refresh()
      if (created) chooseLogin(created)
    },
    { main: t(account ? 14 : 299), accountForm: true },
  )
  dialogCancel.hidden = false
  dialogCancel.textContent = t(1728)
  dialog.addEventListener(
    'close',
    () => {
      dialogCancel.textContent = t(12)
    },
    { once: true },
  )
  sync()
  label.focus()
}

function showAccountMenu(account, button) {
  projectMenu.hidePopover()
  listMenu.hidePopover()
  if (accountMenu.matches(':popover-open')) {
    accountMenu.hidePopover()
    if (selectedAccount === account.id) return
  }
  selectedAccount = account.id
  byId('edit-account').disabled = Boolean(account.deleting)
  byId('account-storage').hidden = account.provider !== 'antigravity' || Boolean(account.deleting)
  const index = snapshot.profiles.indexOf(account)
  byId('move-account-up').disabled = Boolean(account.deleting || index < 1 || snapshot.profiles[index - 1].deleting)
  byId('move-account-down').disabled = Boolean(account.deleting || index < 0 ||
    index === snapshot.profiles.length - 1 || snapshot.profiles[index + 1].deleting)
  accountMenu.showPopover()
  positionTreeMenu(accountMenu, button)
  accountMenu.querySelector('button:not(:disabled)')?.focus()
}

function showListMenu(list, button) {
  projectMenu.hidePopover()
  accountMenu.hidePopover()
  if (listMenu.matches(':popover-open')) {
    listMenu.hidePopover()
    if (selectedList === list.id) return
  }
  selectedList = list.id
  const lists = snapshot.projectLists || []
  const index = lists.findIndex(item => item.id === list.id)
  byId('move-list-up').disabled = index < 1
  byId('move-list-down').disabled = index < 0 || index === lists.length - 1
  listMenu.showPopover()
  positionTreeMenu(listMenu, button)
  listMenu.querySelector('button:not(:disabled)')?.focus()
}

function listForm(list = null) {
  const emojiField = element('fieldset', 'account-form-group')
  const emojiHidden = document.createElement('input')
  emojiHidden.type = 'hidden'
  emojiHidden.name = 'emoji'
  emojiHidden.value = list?.emoji || ''
  const emojiRow = element('div', 'emoji-field-row')
  const pickBtn = element('button', 'emoji-pick-btn')
  pickBtn.type = 'button'
  const preview = element('span', 'emoji-pick-preview')
  const labelSpan = element('span', '', t(1724))
  const clearBtn = element('button', 'action danger', document.documentElement.lang === 'ru' ? 'Убрать' : 'Clear')
  clearBtn.type = 'button'
  const syncEmoji = () => {
    const val = emojiHidden.value.trim()
    preview.replaceChildren(listBadge(val || null))
    clearBtn.hidden = !val
  }
  pickBtn.append(preview, labelSpan)
  pickBtn.onclick = () => {
    window.UtaruEmojiPicker?.open({
      current: emojiHidden.value.trim() || null,
      language: document.documentElement.lang,
      onSelect: emoji => {
        emojiHidden.value = emoji || ''
        syncEmoji()
      },
    })
  }
  clearBtn.onclick = () => {
    emojiHidden.value = ''
    syncEmoji()
  }
  syncEmoji()
  emojiRow.append(emojiHidden, pickBtn, clearBtn)
  emojiField.append(element('legend', '', document.documentElement.lang === 'ru' ? 'Эмодзи' : 'Emoji'), emojiRow)

  ask(t(list ? 1214 : 1212), [
    field('name', t(1213), { required: true, limit: 64, value: list?.name || '' }),
    emojiField,
  ], async form => {
    const name = form.get('name')
    const emoji = String(form.get('emoji') || '').trim() || null
    if (list) await api('/project-lists/rename', { id: list.id, name, emoji })
    else await api('/project-lists', { name, emoji })
    await refresh()
  }, { main: t(list ? 14 : 299) })
}

function deleteList(list) {
  const count = snapshot.projects.filter(project => !project.profile && project.list === list.id).length
  ask(t(21, { name: list.name }), [
    element('p', '', count ? t(1216, { count }) : t(1217)),
  ], async () => {
    await api('/project-lists/delete', { id: list.id })
    localStorage.removeItem('utaru.listCollapsed.' + list.id)
    await refresh()
  }, { main: t(29), danger: true })
}

function listAction(action) {
  const list = (snapshot.projectLists || []).find(item => item.id === selectedList)
  listMenu.hidePopover()
  if (!list) return
  if (action === 'edit') listForm(list)
  else deleteList(list)
}

function currentProject() {
  return snapshot.projects.find(project => project.name === selectedProject)
}

function projectRemote(name) {
  return snapshot.remote.find(entry => entry.project === name)
}

function remoteEnabled(remote) {
  return remote?.status === 'enabled' || remote?.status === 'starting'
}

function projectSiblings(project) {
  if (project.profile) return snapshot.projects.filter(item => item.profile === project.profile)
  const validListIds = new Set((snapshot.projectLists || []).map(item => item.id))
  if (project.list && validListIds.has(project.list)) {
    return snapshot.projects.filter(item => !item.profile && item.list === project.list)
  }
  return snapshot.projects.filter(item => !item.profile && (!item.list || !validListIds.has(item.list)))
}

async function moveSelectedProject(offset) {
  const project = currentProject()
  projectMenu.hidePopover()
  if (!project) return
  const siblings = projectSiblings(project)
  const index = siblings.findIndex(item => item.name === project.name)
  const neighbor = siblings[index + offset]
  if (index < 0 || !neighbor) return
  const before = offset < 0 ? neighbor : siblings[index + 2]
  const validListIds = new Set((snapshot.projectLists || []).map(item => item.id))
  const assignedList = !project.profile && project.list && validListIds.has(project.list) ? project.list : null
  try {
    await api('/projects/reorder', {
      name: project.name,
      profile: project.profile ?? null,
      list: assignedList,
      before: before?.name ?? null,
    })
    await refresh()
  } catch (error) { report(error) }
}

function updateProjectMenu(project) {
  const siblings = projectSiblings(project)
  const index = siblings.findIndex(item => item.name === project.name)
  byId('move-project-up').disabled = index < 1
  byId('move-project-down').disabled = index < 0 || index === siblings.length - 1
  const remote = projectRemote(project.name)
  const enabled = remoteEnabled(remote)
  const label = t(remote?.status === 'stopping' ? 76 : 62)
  projectRemoteToggle.classList.toggle('danger', enabled)
  projectRemoteToggle.textContent = label
  projectRemoteToggle.title = remote?.displayName ? `${label} · ${remote.displayName}` : label
  projectRemoteToggle.dataset.state = remote?.status ?? 'disabled'
  projectRemoteToggle.setAttribute('aria-pressed', String(enabled))
  projectRemoteToggle.hidden = !project.profile || (!enabled && remote?.status !== 'stopping')
  projectRemoteToggle.disabled = remoteRequests.has(project.name) || remote?.status === 'stopping'
  const url = project.profile && enabled && remote?.url
  projectRemoteLink.hidden = true
  if (url) projectRemoteLink.href = url
  else projectRemoteLink.removeAttribute('href')
}

function syncProjectMenu() {
  if (!projectMenu.matches(':popover-open')) return
  const project = currentProject()
  const button = layout.querySelector(`.project-more[data-project="${CSS.escape(selectedProject)}"]`)
  if (!project || !button?.getClientRects().length) {
    projectMenu.hidePopover()
    return
  }
  updateProjectMenu(project)
  positionPopover(projectMenu, button)
}

function showProjectMenu(project, button) {
  if (projectMenu.matches(':popover-open')) {
    projectMenu.hidePopover()
    if (selectedProject === project.name) return
  }
  accountMenu.hidePopover()
  listMenu.hidePopover()
  selectedProject = project.name
  updateProjectMenu(project)
  projectMenu.showPopover()
  positionPopover(projectMenu, button)
  byId('project-settings').focus({ preventScroll: true })
}

function projectAction(action) {
  const project = currentProject()
  projectMenu.hidePopover()
  if (project) action(project)
}

byId('project-settings').onclick = () => projectAction(project => projectOptions(project).catch(report))
byId('move-project-up').onclick = () => void moveSelectedProject(-1)
byId('move-project-down').onclick = () => void moveSelectedProject(1)
byId('delete-project').onclick = () => projectAction(deleteProject)
projectRemoteToggle.onclick = async () => {
  const project = currentProject()
  if (!project?.profile || projectRemoteToggle.disabled) return
  if (!remoteEnabled(projectRemote(project.name))) return
  remoteRequests.add(project.name)
  updateProjectMenu(project)
  try {
    await api('/projects/remote', { project: project.name, enabled: false })
    await refresh()
  } catch (error) {
    report(error)
  } finally {
    remoteRequests.delete(project.name)
    syncProjectMenu()
  }
}

function accountAction(action) {
  const account = profile(selectedAccount)
  accountMenu.hidePopover()
  if (!account) return
  if (action === 'edit') {
    accountForm(account)
  } else if (action === 'storage') {
    void openAccountStorage(account)
  } else if (action === 'logout') {
    ask(t(1242, { name: account.label }), [element('p', '', t(1243))], async () => {
      await api('/profiles/logout', { profile: account.id })
      quotas.delete(account.id)
      await refresh()
    }, { main: t(1241), danger: true })
  } else {
    ask(t(21, { name: account.label }), [element('p', '', t(79)),
      field('confirm', t(28, { name: account.label }), { required: true, limit: 64 })], async form => {
      await api('/profiles/delete', { profile: account.id, confirm: form.get('confirm') })
      quotas.delete(account.id)
      await refresh()
    }, { main: t(29), danger: true })
  }
}

let diffState = { project: '', data: null, selected: '', filter: '' }

function matchDiffPath(filePath, filterText) {
  const query = (filterText || '').trim()
  if (!query) return true
  const pathLower = filePath.toLowerCase()
  const tokens = query.split(/\s+/).filter(Boolean)
  for (const token of tokens) {
    const neg = token.startsWith('-f:')
    const inc = token.startsWith('f:')
    const raw = (neg ? token.slice(3) : inc ? token.slice(2) : token).toLowerCase()
    if (!raw) continue
    const regex = raw.includes('*') || raw.includes('?')
      ? new RegExp(raw.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.'), 'i')
      : null
    const matched = regex ? regex.test(filePath) : pathLower.includes(raw)
    if (neg && matched) return false
    if (!neg && !matched) return false
  }
  return true
}

function renderDiffView(diffText) {
  const view = byId('project-diff-view')
  view.replaceChildren()
  if (!diffText) {
    view.textContent = ''
    return
  }
  const frag = document.createDocumentFragment()
  for (const line of diffText.split(/\r?\n/)) {
    const span = element('span', 'diff-line', line + '\n')
    if (line.startsWith('@@')) span.dataset.kind = 'hunk'
    else if (line.startsWith('diff --git ') || line.startsWith('--- ') || line.startsWith('+++ ')) span.dataset.kind = 'meta'
    else if (line.startsWith('+')) span.dataset.kind = 'add'
    else if (line.startsWith('-')) span.dataset.kind = 'del'
    frag.append(span)
  }
  view.append(frag)
}

function renderProjectDiff() {
  const filesBox = byId('project-diff-files')
  const view = byId('project-diff-view')
  const branchEl = byId('project-diff-branch')
  const data = diffState.data
  if (!data) {
    branchEl.hidden = true
    filesBox.replaceChildren(element('p', 'project-diff-empty', t(1206)))
    view.textContent = ''
    return
  }
  branchEl.hidden = !data.branch
  branchEl.textContent = data.branch || ''
  if (!data.isGit) {
    filesBox.replaceChildren(element('p', 'project-diff-empty', t(1230)))
    view.textContent = ''
    return
  }
  const matched = (data.files || []).filter(file => matchDiffPath(file.path, diffState.filter))
  if (!matched.length) {
    filesBox.replaceChildren(element('p', 'project-diff-empty', t(1231)))
    view.textContent = ''
    return
  }
  if (!matched.some(file => file.path === diffState.selected)) diffState.selected = matched[0].path
  filesBox.replaceChildren(...matched.map(file => {
    const btn = element('button', 'project-diff-file')
    btn.type = 'button'
    if (file.path === diffState.selected) btn.setAttribute('aria-current', 'true')
    const badge = element('span', 'project-diff-status', file.status)
    badge.dataset.status = file.status
    const pathEl = element('span', 'project-diff-path', file.path)
    pathEl.title = file.path
    const stats = element('span', 'project-diff-stats')
    if (file.additions) stats.append(element('span', 'diff-stat-add', `+${file.additions}`))
    if (file.deletions) stats.append(element('span', 'diff-stat-del', `-${file.deletions}`))
    btn.append(badge, pathEl, stats)
    btn.onclick = () => {
      diffState.selected = file.path
      renderProjectDiff()
    }
    return btn
  }))
  const activeFile = matched.find(file => file.path === diffState.selected)
  renderDiffView(activeFile?.diff || '')
}

async function openProjectDiff(project) {
  if (!project || !projectDiffDialog) return
  diffState = { project, data: null, selected: '', filter: '' }
  byId('project-diff-title').textContent = `${t(1228)} · ${project}`
  const filterInput = byId('project-diff-filter')
  filterInput.value = ''
  filterInput.placeholder = t(1229)
  renderProjectDiff()
  if (!projectDiffDialog.open) projectDiffDialog.showModal()
  try {
    diffState.data = await api('/projects/diff', { project })
    renderProjectDiff()
  } catch (error) {
    byId('project-diff-files').replaceChildren(element('p', 'project-diff-empty', errorText(error)))
  }
}

async function openAccountStorage(account) {
  if (!account || !agyStorageDialog) return
  const body = byId('agy-storage-body')
  byId('agy-storage-title').textContent = `${t(1237)} · ${account.label}`
  body.replaceChildren(element('p', 'project-diff-empty', t(1206)))
  if (!agyStorageDialog.open) agyStorageDialog.showModal()

  let filterState = { olderThan: '', minSize: '', keepRecent: '' }

  const runAction = async (actionName = 'list', extra = {}) => {
    body.replaceChildren(element('p', 'project-diff-empty', t(1206)))
    try {
      const data = await api('/profiles/conversations', { profile: account.id, action: actionName, ...extra })
      const summary = element('div', 'agy-storage-summary')
      summary.append(element('span', '', t(1244, { count: data.count ?? 0 })))
      if (data.totalSize) summary.append(element('span', '', t(1245, { size: data.totalSize })))
      if (data.backupSize) summary.append(element('span', '', t(1246, { size: data.backupSize })))
      const controls = element('div', 'agy-storage-actions')
      controls.append(
        control(t(1238), t(1238), () => void runAction('compact'), 'action primary'),
        control(t(1239), t(1239), () => void runAction('undo'), 'action'),
        control(t(1240), t(1240), () => void runAction('delete-backups'), 'action danger'),
      )

      const cleanBox = element('div', 'agy-clean-panel')
      const cleanFields = element('div', 'agy-clean-fields')
      const olderInput = element('input', 'agy-clean-input')
      olderInput.type = 'text'
      olderInput.placeholder = t(1294)
      olderInput.value = filterState.olderThan
      olderInput.oninput = () => { filterState.olderThan = olderInput.value.trim() }
      const sizeInput = element('input', 'agy-clean-input')
      sizeInput.type = 'text'
      sizeInput.placeholder = t(1295)
      sizeInput.value = filterState.minSize
      sizeInput.oninput = () => { filterState.minSize = sizeInput.value.trim() }
      const keepInput = element('input', 'agy-clean-input')
      keepInput.type = 'number'
      keepInput.min = '0'
      keepInput.max = '500'
      keepInput.placeholder = t(1296)
      keepInput.value = filterState.keepRecent
      keepInput.oninput = () => { filterState.keepRecent = keepInput.value.trim() }
      cleanFields.append(olderInput, sizeInput, keepInput)

      const previewBox = element('pre', 'agy-storage-note')
      previewBox.hidden = true
      const buildCleanPayload = () => ({
        ...(filterState.olderThan ? { olderThan: filterState.olderThan } : {}),
        ...(filterState.minSize ? { minSize: filterState.minSize } : {}),
        ...(filterState.keepRecent !== '' ? { keepRecent: Number(filterState.keepRecent) } : {}),
      })
      const cleanActions = element('div', 'agy-storage-actions')
      cleanActions.append(
        control(t(1293), t(1293), async () => {
          previewBox.hidden = false
          previewBox.textContent = t(1206)
          try {
            const res = await api('/profiles/conversations', { profile: account.id, action: 'clean-preview', ...buildCleanPayload() })
            previewBox.textContent = res?.previewOutput || '—'
          } catch (err) {
            previewBox.textContent = errorText(err)
          }
        }, 'action'),
        control(t(1292), t(1292), () => {
          const payload = buildCleanPayload()
          if (!payload.olderThan && !payload.minSize) {
            previewBox.hidden = false
            previewBox.textContent = `${t(1294)} / ${t(1295)}`
            return
          }
          ask(t(1292), [element('p', '', t(1298))], async () => {
            await runAction('clean', payload)
          }, { main: t(29), danger: true })
        }, 'action danger'),
      )
      cleanBox.append(cleanFields, cleanActions, previewBox)

      const list = element('div', 'agy-storage-list')
      if (data.items?.length) {
        for (const item of data.items.slice(0, 50)) {
          const row = element('div', 'agy-storage-row')
          const title = item.title || item.id
          const delBtn = control('×', t(29), () => {
            ask(t(29), [element('p', '', t(1297, { title }))], async () => {
              await runAction('clean', { ids: [item.id] })
            }, { main: t(29), danger: true })
          }, 'icon-btn danger agy-storage-del')
          row.append(
            element('span', 'agy-storage-row-title', title),
            element('span', 'agy-storage-row-meta', `${item.size} · ${item.modified}`),
            delBtn,
          )
          list.append(row)
        }
      } else if (data.raw) {
        list.append(element('pre', 'agy-storage-raw', data.raw))
      }
      body.replaceChildren(summary, controls, cleanBox)
      if (data.actionOutput) body.append(element('p', 'agy-storage-note', data.actionOutput))
      body.append(list)
    } catch (error) {
      body.replaceChildren(element('p', 'project-diff-empty', errorText(error)))
    }
  }
  await runAction('list')
}

function syncVoiceForm() {
  if (!voiceEngineSelect) return
  voiceEngineSelect.value = voiceConfig.engine === 'custom' ? 'custom' : 'browser'
  if (voiceCustomFields) voiceCustomFields.hidden = voiceEngineSelect.value !== 'custom'
  if (voiceUrlInput && document.activeElement !== voiceUrlInput) voiceUrlInput.value = voiceConfig.url || ''
  if (voiceModelInput && document.activeElement !== voiceModelInput) voiceModelInput.value = voiceConfig.model || 'whisper-1'
  if (voiceLanguageInput && document.activeElement !== voiceLanguageInput) voiceLanguageInput.value = voiceConfig.language || ''
  if (voiceApiKeyInput) voiceApiKeyInput.placeholder = voiceConfig.hasApiKey ? t(1281) : ''
  webChat?.syncVoice?.()
}

async function loadVoiceConfig() {
  try {
    const data = await api('/voice/config')
    if (data && typeof data === 'object') voiceConfig = { ...voiceConfig, ...data }
  } catch { /* Keep defaults when unavailable. */ }
  syncVoiceForm()
}

async function saveVoiceConfig(patch) {
  try {
    const saved = await api('/voice/config', patch)
    voiceConfig = { ...voiceConfig, ...saved }
    if (voiceApiKeyInput) voiceApiKeyInput.value = ''
    syncVoiceForm()
    status(() => t(14))
  } catch (error) {
    report(error)
  }
}

async function openInSplit(project, chat) {
  const existing = snapshot.sessions.find(item => item.chat === chat.id && item.profile === chat.profile && item.project === project.name)
  const main = activeSession()
  if (narrow.matches || !main || main.view !== 'utaru') {
    if (existing) selectSavedChat(existing)
    else await start({ profile: chat.profile, project: project.name, chat: chat.id, mode: 'resume' })
    return
  }
  if (existing && existing.id === main.id) return
  if (existing && existing.view !== 'utaru') return report({ code: 'UTR-679' })
  try {
    const target = existing?.view === 'utaru'
      ? existing
      : await api('/sessions/start', { profile: chat.profile, project: project.name, chat: chat.id, mode: 'resume', view: 'utaru', preview: true })
    if (target.view !== 'utaru') return report({ code: 'UTR-679' })
    if (active !== main.id || narrow.matches) return
    if (!snapshot.sessions.some(item => item.id === target.id)) {
      snapshot.sessions = snapshot.sessions.concat(target)
    }
    splitChat.open(target, profile(chat.profile))
    await refresh()
  } catch (error) {
    report(error)
  }
}

async function openChatStatus() {
  const session = activeSession()
  if (!session || !chatStatusDialog) return
  const body = byId('chat-status-body')
  body.replaceChildren(element('p', 'project-diff-empty', t(1206)))
  if (!chatStatusDialog.open) chatStatusDialog.showModal()

  const load = async () => {
    try {
      const data = await api('/chat/status?id=' + encodeURIComponent(session.id))
      const sections = []

      const settingsSec = element('section', 'chat-status-section')
      settingsSec.append(element('h3', '', t(1284)))
      const kv = element('dl', 'chat-status-kv')
      const addKv = (label, value) => {
        if (!value) return
        kv.append(element('dt', '', label), element('dd', '', value))
      }
      addKv(t(15), data.account ? `${data.account.label} (${providerLabel(data.account.provider)})` : '')
      addKv(t(18), data.info?.project || '')
      addKv(t(308), data.settings?.model?.current || '')
      addKv(t(309), data.settings?.effort?.current || '')
      addKv(t(1220), data.settings?.summary?.current || '')
      addKv(t(320), data.settings?.mode?.current || '')
      if (data.settings?.contextUsage?.used != null && data.settings?.contextUsage?.limit) {
        const pct = Math.min(100, Math.round(data.settings.contextUsage.percent ?? ((data.settings.contextUsage.used / data.settings.contextUsage.limit) * 100)))
        addKv(t(1232, { percent: pct }), `${data.settings.contextUsage.used.toLocaleString()} / ${data.settings.contextUsage.limit.toLocaleString()}`)
      }
      settingsSec.append(kv)
      sections.push(settingsSec)

      const quotaData = data.quota || quotas.get(session.profile)
      if (quotaData?.windows?.length || quotaData?.spend) {
        const quotaSec = element('section', 'chat-status-section')
        quotaSec.append(element('h3', '', t(1283)))
        const list = element('div', 'chat-status-list')
        for (const win of quotaData?.windows ?? []) {
          const row = element('div', 'chat-status-row')
          const right = [win.remaining + '%', win.resetAt ? resetTime(win.resetAt) : ''].filter(Boolean).join(' · ')
          row.append(element('span', '', win.label || t(53)), element('strong', '', right))
          list.append(row)
        }
        if (quotaData?.spend) {
          const sp = quotaData.spend
          const money = amount => {
            const sym = sp.currency === 'USD' ? '$' : `${sp.currency || ''} `
            return `${sym}${Number(amount).toFixed(2)}`
          }
          const parts = []
          if (sp.used != null && sp.limit != null) parts.push(`${money(sp.used)} / ${money(sp.limit)}`)
          else if (sp.used != null) parts.push(money(sp.used))
          else if (sp.balance != null) parts.push(sp.balance)
          else if (sp.unlimited) parts.push('∞')
          if (sp.percent != null) parts.push(`${sp.percent}%`)
          if (sp.resetAt) parts.push(resetTime(sp.resetAt))
          const spendRow = element('div', 'chat-status-row chat-status-spend')
          if (sp.level) spendRow.dataset.level = sp.level
          spendRow.append(element('span', '', t(1299)), element('strong', '', parts.join(' · ') || '—'))
          list.append(spendRow)
        }
        quotaSec.append(list)
        sections.push(quotaSec)
      }

      if (data.info?.project) {
        const permSec = element('section', 'chat-status-section')
        const head = element('div', 'chat-status-section-head')
        head.append(element('h3', '', t(1266)))
        const perms = Array.isArray(data.permissions) ? data.permissions : []
        if (perms.length) {
          head.append(control(t(1268), t(1268), async () => {
            await api('/projects/permissions/reset', { project: data.info.project })
            await load()
          }, 'action danger'))
        }
        permSec.append(head)
        if (!perms.length) {
          permSec.append(element('p', 'vault-item-sub', t(1267)))
        } else {
          const list = element('div', 'chat-status-list')
          for (const entry of perms) {
            const row = element('div', 'chat-status-row')
            row.append(element('span', '', entry.title || entry.signature || entry.kind || ''))
            list.append(row)
          }
          permSec.append(list)
        }
        sections.push(permSec)
      }

      const reviews = Array.isArray(data.autoReview) ? data.autoReview : []
      if (reviews.length) {
        const revSec = element('section', 'chat-status-section')
        revSec.append(element('h3', '', t(1269)))
        const list = element('div', 'chat-status-list')
        for (const entry of reviews.slice(-20).reverse()) {
          const row = element('div', 'chat-status-row')
          const escalated = entry.decision === 'escalated'
          const badge = element('span', 'web-autoreview-badge', t(escalated ? 1253 : 1252))
          badge.dataset.decision = escalated ? 'escalated' : 'approved'
          const info = element('span', 'chat-status-review-title', entry.title || '')
          if (entry.reason) info.title = entry.reason
          row.append(info, badge)
          list.append(row)
        }
        revSec.append(list)
        sections.push(revSec)
      }

      body.replaceChildren(...sections)
    } catch (error) {
      body.replaceChildren(element('p', 'project-diff-empty', errorText(error)))
    }
  }
  await load()
}

async function openOrchestratorDialog(profileId, models = [], efforts = []) {
  if (!profileId || !orchestratorDialog) return
  orchestratorProfileId = profileId
  const pModel = byId('orchestrator-planner-model')
  const pEffort = byId('orchestrator-planner-effort')
  const eModel = byId('orchestrator-executor-model')
  const eEffort = byId('orchestrator-executor-effort')
  const effortLabels = { none: 400, minimal: 401, low: 402, medium: 403, high: 404, xhigh: 405, max: 406, ultra: 407, persistent: 1675 }
  const sortedModels = (window.UtaruSortModels ? window.UtaruSortModels(models) : models)
    .filter(item => !/orchestrator/i.test(item.id) && !/orchestrator/i.test(item.label || ''))

  const fillModels = (select, value) => {
    const def = element('option', '', t(1276))
    def.value = ''
    select.replaceChildren(def, ...sortedModels.map(item => {
      const opt = element('option', '', window.UtaruModelLabel?.(item.label || item.id) ?? (item.label || item.id))
      opt.value = item.id
      return opt
    }))
    if (value && !sortedModels.some(item => item.id === value)) {
      const custom = element('option', '', value)
      custom.value = value
      select.append(custom)
    }
    select.value = value || ''
  }

  const fillEfforts = (modelSelect, effortSelect, value) => {
    const def = element('option', '', t(1276))
    def.value = ''
    const chosen = sortedModels.find(item => item.id === modelSelect.value)
    const rawLevels = Array.isArray(chosen?.efforts)
      ? chosen.efforts.map(id => ({ id, label: id }))
      : efforts
    const levels = window.UtaruSortEfforts ? window.UtaruSortEfforts(rawLevels) : rawLevels
    if (!modelSelect.value || !levels.length) {
      effortSelect.replaceChildren(def)
      effortSelect.value = ''
      effortSelect.disabled = true
      return
    }
    effortSelect.replaceChildren(def, ...levels.map(item => {
      const text = Object.hasOwn(effortLabels, item.id) ? t(effortLabels[item.id]) : (item.label || item.id)
      const opt = element('option', '', text)
      opt.value = item.id
      return opt
    }))
    effortSelect.disabled = false
    effortSelect.value = value && levels.some(item => item.id === value) ? value : ''
  }

  pModel.onchange = () => fillEfforts(pModel, pEffort, '')
  eModel.onchange = () => fillEfforts(eModel, eEffort, '')

  let current = { planner: { model: '', effort: '' }, executor: { model: '', effort: '' } }
  try {
    const res = await api('/profiles/orchestrator', { profile: profileId, action: 'read' })
    if (res?.orchestrator) current = res.orchestrator
  } catch (error) {
    report(error)
    return
  }
  fillModels(pModel, current.planner?.model || '')
  fillEfforts(pModel, pEffort, current.planner?.effort || '')
  fillModels(eModel, current.executor?.model || '')
  fillEfforts(eModel, eEffort, current.executor?.effort || '')
  if (!orchestratorDialog.open) orchestratorDialog.showModal()
}

function chooseLogin(account) {
  accountLogin.open(account)
  if (narrow.matches) setSidebar(false)
}

async function reorderAccount(id, before) {
  try {
    await api('/profiles/reorder', { profile: id, before })
    await refresh()
  } catch (error) { report(error) }
}

function moveSelectedAccount(offset) {
  const index = snapshot.profiles.findIndex(account => account.id === selectedAccount)
  const neighbor = snapshot.profiles[index + offset]
  accountMenu.hidePopover()
  if (index < 0 || !neighbor || neighbor.deleting) return
  const before = offset < 0 ? neighbor : snapshot.profiles[index + 2]
  void reorderAccount(selectedAccount, before?.id ?? null)
}

function clearAccountDrag() {
  accountDrag = null
  layout.classList.remove('dragging-account')
  layout.querySelectorAll('.account-drop.active').forEach(slot => slot.classList.remove('active'))
  layout.querySelector('.account-dragging')?.classList.remove('account-dragging')
}

function accountDrop(before) {
  const slot = element('div', 'account-drop')
  slot.setAttribute('aria-hidden', 'true')
  slot.addEventListener('dragover', event => {
    if (!accountDrag) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    slot.classList.add('active')
  })
  slot.addEventListener('dragleave', () => slot.classList.remove('active'))
  slot.addEventListener('drop', event => {
    if (!accountDrag) return
    event.preventDefault()
    const id = accountDrag
    clearAccountDrag()
    if (id !== before) void reorderAccount(id, before)
  })
  return slot
}

async function reorderList(id, before) {
  try {
    await api('/project-lists/reorder', { id, before })
    await refresh()
  } catch (error) { report(error) }
}

function moveSelectedList(offset) {
  const lists = snapshot.projectLists || []
  const index = lists.findIndex(item => item.id === selectedList)
  const neighbor = lists[index + offset]
  listMenu.hidePopover()
  if (index < 0 || !neighbor) return
  const before = offset < 0 ? neighbor : lists[index + 2]
  void reorderList(selectedList, before?.id ?? null)
}

function clearListDrag() {
  listDrag = null
  layout.classList.remove('dragging-list')
  layout.querySelectorAll('.list-drop.active').forEach(slot => slot.classList.remove('active'))
  layout.querySelector('.account-dragging')?.classList.remove('account-dragging')
}

function listDrop(before) {
  const slot = element('div', 'list-drop')
  slot.setAttribute('aria-hidden', 'true')
  slot.addEventListener('dragover', event => {
    if (!listDrag) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    slot.classList.add('active')
  })
  slot.addEventListener('dragleave', () => slot.classList.remove('active'))
  slot.addEventListener('drop', event => {
    if (!listDrag) return
    event.preventDefault()
    const id = listDrag
    clearListDrag()
    if (id !== before) void reorderList(id, before)
  })
  return slot
}

function projectDestinationValue(profile, list) {
  if (profile) return profile
  if (list) return 'list:' + list
  return ''
}

function parseProjectDestination(value) {
  if (!value) return { profile: null, list: null }
  if (value.startsWith('list:')) return { profile: null, list: value.slice(5) }
  return { profile: value, list: null }
}

function projectDestinations(project) {
  const root = element('div', 'project-destinations')
  root.setAttribute('role', 'radiogroup')
  root.setAttribute('aria-label', t(362))
  const current = projectDestinationValue(project.profile, project.list)

  function choice(value, title, icon, accent) {
    const row = element('label', 'project-destination')
    row.title = title
    const input = element('input')
    input.type = 'radio'
    input.name = 'profile'
    input.value = value
    input.checked = value === current
    const check = element('span', 'destination-check')
    check.innerHTML = UtaruLayout.icon('check', 15)
    if (accent) row.style.setProperty('--destination-color', accent)
    row.append(input, icon, element('span', 'destination-title', title), check)
    return row
  }

  function column(title, choices) {
    const section = element('section', 'destination-group')
    section.setAttribute('aria-label', title)
    const options = element('div', 'destination-options')
    options.append(...choices)
    if (!choices.length) options.append(element('p', 'destination-empty', t(1205)))
    section.append(element('h3', '', title), options)
    root.append(section)
  }

  column(t(1219), snapshot.profiles.filter(account => !account.deleting || account.id === current)
    .map(account => choice(account.id, account.label, avatar(account), account.accent ?? providerColors[account.provider])))
  column(t(1218), (snapshot.projectLists || []).map(list =>
    choice(projectDestinationValue(null, list.id), list.name, listBadge(list.emoji))))
  const unassigned = element('span', 'destination-icon')
  unassigned.innerHTML = UtaruLayout.icon('archive', 16)
  root.append(choice('', t(17), unassigned))
  return root
}

function terminalProjects() {
  return snapshot.projects.filter(project => {
    const account = profile(project.profile)
    return account && !account.deleting
  })
}

function connectTerminal() {
  const projects = terminalProjects().sort((a, b) => a.name.localeCompare(b.name))
  if (!projects.length) return
  closeSettingsDialog()
  const choices = element('div', 'terminal-projects')
  for (const project of projects) {
    const option = element('button', 'action', project.name)
    option.type = 'submit'
    option.name = 'project'
    option.value = project.name
    choices.append(option)
  }
  ask(t(94), [choices],
    async form => {
      const project = terminalProjects().find(item => item.name === form.get('project'))
      if (!project) throw Object.assign(new Error(t(114)), { code: 'UTR-014' })
      showSession(await api('/sessions/start', { profile: project.profile, project: project.name, mode: 'shell' }))
      await refresh()
    }, { main: null })
  choices.firstElementChild.focus()
}

async function newProject(account, list = null) {
  let editor
  try { editor = await policyUi.editor() } catch (error) { report(error); return }
  ask(t(279, { name: account?.label ?? list?.name ?? t(17) }), [field('name', t(18), { required: true }), editor.root],
    async form => {
      await api('/projects', {
        name: form.get('name'),
        profile: account?.id ?? null,
        list: account ? null : (list?.id ?? null),
        policy: editor.value(),
      })
      expanded.add(form.get('name'))
      saveExpanded()
      await refresh()
    })
}

async function bind(name, assignedProfile, assignedList = null) {
  await api('/projects/bind', {
    name,
    profile: assignedProfile || null,
    list: assignedProfile ? null : (assignedList || null),
  })
  await refresh()
}

async function projectOptions({ name, profile, note, list }) {
  const current = { name, profile: profile ?? null, note: note || '', list: profile ? null : (list || null) }
  const destinations = projectDestinations(current)
  const editor = await policyUi.editor(current, [
    field('name', t(1168), { required: true, value: name }),
    field('note', t(1210), { value: current.note, limit: 160 }),
    destinations,
  ])
  ask(t(961), [editor.root], async form => {
    const name = form.get('name')
    const nextNote = String(form.get('note') || '').replace(/[\r\n]+/g, ' ').trim()
    const { profile: owner, list: nextList } = form.has('profile') ? parseProjectDestination(form.get('profile')) : current
    const policy = editor.changed() ? editor.value() : null
    try {
      if (name !== current.name) {
        await api('/projects/rename', { name: current.name, newName: name })
        if (expanded.delete(current.name)) expanded.add(name)
        current.name = name
        saveExpanded()
      }
      if (nextNote !== current.note) {
        await api('/projects/note', { name, note: nextNote })
        current.note = nextNote
      }
      if (owner !== current.profile || nextList !== current.list) {
        await api('/projects/bind', { name, profile: owner, list: nextList })
        current.profile = owner
        current.list = nextList
      }
      if (policy) await api('/policy', { project: name, policy })
    } finally {
      await refresh()
    }
  })
  const row = destinations.querySelector('.destination-options .project-destination:has(:checked)')
  if (row) {
    const options = row.parentElement
    options.scrollTop = row.offsetTop - (options.clientHeight - row.offsetHeight) / 2
  }
}

function deleteProject(project) {
  ask(t(21, { name: project.name }), [
    element('p', '', t(22, { count: project.chats.length })),
    field('confirm', t(28, { name: project.name }), { required: true }),
  ], async form => {
    await api('/projects/delete', { name: project.name, confirm: form.get('confirm') })
    expanded.delete(project.name)
    saveExpanded()
    await refresh()
  }, { main: t(29), danger: true })
}

function saveExpanded() {
  localStorage.setItem('utaru.expanded', JSON.stringify([...expanded]))
  updatePreferences({ expanded: [...expanded] })
}

const activityLabels = { working: 44, waiting: 45, idle: 46, unread: 301 }

function activityDot(activity) {
  const dot = element('span', 'activity-dot')
  dot.dataset.activity = activity
  if (activity === 'working') dot.append(element('span'), element('span'), element('span'), element('span'))
  dot.setAttribute('role', 'img')
  dot.title = t(activityLabels[activity])
  dot.setAttribute('aria-label', dot.title)
  return dot
}

function editChat(project, chat, action) {
  const title = chat.title || t(30)
  const payload = { project: project.name, profile: chat.profile, id: chat.id }
  const change = async (endpoint, patch) => {
    await api('/chats/' + endpoint, { ...payload, ...patch })
    await refresh()
  }
  if (action === 'title') {
    ask(t(47), [field('title', t(48), { required: true, limit: 120, value: chat.title })],
      async form => change('title', { title: form.get('title') }))
  } else if (action === 'archive') {
    archives.add(project.name)
    void change('archive', { archived: !chat.archived }).catch(report)
  } else {
    ask(t(21, { name: title }), [element('p', '', t(51))], async () => change('delete', { confirm: true }),
      { main: t(29), danger: true })
  }
}

function renderSession(session, project) {
  const row = element('div', 'chat-row')
  if (session.id === active) row.classList.add('active')
  const isChat = ['new', 'resume'].includes(session.mode)
  const ownChat = project?.profile === session.profile && isChat
  const label = sessionLabel(session, !ownChat)
  const pick = control('', label, () => selectSavedChat(session), 'chat-row-btn')
  const unread = session.unread && session.id !== active && session.status === 'idle'
  const indicators = element('span', 'chat-row-indicators')
  indicators.append(activityDot(unread ? 'unread' : session.status))
  const owner = profile(session.profile)
  if (project && isChat && !ownChat && (showAllChats || !project.profile) && owner?.avatar) indicators.append(avatar(owner))
  pick.append(indicators, element('span', 'chat-row-title', label))
  row.append(pick)
  return row
}

function collapseChatRowActions(exceptKey = null) {
  if (expandedChatActions === exceptKey) return
  expandedChatActions = exceptKey
  for (const box of document.querySelectorAll('.chat-row-actions[data-expanded="true"]')) {
    if (exceptKey && box.dataset.chatKey === exceptKey) continue
    box.dataset.expanded = 'false'
    const toggle = box.querySelector('.chat-row-actions-toggle')
    const tray = box.querySelector('.chat-row-actions-tray')
    toggle?.setAttribute('aria-expanded', 'false')
    if (tray) {
      tray.inert = true
      if (tray.matches(':popover-open')) tray.hidePopover()
    }
  }
}

function openChatRowActions(actions, restore = false) {
  const toggle = actions.querySelector('.chat-row-actions-toggle')
  const tray = actions.querySelector('.chat-row-actions-tray')
  collapseChatRowActions(actions.dataset.chatKey)
  actions.dataset.expanded = 'true'
  toggle.setAttribute('aria-expanded', 'true')
  tray.inert = false
  tray.toggleAttribute('data-restored', restore)
  tray.showPopover()
  positionPopover(tray, toggle, { beside: true })
}

function renderChat(project, chat) {
  const owner = profile(chat.profile)
  const row = element('div', 'chat-row')
  const session = snapshot.sessions.find(
    (item) => item.chat === chat.id && item.profile === chat.profile && item.project === project.name,
  )
  if (session?.id && session.id === active) row.classList.add('active')
  const title = chat.title || t(30)
  const button = control(
    '',
    title,
    () => {
      if (session) selectSavedChat(session)
      else void start({ profile: chat.profile, project: project.name, chat: chat.id, mode: 'resume' })
    },
    'chat-row-btn',
  )
  const foreign = chat.profile !== project.profile
  const indicators = element('span', 'chat-row-indicators')
  if (session && session.status !== 'idle') indicators.append(activityDot(session.status))
  else if (chat.unread && (!session || session.id !== active)) indicators.append(activityDot('unread'))
  if (chat.subagent) {
    const badge = element('span', 'chat-subagent', '↳')
    badge.title = t(1090)
    badge.setAttribute('aria-label', t(1090))
    indicators.append(badge)
  }
  if (foreign && (showAllChats || !project.profile) && owner?.avatar) indicators.append(avatar(owner))
  button.append(indicators, element('span', 'chat-row-title', foreign ? clampHeaderPart(title, 15, '') : title))
  if (foreign) {
    const ro = element('span', 'ro-badge', 'ro')
    ro.title = t(31)
    ro.setAttribute('aria-label', t(31))
    button.append(ro)
  }
  const chatKey = `${project.name}/${chat.profile}/${chat.id}`
  const actions = element('div', 'chat-row-actions')
  actions.dataset.chatKey = chatKey
  actions.dataset.expanded = 'false'
  const tray = element('div', 'chat-row-actions-tray')
  tray.inert = true
  tray.setAttribute('popover', 'manual')
  tray.setAttribute('aria-label', title)
  const inner = element('div', 'chat-row-actions-inner')
  function item(icon, label, action, style = '', description = label) {
    const node = control(
      '',
      label,
      () => {
        collapseChatRowActions()
        action()
      },
      ('icon-btn ' + style).trim(),
      description,
    )
    node.innerHTML = UtaruLayout.icon(icon, 17)
    node.append(element('span', 'row-caption', label))
    inner.append(node)
  }
  item('edit', t(47), () => editChat(project, chat, 'title'))
  item('refresh', t(1737), () => void restartChat(project, chat), 'chat-restart-btn')
  item('panel', t(1270), () => void openInSplit(project, chat), 'chat-split-btn')
  item('archive', t(chat.archived ? 50 : 49), () => editChat(project, chat, 'archive'))
  item('trash', t(292), () => editChat(project, chat, 'delete'), 'danger', t(21, { name: title }))
  tray.append(inner)
  const toggle = control(
    '',
    t(729),
    () => {
      if (actions.dataset.expanded === 'true') collapseChatRowActions()
      else openChatRowActions(actions)
    },
    'icon-btn chat-row-actions-toggle',
    t(729),
  )
  toggle.setAttribute('aria-expanded', 'false')
  toggle.setAttribute('aria-haspopup', 'menu')
  tray.addEventListener('beforetoggle', (event) => {
    if (event.newState !== 'closed') return
    actions.dataset.expanded = 'false'
    tray.inert = true
    toggle.setAttribute('aria-expanded', 'false')
    if (expandedChatActions === chatKey) expandedChatActions = null
  })
  actions.append(tray, toggle)
  row.append(button, actions)
  if (!session && chatNativeFallback.has(chat.profile + '/' + chat.id))
    row.append(
      control(
        '⌘ CLI',
        t(306),
        () =>
          void start({
            profile: chat.profile,
            project: project.name,
            chat: chat.id,
            mode: 'resume',
            view: 'cli',
          }),
        'action web-cli-badge',
      ),
    )
  return row
}

function markProjectDrop(block, after) {
  if (projectDropTarget && block !== projectDropTarget) delete projectDropTarget.dataset.dropPosition
  projectDropTarget = block
  if (block) block.dataset.dropPosition = after ? 'after' : 'before'
}

function clearProjectDrag() {
  drag = null
  markProjectDrop(null)
  layout.querySelectorAll('[data-drag-over]').forEach(node => delete node.dataset.dragOver)
}

function projectDrop(event, projects) {
  const block = event.target.closest('.project-block')
  if (!block || block.dataset.project === drag.name) return null
  const index = projects.findIndex(project => project.name === block.dataset.project)
  if (index < 0) return null
  const bounds = block.firstElementChild.getBoundingClientRect()
  const after = event.clientY >= bounds.top + bounds.height / 2
  return { block, after, before: projects[index + Number(after)]?.name ?? null }
}

let lastFilter = ''
const searchFolds = new Set()

function renderProject(project) {
  const block = element('div', 'project-block')
  block.dataset.project = project.name
  const row = element('div', 'project-row')
  const children = element('div', 'project-children')
  children.id = 'project-chats-' + encodeURIComponent(project.name)
  wireProjectDrag(row, project)
  const query = chatSearchQuery.trim().toLowerCase()
  const projectMatches = query
    ? project.name.toLowerCase().includes(query) || (project.note || '').toLowerCase().includes(query)
    : false
  const filtering = Boolean(query)
  const isOpen = filtering ? !searchFolds.has(children.id) : expanded.has(project.name)
  const displayName = project.note ? `${project.name} (${project.note})` : project.name
  const identity = control(
    '',
    displayName,
    () => {
      if (filtering) {
        if (isOpen) searchFolds.add(children.id)
        else searchFolds.delete(children.id)
      } else {
        if (!expanded.delete(project.name)) expanded.add(project.name)
        saveExpanded()
      }
      render()
    },
    'project-name',
  )
  const label = element('span', 'tree-project-text', project.name)
  if (project.note) label.append(' ', element('span', 'project-note', `(${project.note})`))
  identity.append(label)
  identity.dataset.project = project.name
  identity.setAttribute('aria-controls', children.id)
  identity.setAttribute('aria-expanded', String(isOpen))
  const projectSessions = snapshot.sessions.filter((session) => session.project === project.name)
  const remote = projectRemote(project.name)
  const provider = profile(project.profile)?.provider
  const ownStatus = projectSessions
    .filter((session) => session.profile === project.profile)
    .map((session) => session.status)
  if (
    snapshot.jobs.some((job) => job.project === project.name && job.profile === project.profile) ||
    remote?.activity === 'working'
  )
    ownStatus.push('working')
  const activity = ownStatus.includes('waiting') ? 'waiting' : ownStatus.includes('working') ? 'working' : null
  row.append(identity)
  if (!isOpen && activity && provider) row.append(activityDot(activity))
  const menuLabel = project.name + ' · ' + t(1734)
  const more = control(
    '⋯',
    menuLabel,
    (event) => showProjectMenu(project, event.currentTarget),
    'icon-btn project-more',
  )
  more.dataset.project = project.name
  more.setAttribute('aria-controls', 'project-menu')
  more.setAttribute(
    'aria-expanded',
    String(selectedProject === project.name && projectMenu.matches(':popover-open')),
  )
  more.setAttribute('aria-haspopup', 'menu')
  if (project.profile) {
    const create = control(
      '+',
      t(32),
      async (event) => {
        const button = event.currentTarget
        if (button.disabled) return
        button.disabled = true
        try {
          if (filtering) searchFolds.delete(children.id)
          if (!expanded.has(project.name)) {
            expanded.add(project.name)
            saveExpanded()
          }
          await start({ profile: project.profile, project: project.name, mode: 'new' })
        } finally {
          button.disabled = false
        }
      },
      'icon-btn project-add-chat',
    )
    create.dataset.project = project.name
    row.append(create)
  }
  row.append(more)
  children.hidden = !isOpen
  block.append(row, children)
  if (isOpen || filtering) {
    const chats = project.chats.filter((chat) => {
      const visible =
        query || showAllChats || (!chat.subagent && (!project.profile || chat.profile === project.profile))
      if (!visible) return false
      if (!query || projectMatches) return true
      return (chat.title || t(30)).toLowerCase().includes(query)
    })
    const activeChats = chats.filter((chat) => !chat.archived)
    for (const chat of activeChats) children.append(renderChat(project, chat))
    const liveOnly = projectSessions.filter((session) => {
      const visible =
        (showAllChats || !project.profile || session.profile === project.profile || session.mode === 'shell') &&
        (!session.chat ||
          !project.chats.some((chat) => chat.id === session.chat && chat.profile === session.profile))
      if (!visible) return false
      if (!query || projectMatches) return true
      return sessionLabel(session, true).toLowerCase().includes(query)
    })
    for (const session of liveOnly) children.append(renderSession(session, project))
    const archived = showAllChats || query ? chats.filter((chat) => chat.archived) : []
    if (query && !projectMatches && activeChats.length === 0 && archived.length === 0 && liveOnly.length === 0)
      return null
    if (activeChats.length === 0 && archived.length === 0 && liveOnly.length === 0)
      children.append(element('div', 'project-no-chats', t(34)))
    if (archived.length) {
      const archive = element('details', 'project-archive')
      archive.open = Boolean(query) || archives.has(project.name)
      archive.addEventListener('toggle', () => {
        if (query) return
        if (archive.open) archives.add(project.name)
        else archives.delete(project.name)
      })
      archive.append(element('summary', 'project-no-chats', t(35, { count: archived.length })))
      for (const chat of archived) archive.append(renderChat(project, chat))
      children.append(archive)
    }
  }
  return block
}

// Keep project moves internal. Native drag sessions can replace the system clipboard in WebViews.
const projectTargets = new WeakMap()

function wireProjectDrag(row, project) {
  row.addEventListener('pointerdown', start => {
    if (start.target.closest('.project-more,.project-add-chat')) return
    if (!start.isPrimary || start.button !== 0 || drag || accountDrag || listDrag) return
    const { pointerId, clientX, clientY } = start
    const touch = start.pointerType === 'touch'
    let preview, x = clientX, y = clientY, frame, target
    const controller = new AbortController()
    const { signal } = controller
    const hold = touch && setTimeout(begin, 400)
    function begin() {
      if (!row.isConnected || drag || accountDrag || listDrag) return finish()
      drag = project
      projectMenu.hidePopover()
      listMenu.hidePopover()
      preview = element('div', 'project-drag-preview', project.name)
      document.body.append(preview)
      row.setPointerCapture(pointerId)
      paint()
    }
    function paint() {
      cancelAnimationFrame(frame)
      preview.style.transform = 'translate(' + (x + 10) + 'px, ' + (y + 10) + 'px)'
      const bounds = layout.getBoundingClientRect()
      if (x >= bounds.left && x <= bounds.right) {
        const before = layout.scrollTop
        layout.scrollTop += y < bounds.top + 32 ? -8 : y > bounds.bottom - 32 ? 8 : 0
        if (before !== layout.scrollTop) frame = requestAnimationFrame(paint)
      }
      const hit = document.elementFromPoint(x, y)
      const group = hit?.closest('.account')
      if (target !== group) {
        if (target) delete target.dataset.dragOver
        target = group
        markProjectDrop(null)
      }
      projectTargets.get(group)?.(hit, y, false)
    }
    function finish(event) {
      if (event?.pointerId != null && event.pointerId !== pointerId) return
      clearTimeout(hold)
      controller.abort()
      if (!preview) return
      cancelAnimationFrame(frame)
      preview.remove()
      const suppress = e => { e.preventDefault(); e.stopImmediatePropagation() }
      window.addEventListener('click', suppress, true)
      setTimeout(() => window.removeEventListener('click', suppress, true), 0)
      if (event?.type === 'pointerup') {
        const hit = document.elementFromPoint(event.clientX, event.clientY)
        projectTargets.get(hit?.closest('.account'))?.(hit, event.clientY, true)
      }
      clearProjectDrag()
    }
    window.addEventListener('pointermove', event => {
      if (event.pointerId !== pointerId) return
      x = event.clientX
      y = event.clientY
      if (preview) paint()
      else if (Math.hypot(x - clientX, y - clientY) > 6) touch ? finish() : begin()
    }, { signal })
    if (touch) row.addEventListener('touchmove', event => {
      if (preview && event.cancelable) event.preventDefault()
    }, { signal, passive: false })
    window.addEventListener('pointerup', finish, { signal })
    window.addEventListener('pointercancel', finish, { signal })
    row.addEventListener('lostpointercapture', event => {
      if (event.target === row) finish(event)
    }, { signal })
    window.addEventListener('blur', finish, { signal })
    window.addEventListener('keydown', event => { if (event.key === 'Escape') finish() }, { signal })
    row.addEventListener('contextmenu', event => { if (preview) event.preventDefault() }, { signal })
  })
}

function wireProjectDrop(group, projects, assignedProfile, assignedList = null) {
  const sameContainer = item => (item.profile ?? null) === assignedProfile && (item.profile ? null : (item.list ?? null)) === assignedList
  projectTargets.set(group, async (target, clientY, drop) => {
    const item = drag
    const moving = !sameContainer(item)
    const position = moving ? null : projectDrop({ target, clientY }, projects)
    if (!drop) {
      markProjectDrop(position?.block, position?.after)
      if (moving) group.dataset.dragOver = 'true'
      return
    }
    try {
      if (position) {
        await api('/projects/reorder', { name: item.name, profile: assignedProfile, list: assignedList, before: position.before })
        await refresh()
      } else if (moving) await bind(item.name, assignedProfile, assignedList)
    } catch (error) { report(error) }
  })
}

function renderList(list, projects) {
  const group = element('section', 'account account-list')
  const header = element('div', 'account-header')
  const children = element('div', 'account-children')
  const collapsedKey = 'utaru.listCollapsed.' + list.id
  children.id = 'list-projects-' + list.id
  children.hidden = localStorage.getItem(collapsedKey) === 'true'
  const query = chatSearchQuery.trim()
  const lists = snapshot.projectLists || []
  if (!query && lists.length > 1) {
    group.classList.add('account-sortable')
    header.draggable = true
    header.addEventListener('dragstart', (event) => {
      listDrag = list.id
      accountMenu.hidePopover()
      listMenu.hidePopover()
      projectMenu.hidePopover()
      layout.classList.add('dragging-list')
      group.classList.add('account-dragging')
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('application/x-utaru-list', list.id)
      event.dataTransfer.setDragImage(header, 12, 12)
    })
    header.addEventListener('dragend', () => {
      clearListDrag()
      render()
    })
  }
  const identity = control(
    '',
    list.name,
    () => {
      children.hidden = !children.hidden
      identity.setAttribute('aria-expanded', String(!children.hidden))
      if (query) {
        if (children.hidden) searchFolds.add(children.id)
        else searchFolds.delete(children.id)
      } else if (children.hidden) localStorage.setItem(collapsedKey, 'true')
      else localStorage.removeItem(collapsedKey)
      syncProjectMenu()
    },
    'account-identity list-identity',
  )
  if (query) children.hidden = searchFolds.has(children.id)
  identity.dataset.list = list.id
  identity.setAttribute('aria-controls', children.id)
  identity.setAttribute('aria-expanded', String(!children.hidden))
  identity.append(listBadge(list.emoji), element('span', 'account-name', list.name))
  const dots = control(
    '',
    list.name + ' · ' + t(1735),
    (e) => showListMenu(list, e.currentTarget),
    'icon-btn list-more account-more',
  )
  dots.dataset.list = list.id
  dots.setAttribute('aria-haspopup', 'menu')
  dots.setAttribute('aria-controls', 'list-menu')
  dots.setAttribute('aria-expanded', String(selectedList === list.id && listMenu.matches(':popover-open')))
  header.append(identity, element('small', 'list-amount', String(projects.length)), dots)
  const add = control(
    '+',
    t(279, { name: list.name }),
    () => newProject(null, list),
    'icon-btn account-add-project',
  )
  add.setAttribute('aria-haspopup', 'dialog')
  header.append(add)
  group.append(header)
  if (query) children.hidden = false
  if (!projects.length && !query) children.append(element('p', 'account-empty', t(38)))
  let renderedCount = 0
  for (const project of projects) {
    const block = renderProject(project)
    if (block) {
      children.append(block)
      renderedCount++
    }
  }
  if (query && !renderedCount) return null
  group.append(children)
  wireProjectDrop(group, projects, null, list.id)
  return group
}

function renderAccount(account, projects) {
  const group = element('section', 'account')
  const header = element('div', 'account-header')
  const children = element('div', 'account-children')
  const needsSignIn = account && !account.signedIn && !account.deleting
  const accountKey = account?.id ?? 'unassigned'
  const collapsedKey = 'utaru.accountCollapsed.' + accountKey
  children.id = 'account-projects-' + accountKey
  const filtering = Boolean(chatSearchQuery.trim())
  children.hidden = filtering ? searchFolds.has(children.id) : localStorage.getItem(collapsedKey) === 'true'
  const identity = control(
    '',
    account?.label ?? t(17),
    () => {
      children.hidden = !children.hidden
      identity.setAttribute('aria-expanded', String(!children.hidden))
      if (filtering) {
        if (children.hidden) searchFolds.add(children.id)
        else searchFolds.delete(children.id)
      } else if (children.hidden) localStorage.setItem(collapsedKey, 'true')
      else localStorage.removeItem(collapsedKey)
      syncProjectMenu()
    },
    'account-identity',
  )
  identity.setAttribute('aria-controls', children.id)
  identity.setAttribute('aria-expanded', String(!children.hidden))
  if (account) {
    group.classList.add('account-profile')
    group.style.setProperty('--account-outline', account.accent ?? providerColors[account.provider])
    if (snapshot.profiles.length > 1) group.classList.add('account-sortable')
    if (snapshot.profiles.length > 1 && !account.deleting) {
      header.draggable = true
      header.title = t(256, { name: account.label })
      header.addEventListener('dragstart', (event) => {
        accountDrag = account.id
        accountMenu.hidePopover()
        listMenu.hidePopover()
        projectMenu.hidePopover()
        layout.classList.add('dragging-account')
        group.classList.add('account-dragging')
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('application/x-utaru-account', account.id)
        event.dataTransfer.setDragImage(header, 12, 12)
      })
      header.addEventListener('dragend', () => {
        clearAccountDrag()
        render()
      })
    }
    identity.dataset.account = account.id
    const icon = avatar(account)
    icon.draggable = false
    identity.append(icon, element('span', 'account-name', account.label))
    const dots = control(
      '⋯',
      account.label + ' · ' + t(1736),
      (event) => showAccountMenu(account, event.currentTarget),
      'icon-btn account-more',
    )
    dots.dataset.account = account.id
    dots.setAttribute(
      'aria-expanded',
      String(selectedAccount === account.id && accountMenu.matches(':popover-open')),
    )
    dots.setAttribute('aria-controls', 'account-menu')
    dots.setAttribute('aria-haspopup', 'menu')
    header.append(identity, element('small', 'provider-label', providerLabel(account.provider)), dots)
    if (account.deleting) {
      header.append(element('span', 'account-deleting', t(89)))
    } else if (snapshot.unavailable.includes(account.id)) {
      header.append(control('!', t(36), () => report({ code: 'UTR-018' })))
    }
  } else {
    identity.append(avatar(null), element('span', 'account-name', t(17)))
    header.append(identity)
  }
  if (!account?.deleting && !needsSignIn) {
    const add = control(
      '+',
      t(279, { name: account?.label ?? t(17) }),
      () => newProject(account),
      'icon-btn account-add-project',
    )
    add.setAttribute('aria-haspopup', 'dialog')
    header.append(add)
  }
  group.append(header)
  if (needsSignIn) {
    const signInButton = control(t(37), t(37), () => chooseLogin(account), 'action account-login')
    signInButton.setAttribute('aria-controls', 'login-view')
    group.append(signInButton)
  }
  const query = chatSearchQuery.trim()
  const accountSessions =
    account && !query
      ? snapshot.sessions.filter((session) => session.profile === account.id && session.project === null)
      : []
  for (const session of accountSessions) children.append(renderSession(session))
  if (!projects.length && !query) children.append(element('p', 'account-empty', t(needsSignIn ? 300 : 38)))
  let renderedCount = 0
  for (const project of projects) {
    const block = renderProject(project)
    if (block) {
      children.append(block)
      renderedCount++
    }
  }
  if (query && !renderedCount) return null
  group.append(children)
  if (!account?.deleting) wireProjectDrop(group, projects, account?.id ?? null, null)
  return group
}

const headerSegments = Intl.Segmenter && new Intl.Segmenter(undefined, { granularity: 'grapheme' })
function clampHeaderPart(value, limit = 15, suffix = '…') {
  if (!value) return ''
  let prefix = '', length = 0
  for (const part of headerSegments?.segment(String(value)) ?? String(value)) {
    if (length++ === limit) return prefix.trimEnd() + suffix
    prefix += part.segment ?? part
  }
  return prefix
}

async function restartChat(project, chat) {
  try {
    const running = snapshot.sessions.find(item =>
      item.chat === chat.id && item.profile === chat.profile && item.project === project.name)
    if (running) await api('/sessions/stop', { id: running.id })
    await start({ profile: chat.profile, project: project.name, chat: chat.id, mode: 'resume' })
  } catch (error) { report(error) }
}

function sessionLabel(session, withContext = true) {
  const owner = profile(session.profile)
  let action = session.mode === 'login' ? t(37) : session.mode === 'shell' ? t(33) : t(39)
  if (session.chat) {
    action = snapshot.projects.find(project => project.name === session.project)?.chats
      .find(chat => chat.id === session.chat && chat.profile === session.profile)?.title || action
  }
  return withContext ? [session.project, action, owner?.label].filter(Boolean).join(' · ') : action
}

function buildCliReleaseRows(installed) {
  return installed.map(release => {
    const row = element('div', 'cli-version')
    row.style.setProperty('--provider', providerColors[release.provider])
    const actions = element('div', 'cli-version-actions')
    row.append(element('strong', '', providerLabel(release.provider)), element('span', 'version', release.current), actions)
    if (release.updating) {
      const progress = element('progress', 'cli-update-progress')
      progress.max = 100
      progress.value = release.updatePercent ?? 0
      progress.setAttribute('aria-label', t(60))
      actions.append(progress)
    } else if (release.available) {
      const update = control('', t(59, { version: release.latest }), async () => {
        try { await api('/cli/update', { provider: release.provider }); await refresh() } catch (error) { report(error) }
      }, 'action cli-update')
      const arrow = element('span', '', '↑')
      arrow.setAttribute('aria-hidden', 'true')
      update.append(arrow, element('span', '', release.latest))
      update.disabled = release.busy
      if (release.busy) update.title = t(170)
      actions.append(update)
    }
    if (release.error) {
      const text = t(window.TerminalI18n.errorId(release.error))
      actions.append(control('!', text, () => report({ code: release.error })))
    }
    return row
  })
}

function buildAppReleaseRow(release) {
  const row = element('div', 'cli-version app-version')
  row.append(element('strong', '', 'Utaru'), element('span', 'version', release.current))
  if (release.update) {
    const link = element('a', 'cli-update app-update')
    const arrow = element('span', '', '↑')
    arrow.setAttribute('aria-hidden', 'true')
    link.append(arrow, element('span', '', release.update.version))
    const channel = release.current.includes('-dev.') ? 'dev' : 'latest'
    link.dataset.channel = row.dataset.channel = channel
    link.href = release.update.url
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.title = t(97, { version: release.update.version }) + ' · ' + channel
    link.setAttribute('aria-label', link.title)
    row.append(link)
  }
  return row
}

function renderReleases() {
  const footer = byId('cli-versions')
  const installed = snapshot.releases.filter(release => release.current)
  footer.hidden = installed.length === 0
  footer.replaceChildren(...buildCliReleaseRows(installed))
  byId('connect-terminal').disabled = terminalProjects().length === 0
  const app = byId('app-version')
  const release = snapshot.appRelease
  app.replaceChildren()
  if (release) app.append(buildAppReleaseRow(release))
  const updatesCli = byId('settings-updates-cli')
  if (updatesCli) {
    updatesCli.replaceChildren(...(installed.length ? buildCliReleaseRows(installed) : [element('span', 'vault-empty', '—')]))
  }
  const updatesApp = byId('settings-updates-app')
  if (updatesApp) {
    updatesApp.replaceChildren(...(release ? [buildAppReleaseRow(release)] : [element('span', 'vault-empty', '—')]))
  }
  const aboutVersion = byId('settings-about-version')
  if (aboutVersion) aboutVersion.textContent = release?.current ? `v${release.current}` : ''
}

function render() {
  botUi.sync()
  splitChat.sync(snapshot.sessions)
  integrationsUi.checkCallback()
  if (active && switchingChat !== active && !webChatEdit.open && !activeSession()) {
    selectSession(snapshot.sessions.find(session => !(session.mode === 'login' && session.view === 'utaru'))?.id || null, true)
  }
  if (!drag && !accountDrag && !listDrag && !botUi.dragging()) {
    const scroll = layout.scrollTop
    const openActions = expandedChatActions && layout.querySelector('.chat-row-actions[data-expanded="true"]')
    const openKey = openActions?.dataset.chatKey
    const focusedAction = openActions ? [...openActions.querySelectorAll('button')].indexOf(document.activeElement) : -1
    const priorFocus = layout.contains(document.activeElement) && document.activeElement.getAttribute('aria-label')
    const query = chatSearchQuery.trim()
    const botSidebar = query ? null : botUi.sidebar()
    if (lastFilter !== query) { lastFilter = query; searchFolds.clear() }
    const actions = botSidebar ? [botSidebar] : []
    const reorderable = !query && snapshot.profiles.length > 1
    let matchedGroups = 0
    for (const account of snapshot.profiles) {
      const rendered = renderAccount(account, snapshot.projects.filter(project => project.profile === account.id))
      if (!rendered) continue
      if (reorderable) actions.push(accountDrop(account.id))
      actions.push(rendered)
      matchedGroups++
    }
    if (reorderable) actions.push(accountDrop(null))
    const lists = snapshot.projectLists || []
    const listReorderable = !query && lists.length > 1
    const validListIds = new Set(lists.map(item => item.id))
    for (const list of lists) {
      const rendered = renderList(list, snapshot.projects.filter(project => !project.profile && project.list === list.id))
      if (rendered) {
        if (!actions.some(x=>x.classList?.contains('list-divider'))) actions.push(element('div','list-divider',t(1218)))
        if (listReorderable) actions.push(listDrop(list.id))
        actions.push(rendered)
        matchedGroups++
      }
    }
    if (listReorderable) actions.push(listDrop(null))
    const purgatory = snapshot.projects.filter(project => !project.profile && (!project.list || !validListIds.has(project.list)))
    if (purgatory.length) {
      const rendered = renderAccount(null, purgatory)
      if (rendered) {
        actions.push(rendered)
        matchedGroups++
      }
    }
    if (query && matchedGroups === 0) actions.push(element('p', 'sidebar-empty', t(1236)))
    for (const operation of snapshot.pending) {
      actions.push(control(t(40, { name: operation.oldName }), t(40, { name: operation.oldName }), async () => {
        try {
          await api('/projects/retry', { id: operation.id })
          await refresh()
        } catch (error) {
          report(error)
        }
      }, 'action'))
    }
    layout.replaceChildren(...actions)
    UtaruLayout.decorateTree?.(layout)
    if (layout.scrollTop !== scroll) layout.scrollTop = scroll
    syncProjectMenu()
    if (openKey) {
      const current = layout.querySelector('.chat-row-actions[data-chat-key="' + CSS.escape(openKey) + '"]')
      if (current?.getClientRects().length) {
        openChatRowActions(current, true)
        current.querySelectorAll('button')[focusedAction]?.focus({ preventScroll: true })
      } else collapseChatRowActions()
    } else if (priorFocus) {
      [...layout.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === priorFocus)?.focus({ preventScroll: true })
    }
  }
  syncAppearanceDemo()
  const session = appearanceDemo?.info ?? activeSession()
  const callback = byId('oauth-callback')
  callback.hidden = !(session?.loginMethod === 'oauth' && profile(session.profile)?.provider === 'codex')
  const link = byId('oauth-link')
  link.hidden = !session?.authUrl
  if (session?.authUrl) link.href = session.authUrl
  else link.removeAttribute('href')
  updateTerminalAuth()
  const header = byId('active-session-bar')
  const identity = byId('active-session-identity')
  const loginOpen = Boolean(accountLogin.profile())
  const projectsHeader = !loginOpen ? projectsUi.header() : null
  const botHeader = !loginOpen && !projectsHeader && !session ? botUi.header() : null
  const chatSession = !loginOpen && !projectsHeader && ['new', 'resume'].includes(session?.mode)
  const splitHeader = loginOpen || Boolean(projectsHeader) || chatSession || !session
  policyUi.sync()
  header.toggleAttribute('data-chat', splitHeader)
  const showRightTools = Boolean(botHeader || projectsHeader)
  activeSessionTools.hidden = !showRightTools
  activeSessionBotActions.replaceChildren()
  activeSessionBotActions.hidden = !showRightTools
  identity.replaceChildren()
  if (loginOpen) {
    identity.append(element('span', 'active-session-label', t(1177)))
  } else if (projectsHeader) {
    const labelNode = element('span', 'active-session-label', projectsHeader.title)
    labelNode.title = projectsHeader.title
    identity.append(labelNode)
    activeSessionBotActions.append(...projectsHeader.actions)
  } else if (session) {
    const owner = profile(session.profile)
    const projectLabel = appearanceDemo ? t(432) : (session.project || owner?.label || '')
    const labelNode = element('span', 'active-session-label', projectLabel)
    if (projectLabel) labelNode.title = projectLabel
    identity.append(avatar(owner), labelNode);identity.style.setProperty('--provider',owner?.accent||'var(--link)')
    if(chatSession&&!appearanceDemo){
      labelNode.classList.add('contour-project')
      labelNode.removeAttribute('title')
      labelNode.textContent = clampHeaderPart(projectLabel)
      labelNode.title = projectLabel
      const title = sessionLabel(session, false)
      const chatName = element('strong', 'contour-title', clampHeaderPart(title))
      chatName.title = title
      if(projectLabel)identity.append(element('span','crumb-divider','·'))
      identity.append(chatName)
    }else if(session.project&&!appearanceDemo){
      labelNode.tabIndex=0;labelNode.role='button';labelNode.classList.add('contour-project')
      const targetProject=snapshot.projects.find(p=>p.name===session.project)
      labelNode.onclick=()=>targetProject&&showProjectMenu(targetProject,labelNode)
      labelNode.onkeydown=e=>{if(['Enter',' '].includes(e.key))labelNode.click()}
    }
  } else if (botHeader) {
    const labelNode = element('span', 'active-session-label', botHeader.name)
    labelNode.title = botHeader.name
    identity.append(botHeader.avatar, labelNode)
    activeSessionBotActions.append(
      control('⋯', t(920), () => void botHeader.openMenu(), 'icon-btn'),
      control(t(806), t(806), () => void botHeader.openTasks(), 'action'),
    )
  }
  header.hidden = !identity.hasChildNodes()
  renderUsage()
  renderReleases()
  accountLogin.render()
  applyTheme()
  if (pendingChatSwitch) {
    const queued = snapshot.sessions.find(item => item.id === pendingChatSwitch.id)
    if (!queued) pendingChatSwitch = null
    else if (queued.status === 'idle' && !switchingChat && !webChatEdit.open) {
      const { view, id } = pendingChatSwitch
      pendingChatSwitch = null
      void switchChat(view, id)
    }
  }
}

function resizeTerminal() {
  if (appearanceDemo || accountLogin.profile()) return
  fit?.fit()
  if (terminal && socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ cols: terminal.cols, rows: terminal.rows }))
  }
  scheduleAuthPosition()
}

function updateTerminalAuth() {
  terminalAuth.hidden = !Array.from(terminalAuth.children).some(child => !child.hidden)
  scheduleAuthPosition()
}

function scheduleAuthPosition() {
  if (terminalAuth.hidden || authPositionFrame) return
  authPositionFrame = requestAnimationFrame(() => {
    authPositionFrame = null
    positionTerminalAuth()
  })
}

function positionTerminalAuth() {
  const screen = terminalScreen?.getBoundingClientRect()
  if (!screen?.height || terminalAuth.hidden) return
  const buffer = terminal.buffer.active
  const cursorRow = buffer.baseY + buffer.cursorY - buffer.viewportY
  let visibleRows = cursorRow >= 0 && cursorRow < terminal.rows ? cursorRow + 1 : 0
  for (let row = terminal.rows - 1; row >= visibleRows; row--) {
    if (buffer.getLine(buffer.viewportY + row)?.translateToString(true)) {
      visibleRows = row + 1
      break
    }
  }
  const outputBottom = screen.top + visibleRows * screen.height / terminal.rows
  // The panel keeps its space below xterm and moves upward only over blank rows.
  const offset = Math.min(0, outputBottom - terminalPane.getBoundingClientRect().bottom)
  terminalAuth.style.top = `${offset}px`
}

function chatVisible(pane) {
  return authUi.isAuthenticated() && !appearanceDemo && !accountLogin.profile() && !projectsUi.active() &&
    document.visibilityState === 'visible' && document.hasFocus() && Boolean(pane.getClientRects().length)
}

function sendChatViewing() {
  if (socket?.readyState === WebSocket.OPEN) {
    const pane = activeSession()?.view === 'utaru' ? webChatPane : workspace
    socket.send(JSON.stringify({ viewing: chatVisible(pane) }))
  }
  splitChat.sendViewing()
}

function clearSocketTimers() {
  clearInterval(socketPingTimer)
  clearTimeout(socketPongTimer)
  clearTimeout(socketSyncTimer)
  socketPingTimer = socketPongTimer = socketSyncTimer = null
}

function reconnectActiveSocket(id = active) {
  if (!id || active !== id) return
  clearTimeout(reconnect)
  clearSocketTimers()
  const stale = socket
  socket = null
  if (stale) {
    try { stale.close() } catch {}
  }
  connect(id)
}

function resyncActiveSocket(id = active) {
  if (!id || active !== id || appearanceDemo || accountLogin.profile()) return
  const session = snapshot.sessions.find(item => item.id === id)
  if (session?.view !== 'utaru') return
  if (!socket || socket.readyState === WebSocket.CLOSING || socket.readyState === WebSocket.CLOSED) {
    reconnectActiveSocket(id)
    return
  }
  if (socket.readyState !== WebSocket.OPEN) return
  const target = socket
  clearTimeout(socketSyncTimer)
  try {
    target.send(JSON.stringify({ sync: true }))
  } catch {
    reconnectActiveSocket(id)
    return
  }
  socketSyncTimer = setTimeout(() => {
    if (active === id && socket === target) reconnectActiveSocket(id)
  }, 3500)
}

function syncActiveWebChat(state) {
  if (!active || appearanceDemo || accountLogin.profile()) return
  const live = state?.sessions?.find(item => item.id === active)
  if (!live || live.view !== 'utaru') return
  const displayed = webChat.status()
  if (displayed && displayed !== live.status) resyncActiveSocket(active)
}

function connect(id) {
  clearSocketTimers()
  if (webChat.status()) webChat.connection('reconnecting')
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const connection = new WebSocket(`${scheme}//${location.host}/ws/${id}`)
  socket = connection
  connection.binaryType = 'arraybuffer'
  if (snapshot.sessions.find(item => item.id === id)?.view === 'utaru') {
    socketSyncTimer = setTimeout(() => {
      if (active === id && socket === connection) reconnectActiveSocket(id)
    }, 12000)
  }
  connection.onopen = () => {
    if (socket !== connection) return
    terminal?.reset()
    resizeTerminal()
    sendChatViewing()
    if (snapshot.sessions.find(item => item.id === id)?.view === 'utaru') {
      socketPingTimer = setInterval(() => {
        if (active !== id || socket !== connection || connection.readyState !== WebSocket.OPEN) return
        clearTimeout(socketPongTimer)
        try {
          connection.send(JSON.stringify({ ping: true }))
        } catch {
          reconnectActiveSocket(id)
          return
        }
        socketPongTimer = setTimeout(() => {
          if (active === id && socket === connection) reconnectActiveSocket(id)
        }, 8000)
      }, 20_000)
    }
  }
  connection.onmessage = event => {
    if (socket !== connection) return
    clearTimeout(socketPongTimer)
    clearTimeout(socketSyncTimer)
    socketPongTimer = socketSyncTimer = null
    if (typeof event.data !== 'string') terminal?.write(new Uint8Array(event.data))
    else {
      const notice = JSON.parse(event.data)
      if (notice.type === 'pong') return
      if (notice.type === 'web-chat') return webChat.receive(notice)
      if (notice.type === 'web-chat-closed' && notice.error) {
        const session = activeSession()
        if (session?.chat) chatNativeFallback.add(session.profile + '/' + session.chat)
        report({ code: notice.error })
      } else if (notice.type === 'web-chat-closed' && !notice.coordinated) report({ code: 'UTR-252' })
      const exit = notice.exit
      if (exit && !notice.coordinated) report({ code: 'UTR-033' })
      void refresh()
    }
  }
  connection.onclose = event => {
    if (active !== id || socket !== connection) return
    clearSocketTimers()
    if (event.code === 1008 && activeSession()?.connecting) {
      const session = activeSession()
      chatNativeFallback.add(session.profile + '/' + session.chat)
      report({ code: 'UTR-247' })
    }
    webChat.connection('reconnecting')
    void refresh()
    reconnect = setTimeout(() => {
      if (active === id && socket === connection) connect(id)
    }, 1400)
  }
}

// CLI is an explicit rescue action. Reopening a saved chat always requests the web view.
function selectSavedChat(session) {
  if (selectSession(session.id) === false) return false
  if (!session.chat || !['new', 'resume'].includes(session.mode)) return
  if (session.view !== 'utaru' || pendingChatSwitch?.id === session.id) void switchChat('utaru', session.id)
}

function selectSession(id, skipRender = false) {
  if (!skipRender && id !== active && !webChat.canLeave()) return false
  botUi.close()
  const session = snapshot.sessions.find(session => session.id === id)
  if (session?.mode === 'login' && session.view === 'utaru') return chooseLogin(profile(session.profile))
  if (!skipRender) accountLogin.close()
  if (!skipRender && narrow.matches && session) setSidebar(false)
  if (id === active) {
    if (id && !socket && authUi.isAuthenticated()) reconnectActiveSocket(id)
    return
  }
  hideThemeMenus()
  appearanceDemo?.close()
  appearanceDemo = null
  active = id
  const callback = byId('oauth-callback')
  callback.reset()
  callback.hidden = true
  clearTimeout(reconnect)
  clearSocketTimers()
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ viewing: false }))
  socket?.close()
  socket = null
  disposeTerminalAuth?.()
  disposeTerminalAuth = null
  if (terminalScreen) terminalSizeObserver.unobserve(terminalScreen)
  terminalScreen = null
  terminal?.dispose()
  terminal = null
  fit = null
  terminalPane.replaceChildren()
  terminalAuth.style.top = ''
  updateTerminalAuth()
  const styled = session?.view === 'utaru'
  if (!styled || splitChat.sessionId() === id) splitChat.close()
  workspace.hidden = !id || styled
  webChat.show(styled ? session : null, profile(session?.profile))
  byId('empty').hidden = Boolean(id)
  if (styled) {
    connect(id)
  } else if (id) {
    terminal = new window.Terminal({
      fontFamily: selectedFontFamily(),
      fontSize, scrollback: 10000, scrollSensitivity: 2,
      minimumContrastRatio: 6, // xterm halves the minimum for dim text.
    })
    fit = new window.FitAddon.FitAddon()
    terminal.loadAddon(fit)
    terminal.open(terminalPane)
    applyTheme()
    const encoder = new TextEncoder()
    terminal.onData(input => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(encoder.encode(input))
    })
    if (session?.mode === 'login') {
      terminalScreen = terminal.element.querySelector('.xterm-screen')
      terminalSizeObserver.observe(terminalScreen)
      disposeTerminalAuth = window.TerminalAuth.attach(terminal, terminalAuth, updateTerminalAuth)
      terminal.onRender(scheduleAuthPosition)
      terminal.onScroll(scheduleAuthPosition)
    } else {
      disposeTerminalAuth = window.TerminalAuth.attach(terminal, terminalPane)
    }
    window.TerminalClipboard.attach(terminal, session?.mode === 'new' || session?.mode === 'resume')
    connect(id)
    resizeTerminal()
    if (!narrow.matches && !coarse.matches) terminal.focus()
  }
  void syncAccountTheme()
  if (!skipRender) render()
}

async function start(payload) {
  if (narrow.matches && ['new', 'resume', 'shell'].includes(payload.mode)) setSidebar(false)
  status(() => t(42))
  try {
    if (['new', 'resume'].includes(payload.mode)) {
      payload.view ??= chatViewValue
    }
    if (payload.view === 'utaru' && payload.mode === 'resume') payload.preview = true
    const result = await api('/sessions/start', payload)
    if (payload.chat) chatNativeFallback.delete(payload.profile + '/' + payload.chat)
    showSession(result)
    status()
    await refresh()
  } catch (error) {
    report(error)
    if (payload.view === 'utaru' && payload.chat && ['UTR-243', 'UTR-244', 'UTR-247'].includes(error.code)) {
      chatNativeFallback.add(payload.profile + '/' + payload.chat)
      render()
    }
  }
}

async function switchChat(view, id = active) {
  const session = snapshot.sessions.find(item => item.id === id)
  if (!session || !['new', 'resume'].includes(session.mode)) return
  if (!session.chat) {
    report({ code: 'UTR-250' })
    return
  }
  if (!switchingChat && (session.view ?? 'cli') === view) {
    if (pendingChatSwitch?.id === id) {
      pendingChatSwitch = null
      status()
      render()
    }
    return
  }
  if (switchingChat || session.status !== 'idle') {
    pendingChatSwitch = { id, view }
    status(() => t(332))
    render()
    return
  }
  if (id === active && !webChat.canLeave()) return
  switchingChat = id
  render()
  try {
    const next = await api('/chats/view', { id, view })
    chatNativeFallback.delete(session.profile + '/' + session.chat)
    if (pendingChatSwitch?.id === id) pendingChatSwitch.id = next.id
    snapshot.sessions = snapshot.sessions.filter(item => item.id !== id)
    if (active === id) showSession(next)
    else if (!snapshot.sessions.some(item => item.id === next.id)) snapshot.sessions.push(next)
    status()
    await refresh()
  } catch (error) {
    if (error.code === 'UTR-249') {
      await refresh()
      const current = snapshot.sessions.find(item => item.id === id)
      if (current && current.status !== 'idle') {
        pendingChatSwitch ??= { id, view }
        status(() => t(332))
      } else report(error)
    } else report(error)
  }
  finally {
    switchingChat = null
    render()
  }
}

webChatEdit.addEventListener('beforetoggle', event => {
  if (event.newState === 'open' && pendingChatSwitch?.id === active) pendingChatSwitch = null
})
webChatEdit.addEventListener('close', () => {
  if (active && !activeSession() && !switchingChat) selectSession(null)
})

function showSession(session) {
  snapshot.sessions = snapshot.sessions.filter(item => item.id !== session.id).concat(session)
  if (narrow.matches) setSidebar(false)
  selectSession(session.id)
}

function activeSession() {
  return snapshot.sessions.find(item => item.id === active)
}

function themeAccount() {
  const session = activeSession()
  return session?.view === 'utaru' ? undefined : profile(session?.profile)
}

function usesUtaruTheme(session = activeSession()) {
  if (!byId('bot-view').hidden) return true
  return session ? session.view === 'utaru' : chatViewValue === 'utaru'
}

function themeName(name) {
  return name.replace(/(^|[- ])([a-z])/g, (_, separator, first) => (separator ? ' ' : '') + first.toUpperCase())
}

function positionAppearanceMenu(menu, button) {
  positionSubmenu(menu, button, settingsDialog, 380)
}

function appearancePicker(button, menu, preview, commit) {
  return window.UtaruAppearanceMenu({
    button, menu, preview: preview ?? (() => {}), commit,
    position: () => positionAppearanceMenu(menu, button),
  })
}

const chatDensityPicker = appearancePicker(chatDensityPreference, chatDensityMenu, null, density => {
  chatDensityValue = density
  chatDensityPicker.select(density)
  webChat.setDensity(density)
  updatePreferences({ chatDensity: density })
})
const languagePicker = appearancePicker(languageButton, languageMenu, null, value => {
  languageValue = value
  languagePicker.select(value)
  localStorage.setItem('utaru.language', value)
  void applyLanguage().catch(report)
})
const interfaceScalePicker = appearancePicker(interfaceScaleSelect, interfaceScaleMenu, null, value => {
  interfaceScaleValue = value
  interfaceScalePicker.select(value)
  localStorage.setItem('utaru.interfaceScale', value)
  applyInterfaceScale()
})

function renderSettingsMenus() {
  chatDensityPicker.render([['', [['full', t(370)], ['compact', t(371)], ['minimal', t(372)]]]], chatDensityValue)
  languagePicker.render([['', [['auto', t(4)], ['en', t(392)], ['ru', t(393)]]]], languageValue)
  interfaceScalePicker.render([['', scaleChoices.map(value => [value, value + '%'])]], interfaceScaleValue)
}

const themePicker = appearancePicker(themeButton, themeMenu, value => {
  if (themePreview === value) return
  themePreview = value
  refreshAppearancePreview()
}, value => usesUtaruTheme() ? selectUtaruTheme(value) : void changeTheme(value))
const themeLightPicker = appearancePicker(themeLightButton, themeLightMenu, value => {
  if (themePreview === value) return
  themePreview = value
  refreshAppearancePreview()
}, value => selectUtaruLightTheme(value))
const themeDarkPicker = appearancePicker(themeDarkButton, themeDarkMenu, value => {
  if (themePreview === value) return
  themePreview = value
  refreshAppearancePreview()
}, value => selectUtaruDarkTheme(value))
const fontPicker = appearancePicker(fontButton, fontMenu, value => {
  previewFontName = value
  void paintFont(value ?? font).catch(() => {})
}, value => void selectFont(value))

function colorGroups(groups) {
  return [[t(259), groups.dark], [t(260), groups.light], ['', groups.adaptive ?? []]]
}

function nativeThemeGroups(account, choices, unknown) {
  if (!account) {
    return [['', [['dark', t(5)], ['light', t(6)], ['auto', t(4)]]]]
  }
  const groups = { dark: [], light: [], adaptive: [] }
  if (account.provider === 'codex') groups.adaptive.push(['', t(4)])
  else if (!Object.hasOwn(choices, 'terminal')) groups.adaptive.push(['terminal', t(91)])
  for (const [value, palette] of Object.entries(choices)) {
    const group = palette ? (window.UtaruTheme.isDark(palette[0]) ? 'dark' : 'light') : 'adaptive'
    groups[group].push([value, value === 'terminal' ? t(91) : themeName(value)])
  }
  if (unknown) groups.adaptive.push([unknown, unknown])
  return colorGroups(groups)
}

function utaruThemeGroups(customThemes) {
  const groups = { dark: [['dark', t(5)]], light: [['light', t(6)], ['silver', t(305)]], legacy: [] }
  for (const theme of customThemes) {
    if (theme.legacy) {
      groups.legacy.push([theme.id, theme.name, { disabled: true, legacy: true, legacyTitle: t(569) }])
    } else {
      groups[theme.mode].push([theme.id, theme.name])
    }
  }
  return [['', [['auto', t(1403)]]], ...colorGroups(groups), [t(567), groups.legacy]]
}

function utaruToneThemeGroups(customThemes, mode) {
  const builtInChoices = mode === 'light' ? [['light', t(6)], ['silver', t(305)]] : [['dark', t(5)]]
  const choices = [...builtInChoices]
  const legacy = []
  for (const theme of customThemes) {
    if (theme.mode !== mode) continue
    if (theme.legacy) legacy.push([theme.id, theme.name, { disabled: true, legacy: true, legacyTitle: t(569) }])
    else choices.push([theme.id, theme.name])
  }
  return [['', choices], [t(567), legacy]]
}

function hideThemeMenus() {
  for (const menu of [themeMenu, themeLightMenu, themeDarkMenu]) {
    if (menu?.matches(':popover-open')) menu.hidePopover()
  }
}

function updateThemePicker(key, selected, groups, disabled = false) {
  if (themeOptionsKey === key) themePicker.select(selected)
  else {
    themeOptionsKey = key
    themePicker.render(groups(), selected)
  }
  themeButton.title = themeButton.textContent
  themeButton.disabled = disabled
}

function updateToneThemePicker(mode, key, selected, groups) {
  const picker = mode === 'light' ? themeLightPicker : themeDarkPicker
  const button = mode === 'light' ? themeLightButton : themeDarkButton
  const prevKey = mode === 'light' ? themeLightOptionsKey : themeDarkOptionsKey
  if (prevKey === key) picker.select(selected)
  else {
    if (mode === 'light') themeLightOptionsKey = key
    else themeDarkOptionsKey = key
    picker.render(groups(), selected)
  }
  button.title = button.textContent
}

function isValidUtaruThemeChoice(value) {
  return typeof value === 'string' && (chatTheme.builtIn.includes(value) || value.startsWith('custom:'))
}

function isValidUtaruTheme(value) {
  return value === 'auto' || isValidUtaruThemeChoice(value)
}

function utaruTheme(value) {
  if (customChatThemes?.has(value)) return customChatThemes.get(value)
  if (builtInChatThemes?.has(value)) return builtInChatThemes.get(value)
  for (const cached of [chatTheme.cachedTheme, chatTheme.cachedLightTheme, chatTheme.cachedDarkTheme]) {
    if (cached?.id === value) return cached
  }
  return undefined
}

function currentUtaruToneTheme(mode) {
  const fallback = mode === 'light' ? 'light' : 'dark'
  const remembered = mode === 'light' ? rememberedUtaruLightTheme : rememberedUtaruDarkTheme
  const builtInForMode = mode === 'light' ? ['light', 'silver'] : ['dark']
  if (builtInForMode.includes(remembered)) return remembered
  if (customChatThemes) {
    const custom = customChatThemes.get(remembered)
    return custom && !custom.legacy && custom.mode === mode ? remembered : fallback
  }
  const cached = utaruTheme(remembered)
  return cached && cached.mode === mode ? remembered : fallback
}

function currentUtaruLightTheme() {
  return currentUtaruToneTheme('light')
}

function currentUtaruDarkTheme() {
  return currentUtaruToneTheme('dark')
}

function currentUtaruTheme() {
  if (rememberedUtaruTheme === 'auto') return 'auto'
  const custom = customChatThemes?.get(rememberedUtaruTheme)
  if (custom) return custom.legacy ? 'dark' : rememberedUtaruTheme
  return utaruTheme(rememberedUtaruTheme) || chatTheme.builtIn.includes(rememberedUtaruTheme) ? rememberedUtaruTheme : 'dark'
}

function resolvedUtaruTheme(selection = currentUtaruTheme()) {
  if (selection === 'auto') return dark.matches ? currentUtaruDarkTheme() : currentUtaruLightTheme()
  return selection
}

function themeWithMode(theme) {
  const mode = theme.mode === 'light' || theme.tone === 'White' ? 'light'
    : theme.mode === 'dark' || theme.tone === 'Black' ? 'dark'
    : (window.UtaruTheme.isDark(theme.colors?.background || '#111319') ? 'dark' : 'light')
  return { ...theme, tone: theme.tone ?? (mode === 'light' ? 'White' : 'Black'), mode }
}

function syncAppearanceDemo() {
  const session = activeSession()
  const show = session?.view !== 'utaru' && (usesUtaruTheme(session) && themePreview !== null)
  if (show === Boolean(appearanceDemo)) return false
  if (show) {
    appearanceDemo = window.UtaruThemeDemo({ t, receive: webChat.receive })
    workspace.hidden = byId('empty').hidden = true
    webChat.show(appearanceDemo.info, { provider: 'codex' }, appearanceDemo.act)
    appearanceDemo.show()
  } else {
    appearanceDemo.close()
    appearanceDemo = null
    webChat.show(null)
    workspace.hidden = !session
    byId('empty').hidden = Boolean(session)
    resizeTerminal()
  }
  sendChatViewing()
  return true
}

function refreshAppearancePreview() {
  if (syncAppearanceDemo()) render()
  else applyTheme()
}

function closeAppearanceDemo() {
  hideThemeMenus()
}

function paintUtaruTheme(theme) {
  const custom = utaruTheme(theme)
  chatTheme.apply(theme, custom)
  document.documentElement.removeAttribute('data-account-palette')
}

function applyTheme() {
  const session = activeSession()
  const root = document.documentElement
  if (accountLogin.profile() || usesUtaruTheme(session)) {
    const saved = currentUtaruTheme()
    const isSystem = saved === 'auto'
    const cachedCustom = [chatTheme.cachedTheme, chatTheme.cachedLightTheme, chatTheme.cachedDarkTheme]
      .filter((item, index, arr) => item?.id?.startsWith('custom:') && arr.findIndex(other => other?.id === item.id) === index)
    const themes = customChatThemes ? [...customChatThemes.values()] : cachedCustom
    const key = JSON.stringify(['utaru', catalog?.code, themes.map(({ id, mode, legacy }) => [id, mode, Boolean(legacy)])])
    updateThemePicker(key, saved, () => utaruThemeGroups(themes))
    themeLightRow.hidden = !isSystem
    themeDarkRow.hidden = !isSystem
    if (isSystem) {
      updateToneThemePicker('light', key + ':light', currentUtaruLightTheme(), () => utaruToneThemeGroups(themes, 'light'))
      updateToneThemePicker('dark', key + ':dark', currentUtaruDarkTheme(), () => utaruToneThemeGroups(themes, 'dark'))
    } else {
      if (themeLightMenu.matches(':popover-open')) themeLightMenu.hidePopover()
      if (themeDarkMenu.matches(':popover-open')) themeDarkMenu.hidePopover()
    }
    paintUtaruTheme(resolvedUtaruTheme(themePreview ?? saved))
    return
  }
  themeLightRow.hidden = true
  themeDarkRow.hidden = true
  if (themeLightMenu.matches(':popover-open')) themeLightMenu.hidePopover()
  if (themeDarkMenu.matches(':popover-open')) themeDarkMenu.hidePopover()
  const account = profile(session?.profile)
  const isChat = ['new', 'resume'].includes(session?.mode)
  const accountTheme = accountThemes.get(account?.id)
  const themeReady = account && accountTheme !== undefined && Object.hasOwn(themeCatalog, account.provider)
  const choices = themeCatalog[account?.provider] ?? {}
  const selected = account ? accountTheme ?? (account.provider === 'codex' ? '' : 'terminal') : lastChatTheme?.mode ?? globalTheme
  const unknown = account && selected && !Object.hasOwn(choices, selected) && selected !== 'terminal' ? selected : ''
  const key = JSON.stringify(['cli', account?.provider, unknown, catalog?.code, Boolean(themeCatalog[account?.provider])])
  updateThemePicker(key, selected, () => nativeThemeGroups(account, choices, unknown),
    Boolean(account && (!themeCatalog[account.provider] || themeWrites.has(account.id))))
  if (appearanceDemo) {
    paintUtaruTheme(resolvedUtaruTheme())
    return
  }
  chatTheme.apply()

  const displayed = themePreview ?? selected
  const remembered = themePreview === null && (!account || (isChat && !themeReady)) ? lastChatTheme : null
  const palette = remembered ? remembered.palette : (Object.hasOwn(choices, displayed) ? choices[displayed] : null)
  const baseTheme = remembered?.mode ?? (account ? globalTheme : displayed)
  const defaultDark = baseTheme === 'dark' || (baseTheme === 'auto' && dark.matches)
  const [background, foreground, accent] = palette ?? (defaultDark
    ? ['#111319', '#e4e6ed', '#a4baff'] : ['#fafbff', '#20283a', '#2e509c'])
  const isDark = palette ? window.UtaruTheme.isDark(background) : defaultDark
  const mode = isDark ? 'dark' : 'light'
  root.dataset.theme = mode
  root.toggleAttribute('data-account-palette', Boolean(palette))
  if (palette) {
    const colors = window.UtaruTheme.interfaceColors(palette)
    for (const [name, color] of Object.entries(colors)) {
      root.style.setProperty('--account-' + name, color)
      if (['accent', 'danger'].includes(name)) {
        const ink = chatTheme.contrastInk(color)
        if (ink) root.style.setProperty('--account-' + name + '-fg', ink)
      }
    }
  }
  if (isChat && themeReady && themePreview === null && !themeWrites.has(account.id) &&
      (lastChatTheme?.mode !== mode || lastChatTheme.palette !== palette)) {
    lastChatTheme = { mode, palette }
    localStorage.setItem(lastChatThemeKey, JSON.stringify(lastChatTheme))
  }
  const selectionBackground = palette ? accent + '45' : (isDark ? '#374365' : '#cad8f7')
  const current = terminal?.options.theme
  if (terminal && (current?.background !== background || current.foreground !== foreground || current.cursor !== accent ||
      current.selectionBackground !== selectionBackground)) {
    terminal.options.theme = { background, foreground, cursor: accent, selectionBackground }
  }
}

async function syncAccountTheme() {
  const account = themeAccount()
  if (!account || document.hidden || themeReads.has(account.id) || themeWrites.has(account.id)) return
  const request = Symbol()
  themeReads.set(account.id, request)
  try {
    const { theme } = await api('/profiles/' + account.id + '/theme')
    if (themeReads.get(account.id) !== request) return
    if (accountThemes.get(account.id) !== theme) {
      accountThemes.set(account.id, theme)
      if (themeAccount()?.id === account.id) applyTheme()
    }
  } catch { /* Retry on the next poll and retain the displayed theme. */ }
  finally {
    if (themeReads.get(account.id) === request) themeReads.delete(account.id)
  }
}

async function changeTheme(selected) {
  const account = themeAccount()
  if (!account) {
    globalTheme = selected
    localStorage.setItem('utaru.theme', globalTheme)
    lastChatTheme = null
    localStorage.removeItem(lastChatThemeKey)
    applyTheme()
    return
  }
  const previous = accountThemes.get(account.id)
  themeReads.delete(account.id)
  themeWrites.add(account.id)
  accountThemes.set(account.id, selected || null)
  applyTheme()
  try {
    const { theme } = await api('/profiles/' + account.id + '/theme', { theme: selected || null })
    accountThemes.set(account.id, theme)
  } catch (error) {
    accountThemes.set(account.id, previous)
    report(error)
  } finally {
    themeWrites.delete(account.id)
    if (themeAccount()?.id === account.id) applyTheme()
  }
}

async function loadThemeCatalog() {
  const response = await fetch('/themes.json')
  if (!response.ok) throw new Error('Could not load themes.')
  themeCatalog = await response.json()
  applyTheme()
}

async function applyLanguage(startup = false) {
  const request = ++languageRequest
  const selected = languageValue
  const russian = selected === 'ru' || (selected === 'auto' && navigator.language.toLowerCase().startsWith('ru'))
  const loadCatalog = async (file, code, attempts) => {
    const result = window.TerminalI18n.parseCatalog(await startupRead('/languages/' + file + '.ini', attempts))
    if (result.code !== code) throw new Error('Invalid language.')
    return result
  }
  english ??= await loadCatalog('English', 'en', startup ? 6 : 1)
  if (russian) russianCatalog ??= await loadCatalog('Russian', 'ru', 1).catch(error => {
    if (!startup) throw error
    return null
  })
  if (request !== languageRequest) return
  catalog = russian && russianCatalog ? russianCatalog : english
  document.documentElement.lang = catalog.code
  if (settingsDialog.open && !skillPanel.hidden) void globalSkills.load()
  if (settingsDialog.open && !pluginPanel.hidden) void globalPlugins.load()
  document.querySelectorAll('[data-text]').forEach(node => { node.textContent = t(node.dataset.text) })
  document.querySelectorAll('[data-ru]').forEach(node => { node.textContent = catalog?.code === 'ru' ? node.dataset.ru : node.dataset.en })
  document.querySelectorAll('[data-title]').forEach(node => {
    node.title = t(node.dataset.title)
    node.setAttribute('aria-label', node.title)
  })
  document.querySelectorAll('[data-label]').forEach(node => node.setAttribute('aria-label', t(node.dataset.label)))
  window.TerminalAuth?.refresh()
  window.TerminalClipboard?.localizeNotice()
  webChat.language()
  splitChat.language()
  syncVoiceForm()
  chatSounds.language()
  appearanceDemo?.show()
  projectsUi.rerender()
  authUi?.refreshLanguage()
  renderSettingsMenus()
  renderFontPicker()
  renderStatus()
  render()
}

function setSidebar(open, animate = true) {
  if (open !== sidebarOpen || !animate) sidebar.toggleAttribute('data-slide', animate)
  sidebarOpen = open
  sidebar.inert = !open
  sidebar.classList.toggle('collapsed', !open)
  byId('sidebar-backdrop').hidden = !open || !narrow.matches
  byId('sidebar-resizer').classList.toggle('hidden', !open)
  byId('sidebar-toggle-btn').setAttribute('aria-pressed', String(open))
  if (!open) {
    sidebarModeMenu.hidePopover()
    githubRepoFilterMenu.hidePopover()
    addMenu.hidePopover()
    accountMenu.hidePopover()
    listMenu.hidePopover()
    projectMenu.hidePopover()
    collapseChatRowActions()
  }
  resizeTerminal()
}

function rememberUtaruTheme(theme) {
  if (rememberedUtaruTheme !== theme) localStorage.setItem('utaru.chatTheme', theme)
  rememberedUtaruTheme = theme
  if (customChatThemes || builtInChatThemes) {
    chatTheme.cache(theme === 'auto' ? null : utaruTheme(theme))
  }
}

function rememberUtaruLightTheme(theme) {
  if (rememberedUtaruLightTheme !== theme) localStorage.setItem('utaru.chatThemeLight', theme)
  rememberedUtaruLightTheme = theme
  if (customChatThemes || builtInChatThemes) chatTheme.cacheForMode('light', utaruTheme(theme))
}

function rememberUtaruDarkTheme(theme) {
  if (rememberedUtaruDarkTheme !== theme) localStorage.setItem('utaru.chatThemeDark', theme)
  rememberedUtaruDarkTheme = theme
  if (customChatThemes || builtInChatThemes) chatTheme.cacheForMode('dark', utaruTheme(theme))
}

function selectUtaruTheme(theme) {
  rememberUtaruTheme(theme)
  updatePreferences({ chatTheme: theme })
  applyTheme()
}

function selectUtaruLightTheme(theme) {
  rememberUtaruLightTheme(theme)
  updatePreferences({ chatThemeLight: theme })
  applyTheme()
}

function selectUtaruDarkTheme(theme) {
  rememberUtaruDarkTheme(theme)
  updatePreferences({ chatThemeDark: theme })
  applyTheme()
}

function selectedFontFamily() {
  return fontFace ? fontFace.family + ', monospace' : '"JetBrains Mono", monospace'
}

function loadFontFace(name) {
  if (!name) return Promise.resolve(null)
  if (!fontFaces.has(name)) {
    const face = new FontFace('UtaruFont' + ++fontRequest, 'url("/fonts/' + encodeURIComponent(name) + '")')
    fontFaces.set(name, face.load().catch(error => {
      fontFaces.delete(name)
      throw error
    }))
  }
  return fontFaces.get(name)
}

let fontPaint = 0
async function paintFont(name) {
  const request = ++fontPaint
  if (name === appliedFont) return
  const face = await loadFontFace(name)
  if (request !== fontPaint) return
  if (fontFace) document.fonts.delete(fontFace)
  fontFace = face
  if (face) document.fonts.add(face)
  appliedFont = name
  const family = selectedFontFamily()
  if (terminal) terminal.options.fontFamily = family
  webChatPane.style.setProperty('--chat-font-family', name ? family : 'var(--contour-font)')
  webChatPane.style.setProperty('--timer-font', family)
  webChat.fitDraft()
  resizeTerminal()
}

async function selectFont(name) {
  const selection = ++fontSelection
  try {
    await loadFontFace(name)
    if (selection !== fontSelection) return
    font = name
    localStorage.setItem('utaru.font', font)
    fontPicker.select(font)
    if (previewFontName === null) await paintFont(font)
  } catch {
    if (selection === fontSelection) report({ code: 'UTR-374' })
  }
}

function renderFontPicker() {
  const choices = [['', t(74)], ...availableFonts.map(name => [name, name.replace(/\.(woff2?|otf|ttf)$/i, '')])]
  fontPicker.render([['', choices]], font)
}

async function loadAppearance(refresh = false) {
  const request = ++appearanceRequest
  const { fonts, builtInThemes = [], themes, sounds } = await api(refresh ? '/appearance?refresh=1' : '/appearance')
  if (request !== appearanceRequest) return
  chatSounds.setSounds(sounds)
  // The web workspace uses a softer light canvas. Native clients still receive the packaged palette.
  builtInChatThemes = new Map(builtInThemes.map(theme => {
    const palette = themeWithMode(theme)
    if (theme.id === 'light') palette.colors = { ...palette.colors,
      background: '#e0e4e9', header: '#e7ebef', sidebar: '#e7ebef', windows: '#e8ecf1', status: '#cbd2dc',
      menu: '#ebeff4', submenu: '#d9dfe8', buttons: '#d6dce5', selected: '#c7d4ee', dark_text: '#18253a',
      dark_muted: '#51627a', accent: '#345de6', link: '#264ec5', border: '#b8c2d0', success: '#118262',
      agent_message: '#e0e4e9', approval: '#e9eef4', input: '#e8ecf1', code: '#d6dbe2',
    }
    return [theme.id, palette]
  }))
  customChatThemes = new Map(themes.map(theme => [theme.id, themeWithMode(theme)]))
  availableFonts = fonts
  const preferenceFix = {}
  if (rememberedUtaruTheme !== 'auto' && customChatThemes.get(rememberedUtaruTheme)?.legacy) {
    rememberUtaruTheme('dark')
    preferenceFix.chatTheme = 'dark'
  } else {
    chatTheme.cache(rememberedUtaruTheme === 'auto' ? null : utaruTheme(rememberedUtaruTheme))
  }
  const validLight = currentUtaruLightTheme()
  if (rememberedUtaruLightTheme !== validLight) {
    rememberUtaruLightTheme(validLight)
    preferenceFix.chatThemeLight = validLight
  } else {
    chatTheme.cacheForMode('light', utaruTheme(validLight))
  }
  const validDark = currentUtaruDarkTheme()
  if (rememberedUtaruDarkTheme !== validDark) {
    rememberUtaruDarkTheme(validDark)
    preferenceFix.chatThemeDark = validDark
  } else {
    chatTheme.cacheForMode('dark', utaruTheme(validDark))
  }
  if (Object.keys(preferenceFix).length) updatePreferences(preferenceFix)
  applyTheme()
  if (font && !fonts.includes(font)) {
    font = ''
    localStorage.removeItem('utaru.font')
  }
  renderFontPicker()
  try { await paintFont(previewFontName ?? font) }
  catch {
    if (previewFontName === null) await selectFont('')
  }
}

byId('sidebar-toggle-btn').onclick = () => {
  setSidebar(!sidebarOpen)
  localStorage.setItem('utaru.sidebarOpen', String(sidebarOpen))
  updatePreferences({ sidebarOpen })
}
sidebarModeChats.onclick = () => setSidebarMode('chats')
sidebarModeProjects.onclick = () => setSidebarMode('projects')
byId('add-account-item').onclick = () => {
  addMenu.hidePopover()
  accountForm()
}
byId('add-project-item').onclick = () => {
  addMenu.hidePopover()
  void newProject(null)
}
byId('add-bot-item').onclick = () => {
  addMenu.hidePopover()
  void botUi.create().catch(report)
}
byId('add-list-item').onclick = () => {
  addMenu.hidePopover()
  listForm()
}
byId('connect-terminal').onclick = connectTerminal
byId('edit-account').onclick = () => accountAction('edit')
byId('account-storage').onclick = () => accountAction('storage')
byId('move-account-up').onclick = () => moveSelectedAccount(-1)
byId('move-account-down').onclick = () => moveSelectedAccount(1)
byId('edit-list').onclick = () => listAction('edit')
byId('move-list-up').onclick = () => moveSelectedList(-1)
byId('move-list-down').onclick = () => moveSelectedList(1)
byId('delete-list').onclick = () => listAction('delete')
byId('project-diff-close').onclick = () => projectDiffDialog?.close()
byId('project-diff-refresh').onclick = () => { if (diffState.project) void openProjectDiff(diffState.project) }
byId('project-diff-filter').oninput = event => {
  diffState.filter = event.target.value
  renderProjectDiff()
}
byId('agy-storage-close').onclick = () => agyStorageDialog?.close()
if (chatStatusInfoBtn) chatStatusInfoBtn.onclick = () => void openChatStatus()
if (byId('chat-status-close')) byId('chat-status-close').onclick = () => chatStatusDialog?.close()
if (chatStatusDialog) closeOnBackdrop(chatStatusDialog)
if (byId('orchestrator-close')) byId('orchestrator-close').onclick = () => orchestratorDialog?.close()
if (byId('orchestrator-cancel')) byId('orchestrator-cancel').onclick = () => orchestratorDialog?.close()
if (orchestratorDialog) closeOnBackdrop(orchestratorDialog)
if (byId('orchestrator-form')) {
  byId('orchestrator-form').onsubmit = async event => {
    event.preventDefault()
    if (!orchestratorProfileId) return
    const saveBtn = byId('orchestrator-save')
    if (saveBtn) saveBtn.disabled = true
    try {
      await api('/profiles/orchestrator', {
        profile: orchestratorProfileId,
        action: 'write',
        orchestrator: {
          planner: {
            model: byId('orchestrator-planner-model')?.value || '',
            effort: byId('orchestrator-planner-effort')?.disabled ? '' : (byId('orchestrator-planner-effort')?.value || ''),
          },
          executor: {
            model: byId('orchestrator-executor-model')?.value || '',
            effort: byId('orchestrator-executor-effort')?.disabled ? '' : (byId('orchestrator-executor-effort')?.value || ''),
          },
        },
      })
      orchestratorDialog?.close()
      status(() => t(14))
    } catch (error) {
      report(error)
    } finally {
      if (saveBtn) saveBtn.disabled = false
    }
  }
}
if (voiceEngineSelect) {
  voiceEngineSelect.onchange = () => {
    const engine = voiceEngineSelect.value === 'custom' ? 'custom' : 'browser'
    if (voiceCustomFields) voiceCustomFields.hidden = engine !== 'custom'
    if (engine === 'browser') {
      void saveVoiceConfig({ engine: 'browser' })
    }
  }
}
if (voiceSaveBtn) {
  voiceSaveBtn.onclick = () => {
    const apiKey = voiceApiKeyInput?.value.trim() || ''
    void saveVoiceConfig({
      engine: voiceEngineSelect?.value === 'custom' ? 'custom' : 'browser',
      url: voiceUrlInput?.value.trim() || '',
      model: voiceModelInput?.value.trim() || 'whisper-1',
      language: voiceLanguageInput?.value.trim() || '',
      ...(apiKey ? { apiKey } : {}),
    })
  }
}
chatSearchToggle.onclick = () => {
  chatSearchOpen = !chatSearchOpen
  chatSearchToggle.setAttribute('aria-pressed', String(chatSearchOpen))
  chatSearchBar.hidden = !chatSearchOpen
  if (chatSearchOpen) {
    chatSearchInput.placeholder = t(1235)
    chatSearchInput.focus()
  } else if (chatSearchQuery) {
    chatSearchQuery = ''
    chatSearchInput.value = ''
    chatSearchClear.hidden = true
    render()
  }
}
chatSearchInput.oninput = () => {
  chatSearchQuery = chatSearchInput.value
  chatSearchClear.hidden = !chatSearchQuery
  render()
}
chatSearchClear.onclick = () => {
  chatSearchQuery = ''
  chatSearchInput.value = ''
  chatSearchClear.hidden = true
  chatSearchInput.focus()
  render()
}
byId('oauth-callback').onsubmit = async event => {
  event.preventDefault()
  const submit = event.currentTarget.querySelector('button')
  if (submit.disabled) return
  const address = byId('oauth-address')
  const id = active
  submit.disabled = true
  try {
    await api('/sessions/oauth', { id, callback: address.value.trim() })
    if (active === id) address.value = ''
    await refresh()
  } catch (error) { report(error) } finally { submit.disabled = false }
}
function bindErrorCopy(button, getText) {
  let timer
  button.onclick = async () => {
    const text = getText()
    if (!text || !(await window.TerminalClipboard.copy(text, button))) return
    if (getText() !== text || button.hidden) return
    clearTimeout(timer)
    button.dataset.copied = 'true'
    timer = setTimeout(() => delete button.dataset.copied, 1500)
  }
}
bindErrorCopy(copyStatusButton, () => statusText.textContent)
bindErrorCopy(usageIssueCopy, () => {
  const quota = quotas.get(openUsageIssue?.id)
  return quota?.issue ? [quota.issue, byId('usage-issue-text').textContent, quota.detail].filter(Boolean).join('\n') : ''
})
byId('dismiss-status').onclick = () => status()
dialogCancel.onclick = () => dialog.close()
dialogClose.onclick = () => dialog.close()
function closeOnBackdrop(modal, canClose = () => true) {
  let pressed = false
  const outside = event => {
    if (event.target !== modal) return false
    const { top, right, bottom, left } = modal.getBoundingClientRect()
    return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom
  }
  modal.addEventListener('pointerdown', event => { pressed = event.button === 0 && outside(event) })
  modal.addEventListener('click', event => {
    if (pressed && outside(event) && canClose()) modal.close()
    pressed = false
  })
  modal.addEventListener('close', () => { pressed = false })
}
closeOnBackdrop(dialog, () => dialog.hasAttribute('data-account-form') && !dialogClose.disabled)
const permissionsDialog = byId('permissions-dialog')
const permissionsList = byId('permissions-dialog-list')
const permissionsEmpty = byId('permissions-dialog-empty')
const permissionsError = byId('permissions-dialog-error')
closeOnBackdrop(permissionsDialog)
byId('permissions-dialog-close').onclick = () => permissionsDialog.close()

function renderPermissionsProjects(projects) {
  permissionsList.replaceChildren(...projects.map(entry => {
    const row = element('div', 'permissions-row')
    row.append(element('span', 'permissions-project-name', entry.project))
    const reset = control('↺', t(410), async () => {
      reset.disabled = true
      permissionsError.hidden = true
      try {
        await api('/projects/permissions/reset', { project: entry.project })
        row.remove()
        permissionsEmpty.hidden = permissionsList.childElementCount > 0
      } catch (error) {
        reset.disabled = false
        permissionsError.textContent = errorText(error)
        permissionsError.hidden = false
      }
    }, 'icon-btn danger')
    row.append(reset)
    return row
  }))
  permissionsEmpty.hidden = projects.length > 0
}

byId('reset-permissions').onclick = async () => {
  permissionsError.hidden = true
  permissionsList.replaceChildren()
  permissionsEmpty.hidden = true
  if (!permissionsDialog.open) permissionsDialog.showModal()
  try {
    const data = await api('/projects/permissions')
    renderPermissionsProjects(data?.projects ?? [])
  } catch (error) {
    permissionsError.textContent = errorText(error)
    permissionsError.hidden = false
  }
}
const recoveryDialog = byId('recovery-dialog')
const recoveryIntro = byId('recovery-dialog-intro')
const recoveryList = byId('recovery-dialog-list')
const recoveryEmpty = byId('recovery-dialog-empty')
const recoveryError = byId('recovery-dialog-error')
const recoveryRescanBtn = byId('recovery-rescan-btn')
const recoveryFixAllBtn = byId('recovery-fix-all-btn')
const recoverySummary = byId('recovery-summary')
const recoveryRetryBtn = byId('recovery-retry-btn')
const recoveryKey = item => item.profile + '/' + item.id

function recoveryBusy(busy) {
  recoveryRescanBtn.disabled = recoveryList.inert = recoveryRetryBtn.disabled = recoveryFixAllBtn.disabled = busy
}
let recoveryPromptCheckedFor = ''

function recoveryReasonText(issue) {
  if (issue.reason === 'missing-index') return t(708)
  if (issue.reason === 'missing-project') return t(709, { project: issue.previousProject || '?' })
  if (issue.reason === 'corrupt-ui-json') return t(711)
  return t(710)
}

function recoveryProjectOptions(data) {
  if (Array.isArray(data?.projectList) && data.projectList.length) return data.projectList
  const byName = new Map(snapshot.projects.map(project => [project.name, project]))
  const names = Array.isArray(data?.projects) ? data.projects : snapshot.projects.map(project => project.name)
  return names.map(name => {
    const existing = byName.get(name)
    const owner = existing?.profile ? profile(existing.profile) : null
    return {
      name,
      profile: existing?.profile ?? null,
      profileLabel: owner?.label ?? null,
      provider: owner?.provider ?? null,
    }
  })
}

function recoveryProjectLabel(item) {
  if (item.profileLabel) {
    const prov = item.provider ? ` (${providerLabel(item.provider)})` : ''
    return `${item.name} · ${item.profileLabel}${prov}`
  }
  return `${item.name} · ${t(17)}`
}

function renderRecoveryDialog(data, choices = new Map()) {
  const projectList = recoveryProjectOptions(data)
  const recoveryState = {
    issues: Array.isArray(data?.issues) ? data.issues : [],
    projects: projectList.map(item => item.name),
    projectList,
  }
  recoveryError.hidden = true
  recoveryList.replaceChildren()
  const hasIssues = recoveryState.issues.length > 0
  recoveryIntro.hidden = !hasIssues
  const unavailable = data?.unavailable ?? []
  const failures = data?.failures ?? []
  const failed = new Set(failures.map(recoveryKey))
  const checked = Math.max(0, snapshot.profiles.filter(item => !item.deleting).length - unavailable.length)
  const summary = t(1416, { checked, skipped: unavailable.length }) +
    (unavailable.length ? ' ' + unavailable.map(id => profile(id)?.label || id).join(', ') : '')
  recoverySummary.hidden = false
  recoverySummary.textContent = summary
  recoveryEmpty.hidden = hasIssues || unavailable.length > 0 || failures.length > 0
  if (failures.length) {
    const issues = new Map(recoveryState.issues.map(issue => [recoveryKey(issue), issue]))
    recoveryError.replaceChildren(...failures.map(failure => {
      const issue = issues.get(recoveryKey(failure))
      const name = [profile(failure.profile)?.label || failure.profile, issue?.title || failure.id].join(' · ')
      return element('span', '', t(1418, { name, error: errorText(failure) }))
    }))
    recoveryError.hidden = false
  }
  const selects = new Map()
  for (const issue of recoveryState.issues) {
    const row = element('div', 'recovery-row')
    const meta = element('div', 'recovery-meta')
    const title = element('span', 'recovery-title', issue.title || issue.id.slice(0, 8))
    const datePart = issue.updated ? new Date(issue.updated).toLocaleString() : ''
    const subParts = [issue.profileLabel || providerLabel(issue.provider), recoveryReasonText(issue), datePart].filter(Boolean)
    meta.append(title, element('span', 'vault-item-sub', subParts.join(' · ')))
    const controls = element('div', 'recovery-controls')
    let select = null
    if (issue.kind !== 'corrupt-ui-json') {
      select = document.createElement('select')
      select.className = 'recovery-project-select'
      const placeholder = document.createElement('option')
      placeholder.value = ''
      placeholder.textContent = t(712)
      select.append(placeholder)
      const rank = item => item.profile === issue.profile ? 0 : item.provider === issue.provider ? 1 : item.profile ? 2 : 3
      const ordered = [...recoveryState.projectList].sort((a, b) => rank(a) - rank(b))
      for (const projectItem of ordered) {
        const option = document.createElement('option')
        option.value = projectItem.name
        option.textContent = recoveryProjectLabel(projectItem)
        select.append(option)
      }
      const chosen = choices.get(recoveryKey(issue)) ?? issue.suggestedProject
      if (chosen && recoveryState.projects.includes(chosen)) select.value = chosen
      selects.set(issue, select)
      controls.append(select)
    }
    const fixBtn = element('button', 'action primary', t(705))
    fixBtn.type = 'button'
    const syncBtn = () => {
      fixBtn.disabled = Boolean(select && !select.value)
      if (select) choices.set(recoveryKey(issue), select.value)
      syncFixAll()
    }
    if (select) select.onchange = syncBtn
    fixBtn.onclick = async () => {
      recoveryBusy(true)
      fixBtn.disabled = true
      recoveryError.hidden = true
      try {
        const next = await api('/recovery/fix', {
          profile: issue.profile,
          id: issue.id,
          kind: issue.kind || 'chat',
          ...(select ? { project: select.value } : {}),
        })
        renderRecoveryDialog(next, choices)
        await refresh()
      } catch (error) {
        recoveryError.textContent = errorText(error)
        recoveryError.hidden = false
        syncBtn()
      } finally {
        recoveryBusy(false)
      }
    }
    controls.append(fixBtn)
    if (issue.kind !== 'corrupt-ui-json') {
      const delBtn = element('button', 'action danger', t(29))
      delBtn.type = 'button'
      delBtn.onclick = () => {
        const label = issue.title || issue.id.slice(0, 8)
        ask(t(29), [element('p', '', t(713, { title: label }))], async () => {
          delBtn.disabled = true
          fixBtn.disabled = true
          recoveryError.hidden = true
          try {
            const next = await api('/recovery/delete', { profile: issue.profile, id: issue.id })
            renderRecoveryDialog(next, choices)
            await refresh()
          } catch (error) {
            recoveryError.textContent = errorText(error)
            recoveryError.hidden = false
            delBtn.disabled = false
            syncBtn()
            throw error
          }
        }, { main: t(29), danger: true })
      }
      controls.append(delBtn)
    }
    row.append(meta, controls)
    recoveryList.append(row)
    if (select) fixBtn.disabled = !select.value
  }
  const collectFixable = () => recoveryState.issues.flatMap(issue => {
    if (issue.kind === 'corrupt-ui-json') return [{ profile: issue.profile, id: issue.id, kind: issue.kind }]
    const project = selects.get(issue)?.value
    return project ? [{ profile: issue.profile, id: issue.id, kind: 'chat', project }] : []
  })
  const retryable = item => failed.has(recoveryKey(item))
  const syncFixAll = () => {
    const items = collectFixable()
    recoveryRetryBtn.hidden = !items.some(retryable)
    recoveryFixAllBtn.hidden = items.length < 2 || items.every(retryable)
  }
  syncFixAll()
  recoveryFixAllBtn.onclick = () => void runBatch(collectFixable())
  recoveryRetryBtn.onclick = () => void runBatch(collectFixable().filter(retryable))

  async function runBatch(items) {
    if (!items.length) return
    recoveryBusy(true)
    recoveryError.hidden = true
    let next
    const failures = []
    const progress = done => { recoverySummary.textContent = t(1417, { done, total: items.length }) }
    progress(0)
    try {
      for (let i = 0; i < items.length; i += 100) {
        const batch = items.slice(i, i + 100)
        next = await api('/recovery/fix-all', { items: batch })
        failures.push(...(next.failures || []))
        progress(i + batch.length)
      }
      renderRecoveryDialog({ ...next, failures }, choices)
      await refresh()
    } catch (error) {
      // Keep completed batches visible if a later request failed.
      if (next) renderRecoveryDialog({ ...next, failures }, choices)
      else recoverySummary.textContent = summary
      if (recoveryError.hidden) recoveryError.replaceChildren()
      recoveryError.append(element('span', '', errorText(error)))
      recoveryError.hidden = false
    } finally {
      recoveryBusy(false)
    }
  }
}

async function openRecoveryDialog({ rescan = true } = {}) {
  if (!recoveryDialog.open) recoveryDialog.showModal()
  if (recoveryRescanBtn.disabled) return
  recoveryError.hidden = true
  if (!rescan) {
    renderRecoveryDialog({ ...snapshot.recovery, projects: snapshot.projects.map(p => p.name) })
    return
  }
  recoveryBusy(true)
  recoveryEmpty.hidden = recoverySummary.hidden = true
  try {
    const data = await api('/recovery')
    renderRecoveryDialog(data)
  } catch (error) {
    recoveryError.textContent = errorText(error)
    recoveryError.hidden = false
  } finally {
    recoveryBusy(false)
  }
}

function maybePromptStartupRecovery(next) {
  const gen = next?.usageGeneration || 'boot'
  if (localStorage.getItem('utaru.promptRecovery') === 'off' || recoveryPromptCheckedFor === gen) return
  const issues = next?.recovery?.issues ?? []
  if (!issues.length && !next?.recovery?.unavailable?.length) {
    recoveryPromptCheckedFor = gen
    return
  }
  recoveryPromptCheckedFor = gen
  const dismissedKey = 'utaru.recoveryDismissed.' + gen
  if (sessionStorage.getItem(dismissedKey) === '1') return
  if (recoveryDialog.open || settingsDialog.open) return
  void openRecoveryDialog({ rescan: false })
}

byId('recovery-dialog-close').onclick = () => {
  if (snapshot.usageGeneration) sessionStorage.setItem('utaru.recoveryDismissed.' + snapshot.usageGeneration, '1')
  recoveryDialog.close()
}
recoveryDialog.addEventListener('cancel', () => {
  if (snapshot.usageGeneration) sessionStorage.setItem('utaru.recoveryDismissed.' + snapshot.usageGeneration, '1')
})
recoveryRescanBtn.onclick = () => void openRecoveryDialog({ rescan: true })
byId('open-recovery').onclick = () => void openRecoveryDialog({ rescan: true })
dialog.addEventListener('cancel', event => {
  if (dialog.hasAttribute('data-account-form') && dialogClose.disabled) event.preventDefault()
})
byId('dialog-form').onsubmit = async event => {
  event.preventDefault()
  if (dialogSave.disabled) return
  const message = byId('dialog-error')
  const form = new FormData(event.currentTarget, event.submitter)
  const action = dialogAction
  dialogSave.disabled = true
  dialogClose.disabled = true
  message.hidden = true
  try {
    await action(form)
    if (dialogAction === action) dialog.close()
  } catch (error) {
    if (dialogAction !== action || !dialog.open) return report(error)
    message.textContent = errorText(error)
    message.hidden = false
    if (['UTR-020', 'UTR-076'].includes(error.code)) void refresh()
  } finally {
    if (dialogAction === action) dialogSave.disabled = dialogClose.disabled = false
  }
}
byId('sidebar-resizer').onpointerdown = event => {
  if (event.button !== 0) return
  event.preventDefault()
  const handle = event.currentTarget
  handle.setPointerCapture(event.pointerId)
  handle.classList.add('dragging')
  handle.onpointermove = move => {
    setSidebarWidth(move.clientX / interfaceScale())
    resizeTerminal()
  }
  handle.onlostpointercapture = () => {
    handle.onpointermove = null
    handle.classList.remove('dragging')
    localStorage.setItem('utaru.sidebarWidth', String(sidebarWidth))
    updatePreferences({ sidebarWidth })
  }
}
setSidebarWidth(sidebarWidth)
for (const [menu, selector, key, selection] of [
  [accountMenu, '.account-more:not(.list-more)', 'account', () => selectedAccount],
  [listMenu, '.list-more', 'list', () => selectedList],
  [projectMenu, '.project-more', 'project', () => selectedProject],
]) {
  menu.addEventListener('toggle', event => {
    for (const button of layout.querySelectorAll(selector)) {
      button.setAttribute('aria-expanded', String(event.newState === 'open' && button.dataset[key] === selection()))
    }
  })
  document.addEventListener('pointerdown', event => {
    if (!menu.contains(event.target) && !event.target.closest(selector)) menu.hidePopover()
  })
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !menu.matches(':popover-open')) return
    menu.hidePopover()
    const trigger = [...layout.querySelectorAll(selector)].find(button => button.dataset[key] === selection())
    trigger?.focus({ preventScroll: true })
  })
}
layout.addEventListener('scroll', syncProjectMenu, { passive: true })
function positionTreeMenu(menu, button) {
  const anchor = button.getBoundingClientRect()
  const { width, height } = menu.getBoundingClientRect()
  const scale = interfaceScale()
  const left = Math.max(8, Math.min(anchor.left, innerWidth - width - 8))
  const below = anchor.bottom + 5
  const down = below + height < innerHeight
  menu.dataset.from = down ? 'top' : 'bottom'
  menu.style.left = `${left / scale}px`
  menu.style.top = `${Math.max(8, down ? below : anchor.top - height - 5) / scale}px`
}

function centerPopover(popover, maxHeight = Infinity) {
  popover.dataset.from = 'center'
  const scale = interfaceScale()
  const margin = 12
  const vw = visualViewport?.width ?? innerWidth
  const vh = visualViewport?.height ?? innerHeight
  const ox = visualViewport?.offsetLeft ?? 0
  const oy = visualViewport?.offsetTop ?? 0
  popover.style.left = '0px'
  popover.style.top = '0px'
  popover.style.maxHeight = `${Math.min(maxHeight, (vh - margin * 2) / scale)}px`
  const { width, height } = popover.getBoundingClientRect()
  popover.style.left = `${(ox + Math.max(margin, (vw - width) / 2)) / scale}px`
  popover.style.top = `${(oy + Math.max(margin, (vh - height) / 2)) / scale}px`
}

function positionPopover(popover, button, { beside = false, maxHeight = Infinity, preferAbove = false } = {}) {
  if (narrow.matches) return centerPopover(popover, maxHeight)
  const scale = interfaceScale()
  const margin = 8
  const gap = 6
  const anchor = button.getBoundingClientRect()
  const above = Math.max(0, anchor.top - gap - margin)
  const below = Math.max(0, innerHeight - anchor.bottom - gap - margin)
  // Measuring at full viewport height can reset a scrolled model list when its submenu opens.
  const limit = preferAbove ? Math.max(above, below) : innerHeight - margin * 2
  popover.style.left = '0px'
  popover.style.top = '0px'
  popover.style.maxHeight = `${Math.min(maxHeight, limit / scale)}px`
  const { width, height } = popover.getBoundingClientRect()
  const opensBeside = beside && anchor.right + gap + width <= innerWidth - margin
  if (opensBeside) popover.dataset.from = 'left'
  const left = opensBeside ? anchor.right + gap : Math.min(anchor.left, innerWidth - width - margin)
  let top = Math.min(anchor.top, innerHeight - height - margin)
  if (!opensBeside) {
    const opensBelow = preferAbove ? above < height && below > above : below >= height || below >= above
    popover.dataset.from = opensBelow ? 'top' : 'bottom'
    const available = opensBelow ? below : above
    popover.style.maxHeight = `${Math.min(maxHeight, available / scale)}px`
    top = opensBelow ? anchor.bottom + gap : anchor.top - gap - Math.min(height, available)
  }
  popover.style.left = `${Math.max(margin, left) / scale}px`
  popover.style.top = `${Math.max(margin, top) / scale}px`
}

function positionSubmenu(menu, button, parentPopover, maxHeight = 380, { alignBottom = false } = {}) {
  if (narrow.matches) return centerPopover(menu, maxHeight)
  // Anchor to the final position even when a submenu opens during its parent's entrance.
  for (const effect of parentPopover.getAnimations()) {
    if (effect.animationName === 'window-in' || effect.animationName === 'menu-in') effect.finish()
  }
  const scale = interfaceScale()
  const margin = 8
  const gap = alignBottom ? 1 : 4
  const parent = parentPopover.getBoundingClientRect()
  const anchor = button.getBoundingClientRect()
  if (anchor.top >= parent.bottom || anchor.bottom <= parent.top) {
    menu.hidePopover()
    return
  }
  menu.style.left = '0px'
  menu.style.top = '0px'
  let top
  if (alignBottom) {
    const bottom = Math.max(margin + 96 * scale, Math.min(parent.bottom, innerHeight - margin))
    menu.style.maxHeight = `${Math.min(maxHeight, (bottom - margin) / scale)}px`
    const { height } = menu.getBoundingClientRect()
    top = Math.max(margin, bottom - height)
  } else {
    const rowTop = Math.max(anchor.top, parent.top)
    top = Math.max(margin, Math.min(rowTop, innerHeight - margin - 96 * scale))
    menu.style.maxHeight = `${Math.min(maxHeight, (innerHeight - top - margin) / scale)}px`
  }
  const { width } = menu.getBoundingClientRect()
  const rightSide = parent.right + gap
  const leftSide = parent.left - gap - width
  const opensRight = rightSide + width <= innerWidth - margin
  if (!opensRight && leftSide < margin) {
    positionPopover(menu, button, { maxHeight })
    return
  }
  const left = opensRight ? rightSide : leftSide
  menu.dataset.from = opensRight ? 'left' : 'right'
  menu.style.left = `${left / scale}px`
  menu.style.top = `${top / scale}px`
}

function appearanceMenus() {
  return [
    [themeMenu, themeButton], [themeLightMenu, themeLightButton], [themeDarkMenu, themeDarkButton], [fontMenu, fontButton],
    [chatDensityMenu, chatDensityPreference],
    [languageMenu, languageButton], [interfaceScaleMenu, interfaceScaleSelect],
    [soundDoneMenu, byId('sound-done')], [soundWaitingMenu, byId('sound-waiting')], [soundErrorMenu, byId('sound-error')],
  ]
}

function hideAppearanceMenus() {
  for (const [menu] of appearanceMenus()) {
    if (menu.matches(':popover-open')) menu.hidePopover()
  }
}

function positionAppearanceMenus() {
  for (const [menu, button] of appearanceMenus()) {
    if (menu.matches(':popover-open')) positionSubmenu(menu, button, settingsDialog, 380)
  }
}

let settingsDrag = null
function clampSettingsDialog(x, y) {
  settingsDialog.setAttribute('data-moved', '')
  const scale = interfaceScale()
  const bounds = settingsDialog.getBoundingClientRect()
  const left = 6 + Math.min(Math.max(x - 6, 0), Math.max(0, innerWidth - bounds.width - 12))
  const top = 6 + Math.min(Math.max(y - 6, 0), Math.max(0, innerHeight - bounds.height - 12))
  settingsDialog.style.left = `${left / scale}px`
  settingsDialog.style.top = `${top / scale}px`
}

let storageReading, storageRequest, storageTimer
const storageResult = byId('storage-result')
const storageRefresh = byId('storage-refresh')
const storageSpace = byId('storage-space')
const storageProgress = byId('storage-progress')
const storageStage = byId('storage-stage')
const storageError = byId('storage-error')
function storageSize(bytes) {
  if (!Number.isFinite(bytes)) return '—'
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte']
  const unit = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log10(bytes || 1) / 3)))
  return (bytes / (1000 ** unit)).toLocaleString(catalog?.code || 'en', {
    style: 'unit', unit: units[unit], maximumFractionDigits: 1,
  })
}

function largestStorageFirst(rows) {
  const total = ([, ...values]) => values.some(Number.isFinite)
    ? values.reduce((sum, bytes) => sum + (Number.isFinite(bytes) ? bytes : 0), 0) : -1
  return rows.sort((a, b) => total(b) - total(a) || a[0].localeCompare(b[0], catalog?.code || 'en', { numeric: true }))
}

function renderStorage(data) {
  const { sizes, summary, accounts, projects } = data
  const expanded = new Set([...storageResult.querySelectorAll('details[open]')].map(e => e.dataset.group))
  storageResult.replaceChildren()
  function note(text) { storageResult.append(element('p', 'storage-note', text)) }
  if (!data.persistent) note(t(1763))
  if (summary) {
    note(t(1762, { size: storageSize(summary.movedBytes) }) + ' · ' + t(1752, summary))
    if (summary.failed) note(t(1747))
  }
  if (data.partial) note([t(1760), ...(data.unavailable || []).map(name => '/' + name)].join(' '))
  function table(parent, rows) {
    const grid = element('table', 'storage-sizes')
    for (const [label, ...values] of rows) {
      const row = grid.insertRow()
      const name = element('th', '', label)
      name.scope = 'row'
      row.append(name)
      for (const value of values) {
        row.append(typeof value === 'string' ? element('th', '', value) : element('td', '', storageSize(value)))
      }
    }
    parent.append(grid)
  }
  const roots = largestStorageFirst(Object.entries(sizes).map(([name, bytes]) => ['/' + name, bytes]))
  const builds = roots.findIndex(([path]) => path === '/builds')
  if (builds !== -1) roots.splice(builds + 1, 0, ...largestStorageFirst([['↳ apps', data.apps], ['↳ cache', data.cache]]))
  table(storageResult, roots)
  function group(title, columns, rows) {
    if (!rows.length) return
    const details = element('details')
    details.dataset.group = String(title)
    details.open = expanded.has(String(title))
    details.append(element('summary', '', t(title)))
    table(details, [['', ...columns], ...largestStorageFirst(rows)])
    storageResult.append(details)
  }
  group(1764, [t(1767), t(1757)], projects.map(p => [p.name, p.folder, p.builds]))
  group(1765, ['/core', t(1757), t(1766)], accounts.map(a =>
    [profile(a.id)?.label || a.id, a.home, a.builds, a.cache]))
}

function stopStorage() {
  clearTimeout(storageTimer)
  storageRequest?.abort()
  storageRequest = null
  storageProgress.hidden = true
}

function showStorageSpace(disk) {
  storageSpace.hidden = !disk
  if (disk) storageSpace.textContent = t(1774, { free: storageSize(disk.available), total: storageSize(disk.total) })
}

function loadStorage(refresh = false) {
  stopStorage()
  storageError.hidden = true
  if (!refresh && storageReading?.expires > Date.now()) {
    showStorageSpace(storageReading.data.disk)
    return renderStorage(storageReading.data)
  }
  storageReading = null
  const meter = storageProgress.querySelector('progress')
  meter.value = 0
  storageStage.textContent = t(1759)
  storageProgress.hidden = false
  const deadline = Date.now() + 260_000
  let completed = -1
  async function read(mode) {
    const request = new AbortController()
    storageRequest = request
    const timeout = setTimeout(() => request.abort(), 10_000)
    try {
      const data = await api('/storage?progress=' + mode, undefined, request.signal)
      if (request !== storageRequest) return
      const progress = data.progress
      if (data.disk || !progress) showStorageSpace(data.disk)
      if (!progress) {
        renderStorage(data)
        storageReading = { data, expires: Date.now() + 30_000 }
        stopStorage()
        return
      }
      if (Date.now() > deadline) throw new DOMException('Storage scan timed out', 'TimeoutError')
      if (completed !== progress.completed) {
        completed = progress.completed
        if (completed || !storageResult.childElementCount) renderStorage(data)
      }
      meter.value = Math.floor(100 * completed / progress.total)
      storageStage.textContent = t(1775, { percent: meter.value, done: completed, total: progress.total,
        folder: progress.name, seconds: progress.seconds })
      storageTimer = setTimeout(() => read('poll'), completed ? 1000 : 500)
    } catch (error) {
      if (request !== storageRequest) return
      storageError.textContent = t(request.signal.aborted || error.name === 'TimeoutError' ? 1776 : 1761)
      storageError.hidden = false
      stopStorage()
    } finally {
      clearTimeout(timeout)
    }
  }
  return read('start')
}
storageRefresh.onclick = () => loadStorage(true)

const carePanel = byId('storage-care')
const careList = byId('storage-care-list')
const careStatus = byId('storage-care-status')
const diskWarning = byId('disk-warning')
let careRequest

function showDiskWarning(warning) {
  diskWarning.hidden = !warning
  if (warning) {
    diskWarning.dataset.level = warning.level
    settingsButton.dataset.diskWarning = warning.level
    diskWarning.textContent = t(warning.level === 'critical' ? 1779 : 1778, { free: storageSize(warning.free) })
  } else delete settingsButton.dataset.diskWarning
}
diskWarning.onclick = () => {
  openSettingsDialog('data')
  byId('storage-usage').scrollIntoView({ block: 'nearest' })
}

function careButton(label, fn, danger = false) {
  return control(label, label, fn, danger ? 'action danger' : 'action')
}

function stopCare() {
  careRequest?.abort()
  careRequest = null
  carePanel.hidden = true
  careList.replaceChildren()
  careStatus.textContent = ''
  byId('storage-preview').disabled = byId('storage-tools').disabled = false
}

function showPreview(data) {
  const hint = text => careList.append(element('p', 'storage-hint', text))
  const sizes = data.sizes || {}
  if (data.skipped) hint(t(1803))
  const groups = [['builds', 1713], ['cache', 1766]].filter(([key]) => sizes[key] > 0)
    .sort(([a], [b]) => sizes[b] - sizes[a])
  if (!groups.length) return hint(t(1785))
  hint(t(1784))
  const selected = new Set()
  const actions = element('div', 'storage-actions')
  const remove = careButton(t(29), () => void runCare('apply', { token: data.token, groups: [...selected] }), true)
  const update = () => {
    const total = [...selected].reduce((sum, key) => sum + sizes[key], 0)
    remove.disabled = total === 0
    remove.textContent = t(1786, { size: storageSize(total) })
    remove.setAttribute('aria-label', remove.textContent)
  }
  for (const [key, title] of groups) {
    const row = element('label', 'storage-choice')
    const input = element('input')
    input.type = 'checkbox'
    input.value = key
    input.onchange = () => {
      if (input.checked) selected.add(key)
      else selected.delete(key)
      update()
    }
    row.append(input, element('span', '', t(title)), element('strong', '', storageSize(sizes[key])))
    careList.append(row)
  }
  update()
  actions.append(remove, careButton(t(12), stopCare))
  careList.append(actions)
}

function showTools(data) {
  const tools = [...(data.tools || [])].sort((a, b) => b.size - a.size ||
    (a.name + ' ' + a.version).localeCompare(b.name + ' ' + b.version, catalog?.code || 'en', { numeric: true }))
  careList.append(element('p', 'storage-hint', t(tools.length ? 1801 : 1798)))
  for (const tool of tools) {
    const row = element('div', 'storage-tool')
    const head = element('div', 'storage-tool-head')
    const size = storageSize(tool.size)
    const name = tool.account ? tool.name + ' · ' + tool.account : tool.name
    head.append(element('strong', '', name + ' ' + tool.version), element('span', '', size))
    row.append(head)
    const note = text => row.append(element('p', 'storage-hint', text))
    if (tool.used.length) note(t(1792, { projects: tool.used.join(', ') }))
    if (tool.hints.length) note(t(1793, { projects: tool.hints.join(', ') }))
    note(tool.lastUsed ? t(1790, { date: new Date(tool.lastUsed).toLocaleString(catalog?.code || 'en') }) : t(1791))
    if (tool.references?.length) note(t(1796, { sources: tool.references.join(', ') }))
    if (tool.busy) note(t(1795))
    if (tool.unverified) note(t(1812))
    if (tool.hints.length && !tool.unverified) note(t(1797))
    if (tool.removable) {
      const actions = element('div', 'storage-actions')
      const ask = careButton(t(29), () => {
        const message = t(1794, { name, version: tool.version, size })
        const confirm = careButton(t(29), () => void runCare('drop', { token: data.token, id: tool.id }), true)
        const cancel = careButton(t(12), () => { actions.replaceChildren(ask); ask.focus() })
        actions.replaceChildren(element('span', '', message), confirm, cancel)
        cancel.focus()
      }, true)
      actions.append(ask)
      row.append(actions)
    }
    careList.append(row)
  }
  const actions = element('div', 'storage-actions')
  actions.append(careButton(t(1061), () => void runCare('tools')), careButton(t(741), stopCare))
  careList.append(actions)
}

async function runCare(action, args = {}) {
  stopCare()
  carePanel.hidden = false
  careStatus.removeAttribute('data-error')
  byId('storage-preview').disabled = byId('storage-tools').disabled = true
  const controller = new AbortController()
  careRequest = controller
  const start = Date.now()
  const label = action === 'preview' ? 1782 : action === 'tools' ? 1783 : 1787
  const tick = () => { careStatus.textContent = t(label, { seconds: Math.floor((Date.now() - start) / 1000) }) }
  tick()
  const timer = setInterval(tick, 1000)
  controller.signal.addEventListener('abort', () => clearInterval(timer), { once: true })
  const sync = (url, body) => api(url, body, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]))
  try {
    const { id } = await sync('/storage/maintenance', { action, ...args })
    let data
    do {
      controller.signal.throwIfAborted()
      if (Date.now() - start >= 630_000) throw new Error()
      data = await sync('/storage/maintenance?id=' + encodeURIComponent(id))
      if (data.pending) await new Promise(resolve => setTimeout(resolve, 900))
    } while (data.pending)
    if (careRequest !== controller) return
    careStatus.textContent = ''
    if (action === 'preview') showPreview(data)
    else if (action === 'tools') showTools(data)
    else {
      const bytes = data.bytes ?? Object.values(data.sizes || {}).reduce((a, b) => a + b, 0)
      careStatus.textContent = t(action === 'apply' ? 1788 : 1799, { size: storageSize(bytes) })
      if (data.skipped) careList.append(element('p', 'storage-hint', t(1803)))
      void loadStorage(true)
    }
  } catch {
    if (careRequest !== controller) return
    careStatus.dataset.error = 'true'
    careStatus.textContent = t(1789)
  } finally {
    clearInterval(timer)
    if (careRequest === controller) {
      careRequest = null
      byId('storage-preview').disabled = byId('storage-tools').disabled = false
    }
  }
}
byId('storage-preview').onclick = () => void runCare('preview')
byId('storage-tools').onclick = () => void runCare('tools')

function selectSettingsTab(tab) {
  if (tab !== 'main' && tab !== 'notifications') hideAppearanceMenus()
  const tabs = [
    ['main', settingsTabMain, settingsPanelMain],
    ['appearance', byId('settings-tab-appearance'), byId('settings-panel-appearance')],
    ['proxy', proxyTab, proxyPanel],
    ['skills', skillTab, skillPanel],
    ['plugins', pluginTab, pluginPanel],
    ['vault', settingsTabVault, settingsPanelVault],
    ['security', settingsTabSecurity, settingsPanelSecurity],
    ['notifications', settingsTabNotifications, settingsPanelNotifications],
    ['data', settingsTabData, settingsPanelData],
    ['updates', settingsTabUpdates, settingsPanelUpdates],
    ['about', settingsTabAbout, settingsPanelAbout],
    ['dev', settingsTabDev, settingsPanelDev],
  ]
  for (const [name, btn, panel] of tabs) {
    const selected = name === tab
    btn.setAttribute('aria-selected', String(selected))
    panel.hidden = !selected
  }
  UtaruLayout.showSettingsPage(tab)
  if (tab === 'data') void loadStorage()
  else { stopStorage(); stopCare() }
  if (tab === 'proxy') void proxyUi.open()
  if (tab === 'skills') void globalSkills.load()
  if (tab === 'plugins') void globalPlugins.load()
  integrationsUi.setActive(settingsDialog.open && tab === 'vault')
  if (settingsDialog.open) authUi.onTabChanged(tab)
}

function openSettingsDialog(tab = 'main') {
  const wasOpen = settingsDialog.open
  if (!wasOpen) {
    settingsDialog.show()
    settingsDialog.removeAttribute('data-moved')
    settingsDialog.style.removeProperty('left')
    settingsDialog.style.removeProperty('top')
    void loadAppearance(true).catch(report)
    void loadVoiceConfig()
  }
  selectSettingsTab(tab)
  settingsBody.scrollTop = 0
  const focusMap = {
    main: fontButton,
    proxy: proxyTab,
    skills: skillTab,
    plugins: pluginTab,
    vault: settingsTabVault,
    security: settingsTabSecurity,
    notifications: settingsTabNotifications,
    data: settingsTabData,
    updates: settingsTabUpdates,
    about: settingsTabAbout,
    dev: settingsTabDev,
  }
  ;(focusMap[tab] || settingsTabMain).focus({ preventScroll: true })
}

function closeSettingsDialog() {
  if (!settingsDialog.open) return
  hideAppearanceMenus()
  integrationsUi.setActive(false)
  settingsDialog.close()
  if (!settingsButton.closest('[hidden], .collapsed')) settingsButton.focus({ preventScroll: true })
}

settingsButton.onclick = () => (settingsDialog.open ? closeSettingsDialog() : openSettingsDialog('main'))
settingsClose.onclick = closeSettingsDialog
settingsTabMain.onclick = () => selectSettingsTab('main')
proxyTab.onclick = () => selectSettingsTab('proxy')
skillTab.onclick = () => selectSettingsTab('skills')
pluginTab.onclick = () => selectSettingsTab('plugins')
settingsTabVault.onclick = () => selectSettingsTab('vault')
settingsTabSecurity.onclick = () => selectSettingsTab('security')
settingsTabNotifications.onclick = () => selectSettingsTab('notifications')
settingsTabData.onclick = () => selectSettingsTab('data')
settingsTabUpdates.onclick = () => selectSettingsTab('updates')
settingsTabAbout.onclick = () => selectSettingsTab('about')
settingsTabDev.onclick = () => selectSettingsTab('dev')
settingsDialog.addEventListener('cancel', event => { event.preventDefault(); closeSettingsDialog() })
settingsDialog.addEventListener('close', () => {
  stopStorage()
  stopCare()
  proxyUi.clear()
  hideAppearanceMenus()
  integrationsUi.setActive(false)
})
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && settingsDialog.open && !document.querySelector(':popover-open, dialog[open]:not(#settings-dialog)') &&
      !event.defaultPrevented) {
    event.preventDefault()
    closeSettingsDialog()
  }
})
settingsHandle.onpointerdown = event => {
  if (event.button !== 0 || !event.isPrimary || event.target.closest('button')) return
  hideAppearanceMenus()
  const bounds = settingsDialog.getBoundingClientRect()
  settingsDrag = { id: event.pointerId, x: event.clientX - bounds.left, y: event.clientY - bounds.top }
  settingsHandle.setPointerCapture(event.pointerId)
  event.preventDefault()
}
settingsHandle.onpointermove = event => {
  if (event.pointerId === settingsDrag?.id) clampSettingsDialog(event.clientX - settingsDrag.x, event.clientY - settingsDrag.y)
}
settingsHandle.onlostpointercapture = () => { settingsDrag = null }

function positionSettingsPopovers() {
  if (settingsDialog.open) {
    const bounds = settingsDialog.getBoundingClientRect()
    if (settingsDialog.hasAttribute('data-moved')) clampSettingsDialog(bounds.left, bounds.top)
  }
  if (sidebarModeMenu.matches(':popover-open')) {
    positionPopover(sidebarModeMenu, sidebarModeBtn)
  }
  if (githubRepoFilterMenu.matches(':popover-open')) {
    positionPopover(githubRepoFilterMenu, githubRepoFilterBtn)
  }
  if (addMenu.matches(':popover-open')) {
    positionPopover(addMenu, addButton)
  }
  positionAppearanceMenus()
  if (webChatModeList.matches(':popover-open')) {
    positionPopover(webChatModeList, webChatMode, { maxHeight: 320 })
  }
  if (webChatAddList.matches(':popover-open')) positionPopover(webChatAddList, byId('schedule-dialog').open ? byId('schedule-attach') : webChatAttach)
  if (webChatSkillsList.matches(':popover-open')) {
    positionSubmenu(webChatSkillsList, webChatSkillsTrigger, webChatAddList, 320, { alignBottom: true })
  }
  if (webChatModelList.matches(':popover-open')) {
    positionPopover(webChatModelList, webChatModel, { preferAbove: true })
  }
  if (webChatEffortList.matches(':popover-open')) {
    positionSubmenu(webChatEffortList, webChatEffortTrigger, webChatModelList, 320, { alignBottom: true })
  }
  if (scheduleModeList?.matches(':popover-open')) {
    positionPopover(scheduleModeList, scheduleModeBtn, { maxHeight: 320 })
  }
  if (scheduleModelList?.matches(':popover-open')) {
    positionPopover(scheduleModelList, scheduleModelBtn, { preferAbove: true })
  }
  if (scheduleEffortList?.matches(':popover-open')) {
    positionSubmenu(scheduleEffortList, scheduleEffortTrigger, scheduleModelList, 320, { alignBottom: true })
  }
}

settingsTabDev.hidden = localStorage.getItem('utaru.devSettings') !== 'true'
const settingsAboutLogo = byId('settings-about-logo')
let logoClicks = 0
let lastLogoClick = 0
brandLogo.addEventListener('click', () => {
  if (appearanceDemo) closeAppearanceDemo()
  setSidebarMode('chats')
  botUi.close()
  accountLogin.close()
  selectSession(null)
  if (narrow.matches) setSidebar(true)
  render()
})
document.addEventListener('click', event => {
  if (!settingsAboutLogo || !settingsAboutLogo.contains(event.target)) {
    logoClicks = 0
    return
  }
  const now = performance.now()
  if (now - lastLogoClick > 1000) logoClicks = 0
  lastLogoClick = now
  if (++logoClicks !== 5) return
  logoClicks = 0
  const enabled = settingsTabDev.hidden
  settingsTabDev.hidden = !enabled
  if (!enabled && settingsTabDev.getAttribute('aria-selected') === 'true') selectSettingsTab('main')
  localStorage.setItem('utaru.devSettings', String(enabled))
})

function bindPopoverTrigger(button, popover, place) {
  let syncOpening = false
  button.addEventListener('click', event => {
    event.preventDefault()
    if (popover.matches(':popover-open')) {
      popover.hidePopover()
      return
    }
    syncOpening = true
    popover.style.visibility = 'hidden'
    try {
      popover.showPopover()
      place()
    } finally {
      popover.style.visibility = ''
      syncOpening = false
    }
  })
  popover.addEventListener('beforetoggle', event => {
    if (event.newState === 'open' && !syncOpening) popover.style.visibility = 'hidden'
    if (event.newState === 'closed') popover.style.visibility = ''
  })
  popover.addEventListener('toggle', event => {
    if (event.newState !== 'open') return
    place()
    popover.style.visibility = ''
  })
}

document.addEventListener('click', event => {
  if (expandedChatActions && !event.target.closest?.('.chat-row-actions')) {
    collapseChatRowActions()
  }
})
bindPopoverTrigger(webChatMode, webChatModeList, positionSettingsPopovers)
bindPopoverTrigger(webChatAttach, webChatAddList, positionSettingsPopovers)
bindPopoverTrigger(byId('schedule-attach'), webChatAddList, positionSettingsPopovers)
if (scheduleModeBtn && scheduleModeList) bindPopoverTrigger(scheduleModeBtn, scheduleModeList, positionSettingsPopovers)
if (scheduleModelBtn && scheduleModelList) bindPopoverTrigger(scheduleModelBtn, scheduleModelList, positionSettingsPopovers)
if (scheduleEffortList) {
  scheduleEffortList.addEventListener('beforetoggle', event => {
    if (event.newState === 'open') scheduleEffortList.style.visibility = 'hidden'
    if (event.newState === 'closed') scheduleEffortList.style.visibility = ''
  })
  scheduleEffortList.addEventListener('toggle', event => {
    if (event.newState !== 'open') return
    positionSettingsPopovers()
    scheduleEffortList.style.visibility = ''
  })
  scheduleEffortList.addEventListener('submenu-position', () => {
    if (scheduleEffortList.matches(':popover-open')) {
      positionSubmenu(scheduleEffortList, scheduleEffortTrigger, scheduleModelList, 320, { alignBottom: true })
    }
  })
}
webChatSkillsList.addEventListener('submenu-position', positionSettingsPopovers)
webChatSkillsList.addEventListener('toggle', positionSettingsPopovers)
bindPopoverTrigger(webChatModel, webChatModelList, positionSettingsPopovers)
webChatEffortList.addEventListener('beforetoggle', event => {
  if (event.newState === 'open') webChatEffortList.style.visibility = 'hidden'
  if (event.newState === 'closed') webChatEffortList.style.visibility = ''
})
webChatEffortList.addEventListener('toggle', event => {
  if (event.newState !== 'open') return
  positionSettingsPopovers()
  webChatEffortList.style.visibility = ''
})
webChatEffortList.addEventListener('submenu-position', () => {
  if (webChatEffortList.matches(':popover-open')) {
    positionSubmenu(webChatEffortList, webChatEffortTrigger, webChatModelList, 320, { alignBottom: true })
  }
})
if (webChatSummaryList) {
  webChatSummaryList.addEventListener('beforetoggle', event => {
    if (event.newState === 'open') webChatSummaryList.style.visibility = 'hidden'
    if (event.newState === 'closed') webChatSummaryList.style.visibility = ''
  })
  webChatSummaryList.addEventListener('toggle', event => {
    if (event.newState !== 'open') return
    positionSettingsPopovers()
    webChatSummaryList.style.visibility = ''
  })
  webChatSummaryList.addEventListener('submenu-position', () => {
    if (webChatSummaryList.matches(':popover-open')) {
      positionSubmenu(webChatSummaryList, webChatSummaryTrigger, webChatModelList, 320, { alignBottom: true })
    }
  })
}
bindPopoverTrigger(sidebarModeBtn, sidebarModeMenu, positionSettingsPopovers)
bindPopoverTrigger(githubRepoFilterBtn, githubRepoFilterMenu, positionSettingsPopovers)
bindPopoverTrigger(addButton, addMenu, positionSettingsPopovers)
settingsBody.addEventListener('scroll', positionAppearanceMenus, { passive: true })
applyInterfaceScale()
const chatFilter = byId('chat-filter')
chatFilter.setAttribute('aria-pressed', String(showAllChats))
chatFilter.onclick = () => {
  showAllChats = !showAllChats
  localStorage.setItem('utaru.showAllChats', String(showAllChats))
  chatFilter.setAttribute('aria-pressed', String(showAllChats))
  updatePreferences({ showAllChats })
  render()
}
const legacyDevPreferences = {}
for (const input of devInputs) {
  const saved = localStorage.getItem('utaru.' + input.name)
  if (saved !== null) legacyDevPreferences[input.name] = devValue(input, saved)
  if (input.id.includes('-padding-')) {
    input.oninput = () => setChatDimension(input, devValue(input, input.value))
  }
  input.onchange = () => {
    const patch = { [input.name]: devValue(input, input.type === 'checkbox' ? input.checked : input.value) }
    applyDevPreferences(patch)
    updatePreferences(patch)
  }
}
if (legacyDevPreferences.headerHeightPx === undefined && previousHeaderInset >= 1 && previousHeaderInset <= 18) {
  legacyDevPreferences.headerHeightPx = devValue(headerHeightInput, preferredHeaderHeight)
}
// The fields define both the rendered defaults and the reset values.
const devDefaults = Object.fromEntries(devInputs.map(input => [input.name, null]))
applyDevPreferences({ ...devDefaults, ...legacyDevPreferences })
function applySizePreset(previous, resetAll = false) {
  localStorage.removeItem('utaru.headerHeight')
  const values = {}
  for (const input of devInputs) {
    if (!resetAll && input.type !== 'number') continue
    delete legacyDevPreferences[input.name]
    values[input.name] = previous ? Number(input.dataset.previous ?? input.defaultValue) : null
  }
  applyDevPreferences(values)
  updatePreferences(values)
  if (previous) {
    widthInput.value = widthInput.dataset.previous
    widthInput.onchange()
  } else {
    localStorage.removeItem('utaru.terminalMaxWidth')
    setTerminalWidth(null)
  }
}
byId('dev-previous').onclick = () => applySizePreset(true)
byId('dev-current').onclick = () => applySizePreset(false)
byId('reset-dev-settings').onclick = () => applySizePreset(false, true)
byId('font-size').value = fontSize
webChatPane.style.setProperty('--chat-font-size', `${fontSize}px`)
byId('font-size').onchange = event => {
  const size = Number(event.target.value)
  fontSize = Math.round(Math.max(8, Math.min(32, size || 15)))
  event.target.value = fontSize
  localStorage.setItem('utaru.fontSize', String(fontSize))
  webChatPane.style.setProperty('--chat-font-size', `${fontSize}px`)
  webChat.fitDraft()
  if (terminal) terminal.options.fontSize = fontSize
  resizeTerminal()
}
const widthInput = byId('terminal-width')
const workspaceStyle = byId('workspace').style
function syncAutomaticWidth() {
  if (workspaceStyle.getPropertyValue('--terminal-max-width') || document.activeElement === widthInput) return
  const transcript = byId('web-chat-transcript')
  const limit = transcript.offsetWidth || byId('terminal-view').offsetWidth || parseFloat(getComputedStyle(transcript).maxWidth)
  if (Number.isFinite(limit) && widthInput.valueAsNumber !== Math.round(limit)) widthInput.value = String(Math.round(limit))
}
function setTerminalWidth(value) {
  if (value === null) {
    workspaceStyle.removeProperty('--terminal-max-width')
    syncAutomaticWidth()
  } else {
    widthInput.value = value === '' ? '' : settingNumber(widthInput, value)
    workspaceStyle.setProperty('--terminal-max-width', widthInput.value ? widthInput.value + 'px' : '100%')
  }
  resizeTerminal()
}
setTerminalWidth(localStorage.getItem('utaru.terminalMaxWidth'))
widthInput.onchange = () => {
  setTerminalWidth(widthInput.value)
  localStorage.setItem('utaru.terminalMaxWidth', widthInput.value)
}
widthInput.addEventListener('blur', syncAutomaticWidth)
const widthObserver = new ResizeObserver(syncAutomaticWidth)
widthObserver.observe(byId('web-chat-transcript'))
widthObserver.observe(byId('terminal-view'))
window.addEventListener('resize', syncAutomaticWidth)
dark.addEventListener('change', applyTheme)
document.addEventListener('visibilitychange', syncAccountTheme)
document.addEventListener('visibilitychange', recoverVisibleQuotas)
window.addEventListener('focus', recoverVisibleQuotas)
document.addEventListener('visibilitychange', sendChatViewing)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') resyncActiveSocket()
})
window.addEventListener('offline', () => webChat.connection('offline'))
window.addEventListener('online', () => {
  webChat.connection('reconnecting')
  resyncActiveSocket()
})
window.addEventListener('focus', sendChatViewing)
window.addEventListener('blur', sendChatViewing)
window.addEventListener('resize', () => {
  applyHeaderHeight()
  applyMobileViewport()
  if (openUsageIssue) positionUsageIssue()
  positionSettingsPopovers()
  syncProjectMenu()
})
function applyMobileViewport() {
  if (narrow.matches && visualViewport) {
    document.documentElement.style.setProperty('--app-height', `${Math.round(visualViewport.height)}px`)
  } else {
    document.documentElement.style.removeProperty('--app-height')
  }
}
visualViewport?.addEventListener('resize', () => {
  applyMobileViewport()
  if (openUsageIssue) positionUsageIssue()
  positionSettingsPopovers()
  resizeTerminal()
})
narrow.addEventListener('change', () => {
  applyMobileViewport()
  setSidebar(sidebarOpen, false)
  if (narrow.matches) splitChat.close()
  if (openUsageIssue) positionUsageIssue()
  positionSettingsPopovers()
})
byId('sidebar-backdrop').onclick = () => { if (narrow.matches) setSidebar(false) }
let sidebarSwipe = null
sidebar.addEventListener('touchstart', event => {
  if (!narrow.matches || !sidebarOpen || event.touches.length !== 1) return
  const touch = event.touches[0]
  sidebarSwipe = { x: touch.clientX, y: touch.clientY }
}, { passive: true })
sidebar.addEventListener('touchend', event => {
  if (!sidebarSwipe || !narrow.matches || !sidebarOpen || !event.changedTouches.length) {
    sidebarSwipe = null
    return
  }
  const touch = event.changedTouches[0]
  const dx = touch.clientX - sidebarSwipe.x
  const dy = touch.clientY - sidebarSwipe.y
  sidebarSwipe = null
  if (dx < -50 && Math.abs(dx) > Math.abs(dy) * 1.5) setSidebar(false)
}, { passive: true })
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {})
usageStrip.addEventListener('scroll', () => { if (openUsageIssue) positionUsageIssue() })
usageIssuePopover.addEventListener('pointerenter', () => clearTimeout(usageIssueTimer))
usageIssuePopover.addEventListener('pointerleave', hideUsageIssueSoon)
usageIssuePopover.addEventListener('focusin', () => clearTimeout(usageIssueTimer))
usageIssuePopover.addEventListener('focusout', event => {
  if (!usageIssuePopover.contains(event.relatedTarget)) hideUsageIssueSoon()
})
usageIssueRetry.onclick = () => {
  const account = profile(openUsageIssue?.id)
  if (account && !usageIssueRetry.disabled) {
    void updateCardQuota(account)
    positionUsageIssue()
  }
}
document.addEventListener('click', event => {
  if (openUsageIssue && !usageIssuePopover.contains(event.target) && !event.target.closest('[data-usage-issue]')) closeUsageIssue()
})
document.addEventListener('keydown', event => { if (event.key === 'Escape' && openUsageIssue) closeUsageIssue() })
// Font loading can change xterm's cell height without resizing its pane.
const terminalSizeObserver = new ResizeObserver(() => requestAnimationFrame(resizeTerminal))
terminalSizeObserver.observe(terminalPane)
new ResizeObserver(() => { if (openUsageIssue) positionUsageIssue() }).observe(usageStrip)
const settingsObserver = new ResizeObserver(positionSettingsPopovers)
settingsObserver.observe(sidebar)
settingsObserver.observe(byId('sidebar-footer'))
settingsObserver.observe(webChatModelList)
if (scheduleModelList) settingsObserver.observe(scheduleModelList)
applyMobileViewport()
document.addEventListener('DOMContentLoaded', () => {
  setSidebar(sidebarOpen, false)
  applyTheme()
  authUi.refreshLanguage()
  void applyLanguage(true)
    .then(() => authUi.checkStatus())
    .then(status => {
      if (!status.authenticated) return
      return Promise.all([loadAppearance(), loadThemeCatalog(), loadVoiceConfig(), refresh()])
    })
    .catch(error => { if (!authUi.startupError()) report(error) })
}, { once: true })
setInterval(() => { if (authUi.isAuthenticated()) void syncAccountTheme() }, 3000)
setInterval(() => { if (authUi.isAuthenticated()) renderUsage() }, 60_000)
