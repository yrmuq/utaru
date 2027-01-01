'use strict'

window.UtaruPolicy = function ({ api, t, report, element: el, control, state, refresh, go, plugins }) {
  const button = document.getElementById('security-log')
  const badge = button.querySelector('span')
  const settings = document.querySelectorAll('[data-policy-setting]')
  const action = (id, fn, cls = 'action') => control(t(id), t(id), fn, cls)
  for (const input of settings) input.onchange = async () => {
    const key = input.dataset.policySetting
    const value = input.type === 'checkbox' ? input.checked : input.valueAsNumber
    if (!input.checkValidity() || value == null || Number.isNaN(value)) return sync()
    input.disabled = true
    try {
      state().security = await api('/security/settings', { [key]:value })
      await refresh()
    } catch (error) { report(error) }
    finally { input.disabled = false; sync() }
  }

  function sync() {
    const { security, securityUnread } = state()
    badge.hidden = !securityUnread
    badge.textContent = securityUnread > 99 ? '99+' : String(securityUnread || '')
    if (!security) return
    for (const input of settings) {
      const key = input.dataset.policySetting
      if (input.type === 'checkbox') input.checked = !!security[key]
      else {
        if (input !== document.activeElement) input.value = security[key]
        input.disabled = key !== 'retention' && !security.stop
      }
    }
  }

  async function editor(project, fields) {
    const { catalog, policy, revision } = await api('/policy' + (project ? '?project=' + encodeURIComponent(project.name) : ''))
    const root = el('div','policy-editor')
    const tabs = el('div','bot-tabs')
    const panel = el('section','policy-list')
    const selected = {}
    const writeFlags = { skillsWrite: Boolean(policy.skillsWrite), pluginsWrite: Boolean(policy.pluginsWrite) }
    const initialWriteFlags = { ...writeFlags }
    root.append(tabs)
    function tab(label, section, render) {
      const select = () => {
        for (const other of tabs.children) other.setAttribute('aria-pressed',String(other === button))
        for (const child of root.children) child.hidden = child !== tabs && child !== section
        render?.()
        section.scrollTop = 0
      }
      const button = action(label,select)
      tabs.append(button)
      return select
    }
    if (project) {
      const general = el('section','policy-general')
      general.append(...fields)
      root.append(general)
      const showGeneral = tab(1167,general)
      general.addEventListener('invalid',showGeneral,true)
    }
    root.append(panel)
    function show(key, groups) {
      const actions = el('div','bot-actions')
      const set = selected[key]
      const choose = yes => {
        for (const item of catalog[key]) yes ? set.add(item.key) : set.delete(item.key)
        show(key,groups)
      }
      actions.append(action(1110,() => choose(true)), action(1111,() => choose(false)))
      if (key === 'plugins' && project) actions.append(action(1164,() => plugins.projectSettings(project.name)))
      const nodes = []
      if (key === 'skills' || key === 'plugins') {
        const flagKey = key === 'skills' ? 'skillsWrite' : 'pluginsWrite'
        const labelId = key === 'skills' ? 1406 : 1408
        const writeBox = el('div', 'policy-group')
        const writeLabel = el('label', 'bot-check')
        const writeCheck = el('input')
        writeCheck.type = 'checkbox'
        writeCheck.checked = writeFlags[flagKey]
        writeCheck.onchange = () => { writeFlags[flagKey] = writeCheck.checked }
        writeLabel.append(writeCheck, el('strong', '', t(labelId)))
        writeBox.append(writeLabel)
        nodes.push(writeBox)
      }
      nodes.push(actions)
      panel.replaceChildren(...nodes)
      if (!catalog[key].length) panel.append(el('p','vault-empty',t(844)))
      for (const [prefix,title] of groups) {
        const items = catalog[key].filter(item => item.key.startsWith(prefix))
        if (!items.length) continue
        const group = el('div','policy-group')
        const master = el('input')
        master.type = 'checkbox'
        function count() {
          const n = items.filter(item => set.has(item.key)).length
          master.indeterminate = n > 0 && n < items.length
          master.checked = n === items.length
        }
        if (title) {
          const label = el('label','bot-check')
          label.append(master,el('strong','',title))
          group.append(label)
          master.onchange = () => {
            for (const item of items) master.checked ? set.add(item.key) : set.delete(item.key)
            show(key,groups)
          }
        }
        for (const item of items) {
          const row = el('div', 'bot-line')
          const label = el('label','bot-check')
          const check = el('input')
          check.type = 'checkbox'
          check.checked = set.has(item.key)
          check.onchange = () => { check.checked ? set.add(item.key) : set.delete(item.key); count() }
          label.title = item.key
          label.append(check, el('span','',prefix === 'hass:' ? window.hassLabel(t, item.key) : item.name))
          if (item.hasHooks) label.append(el('span', 'plugin-ext-warn', t(1290)))
          if (item.hasMcp) {
            const suffix = item.mcpNames?.length ? ` (${item.mcpNames.join(', ')})` : ''
            label.append(el('span', 'plugin-ext-warn', t(1291) + suffix))
          }
          if (key === 'plugins' && plugins?.preview) {
            row.append(label, action(966, () => plugins.preview({ id: item.key, name: item.name })))
            group.append(row)
          } else {
            group.append(label)
          }
        }
        if (prefix === 'hass:') group.append(el('p','vault-item-sub',t(1834)))
        count()
        panel.append(group)
      }
    }
    const tools = [['github',t(846)],['hass:',t(1814)],['mcp:','MCP'],['ssh:','SSH'],['secret:',t(847)]]
    const categories = [['tools',1108,tools],['skills',1109],['plugins',960]]
    const initial = {}
    categories.forEach(([key,label,groups = [['']]]) => {
      const available = new Set(catalog[key].map(item => item.key))
      initial[key] = new Set(policy[key].filter(k => available.has(k)))
      selected[key] = new Set(initial[key])
      tab(label,panel,() => show(key,groups))
    })
    tabs.firstElementChild.click()
    const changed = () => Object.entries(selected).some(([key,set]) =>
      set.size !== initial[key].size || [...set].some(item => !initial[key].has(item))) ||
      writeFlags.skillsWrite !== initialWriteFlags.skillsWrite ||
      writeFlags.pluginsWrite !== initialWriteFlags.pluginsWrite
    return {
      root,
      changed,
      revision,
      value: () => ({
        ...Object.fromEntries(Object.entries(selected).map(([k,v]) => [k,[...v]])),
        skillsWrite: writeFlags.skillsWrite,
        pluginsWrite: writeFlags.pluginsWrite,
      }),
    }
  }

  button.onclick = () => {
    const dialog = el('dialog','bot-dialog security-journal')
    const exit = control('×',t(918),() => dialog.close())
    const header = el('div','bot-line bot-heading')
    header.append(el('h2','',t(1113)),exit)
    const filters = el('div','journal-filters')
    const body = el('div','bot-fields')
    const footer = el('footer')
    dialog.append(header,filters,body,footer)
    document.body.append(dialog)
    dialog.onclose = () => dialog.remove()
    dialog.showModal()
    const query = {}
    let latest = 0, version = 0
    const filter = (key,id,items) => {
      const select = el('select')
      select.setAttribute('aria-label',t(id))
      select.add(new Option(t(id),''))
      for (const item of items) select.add(new Option(item.account || item[key],item[key]))
      select.value = query[key] || ''
      select.onchange = () => { query[key] = select.value; void load() }
      return select
    }
    async function load(operation, before) {
      const request = ++version
      try {
        const data = await api('/security/log',{ ...query, action:operation, before, through:latest })
        if (!dialog.open || request !== version) return
        if (!before) {
          latest = data.latest
          filters.replaceChildren(filter('profile',1114,data.profiles),filter('project',1115,data.projects),filter('tool',1116,data.tools))
          body.replaceChildren()
          if (!data.events.length) body.append(el('p','vault-empty',t(1122)))
        }
        const groups = []
        for (const event of data.events) {
          const previous = groups.at(-1)
          if (previous && !event.stopped && !previous.stopped && previous.at - event.at < 300000 &&
            ['tool','operation','profile','chat','project'].every(key => previous[key] === event[key])) {
            previous.times.push(event.at)
          } else groups.push({ ...event,times:[event.at] })
        }
        for (const event of groups) {
          const row = el('article','bot-card security-event')
          row.classList.toggle('is-new',!!event.unread)
          const project = state().projects.find(p => p.name === event.project)
          const saved = project?.chats.find(c => c.id === event.chat && c.profile === event.profile)
          const live = state().sessions.find(s => s.id === event.chat || (s.chat === event.chat && s.profile === event.profile))
          const open = action(1129,() => { dialog.close(); go(event,live) })
          open.disabled = !live && !saved && !state().bots?.some(b => b.id === event.bot)
          if (open.disabled) open.title = t(1165)
          const time = at => new Date(at).toLocaleString(document.documentElement.lang)
          const head = el('div','bot-line')
          head.append(el('strong','',t(event.stopped ? 1121 : 1120)),el('time','bot-muted',time(event.at)))
          row.append(head,el('span','',[event.account,event.project,saved?.title || event.title].join(' → ')),
            el('strong','',[event.tool,event.operation].filter(Boolean).join(' · ')))
          if (event.times.length > 1) {
            const details = el('details')
            details.append(el('summary','',t(1147) + ' × ' + event.times.length))
            for (const at of event.times) details.append(el('div','bot-muted',time(at)))
            row.append(details)
          }
          row.append(open);UtaruLayout.securityRow?.(row,event,open)
          body.append(row)
        }
        footer.replaceChildren(action(1117,() => load('read')),action(1118,() => {
          if (confirm(t(1119))) void load('clear')
        },'action danger'))
        if (data.events.length === 200) footer.prepend(action(914,() => load(undefined,data.events.at(-1).id)))
        if (operation) await refresh()
      } catch (error) { report(error) }
    }
    void load()
  }
  return { sync, editor }
}
