'use strict';

(function () {
  const nativeCommands = {
    codex: ['btw', 'review', 'diff', 'undo', 'fork', 'resume', 'status', 'plan', 'goal', 'skills', 'mcp', 'permissions', 'compact'],
    antigravity: ['btw', 'agents', 'codesearch', 'context', 'credits', 'diff', 'fork', 'resume', 'goal', 'hooks', 'mcp', 'permissions', 'usage', 'voice', 'compact'],
  };
  const labels = { user: 314, agent: 315, tool: 318, thought: 319, plan: 321, error: 408, native: 306 };
  const decisions = { allow: 322, deny: 323, cancel: 27 };
  const permissionKinds = { allow_once: 396, allow_always: 397, reject_once: 398, reject_always: 399 };
  const effortLabels = { none: 400, minimal: 401, low: 402, medium: 403, high: 404, xhigh: 405, max: 406, ultra: 407 };
  const toolLabels = new Map([
    ['read', 357], ['search', 358], ['webSearch', 358], ['listFiles', 359], ['edit', 360],
    ['delete', 361], ['move', 362], ['fetch', 363], ['contextCompaction', 364], ['imageView', 365], ['imageGeneration', 365],
  ]);
  const executableLabels = new Map([
    ['cat', 357], ['head', 357], ['tail', 357], ['rg', 358], ['grep', 358], ['find', 358],
    ['ls', 359], ['curl', 363], ['wget', 363], ['git', 366], ['pytest', 367], ['make', 368],
  ]);

  function toolHeading(item, title, t) {
    const label = toolLabels.get(item.kind);
    if (label) return t(label);
    if (item.kind === 'execute') {
      const command = title.replace(/^(?:[\w./-]+\/)?(?:bash|zsh|sh)\s+-[il]*c\s+["']?/, '').trimStart();
      const executable = /^[\w./+-]+(?=\s|$)/.exec(command)?.[0].split('/').at(-1);
      const task = /^(?:npm|pnpm|yarn)\s+(?:run\s+)?(test|build)(?:\s|$)/.exec(command)?.[1];
      if (task) return t(task === 'test' ? 367 : 368);
      if (executableLabels.has(executable)) return t(executableLabels.get(executable));
      return executable ? `${t(356)} · ${executable}` : t(356);
    }
    if (item.kind === 'mcp') {
      return title.split(' · ').at(-1)?.replace(/[_-]+/g, ' ') || t(318);
    }
    return title || t(318);
  }

  function node(tag, name, text) {
    const element = document.createElement(tag);
    if (name) element.className = name;
    if (text) element.textContent = text;
    return element;
  }

  function button(text, action, className = 'action') {
    const result = node('button', className, text);
    result.type = 'button';
    result.onclick = action;
    return result;
  }

  function inline(root, text) {
    const tokens = /\x60([^\x60\n]+)\x60|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()\x60]+)/g;
    let offset = 0;
    for (const match of text.matchAll(tokens)) {
      root.append(text.slice(offset, match.index));
      if (match[1]) root.append(node('code', '', match[1]));
      else if (match[2]) root.append(node('strong', '', match[2]));
      else {
        const url = match[4] || match[5];
        const link = node('a', '', match[3] || url);
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        root.append(link);
      }
      offset = match.index + match[0].length;
    }
    root.append(text.slice(offset));
  }

  function prose(root, lines) {
    if (!lines.length) return;
    const text = lines.join('\n');
    const title = /^(#{1,6}) (.*)$/.exec(text);
    const ordered = lines.every(line => /^\s*\d+[.)] /.test(line));
    const unordered = lines.every(line => /^\s*[-+*] /.test(line));
    if (ordered || unordered) {
      const list = node(ordered ? 'ol' : 'ul');
      for (const line of lines) {
        const item = node('li');
        inline(item, line.replace(/^\s*(?:\d+[.)]|[-+*]) /, ''));
        list.append(item);
      }
      root.append(list);
      return;
    }
    const item = node(title ? 'h' + Math.min(5, title[1].length + 2) : 'p');
    inline(item, title ? title[2] : text);
    root.append(item);
  }

  function table(root, { headers, alignment, rows }) {
    const wrapper = node('div', 'web-table');
    const result = node('table');
    const head = node('thead');
    const body = node('tbody');
    const row = (values, tag) => {
      const tr = node('tr');
      for (const [index, value] of values.entries()) {
        const cell = node(tag);
        if (tag === 'th') cell.scope = 'col';
        cell.style.textAlign = alignment[index];
        inline(cell, value);
        tr.append(cell);
      }
      return tr;
    };
    head.append(row(headers, 'th'));
    for (const values of rows) body.append(row(values, 'td'));
    result.append(head, body);
    wrapper.append(result);
    root.append(wrapper);
  }

  function markdown(root, text, copy, plain) {
    if (plain) {
      root.append(node('pre', '', text));
      return;
    }
    for (const [index, section] of text.split(/^\x60\x60\x60[^\n]*\n?/m).entries()) {
      if (index % 2) {
        const code = section.replace(/\n$/, '');
        const block = node('div', 'web-code-block');
        const pre = node('pre');
        pre.append(node('code', '', code));
        block.append(pre, copy(code));
        root.append(block);
        continue;
      }
      for (const paragraph of section.split(/\n{2,}/).filter(Boolean)) {
        const lines = paragraph.trim().split('\n');
        let start = 0;
        for (let index = 0; index + 1 < lines.length;) {
          const parsed = window.UtaruChatTable.read(lines, index);
          if (!parsed) {
            index++;
            continue;
          }
          prose(root, lines.slice(start, index));
          table(root, parsed);
          start = index = parsed.end;
        }
        prose(root, lines.slice(start));
      }
    }
  }

  const slash = text => /^\/([a-z][a-z0-9_-]*)(?:\s|$)/i.exec(text.trimStart())?.[1];
  const padTime = value => String(value).padStart(2, '0');
  const taskSeconds = milliseconds => Math.floor(milliseconds / 1000);
  const isBusy = status => status === 'working' || status === 'waiting';
  const isFailure = status => ['failed', 'declined', 'interrupted', 'cancelled'].includes(status);
  const hasProblem = item => item.role === 'error' || isFailure(item.status);

  function durationParts(seconds) {
    return { hours: Math.floor(seconds / 3600), minutes: Math.floor(seconds / 60) % 60, seconds: seconds % 60 };
  }

  function reconcile(parent, children) {
    let next = parent.firstChild;
    for (const child of children) {
      if (child === next) next = next.nextSibling;
      else parent.insertBefore(child, next);
    }
    while (next) {
      const current = next;
      next = next.nextSibling;
      current.remove();
    }
  }

  function readFile(file, attachments) {
    if (['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type) && attachments?.image && file.size <= 5_000_000) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = reject;
        reader.onload = () => resolve({ name: file.name || 'image', mime: file.type, data: reader.result.split(',')[1] });
        reader.readAsDataURL(file);
      });
    }
    if (attachments?.text && file.size <= 200_000 && (file.type.startsWith('text/') ||
        /\.(md|txt|json|yaml|yml|xml|csv|ts|js|mjs|py|rb|sh|toml|ini|css|html|sql|log|rs|go|java|c|h|cpp)$/i.test(file.name))) {
      return file.text().then(text => ({ name: file.name, text }));
    }
    return Promise.reject();
  }

  window.UtaruWebChat = function ({ t, api, report, activityDot, switchToCli, initialDensity, viewing, serverChanged }) {
    const byId = id => document.getElementById('web-chat-' + id);
    const wrapper = document.getElementById('web-chat');
    const scroll = byId('scroll');
    const dock = byId('dock');
    const messages = byId('items');
    const jump = byId('jump');
    const input = byId('input');
    const resizer = byId('resizer');
    const form = byId('compose');
    const history = byId('history');
    const confirmation = byId('approvals');
    const elapsed = byId('elapsed');
    const picker = byId('file-picker');
    const draftCommand = byId('draft-command');
    const commandList = byId('command-list');
    const attach = byId('attach');
    const send = byId('send');
    const cancel = byId('interrupt');
    const files = byId('files');
    const selectors = { model: byId('model'), effort: byId('effort'), mode: byId('mode') };
    const drafts = new Map();
    const records = new Map();
    const elements = new Map();
    const groups = new Map();
    let density = initialDensity;
    let active, provider, draft, current, previousApprovals = '', sending = false, settingsKey = '';
    let taskTimer, resizeDrag, preferredInputHeight, draftWidth;

    function isEditor(element) {
      return element?.matches?.('input, textarea, select') || element?.isContentEditable;
    }

    function focusComposer() {
      const focused = document.activeElement;
      if (!active || !viewing() || document.querySelector('dialog[open], :popover-open') ||
          (focused !== input && ((isEditor(focused) && focused.getClientRects().length) || confirmation.contains(focused)))) return false;
      input.focus({ preventScroll: true });
      return document.activeElement === input;
    }

    function showCaret(visible) {
      input.toggleAttribute('data-caret-visible', visible);
    }

    function showElapsed(status, milliseconds) {
      clearInterval(taskTimer);
      const running = isBusy(status);
      cancel.hidden = !running;
      elapsed.hidden = !running || !Number.isFinite(milliseconds);
      if (elapsed.hidden) {
        elapsed.textContent = '';
        elapsed.removeAttribute('datetime');
        return;
      }
      const receivedAt = performance.now();
      const render = () => {
        const total = taskSeconds(milliseconds + performance.now() - receivedAt);
        const { hours, minutes, seconds } = durationParts(total);
        const duration = hours ? `${hours}:${padTime(minutes)}:${padTime(seconds)}` : `${minutes}:${padTime(seconds)}`;
        if (elapsed.textContent === duration) return;
        elapsed.textContent = duration;
        elapsed.dateTime = `PT${total}S`;
      };
      render();
      taskTimer = setInterval(render, 250);
    }

    function cliBadge(title = t(306)) {
      const result = button('⌘ CLI', () => switchToCli(), 'action web-cli-badge');
      result.title = title;
      result.setAttribute('aria-label', title);
      return result;
    }

    function copy(text) {
      const action = button(t(335), async () => {
        if (await window.TerminalClipboard.copy(text, action)) action.textContent = t(43);
      });
      return action;
    }

    function timestamp(item) {
      const label = node('time', 'web-message-time');
      if (item.role === 'user' && Number.isFinite(item.sentAt)) {
        const date = new Date(item.sentAt);
        if (!Number.isFinite(date.getTime())) return null;
        const now = new Date();
        const previous = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
        const day = date.toDateString();
        const caption = day === now.toDateString() ? t(375) : day === previous.toDateString() ? t(376) :
          `${padTime(date.getDate())}/${padTime(date.getMonth() + 1)}/${date.getFullYear()}`;
        label.dataset.time = 'sent';
        label.textContent = `${caption}, ${padTime(date.getHours())}:${padTime(date.getMinutes())}`;
        label.dateTime = date.toISOString();
        return label;
      }
      if (item.final && Number.isFinite(item.durationMs) && item.durationMs >= 0) {
        const seconds = taskSeconds(item.durationMs);
        const parts = durationParts(seconds);
        const locale = document.documentElement.lang;
        const duration = ['hours', 'minutes', 'seconds'].flatMap(part => {
          if (!parts[part] && part !== 'seconds') return [];
          return new Intl.NumberFormat(locale, { style: 'unit', unit: part.slice(0, -1), unitDisplay: 'short' }).format(parts[part]);
        }).join(' ');
        label.dataset.time = 'duration';
        label.textContent = t(377, { time: duration });
        label.dateTime = `PT${seconds}S`;
        return label;
      }
      return null;
    }

    function message(item) {
      const tool = item.role === 'tool';
      const originalTitle = item.title?.trim() || '';
      const titleText = tool ? toolHeading(item, originalTitle, t).replace(/\s+/g, ' ') :
        originalTitle || t(labels[item.role] ?? 13);
      const acknowledgement = tool && /^Action completed[.!]?$/i.test(item.text?.trim() ?? '');
      const titleDetails = tool && !acknowledgement && originalTitle && (titleText !== originalTitle || originalTitle.length > 72);
      const hasText = !acknowledgement && Boolean(item.text?.trim());
      const hasBody = hasText || titleDetails || item.files?.length;
      const collapsed = hasBody && ['tool', 'thought', 'plan', 'error'].includes(item.role);
      const result = node(collapsed ? 'details' : 'article', 'web-message');
      result.hidden = !hasBody && !originalTitle && !tool && item.role !== 'native';
      const old = elements.get(item.id);
      if (collapsed) result.open = old?.open || false;
      result.dataset.role = item.role;
      const title = node(collapsed ? 'summary' : 'header', '', tool ? '' : titleText);
      if (tool) {
        const outcome = hasProblem(item) ? 'failed' :
          item.status === 'completed' || (!item.status && acknowledgement) ? 'completed' : '';
        if (outcome) {
          const icon = node('span', 'web-tool-outcome', outcome === 'completed' ? '✓' : '');
          icon.dataset.outcome = outcome;
          icon.setAttribute('role', 'img');
          icon.setAttribute('aria-label', t(outcome === 'completed' ? 353 : 354));
          icon.title = icon.getAttribute('aria-label');
          title.append(icon);
        }
        const name = node('span', 'web-tool-name', titleText.length > 72 ? titleText.slice(0, 71) + '…' : titleText);
        if (originalTitle.length <= 160) name.title = originalTitle;
        title.append(name);
      }
      if (item.role === 'native') title.append(cliBadge());
      result.append(title);
      if (hasText || titleDetails) {
        const body = node('div', 'web-message-body');
        if (titleDetails) body.append(node('pre', '', item.title));
        if (hasText) markdown(body, item.text, copy, tool);
        result.append(body);
      }
      if (item.files?.length) {
        const names = item.files.map(file => file?.type === 'image' ? t(365) : file);
        result.append(node('p', 'web-message-files', names.join(' · ')));
      }
      if (result.hidden) return result;
      const time = timestamp(item);
      if (!time) return result;
      const row = node('div', 'web-message-row');
      if (item.role === 'user') row.append(time, result);
      else row.append(result, time);
      return row;
    }

    function workGroup(key, children, cooked, problem, activity) {
      const tag = children.length ? 'details' : 'article';
      let group = groups.get(key);
      if (group?.localName !== tag) {
        group = node(tag, 'web-work-group');
        group.append(node(children.length ? 'summary' : 'header'));
        if (children.length) group.append(node('div', 'web-work-items'));
        groups.set(key, group);
      }
      const label = t(cooked ? 379 : 378);
      const state = problem ? 'warning' : cooked ? 'completed' : '';
      const title = group.firstElementChild;
      const keyLabel = `${label}/${state}/${activity ?? ''}/${document.documentElement.lang}`;
      if (group.dataset.label !== keyLabel) {
        group.dataset.label = keyLabel;
        title.replaceChildren(node('span', '', label));
        if (state) {
          const icon = node('span', 'web-tool-outcome', problem ? '!' : '✓');
          icon.dataset.outcome = state;
          icon.setAttribute('role', 'img');
          icon.setAttribute('aria-label', t(problem ? 380 : 353));
          if (activity) title.append(icon);
          else title.prepend(icon);
        }
        if (activity) {
          const indicator = activityDot(activity);
          if (activity === 'working') indicator.setAttribute('aria-hidden', 'true');
          title.prepend(indicator);
        }
      }
      if (children.length) reconcile(group.lastElementChild, children);
      return group;
    }

    function renderTimeline() {
      const visible = [];
      const usedGroups = new Set();
      const status = current?.info?.status ?? active?.status;
      const running = isBusy(status);
      let anchor, turn, outcome, finished = false, grouped = false, problem = false, pending = [];
      const flush = (cooked, force = false) => {
        if (!pending.length && !force) return;
        const key = `${density}/${anchor ?? pending[0]?.id ?? turn ?? 'current'}`;
        usedGroups.add(key);
        visible.push(workGroup(key, pending.map(item => elements.get(item.id)), cooked,
          problem || isFailure(outcome), cooked ? undefined : status));
        pending = [];
        grouped = true;
        problem = false;
      };
      for (const item of records.values()) {
        const element = elements.get(item.id);
        if (density === 'full') {
          if (element && !element.hidden) visible.push(element);
          continue;
        }
        if (item.turnId && turn !== item.turnId) {
          flush(true);
          anchor = undefined;
          finished = grouped = problem = false;
          turn = item.turnId;
          outcome = undefined;
        }
        outcome = item.turnOutcome ?? outcome;
        if (item.role === 'boundary') {
          problem ||= outcome !== 'completed';
          flush(true, density === 'minimal' && !grouped && Boolean(anchor));
          finished = true;
        } else if (element && !element.hidden) {
          if (item.role === 'user' || (item.role === 'agent' && (density === 'compact' || item.final))) {
            flush(true, density === 'minimal' && item.final && !grouped);
            visible.push(element);
            anchor = item.id;
            if (item.role === 'user') finished = grouped = false;
            else if (item.final) finished = true;
          } else {
            pending.push(item);
            problem ||= hasProblem(item);
          }
        }
      }
      const cooking = running && !finished && (!outcome || outcome === 'inProgress');
      flush(!cooking, cooking);
      if (running && !cooking) {
        const key = `${density}/active`;
        usedGroups.add(key);
        visible.push(workGroup(key, [], false, false, status));
      }
      reconcile(messages, visible);
      for (const key of groups.keys()) if (!usedGroups.has(key)) groups.delete(key);
    }

    const nearBottom = () => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 75;
    const atBottom = () => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 2;

    function followLatest() {
      if (!atBottom()) scroll.scrollTop = scroll.scrollHeight - scroll.clientHeight;
    }

    function updateJump() {
      jump.hidden = !active || !messages.lastElementChild ||
        messages.lastElementChild.getBoundingClientRect().top < dock.getBoundingClientRect().top;
    }

    function sizeDock(follow = atBottom()) {
      if (!active || wrapper.hidden) return;
      const height = dock.offsetHeight + 'px';
      const scrollbarWidth = (scroll.offsetWidth - scroll.clientWidth) + 'px';
      if (wrapper.style.getPropertyValue('--chat-dock-height') !== height) wrapper.style.setProperty('--chat-dock-height', height);
      if (wrapper.style.getPropertyValue('--chat-scrollbar-width') !== scrollbarWidth) {
        wrapper.style.setProperty('--chat-scrollbar-width', scrollbarWidth);
      }
      if (follow) followLatest();
      updateJump();
    }

    function jumpToLatest(smooth = true) {
      scroll.scrollTo({
        top: scroll.scrollHeight,
        behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant',
      });
    }

    function inputHeightBounds() {
      const style = getComputedStyle(input);
      const min = parseFloat(style.minHeight);
      return { min, max: Math.max(min, parseFloat(style.maxHeight)) };
    }

    function fitDraft() {
      if (!active || wrapper.hidden) return;
      const follow = atBottom();
      const { min, max } = inputHeightBounds();
      const priorScroll = input.scrollTop;
      const preferred = preferredInputHeight === undefined ? '' : `${Math.min(max, Math.max(min, preferredInputHeight))}px`;
      input.style.height = preferred;
      const baseline = input.offsetHeight;
      const fitted = Math.min(max, input.scrollHeight + baseline - input.clientHeight);
      if (fitted > baseline) input.style.height = fitted + 'px';
      input.scrollTop = priorScroll;
      sizeDock(follow);
    }

    function resizeInput(height) {
      preferredInputHeight = Math.round(height);
      fitDraft();
    }

    function addCommands() {
      const supported = current?.settings?.commands ?? [];
      const names = [...new Set([...supported, ...(nativeCommands[provider] ?? [])])];
      commandList.replaceChildren(...names.map(name => {
        const row = node('div', 'web-command');
        const command = '/' + name;
        if (supported.includes(name)) {
          row.append(button(command, () => {
            commandList.hidePopover();
            input.value = command + ' ';
            inputChanged();
            focusComposer();
          }));
        } else row.append(node('span', '', command), cliBadge(t(334, { command })));
        return row;
      }));
      const shell = node('div', 'web-command');
      shell.append(node('span', '', t(333)), cliBadge());
      commandList.append(shell);
    }

    function selectOptions(kind, select) {
      const option = current?.settings?.[kind];
      const values = option?.values ?? [];
      const defaultOption = node('option', '', kind === 'mode' ? t(328) : '');
      defaultOption.value = '';
      defaultOption.hidden = kind !== 'mode';
      defaultOption.disabled = Boolean(option?.current);
      select.replaceChildren(defaultOption, ...values.map(value => {
        const label = kind === 'effort' && Object.hasOwn(effortLabels, value.id) ? t(effortLabels[value.id]) : value.label;
        const entry = node('option', '', label);
        entry.value = value.id;
        return entry;
      }));
      select.value = option?.current || '';
    }

    function updateControls() {
      const settings = current?.settings;
      const idle = current?.info?.status === 'idle';
      const key = JSON.stringify([settings, document.documentElement.lang]);
      if (key !== settingsKey) {
        settingsKey = key;
        for (const [kind, select] of Object.entries(selectors)) selectOptions(kind, select);
        addCommands();
      }
      for (const [kind, select] of Object.entries(selectors)) select.disabled = !idle || !(settings?.[kind]?.values?.length);
      byId('mode-label').hidden = !settings?.mode?.values?.length;
      history.hidden = !settings?.history;
      attach.disabled = !settings?.attachments;
      const native = slash(input.value);
      const needsCli = native && !settings?.commands?.includes(native);
      draftCommand.hidden = !needsCli;
      if (needsCli && draftCommand.dataset.command !== native) {
        draftCommand.dataset.command = native;
        draftCommand.replaceChildren(cliBadge(t(334, { command: '/' + native })));
      }
      send.disabled = !idle || sending || Boolean(needsCli) || (!input.value.trim() && !draft?.files.length);
    }

    function renderApprovals() {
      const approvals = current?.approvals ?? [];
      const key = JSON.stringify([approvals, document.documentElement.lang]);
      if (key === previousApprovals) return;
      previousApprovals = key;
      confirmation.hidden = !approvals.length;
      confirmation.replaceChildren(...approvals.map(approval => {
        const box = node('form', 'web-approval');
        box.append(node('strong', '', approval.title || t(45)));
        if (approval.text) box.append(node('p', '', approval.text));
        const actions = node('div', 'web-approval-actions');
        for (const option of approval.options ?? []) {
          const decision = option.label?.toLowerCase();
          const label = Object.hasOwn(permissionKinds, option.kind) ? t(permissionKinds[option.kind]) :
            Object.hasOwn(decisions, decision) ? t(decisions[decision]) : option.label;
          const choice = button(label, () => {
            choice.disabled = true;
            void action('answer', { request: approval.id, answer: option.id }).finally(() => { choice.disabled = false; });
          });
          actions.append(choice);
        }
        if (approval.questions) {
          for (const [index, question] of approval.questions.entries()) {
            const label = node('label');
            label.append(node('strong', '', question.title), node('span', '', question.text));
            const field = node('input');
            field.type = question.secret ? 'password' : 'text';
            field.name = question.id;
            field.maxLength = 4096;
            field.required = true;
            if (question.options?.length && !question.secret) {
              const list = node('datalist');
              list.id = 'web-answer-' + approval.id + '-' + index;
              for (const option of question.options) {
                const entry = node('option');
                entry.value = option.label;
                list.append(entry);
              }
              field.setAttribute('list', list.id);
              label.append(list);
            }
            label.append(field);
            box.append(label);
          }
          const submit = node('button', 'action', t(312));
          submit.type = 'submit';
          actions.append(submit);
          box.onsubmit = event => {
            event.preventDefault();
            submit.disabled = true;
            void action('answer', { request: approval.id, answer: Object.fromEntries(new FormData(box)) })
              .finally(() => { submit.disabled = false; });
          };
        }
        box.append(actions);
        return box;
      }));
    }

    function receive(packet) {
      if (!active || packet.type !== 'web-chat') return;
      const before = current?.info?.status;
      if (packet.info || packet.settings || packet.approvals) current = { ...current, ...packet };
      if (packet.info) showElapsed(packet.info.status, packet.taskElapsedMs);
      const previousHeight = scroll.scrollHeight;
      const previousScroll = scroll.scrollTop;
      const follow = nearBottom();
      const reset = packet.full && !records.size;
      if (packet.full) {
        records.clear();
        messages.replaceChildren();
      }
      for (const item of packet.items ?? []) {
        records.set(item.id, item);
        if (item.role !== 'boundary') elements.set(item.id, message(item));
      }
      if (packet.full) for (const id of elements.keys()) if (!records.has(id)) elements.delete(id);
      if (packet.full || packet.items?.length || before !== current?.info?.status) renderTimeline();
      updateControls();
      renderApprovals();
      sizeDock(false);
      const heightChange = scroll.scrollHeight - previousHeight;
      if (reset || (follow && (packet.full || heightChange))) followLatest();
      else if (packet.full && !follow) {
        const top = previousScroll + heightChange;
        if (scroll.scrollTop !== top) scroll.scrollTop = top;
      }
      updateJump();
      if (before !== current?.info?.status) serverChanged();
    }

    async function action(name, payload = {}, id = active?.id) {
      if (!id) return false;
      try {
        await api('/chat/' + name, { id, ...payload });
        return true;
      } catch (error) {
        report(error);
        return false;
      }
    }

    function renderFiles() {
      files.hidden = !draft?.files.length;
      files.replaceChildren(...(draft?.files ?? []).map((file, index) => {
        const chip = node('span', 'web-file');
        const remove = button('×', () => { draft.files.splice(index, 1); renderFiles(); updateControls(); }, 'icon-btn');
        remove.setAttribute('aria-label', t(331, { name: file.name }));
        chip.append(node('span', '', file.name), remove);
        return chip;
      }));
    }

    async function addFiles(list) {
      const destination = draft;
      if (!destination) return;
      const count = 8 - destination.files.length;
      const result = await Promise.allSettled([...list].slice(0, count).map(file => readFile(file, current?.settings?.attachments)));
      for (const outcome of result) {
        if (outcome.status === 'fulfilled') destination.files.push(outcome.value);
        else report(Object.assign(new Error(t(345)), { code: 'UTR-245' }));
      }
      if (destination === draft) {
        renderFiles();
        updateControls();
      }
    }

    function inputChanged() {
      showCaret(Boolean(input.value));
      if (draft) draft.text = input.value;
      fitDraft();
      updateControls();
    }

    async function submit() {
      if (send.disabled) return;
      const id = active.id;
      const saved = draft;
      const text = input.value;
      const name = slash(text);
      const jumpOnSend = !jump.hidden;
      if (name && draft.files.length) {
        report(Object.assign(new Error(), { code: 'UTR-245' }));
        return;
      }
      sending = true;
      updateControls();
      const accepted = await (name ? action('command', { name, text: text.trimStart().slice(name.length + 1).trimStart() }, id) :
        action('prompt', { text, files: saved.files }, id));
      sending = false;
      if (accepted && saved.text === text) {
        saved.text = '';
        saved.files = [];
        if (saved === draft) {
          input.value = '';
          showCaret(false);
          renderFiles();
          fitDraft();
        }
      }
      updateControls();
      if (accepted && jumpOnSend && active?.id === id) jumpToLatest(false);
      if (active?.id === id) focusComposer();
    }

    function show(session, owner) {
      commandList.hidePopover();
      showCaret(false);
      active = session;
      wrapper.hidden = !session;
      current = null;
      settingsKey = previousApprovals = '';
      records.clear();
      elements.clear();
      groups.clear();
      messages.replaceChildren();
      jump.hidden = true;
      showElapsed(session?.status);
      if (!session) return;
      provider = owner?.provider;
      const key = session.profile + '/' + (session.chat || session.id);
      if (!drafts.has(key)) drafts.set(key, { text: '', files: [] });
      draft = drafts.get(key);
      input.value = draft.text;
      input.placeholder = t(307);
      renderFiles();
      renderTimeline();
      renderApprovals();
      updateControls();
      fitDraft();
      focusComposer();
    }

    input.addEventListener('input', inputChanged);
    input.addEventListener('blur', () => showCaret(false));
    document.addEventListener('pointerdown', event => showCaret(event.target === input), { capture: true, passive: true });
    window.addEventListener('focus', focusComposer);
    window.addEventListener('resize', fitDraft);
    document.addEventListener('close', event => {
      if (event.target.matches('dialog')) requestAnimationFrame(focusComposer);
    }, true);
    document.addEventListener('toggle', event => {
      if (event.newState === 'closed' && event.target.matches('[popover]')) requestAnimationFrame(focusComposer);
    }, true);
    document.addEventListener('focusout', event => {
      if (event.target !== input && isEditor(event.target) && !event.relatedTarget) requestAnimationFrame(focusComposer);
    });
    document.addEventListener('click', event => {
      if (event.detail && !event.defaultPrevented && !document.getSelection()?.toString() &&
          !event.target.closest('button, a[href], summary, input, textarea, select, [contenteditable], [tabindex]:not(#web-chat-scroll)')) {
        focusComposer();
      }
    });
    document.addEventListener('keydown', event => {
      if (event.target === input || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.isComposing ||
          event.key.length !== 1 || (event.key === ' ' && event.target.closest?.('button, summary')) || !focusComposer()) return;
      event.preventDefault();
      input.setRangeText(event.key, input.selectionStart, input.selectionEnd, 'end');
      inputChanged();
    });
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        void submit();
      }
    });
    input.addEventListener('paste', event => {
      const pasted = event.clipboardData?.files;
      if (pasted?.length) { event.preventDefault(); void addFiles(pasted); }
    });
    form.ondragover = event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); };
    form.ondrop = event => {
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      void addFiles(event.dataTransfer.files);
    };
    form.onsubmit = event => { event.preventDefault(); void submit(); };
    attach.onclick = () => picker.click();
    picker.onchange = () => { void addFiles(picker.files); picker.value = ''; };
    history.onclick = () => {
      history.disabled = true;
      void action('history').finally(() => { history.disabled = false; });
    };
    cancel.onclick = () => void action('cancel');
    jump.onclick = () => jumpToLatest();
    resizer.onpointerdown = event => {
      if (event.button !== 0 || !event.isPrimary) return;
      const scale = Number(getComputedStyle(input).getPropertyValue('--interface-scale')) || 1;
      resizeDrag = { id: event.pointerId, y: event.clientY, height: input.offsetHeight, scale };
      resizer.setPointerCapture(event.pointerId);
      event.preventDefault();
    };
    resizer.onpointermove = event => {
      if (event.pointerId === resizeDrag?.id) {
        resizeInput(resizeDrag.height + (resizeDrag.y - event.clientY) / resizeDrag.scale);
      }
    };
    resizer.onlostpointercapture = () => { resizeDrag = null; };
    resizer.onkeydown = event => {
      if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      resizeInput(input.offsetHeight + (event.key === 'ArrowUp' ? 12 : -12));
    };
    new ResizeObserver(() => {
      if (input.offsetWidth !== draftWidth) {
        draftWidth = input.offsetWidth;
        fitDraft();
      }
      const { min, max } = inputHeightBounds();
      resizer.setAttribute('aria-valuemin', String(min));
      resizer.setAttribute('aria-valuemax', String(max));
      resizer.setAttribute('aria-valuenow', String(input.offsetHeight));
    }).observe(input);
    scroll.addEventListener('scroll', updateJump, { passive: true });
    const transcriptResize = new ResizeObserver(updateJump);
    transcriptResize.observe(messages);
    const dockResize = new ResizeObserver(() => sizeDock());
    dockResize.observe(dock);
    dockResize.observe(scroll);
    for (const [kind, select] of Object.entries(selectors)) {
      select.onchange = () => {
        if (!select.value) return selectOptions(kind, select);
        select.disabled = true;
        void action('settings', { kind, value: select.value }).then(success => {
          if (!success) selectOptions(kind, select);
          updateControls();
        });
      };
    }
    return { show, receive, fitDraft, setDensity: value => {
      if (density === value) return;
      const follow = nearBottom();
      density = value;
      renderTimeline();
      if (follow) followLatest();
      updateJump();
    }, language: () => {
      input.placeholder = t(307);
      delete draftCommand.dataset.command;
      if (active) renderFiles();
      for (const [id, item] of records) {
        if (item.role !== 'boundary') elements.set(id, message(item));
      }
      renderTimeline();
      updateControls();
      renderApprovals();
    } };
  };
})();
