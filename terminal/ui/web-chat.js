'use strict';

(function () {
  // Retarget a single animation as streamed text grows. A reader can interrupt it at any time.
  window.UtaruTranscriptScroll = function (pane) {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const animate = () => !reduced.matches && document.documentElement.dataset.prefMotion !== 'off';
    let frame = 0, last = 0, destination = 0, expected = 0;
    const end = () => Math.max(0, pane.scrollHeight - pane.clientHeight);

    function cancel() {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    function step(now) {
      frame = 0;
      if (!pane.isConnected || !pane.clientHeight || Math.abs(pane.scrollTop - expected) > 2) return;
      const goal = Math.min(end(), destination);
      const delta = goal - pane.scrollTop;
      if (!animate() || Math.abs(delta) < 2) {
        pane.scrollTop = goal;
        return;
      }
      const elapsed = Math.max(6, Math.min(64, now - last));
      last = now;
      const distance = Math.max(1, Math.abs(delta) * (1 - Math.exp(-elapsed / 47)));
      pane.scrollTop += Math.sign(delta) * distance;
      expected = pane.scrollTop;
      frame = requestAnimationFrame(step);
    }
    function move(target, smooth) {
      destination = target;
      if (!smooth || !animate()) {
        cancel();
        const goal = Math.min(end(), target);
        if (pane.scrollTop !== goal) pane.scrollTop = goal;
      } else if (!frame && Math.abs(Math.min(end(), target) - pane.scrollTop) >= 1) {
        expected = pane.scrollTop;
        last = performance.now();
        frame = requestAnimationFrame(step);
      }
    }
    for (const event of ['pointerdown', 'touchstart', 'keydown']) pane.addEventListener(event, cancel, { passive: true });
    // Let the browser handle manual scrolling and interrupt any programmatic jump.
    pane.addEventListener('wheel', cancel, { passive: true });
    return { cancel, bottom: (smooth = true) => move(Infinity, smooth),
      get following() { return Boolean(frame && destination === Infinity); } };
  };


  const phaseLabels = { thinking: 1249, tool: 1250, mcp: 1250, responding: 1251, command: 1316, retry: 1317, agents: 1318,
    offline: 1319, reconnecting: 1320, recovering: 1321, silent: 1322, stopping: 1323, error: 1324,
    quota: 1325, waiting: 1326, connecting: 1327, sending: 1334 };
  window.UtaruChatStatus = function (t, current, connection) {
    const status = current?.info?.status;
    const phase = current?.phase;
    const kind = navigator.onLine === false ? 'offline' : connection ||
      (status === 'waiting' ? 'waiting' : phase?.kind || (status === 'working' ? 'thinking' : ''));
    if (kind === 'connecting' && current?.info?.connecting && !connection) return t(42);
    if (kind === 'mcp' && phase?.title) {
      const msg = String(phase.title).trim();
      if (msg.toLowerCase() === 'working') return t(378);
      if (msg.toLowerCase() === 'waiting for input') return t(1326);
      if (msg) return msg.slice(0, 64);
    }
    if (!phaseLabels[kind]) return '';
    const label = t(phaseLabels[kind]);
    return ['tool', 'command', 'quota'].includes(kind) && phase?.title ? label + ' ' + phase.title.slice(0, 40) : label;
  };

  const nativeCommands = {
    codex: ['btw', 'review', 'diff', 'undo', 'fork', 'resume', 'status', 'plan', 'goal', 'persistent', 'skills', 'mcp', 'permissions', 'compact'],
    antigravity: ['btw', 'agents', 'codesearch', 'context', 'credits', 'diff', 'fork', 'resume', 'goal', 'hooks', 'mcp', 'permissions', 'usage', 'voice', 'compact'],
  };
  const labels = { tool: 318, thought: 319, plan: 321, error: 408, native: 306 };
  const decisions = { allow: 322, deny: 323, cancel: 27, 'allow for session': 504 };
  const modeLabels = {
    ask: 501, default: 501,
    'auto-review': 502, auto: 502,
    never: 503,
    turbo: 693,
    'accept-edits': 538,
    plan: 539,
  };
  const modeTones = {
    'auto-review': 'auto', auto: 'auto',
    'accept-edits': 'edits',
    plan: 'plan',
    never: 'free',
    turbo: 'free',
  };
  const permissionKinds = { allow_once: 396, allow_always: 397, allow_all: 714, reject_once: 398, reject_always: 399 };
  const effortLabels = { none: 400, minimal: 401, low: 402, medium: 403, high: 404, xhigh: 405, max: 406, ultra: 407, persistent: 1675 };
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

  const slash = text => /^\/([a-z][a-z0-9_-]*)(?:\s|$)/i.exec(text.trimStart())?.[1];
  const padTime = value => String(value).padStart(2, '0');
  const taskSeconds = milliseconds => Math.floor(milliseconds / 1000);
  const isBusy = status => status === 'working' || status === 'waiting';
  const isFailure = status => ['failed', 'declined', 'interrupted', 'cancelled'].includes(status);
  const hasWarning = item => item.warning || item.status === 'completed_with_warnings';
  const hasProblem = item => item.role === 'error' || isFailure(item.status) || hasWarning(item);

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

  const imageExtMime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
  const imageMimeExt = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
  const imageMimeAlias = { 'image/x-png': 'image/png', 'image/jpg': 'image/jpeg', 'image/pjpeg': 'image/jpeg' };

  function detectImageMime(file) {
    const raw = (file.type || '').trim().toLowerCase().split(';')[0];
    const normalized = imageMimeAlias[raw] || raw;
    if (Object.hasOwn(imageMimeExt, normalized)) return normalized;
    if (!raw || raw === 'application/octet-stream') {
      const ext = /\.([a-z0-9]+)$/i.exec(file.name || '')?.[1]?.toLowerCase();
      if (ext && Object.hasOwn(imageExtMime, ext)) return imageExtMime[ext];
    }
    return '';
  }

  const audioExtMime = { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', webm: 'audio/webm', flac: 'audio/flac', aac: 'audio/aac' };
  const videoExtMime = { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' };

  function detectMediaMime(file, table, prefix) {
    const raw = (file.type || '').trim().toLowerCase().split(';')[0];
    if (/^(audio|video)\//.test(raw) && !raw.startsWith(prefix)) return '';
    if (raw.startsWith(prefix)) return raw === 'audio/mp3' ? 'audio/mpeg' : raw;
    const ext = /\.([a-z0-9]+)$/i.exec(file.name || '')?.[1]?.toLowerCase();
    return ext && Object.hasOwn(table, ext) ? table[ext] : '';
  }

  const limits = { count: 8, image: 16, text: 200, other: 32, total: 64 };

  function readFile(file, attachments) {
    const imageMime = attachments?.image && file.size <= limits.image * 1_000_000 ? detectImageMime(file) : '';
    const audioMime = !imageMime && !(/^video\//i.test(file.type) || (!file.type && /\.webm$/i.test(file.name))) && attachments?.audio && file.size <= limits.other * 1_000_000 ? detectMediaMime(file, audioExtMime, 'audio/') : '';
    const videoMime = !imageMime && !audioMime && attachments?.video && file.size <= limits.other * 1_000_000 ? detectMediaMime(file, videoExtMime, 'video/') : '';
    const isPdf = !imageMime && !audioMime && !videoMime && attachments?.pdf && file.size <= limits.other * 1_000_000 &&
      ((file.type || '').toLowerCase() === 'application/pdf' || /\.pdf$/i.test(file.name || ''));
    const text = !imageMime && !audioMime && !videoMime && !isPdf && attachments?.text && file.size <= limits.text * 1_000 && ((file.type || '').startsWith('text/') ||
      /\.(md|txt|json|yaml|yml|xml|csv|tsv|ts|js|mjs|py|rb|sh|toml|ini|css|html|sql|log|rs|go|java|c|h|cpp)$/i.test(file.name || ''));
    const binary = !imageMime && !audioMime && !videoMime && !isPdf && file.size <= limits.other * 1_000_000 && /\.(?:zip|tar|gz|bz2|7z|xz|rar|pdf|docx?|xlsx?|pptx?|odt|ods|odp|rtf|epub)$/i.test(file.name);
    if (!imageMime && !audioMime && !videoMime && !isPdf && !text && !binary) return Promise.reject();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = () => {
        const data = typeof reader.result === 'string' ? reader.result.split(',')[1] : '';
        if (!data) return reject();
        const rawName = (file.name || '').trim();
        let name = rawName || 'file.txt';
        if (imageMime) {
          const ext = imageMimeExt[imageMime];
          name = !rawName ? `image.${ext}` : /\.(?:png|jpe?g|webp|gif)$/i.test(rawName) ? rawName : `${rawName}.${ext}`;
        }
        if (imageMime) return resolve({ name, mime: imageMime, data });
        if (audioMime) return resolve({ name, kind: 'audio', mime: audioMime, data });
        if (videoMime) return resolve({ name, kind: 'video', mime: videoMime, data });
        if (isPdf) return resolve({ name, kind: 'pdf', mime: 'application/pdf', data });
        resolve({ name, kind: text ? 'text' : 'file', data });
      };
      reader.readAsDataURL(file);
    });
  }

  function isMobileDevice() {
    return matchMedia('(max-width: 680px), (pointer: coarse)').matches;
  }

  function bindSubmenu(parent, trigger, submenu) {
    let hoverTimer;
    function showSubmenu() {
      clearTimeout(hoverTimer);
      if (trigger.hidden) return;
      if (!submenu.matches(':popover-open')) {
        submenu.style.visibility = 'hidden';
        try {
          submenu.showPopover();
          submenu.dispatchEvent(new CustomEvent('submenu-position'));
        } finally {
          submenu.style.visibility = '';
        }
      } else {
        submenu.dispatchEvent(new CustomEvent('submenu-position'));
      }
    }
    function hideSubmenuSoon() {
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => {
        if (!trigger.matches(':hover') && !submenu.matches(':hover')) submenu.hidePopover();
      }, 200);
    }
    trigger.onclick = () => {
      if (isMobileDevice() && submenu.matches(':popover-open')) submenu.hidePopover();
      else showSubmenu();
    };
    for (const target of [trigger, submenu]) {
      target.addEventListener('pointerenter', event => {
        if (event.pointerType !== 'touch' && !isMobileDevice()) showSubmenu();
      });
      target.addEventListener('pointerleave', event => {
        if (event.pointerType !== 'touch' && !isMobileDevice()) hideSubmenuSoon();
      });
    }
    parent.addEventListener('toggle', event => {
      if (event.newState === 'closed') {
        clearTimeout(hoverTimer);
        submenu.hidePopover();
      }
    });
  }
  window.UtaruModelMenu = function ({ t, modelButton, modelList, modelItems, effortTrigger, effortList, change, prefix = '' }) {
    bindSubmenu(modelList, effortTrigger, effortList);
    function modelText(value) {
      const raw = value?.label || value?.id || '';
      return globalThis.UtaruModelLabel?.(raw) ?? raw;
    }

    function effortText(value) {
      if (!value) return '';
      return Object.hasOwn(effortLabels, value.id) ? t(effortLabels[value.id]) : value.label;
    }

    return function render(modelOption, effortOption) {
      const rawModels = modelOption?.values ?? [];
      const pinnedModels = (modelOption?.pinned ?? []).filter(
        item => !/orchestrator/i.test(String(item?.id ?? '')) && !/orchestrator/i.test(String(item?.label ?? ''))
      );
      const models = [...pinnedModels, ...globalThis.UtaruSortModels(rawModels)];
      const currentModelId = modelOption?.current || '';
      const activeModel = models.find(item => item.id === currentModelId);
      const rawEfforts = effortOption?.values ?? [];
      const efforts = [...(effortOption?.pinned ?? []), ...globalThis.UtaruSortEfforts(rawEfforts)];
      const currentEffortId = effortOption?.current || '';
      const activeEffort = efforts.find(item => item.id === currentEffortId);

      const modelLabel = activeModel ? modelText(activeModel) : t(308);
      const effortLabel = activeEffort?.id ? effortText(activeEffort) : '';
      const buttonLabel = effortLabel ? `${modelLabel} ${effortLabel}` : modelLabel;
      if(modelButton.id === 'web-chat-model'){
        modelButton.innerHTML = '<span></span><span class="effort-value"></span>'+UtaruLayout.icon('down',14);
        modelButton.querySelector('span').textContent = modelLabel.replace(/^GPT (?=\d)/i,'GPT-');
        const effortValue=modelButton.querySelector('.effort-value');
        effortValue.hidden = !effortLabel;
        effortValue.textContent = effortLabel;
      }else modelButton.textContent = buttonLabel;
      const aria = effortLabel ? `${t(308)}: ${modelLabel} · ${t(309)}: ${effortLabel}` : `${t(308)}: ${modelLabel}`;
      modelButton.title = aria;
      modelButton.setAttribute('aria-label', prefix + aria);
      modelButton.disabled = !models.length;
      modelButton.hidden = !models.length;

      modelList.setAttribute('aria-label', t(308));
      modelItems.replaceChildren(...models.map(value => {
        const entry = node('button', 'web-menu-option', modelText(value));
        entry.type = 'button';
        if (value.id === currentModelId) entry.setAttribute('aria-current', 'true');
        entry.onclick = () => {
          effortList.hidePopover();
          modelList.hidePopover();
          if (value.id !== currentModelId) change('model', value.id);
        };
        return entry;
      }));

      effortTrigger.hidden = !efforts.length;
      effortTrigger.replaceChildren(node('span', '', t(309)), node('span', 'web-submenu-arrow', '▸'));
      effortList.setAttribute('aria-label', t(309));
      effortList.replaceChildren(...efforts.map(value => {
        const entry = node('button', 'web-menu-option', effortText(value));
        entry.type = 'button';
        if (value.id === currentEffortId) entry.setAttribute('aria-current', 'true');
        entry.onclick = () => {
          effortList.hidePopover();
          modelList.hidePopover();
          if (value.id !== currentEffortId) change('effort', value.id);
        };
        return entry;
      }));

      if (!efforts.length) effortList.hidePopover();
      if (!models.length) modelList.hidePopover();
    };
  };

  window.UtaruChatApprovals = function (confirmation, approvals, t, action) {
    confirmation.hidden = !approvals.length;
    confirmation.replaceChildren(...approvals.map(approval => {
      const box = node('form', 'web-approval');
      if (approval.tone === 'vault') box.dataset.approvalTone = 'vault';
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
        if (decision === 'deny' || option.kind?.startsWith('reject')) choice.classList.add('danger');
        actions.append(choice);
      }
      if (approval.questions) {
        const answers = new Map();
        for (const [index, question] of approval.questions.entries()) {
          const group = node('fieldset');
          group.append(node('legend', '', question.title || t(748)), node('span', '', question.text || ''));
          const isRequired = question.required !== false;
          const allowOther = question.allowOther !== false;
          const field = node('input');
          field.type = question.secret ? 'password' : 'text';
          field.maxLength = 4096;
          field.required = isRequired;
          field.setAttribute('aria-label', question.text || question.title || t(747));
          const options = question.secret ? [] : question.options || [];
          if (question.multi && options.length) {
            field.disabled = field.hidden = true;
            field.required = false;
            const checks = [];
            let otherCheck = null;
            for (const option of [...options, ...(allowOther ? [null] : [])]) {
              const label = node('label', 'web-answer');
              const box = node('input');
              box.type = 'checkbox';
              if (option) {
                checks.push({ box, value: option.value ?? option.label });
              } else {
                otherCheck = box;
                box.onchange = () => {
                  field.disabled = field.hidden = !box.checked;
                  field.required = box.checked && isRequired;
                  if (box.checked) field.focus();
                };
              }
              const text = node('span', '', option?.label || t(747));
              if (option?.description) text.append(node('small', '', option.description));
              label.append(box, text);
              group.append(label);
            }
            answers.set(question.id, () => {
              const picked = checks.filter(item => item.box.checked).map(item => item.value);
              if (otherCheck?.checked && field.value.trim()) picked.push(field.value.trim());
              return picked;
            });
          } else if (options.length) {
            field.disabled = field.hidden = true;
            for (const option of [...options, ...(allowOther ? [null] : [])]) {
              const label = node('label', 'web-answer');
              const radio = node('input');
              radio.type = 'radio';
              radio.name = 'question-' + index;
              radio.required = isRequired;
              radio.onchange = () => {
                field.disabled = field.hidden = Boolean(option);
                field.required = !option && isRequired;
                if (!option) field.focus();
              };
              const text = node('span', '', option?.label || t(747));
              if (option?.description) text.append(node('small', '', option.description));
              label.append(radio, text);
              group.append(label);
            }
            answers.set(question.id, () => {
              const selected = [...group.querySelectorAll('input[type=radio]')].findIndex(input => input.checked);
              if (selected < 0) return '';
              return options[selected] ? (options[selected].value ?? options[selected].label) : field.value;
            });
          } else {
            answers.set(question.id, () => field.value);
          }
          group.append(field);
          box.append(group);
        }
        const submit = node('button', 'action primary', t(312));
        submit.type = 'submit';
        actions.append(submit);
        if (approval.cancellable) {
          const dismiss = button(t(27), () => {
            submit.disabled = dismiss.disabled = true;
            void action('answer', { request: approval.id, answer: '__cancel__' })
              .finally(() => { submit.disabled = dismiss.disabled = false; });
          });
          actions.append(dismiss);
        }
        box.onsubmit = event => {
          event.preventDefault();
          const payload = Object.fromEntries([...answers].map(([id, read]) => [id, read()]));
          for (const q of approval.questions) {
            if (q.multi && q.required !== false && (!Array.isArray(payload[q.id]) || !payload[q.id].length)) return;
          }
          submit.disabled = true;
          void action('answer', { request: approval.id, answer: payload })
            .finally(() => { submit.disabled = false; });
        };
      }
      box.append(actions);
      return box;
    }));
  };

  window.UtaruWebChat = function ({ t, api, report, errorText, activityDot, switchToCli, initialDensity, viewing, serverChanged, onSoundEvent, onOpenDiff, onOpenFork, onOpenOrchestrator, getVoiceConfig }) {
    const byId = id => document.getElementById('web-chat-' + id);
    const wrapper = document.getElementById('web-chat');
    const cards = window.UtaruChatFiles(t);
    const scheduledFiles = document.getElementById('schedule-files');
    const schedulePicker = document.getElementById('schedule-picker');
    let scheduleDraft = { files: [], skills: [] };
    const scroll = byId('scroll');
    const dock = byId('dock');
    const messages = byId('items');
    const jump = byId('jump');
    const input = byId('input');
    const edit = byId('edit');
    const editError = edit.querySelector('[role=alert]');
    edit.querySelector('button[type=button]').onclick = () => edit.close();
    function editMessage(item) {
      if (current?.info?.status !== 'idle') return;
      const session = active.id;
      const latest = [...records.keys()].at(-1);
      const field = edit.querySelector('textarea');
      field.value = item.text;
      field.readOnly = false;
      editError.hidden = true;
      edit.querySelector('[data-text="751"]').hidden = !item.files?.length;
      const submit = edit.querySelector('button[type=submit]');
      submit.classList.toggle('danger', Boolean(item.editTurn));
      submit.disabled = false;
      const form = edit.querySelector('form');
      form.onsubmit = async function sendEdit(event) {
        event.preventDefault();
        if (submit.disabled || !field.value.trim() || active?.id !== session) return;
        submit.disabled = field.readOnly = true;
        editError.hidden = true;
        try {
          const res = await api('/chat/edit', { id: session, itemId: item.id, text: field.value, latest });
          if (active?.id !== session || form.onsubmit !== sendEdit) return;
          if (res.forked && provider === 'antigravity') await onOpenFork(res, session);
          else if (!res.ok) throw Object.assign(new Error(t(437)), { code: 'UTR-337' });
          if (form.onsubmit === sendEdit) edit.close();
        } catch (error) {
          if (!edit.open || form.onsubmit !== sendEdit) return report(error);
          field.readOnly = false;
          submit.disabled = ['UTR-034', 'UTR-337', 'UTR-338', 'UTR-680'].includes(error.code);
          editError.textContent = errorText(error);
          editError.hidden = false;
          field.focus();
        }
      };
      edit.showModal();
      field.focus();
    }
    const resizer = byId('resizer');
    const form = byId('input-panel');
    const history = byId('history');
    const queueBox = byId('queue');
    const confirmation = byId('approvals');
    const elapsed = byId('elapsed');
    const picker = byId('file-picker');
    const draftCommand = byId('draft-command');
    const commandList = byId('command-list');
    const modeButton = byId('mode');
    const modeList = byId('mode-list');
    const modelButton = byId('model');
    const modelList = byId('model-list');
    const modelItems = byId('model-items');
    const effortTrigger = byId('effort-trigger');
    const effortList = byId('effort-list');
    const orchestratorBtn = byId('orchestrator-btn');
    const statusBar = byId('status');
    const statusLabel = node('span', 'web-work-label');
    statusLabel.setAttribute('role', 'status');
    const phaseTime = node('time', 'web-work-time');
    const stepsBox = byId('steps');
    const btwBox = byId('btw');
    const attach = byId('attach');
    const addList = byId('add-list'), skillsList = byId('skills-list'), skillsTrigger = byId('skills-trigger');
    const scheduleButton = byId('schedule');
    const scheduleBadge = byId('schedule-badge');
    const scheduleDialog = document.getElementById('schedule-dialog');
    const scheduleClose = document.getElementById('schedule-dialog-close');
    const scheduleClock = document.getElementById('schedule-server-clock');
    const scheduleDate = document.getElementById('schedule-edit-date');
    const scheduleForm = document.getElementById('schedule-form');
    const scheduleTabTime = document.getElementById('schedule-tab-time');
    const scheduleTabTimer = document.getElementById('schedule-tab-timer');
    const scheduleTimeFields = document.getElementById('schedule-time-fields');
    const scheduleTimerFields = document.getElementById('schedule-timer-fields');
    const scheduleHour = document.getElementById('schedule-hour');
    const scheduleMinute = document.getElementById('schedule-minute');
    const scheduleTimerHours = document.getElementById('schedule-timer-hours');
    const scheduleTimerMinutes = document.getElementById('schedule-timer-minutes');
    const scheduleText = document.getElementById('schedule-text');
    const scheduleModeBtn = document.getElementById('schedule-mode-btn');
    const scheduleModeList = document.getElementById('schedule-mode-list');
    const scheduleModelBtn = document.getElementById('schedule-model-btn');
    const scheduleModelList = document.getElementById('schedule-model-list');
    const scheduleModelItems = document.getElementById('schedule-model-items');
    const scheduleOrchestratorBtn = document.getElementById('schedule-orchestrator-btn');
    const scheduleEffortTrigger = document.getElementById('schedule-effort-trigger');
    const scheduleEffortList = document.getElementById('schedule-effort-list');
    const scheduleCancelEdit = document.getElementById('schedule-cancel-edit');
    const scheduleSubmit = document.getElementById('schedule-submit');
    const scheduleError = document.getElementById('schedule-error');
    const scheduleList = document.getElementById('schedule-list');
    const scheduleEmpty = document.getElementById('schedule-empty');
    const send = byId('send');
    input.rows = 1;
    const enqueue = byId('enqueue');
    let queueEdit = null, queueLoading = false;
    const editingBar = node('div', 'web-queue-item');
    editingBar.hidden = true;
    byId('input-panel').prepend(editingBar);
    const cancel = byId('interrupt');
    const files = byId('files');
    const drafts = new Map();
    const knownSkillNames = new Map();
    const records = new Map();
    const elements = new Map();
    const groups = new Map();
    const userEnterStart = new Map();
    let density = initialDensity;
    let showThinking = localStorage.getItem('utaru.showThinking') === 'true';
    let pinnedBottom = true;
    let autoExpandWorking = false;
    const motion = window.UtaruTranscriptScroll(scroll);
    let lastScrollTop = 0;
    let active, provider, draft, current, localAction, previousApprovals = '', previousQueued = '', sending = false, settingsKey = '';
    let draftSyncTimer = null;
    const pendingDrafts = new Map();
    let stopArmed = false, stopArmTimer = null;
    function setStopArmed(armed) {
      clearTimeout(stopArmTimer);
      stopArmTimer = null;
      stopArmed = Boolean(armed && !cancel.hidden);
      cancel.classList.toggle('danger', stopArmed);
      if (stopArmed) {
        cancel.dataset.armed = 'true';
        cancel.setAttribute('aria-label', t(313));
        stopArmTimer = setTimeout(() => setStopArmed(false), 4000);
      } else {
        delete cancel.dataset.armed;
        cancel.setAttribute('aria-label', t(355));
      }
      requestAnimationFrame(() => sizeDock(false));
    }
    let settingsWrite;
    let taskTimer, resizeDrag, preferredInputHeight, draftWidth;
    let scheduleView = null;
    let scheduleKind = 'time', scheduleEditingId = null, scheduleBusy = false, scheduleItems = [], scheduleMeta = null, scheduleClockTimer = null;
    let scheduleSelectedMode = '', scheduleSelectedModel = '', scheduleSelectedEffort = '';
    const scheduleExpanded = new Set();

    function isEditor(element) {
      if (element?.dataset?.utaruCopyHelper === 'true') return false;
      return element?.matches?.('input, textarea, select') || element?.isContentEditable;
    }

    function syncEnterHint() {
      input.enterKeyHint = isMobileDevice() ? 'enter' : 'send';
    }

    function focusComposer(force = false) {
      if (force !== true && isMobileDevice()) return false;
      const focused = document.activeElement;
      if (!active || !viewing() || document.querySelector('dialog[open], :popover-open') ||
          (focused !== input && ((isEditor(focused) && focused.getClientRects().length) || confirmation.contains(focused)))) return false;
      input.focus({ preventScroll: true });
      return document.activeElement === input;
    }

    function showCaret(visible) {
      input.toggleAttribute('data-caret-visible', visible);
    }

    let voiceRecorder = null;
    let voiceRecognition = null;
    let voiceStream = null;
    let voiceToken = null;
    let voiceTargetBtn = null;
    let voiceTargetInput = null;
    let btwState = null;

    function browserVoiceSupported() {
      return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
    }

    function customVoiceSupported() {
      return Boolean(navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined');
    }

    function voiceSupported() {
      if (document.documentElement.dataset.prefVoice === 'off') return false;
      const cfg = getVoiceConfig?.() || { engine: 'browser' };
      return cfg.engine === 'custom' ? customVoiceSupported() : browserVoiceSupported();
    }

    function micIcon() {
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('width', '16');
      svg.setAttribute('height', '16');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '2');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      svg.setAttribute('aria-hidden', 'true');
      const rect = document.createElementNS(ns, 'rect');
      rect.setAttribute('x', '9');
      rect.setAttribute('y', '2.5');
      rect.setAttribute('width', '6');
      rect.setAttribute('height', '11');
      rect.setAttribute('rx', '3');
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', 'M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3.5M8.5 21.5h7');
      svg.append(rect, path);
      return svg;
    }

    function applyActionButton(btn, { voiceMode, symbol, label, disabled }) {
      if (!btn) return;
      const mode = voiceMode ? 'voice' : symbol;
      if (btn.dataset.actionFace !== mode) {
        btn.dataset.actionFace = mode;
        if ((btn === send || btn === scheduleSubmit) && (voiceMode || symbol === '↑')) btn.innerHTML = UtaruLayout.icon(voiceMode?'mic':'arrowUp',voiceMode?19:22);
        else btn.replaceChildren(voiceMode ? micIcon() : node('span', '', symbol));
        btn.firstElementChild.setAttribute('aria-hidden', 'true');
      }
      btn.dataset.voiceMode = voiceMode ? 'true' : 'false';
      btn.type = voiceMode ? 'button' : 'submit';
      btn.title = label;
      btn.setAttribute('aria-label', label);
      btn.disabled = disabled;
    }

    function syncVoiceVisibility() {
      if (!voiceSupported()) stopVoice();
      updateControls();
      syncScheduleSubmit();
    }

    function stopVoice() {
      voiceToken = null;
      if (voiceRecognition) {
        try { voiceRecognition.stop(); } catch {}
        voiceRecognition = null;
      }
      if (voiceRecorder && voiceRecorder.state !== 'inactive') {
        try { voiceRecorder.stop(); } catch {}
      }
      voiceRecorder = null;
      if (voiceStream) {
        for (const track of voiceStream.getTracks()) track.stop();
        voiceStream = null;
      }
      for (const btn of [send, scheduleSubmit]) {
        if (!btn) continue;
        delete btn.dataset.recording;
        delete btn.dataset.transcribing;
      }
      voiceTargetBtn = null;
      voiceTargetInput = null;
      updateControls();
      syncScheduleSubmit();
    }

    function appendVoiceText(text, targetInput = input) {
      const clean = String(text || '').trim();
      if (!clean || !targetInput) return;
      const prefix = targetInput.value && !/\s$/.test(targetInput.value) ? ' ' : '';
      targetInput.value = targetInput.value + prefix + clean;
      if (targetInput === scheduleText) {
        fitScheduleText();
        syncScheduleSubmit();
        scheduleText.focus();
      } else {
        inputChanged();
        focusComposer();
      }
    }

    async function toggleVoice(targetBtn = send, targetInput = input) {
      if (!targetBtn || targetBtn.dataset.transcribing === 'true') return;
      if (targetBtn.dataset.recording === 'true') {
        if (voiceRecorder && voiceRecorder.state !== 'inactive') {
          voiceRecorder.stop();
          return;
        }
        stopVoice();
        return;
      }
      if (voiceTargetBtn) stopVoice();
      const token = {};
      voiceToken = token;
      const owner = targetInput === scheduleText ? scheduleDraft : draft;
      function deliver(text) {
        if (!text?.trim()) return;
        const currentOwner = targetInput === scheduleText ? (scheduleDialog.open && scheduleDraft) : draft;
        if (voiceToken === token && active && owner === currentOwner) appendVoiceText(text, targetInput);
        else if (active) window.prompt(t(1423), text);
      }
      voiceTargetBtn = targetBtn;
      voiceTargetInput = targetInput;
      const cfg = getVoiceConfig?.() || { engine: 'browser' };
      if (cfg.engine === 'custom') {
        if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
          report(new Error(t(1257)));
          return;
        }
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          if (voiceToken !== token) {
            for (const track of stream.getTracks()) track.stop();
            return;
          }
          voiceStream = stream;
          const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus'
            : MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '';
          const chunks = [];
          const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
          voiceRecorder = recorder;
          recorder.ondataavailable = event => { if (event.data?.size) chunks.push(event.data); };
          recorder.onstop = async () => {
            const recMime = recorder.mimeType || 'audio/webm';
            for (const track of stream.getTracks()) track.stop();
            if (voiceToken === token) {
              if (!chunks.length) return stopVoice();
              voiceRecorder = voiceStream = null;
              delete targetBtn.dataset.recording;
              targetBtn.dataset.transcribing = 'true';
              updateControls();
              syncScheduleSubmit();
            }
            if (!chunks.length) return;
            try {
              const blob = new Blob(chunks, { type: recMime });
              const dataUrl = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onerror = reject;
                reader.onload = () => resolve(String(reader.result || ''));
                reader.readAsDataURL(blob);
              });
              const audio = dataUrl.split(',')[1] || '';
              const res = await api('/voice/transcribe', { audio, mime: recMime, language: cfg.language || '' });
              deliver(res?.text);
            } catch (error) {
              report(error);
            } finally {
              if (voiceToken === token) stopVoice();
            }
          };
          voiceRecorder.start();
          targetBtn.dataset.recording = 'true';
          updateControls();
          syncScheduleSubmit();
        } catch (error) {
          if (voiceToken !== token) return;
          stopVoice();
          report(error);
        }
        return;
      }
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SpeechRec) {
        report(new Error(t(1257)));
        return;
      }
      const rec = new SpeechRec();
      rec.continuous = true;
      rec.interimResults = false;
      rec.lang = cfg.language || (document.documentElement.lang === 'ru' ? 'ru-RU' : 'en-US');
      rec.onresult = event => {
        let transcript = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          if (event.results[i].isFinal) transcript += event.results[i][0]?.transcript || '';
        }
        deliver(transcript);
      };
      rec.onerror = event => {
        if (voiceToken !== token) return;
        if (event.error !== 'aborted' && event.error !== 'no-speech') report(new Error(event.error || t(1257)));
        stopVoice();
      };
      rec.onend = () => { if (voiceToken === token) stopVoice(); };
      voiceRecognition = rec;
      targetBtn.dataset.recording = 'true';
      updateControls();
      syncScheduleSubmit();
      try { rec.start(); } catch (error) { stopVoice(); report(error); }
    }

    function renderSteps(steps) {
      if (!stepsBox) return;
      const list = Array.isArray(steps) ? steps : [];
      if (!list.length) {
        stepsBox.hidden = true;
        stepsBox.replaceChildren();
        return;
      }
      const done = list.filter(s => s.status === 'done').length;
      const details = node('details', 'web-steps-details');
      details.open = true;
      const summary = node('summary', 'web-steps-summary', t(1248, { done, total: list.length }));
      const ul = node('ul', 'web-steps-list');
      const icons = { done: '✓', in_progress: '●', pending: '○', skipped: '↷', failed: '✕' };
      for (const step of list.slice(0, 7)) {
        const li = node('li', 'web-step-row');
        li.dataset.status = step.status;
        li.append(node('span', 'web-step-mark', icons[step.status] || '○'), node('span', 'web-step-title', step.title));
        ul.append(li);
      }
      if (list.length > 7) {
        ul.append(node('li', 'web-step-more', `+${list.length - 7}`));
      }
      details.append(summary, ul);
      stepsBox.replaceChildren(details);
      stepsBox.hidden = false;
    }

    function renderBtw() {
      if (!btwBox) return;
      if (!btwState) {
        btwBox.hidden = true;
        btwBox.replaceChildren();
        return;
      }
      const header = node('div', 'web-btw-head');
      header.append(node('strong', '', t(1254)));
      const closeBtn = button('×', () => {
        btwState = null;
        renderBtw();
        sizeDock(false);
        focusComposer();
      }, 'icon-btn');
      closeBtn.title = t(27);
      closeBtn.setAttribute('aria-label', t(27));
      header.append(closeBtn);
      const body = node('div', 'web-btw-body');
      body.setAttribute('aria-live', 'polite');
      if (btwState.editing || btwState.error) {
        const editor = node('form', 'web-btw-editor');
        const field = node('textarea');
        field.setAttribute('aria-label', t(1842));
        field.placeholder = t(1842);
        field.rows = 2;
        field.maxLength = 8000;
        field.value = btwState.question;
        const submit = node('button', 'action', t(312));
        submit.type = 'submit';
        const validate = () => { submit.disabled = !field.value.trim(); };
        field.oninput = validate;
        validate();
        editor.onsubmit = event => { event.preventDefault(); void askBtw(field.value); };
        field.onkeydown = event => {
          if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
          event.preventDefault();
          if (!submit.disabled) editor.requestSubmit();
        };
        editor.append(field, submit);
        if (btwState.error) body.append(node('p', 'web-btw-error', btwState.error));
        body.append(editor);
      } else {
        body.append(node('div', 'web-btw-q', btwState.question));
        if (btwState.loading) body.append(node('span', '', t(1206)));
        else body.append(window.UtaruChatMarkup(btwState.answer || '', copy, active?.project));
      }
      btwBox.replaceChildren(header, body);
      btwBox.hidden = false;
      btwBox.onkeydown = event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeBtn.click(); }
      };
      sizeDock(false);
    }

    function openBtw() {
      if (!active?.id) return;
      if (!btwState?.editing && !btwState?.loading && !btwState?.error) {
        btwState = { editing: true, question: '' };
        renderBtw();
      }
      btwBox.querySelector('textarea')?.focus();
    }

    async function askBtw(question) {
      if (!active?.id || !question.trim()) return;
      const id = active.id;
      const request = { question: question.trim(), loading: true, answer: '', error: '' };
      btwState = request;
      renderBtw();
      try {
        const res = await api('/chat/btw', { id, question: btwState.question });
        if (active?.id !== id || btwState !== request) return;
        btwState = { question: res.question || btwState.question, loading: false, answer: res.answer || '', error: '' };
      } catch (error) {
        if (active?.id !== id || btwState !== request) return;
        btwState = { question: request.question, error: errorText(error) || error.message || String(error) };
      }
      renderBtw();
    }

    let link = '';
    function connection(kind) {
      if (!active || localAction) return;
      link = kind;
      showElapsed(current?.info?.status, current?.taskElapsedMs, current?.phase);
      renderTimeline();
    }

    function showElapsed(status, milliseconds, phase) {
      const phaseBaseLabel = active ? window.UtaruChatStatus(t, current, link) : '';
      clearInterval(taskTimer);
      const running = isBusy(status);
      cancel.hidden = !running;
      if (!running && stopArmed) setStopArmed(false);
      elapsed.hidden = !running;
      const baseMs = Number.isFinite(milliseconds) ? milliseconds : 0;
      const label = phaseBaseLabel || (running ? t(378) : '');
      if (statusLabel.textContent !== label) statusLabel.textContent = statusLabel.title = label;
      phaseTime.hidden = !running || Boolean(link) || navigator.onLine === false || !phase?.startedAt;
      if (elapsed.hidden && phaseTime.hidden) {
        elapsed.textContent = '';
        elapsed.removeAttribute('datetime');
        return;
      }
      const receivedAt = performance.now();
      const phaseStarted = phase?.startedAt ? Math.max(0, Date.now() - phase.startedAt) : 0;
      const render = () => {
        const delta = performance.now() - receivedAt;
        if (!elapsed.hidden) {
          const total = taskSeconds(baseMs + delta);
          const { hours, minutes, seconds } = durationParts(total);
          const duration = hours ? `${hours}:${padTime(minutes)}:${padTime(seconds)}` : `${minutes}:${padTime(seconds)}`;
          if (elapsed.textContent !== duration) {
            elapsed.textContent = duration;
            elapsed.dateTime = `PT${total}S`;
          }
        }
        if (!phaseTime.hidden) {
          const sec = taskSeconds(phaseStarted + delta);
          const text = t(1328, { seconds: sec });
          if (phaseTime.textContent !== text) phaseTime.textContent = text;
        }
      };
      render();
      if (running) taskTimer = setInterval(render, 250);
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

    function messageCopy(text) {
      const action = node('button', 'icon-btn web-message-copy');
      action.type = 'button';
      action.title = t(540);
      action.setAttribute('aria-label', action.title);
      const icon = node('span', 'copy-icon');
      icon.setAttribute('aria-hidden', 'true');
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 16 16');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '1.5');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      const front = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      front.setAttribute('x', '2.5');
      front.setAttribute('y', '5.5');
      front.setAttribute('width', '8');
      front.setAttribute('height', '8.5');
      front.setAttribute('rx', '1.5');
      const back = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      back.setAttribute('d', 'M5.5 5.5V3.5a1.5 1.5 0 0 1 1.5-1.5h5a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5H10.5');
      svg.append(front, back);
      icon.append(svg);
      const check = node('span', 'copy-check', '✓');
      check.setAttribute('aria-hidden', 'true');
      action.append(icon, check);
      let timer;
      action.onclick = async () => {
        if (!await window.TerminalClipboard.copy(text, action)) return;
        clearTimeout(timer);
        action.dataset.copied = 'true';
        action.title = t(43);
        action.setAttribute('aria-label', action.title);
        timer = setTimeout(() => {
          delete action.dataset.copied;
          action.title = t(540);
          action.setAttribute('aria-label', action.title);
        }, 1500);
      };
      return action;
    }

    function shieldIcon(modeId) {
      const tone = modeTones[modeId] ?? 'neutral';
      const wrap = node('span', 'web-mode-shield');
      wrap.dataset.modeTone = tone;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', 'M12 3l7 3v5.5c0 4.6-3 8.6-7 9.9-4-1.3-7-5.3-7-9.9V6l7-3z');
      path.setAttribute('fill', 'currentColor');
      path.setAttribute('stroke', 'var(--shield-stroke, var(--contrast-outline, #d6dce8))');
      path.setAttribute('stroke-width', '2');
      path.setAttribute('stroke-linejoin', 'round');
      path.setAttribute('paint-order', 'stroke');
      svg.append(path);
      wrap.append(svg);
      if (tone === 'auto') {
        const badge = node('span', 'web-mode-badge', 'A');
        badge.setAttribute('aria-hidden', 'true');
        wrap.append(badge);
      }
      return wrap;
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
      const speaker = item.role === 'user' ? 314 : item.role === 'agent' ? 315 : null;
      const originalTitle = item.title?.trim() || '';
      const titleText = tool ? toolHeading(item, originalTitle, t).replace(/\s+/g, ' ') :
        originalTitle || t(labels[item.role] ?? 13);
      const acknowledgement = tool && /^Action completed[.!]?$/i.test(item.text?.trim() ?? '');
      const titleDetails = tool && !acknowledgement && originalTitle && (titleText !== originalTitle || originalTitle.length > 72);
      const hasText = !acknowledgement && Boolean(item.text?.trim());
      const hasBody = hasText || titleDetails || item.files?.length || item.skills?.length;
      const collapsed = hasBody && ['tool', 'thought', 'plan', 'error'].includes(item.role);
      const result = node(collapsed ? 'details' : 'article', 'web-message');
      result.hidden = !hasBody && (speaker || !originalTitle) && !tool && item.role !== 'native';
      const old = elements.get(item.id);
      if (collapsed) result.open = old?.open ?? (item.role === 'thought' && showThinking);
      result.dataset.role = item.role;
      const title = node(collapsed ? 'summary' : 'header', '', tool ? '' : titleText);
      if (tool) {
        const outcome = isFailure(item.status) ? 'failed' :
          item.status === 'completed' || item.status === 'completed_with_warnings' || (!item.status && acknowledgement) ?
            (hasWarning(item) ? 'warning' : 'completed') : '';
        if (outcome) title.append(outcomeIcon(outcome));
        const name = node('span', 'web-tool-name', titleText.length > 72 ? titleText.slice(0, 71) + '…' : titleText);
        if (originalTitle.length <= 160) name.title = originalTitle;
        title.append(name);
        if (item.autoReview) {
          const escalated = item.autoReview.decision === 'escalated';
          const reviewBadge = node('span', 'web-autoreview-badge', t(escalated ? 1253 : 1252));
          reviewBadge.dataset.decision = escalated ? 'escalated' : 'approved';
          if (item.autoReview.reason) reviewBadge.title = item.autoReview.reason;
          title.append(reviewBadge);
        }
      }
      if (item.role === 'native') title.append(cliBadge());
      if (speaker) result.setAttribute('aria-label', t(speaker));
      else result.append(title);
      if (hasText || titleDetails) {
        const body = node('div', 'web-message-body');
        if (titleDetails) body.append(node('pre', '', item.title));
        if (hasText) body.append(tool || item.role === 'error'
          ? node('pre', '', item.text)
          : window.UtaruChatMarkup(item.text, copy, active?.project, { preserveLeadingWhitespace: item.role === 'user' }));
        result.append(body);
      }
      if (item.files?.length || item.skills?.length) {
        const box = node('div', 'attachment-strip');
        cards.render(box, item.files, item.skills);
        result.append(box);
      }
      cards.bindImages(result);
      const copyAction = (item.role === 'user' || item.role === 'agent') && hasText ? messageCopy(item.text) : null;
      if (result.hidden) return result;
      const time = timestamp(item);
      if (item.role === 'user') {
        const bubble = copyAction ? node('div', 'web-message-unit') : result;
        if (copyAction) {
          bubble.dataset.role = 'user';
          bubble.append(result, copyAction);
          if (item.editTurn || (provider === 'antigravity' && current?.settings?.canFork)) {
            const pencil = button('✎', () => editMessage(item), 'icon-btn web-message-edit');
            pencil.title = t(749);
            pencil.setAttribute('aria-label', pencil.title);
            bubble.append(pencil);
          }
        }
        let element = bubble;
        if (time) {
          element = node('div', 'web-message-row');
          element.append(time, bubble);
        }
        const enterStartedAt = userEnterStart.get(item.id);
        if (enterStartedAt !== undefined) {
          const elapsedMs = Math.max(0, performance.now() - enterStartedAt);
          if (elapsedMs < 350) {
            bubble.classList.add('web-message-entering');
            if (elapsedMs > 0) bubble.style.setProperty('--enter-delay', `-${elapsedMs.toFixed(1)}ms`);
            bubble.addEventListener('animationend', () => {
              bubble.classList.remove('web-message-entering');
              bubble.style.removeProperty('--enter-delay');
              userEnterStart.delete(item.id);
            }, { once: true });
          } else {
            userEnterStart.delete(item.id);
          }
        }
        return element;
      }
      if (item.role === 'agent') {
        const canForkHere = current?.settings?.canFork && Boolean(item.forkTurn || item.acpMessageId);
        const row = node('div', 'web-message-row');
        const footer = node('div', 'web-message-footer');
        if (copyAction) footer.append(copyAction);
        if (canForkHere) {
          const forkBtn = button('⑂', async () => {
            if (current?.info?.status !== 'idle') return;
            forkBtn.disabled = true;
            try {
              await forkChat(item.id);
            } finally {
              forkBtn.disabled = false;
            }
          }, 'icon-btn web-message-fork');
          forkBtn.title = t(1226);
          forkBtn.setAttribute('aria-label', forkBtn.title);
          footer.append(forkBtn);
        }
        if (time) footer.append(time);
        row.append(result, footer);
        UtaruLayout.decorateReply(result, footer, current?.info?.profile, item.sentAt);
        return row;
      }
      if (!time) return result;
      const row = node('div', 'web-message-row');
      row.append(result, time);
      return row;
    }

    function outcomeIcon(outcome) {
      const icon = node('span', 'web-tool-outcome');
      icon.dataset.outcome = outcome;
      icon.setAttribute('role', 'img');
      icon.title = t({ completed: 353, failed: 354, warning: 411 }[outcome]);
      icon.setAttribute('aria-label', icon.title);
      return icon;
    }

    function workGroup(key, children, problem) {
      const tag = children.length ? 'details' : 'article';
      let group = groups.get(key);
      if (group?.localName !== tag) {
        group = node(tag, 'web-work-group');
        const heading = node(children.length ? 'summary' : 'header');
        group.append(heading);
        if (children.length) {
          group.append(node('div', 'web-work-items'));
          // Stop following before <details> grows and the transcript resize observer runs.
          heading.addEventListener('click', () => {
            if (group.open) return;
            motion.cancel();
            pinnedBottom = false;
          });
          group.addEventListener('toggle', () => {
            if (!messages.contains(group)) return;
            if (!group.open) heading.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            pinnedBottom = atBottom();
            updateJump();
          });
        }
        groups.set(key, group);
      }
      const state = problem ? 'warning' : 'completed';
      const keyLabel = state + '/' + document.documentElement.lang;
      if (group.dataset.label !== keyLabel) {
        group.dataset.label = keyLabel;
        group.firstElementChild.replaceChildren(outcomeIcon(state), node('span', '', t(379)));
      }
      if (children.length) reconcile(group.lastElementChild, children);
      return group;
    }

    // The live row never leaves the dock. Only its expandable history belongs in the transcript.
    const liveItems = node('div', 'web-work-items');
    liveItems.id = 'web-chat-live-items';
    statusBar.append(statusLabel, phaseTime);
    statusBar.onclick = () => {
      if (!liveItems.isConnected) return;
      autoExpandWorking = !autoExpandWorking;
      liveItems.hidden = !autoExpandWorking;
      statusBar.setAttribute('aria-expanded', String(autoExpandWorking));
      if (autoExpandWorking) jumpToLatest();
    };

    function syncLiveStatus(status, expandable) {
      statusBar.hidden = !statusLabel.textContent;
      if (statusBar.dataset.activity !== (status || '')) {
        statusBar.dataset.activity = status || '';
        statusBar.querySelector('.activity-dot')?.remove();
        if (isBusy(status)) {
          const dot = activityDot(status);
          dot.classList.add('activity-dot');
          dot.setAttribute('aria-hidden', 'true');
          statusBar.prepend(dot);
        }
      }
      statusBar.disabled = !expandable;
      if (expandable) {
        statusBar.setAttribute('aria-controls', liveItems.id);
        statusBar.setAttribute('aria-expanded', String(autoExpandWorking));
      } else {
        statusBar.removeAttribute('aria-controls');
        statusBar.removeAttribute('aria-expanded');
        liveItems.replaceChildren();
      }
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
        const children = pending.map(item => elements.get(item.id));
        if (cooked) {
          usedGroups.add(key);
          visible.push(workGroup(key, children, problem || isFailure(outcome)));
        } else if (children.length) {
          reconcile(liveItems, children);
          liveItems.hidden = !autoExpandWorking;
          visible.push(liveItems);
        }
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
          if (item.role === 'user' || (item.role === 'thought' && showThinking) || (item.role === 'agent' && (density === 'compact' || item.final || item.files?.length))) {
            flush(true, density === 'minimal' && item.final && !grouped);
            visible.push(element);
            anchor = item.id;
            if (item.role === 'user') finished = grouped = false;
            else if (item.role === 'agent' && item.final) finished = true;
          } else {
            pending.push(item);
            problem ||= hasProblem(item);
          }
        }
      }
      const cooking = running && !finished && (!outcome || outcome === 'inProgress');
      flush(!cooking, cooking);
      syncLiveStatus(status, visible.at(-1) === liveItems);
      reconcile(messages, visible);
      for (const key of groups.keys()) if (!usedGroups.has(key)) groups.delete(key);
    }

    const atBottom = () => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 3;

    // Animate an explicit jump, but keep a settled transcript flush with new text in the same frame.
    function followLatest(smooth = motion.following) {
      pinnedBottom = true;
      motion.bottom(smooth);
      lastScrollTop = scroll.scrollTop;
    }

    function updateJump() {
      const hidden = !active || !messages.lastElementChild || atBottom();
      if (jump.hidden !== hidden) jump.hidden = hidden;
    }

    function sizeDock(follow = pinnedBottom || atBottom()) {
      if (!active || wrapper.hidden) return;
      const height = dock.offsetHeight + 'px';
      const phaseOffset = (statusBar && !statusBar.hidden ? Math.ceil(statusBar.getBoundingClientRect().height + 10) : 0) + 'px';
      const scrollbarWidth = (scroll.offsetWidth - scroll.clientWidth) + 'px';
      const wrapperRect = wrapper.getBoundingClientRect();
      const formRect = form.getBoundingClientRect();
      const formRadius = parseFloat(getComputedStyle(form).borderBottomLeftRadius) || 0;
      const formZoom = parseFloat(getComputedStyle(form).zoom) || 1;
      const cornerHeight = Math.min(formRadius * formZoom, formRect.height * 0.5);
      const bottomClip = (wrapperRect.height && formRect.height
        ? Math.max(0, Math.ceil(wrapperRect.bottom - (formRect.bottom - cornerHeight) + 2))
        : 0) + 'px';
      if (wrapper.style.getPropertyValue('--chat-dock-height') !== height) wrapper.style.setProperty('--chat-dock-height', height);
      if (wrapper.style.getPropertyValue('--chat-phase-offset') !== phaseOffset) wrapper.style.setProperty('--chat-phase-offset', phaseOffset);
      if (wrapper.style.getPropertyValue('--chat-scrollbar-width') !== scrollbarWidth) {
        wrapper.style.setProperty('--chat-scrollbar-width', scrollbarWidth);
      }
      if (wrapper.style.getPropertyValue('--chat-scroll-bottom-clip') !== bottomClip) {
        wrapper.style.setProperty('--chat-scroll-bottom-clip', bottomClip);
      }
      if (follow) followLatest();
      updateJump();
    }

    function jumpToLatest() {
      followLatest(true);
    }

    function inputHeightBounds() {
      const style = getComputedStyle(input);
      const min = parseFloat(style.minHeight);
      return { min, max: Math.max(min, parseFloat(style.maxHeight)) };
    }

    function fitDraft() {
      if (!active || wrapper.hidden) return;
      const follow = pinnedBottom || atBottom();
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
      const supported = [...new Set([...(current?.settings?.commands ?? []), 'btw', 'thinking', ...(onOpenDiff ? ['diff'] : [])])];
      const names = [...new Set([...supported, ...(nativeCommands[provider] ?? [])])];
      commandList.replaceChildren(...names.map(name => {
        const row = node('div', 'web-command');
        const command = '/' + name;
        if (supported.includes(name)) {
          row.append(button(command, () => {
            commandList.hidePopover();
            if (name === 'btw') {
              openBtw();
              return;
            }
            if (name === 'diff' && onOpenDiff && active?.project) {
              onOpenDiff(active.project);
              return;
            }
            if (name === 'thinking') {
              toggleThinking();
              return;
            }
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

    function modeText(value) {
      return Object.hasOwn(modeLabels, value.id) ? t(modeLabels[value.id]) : value.label;
    }

    function renderModeMenu() {
      const option = current?.settings?.mode;
      const values = option?.values ?? [];
      const currentId = option?.current || '';
      const activeOption = values.find(item => item.id === currentId);
      const heading = t(provider === 'codex' ? 500 : 320);
      const label = activeOption ? `${heading}: ${modeText(activeOption)}` : heading;
      modeButton.title = label;
      modeButton.setAttribute('aria-label', label);
      modeButton.replaceChildren(shieldIcon(currentId));
      modeButton.disabled = !values.length;
      modeButton.hidden = !values.length;
      modeList.setAttribute('aria-label', heading);
      modeList.replaceChildren(...values.map(value => {
        const entry = node('button', 'web-menu-option');
        entry.type = 'button';
        if (value.id === currentId) entry.setAttribute('aria-current', 'true');
        entry.append(shieldIcon(value.id), node('span', '', modeText(value)));
        entry.onclick = () => {
          modeList.hidePopover();
          if (value.id !== currentId) applySetting('mode', value.id, renderModeMenu);
        };
        return entry;
      }));
      if (!values.length) modeList.hidePopover();
    }

    const drawModels = window.UtaruModelMenu({
      t, modelButton, modelList, modelItems, effortTrigger, effortList,
      change: (kind, id) => applySetting(kind, id, renderModelMenu),
    });
    function renderModelMenu() {
      drawModels(current?.settings?.model, current?.settings?.effort);
      if (orchestratorBtn) orchestratorBtn.hidden = true;
    }

    function updateControls() {
      const settings = current?.settings;
      const idle = current?.info?.status === 'idle' && !current?.info?.connecting;
      wrapper.toggleAttribute('data-allow-edit', idle && !current?.queued?.length && !current?.approvals?.length);
      const key = JSON.stringify([settings, document.documentElement.lang]);
      if (key !== settingsKey) {
        settingsKey = key;
        renderModelMenu();
        renderModeMenu();
        addCommands();
      }
      modelButton.disabled = !settings?.model?.values?.length;
      modelButton.hidden = modelButton.disabled;
      modeButton.disabled = !settings?.mode?.values?.length;
      modeButton.hidden = modeButton.disabled;
      history.hidden = !settings?.history;
      attach.disabled = !settings?.attachments;
      attach.title = t(1335, limits);
      const chatId = current?.info?.chat || active?.chat;
      if (scheduleButton) scheduleButton.disabled = !active || Boolean(localAction) || !chatId || !active.project || !active.profile;
      const native = !queueEdit && slash(input.value);
      const needsCli = native && native !== 'btw' && native !== 'thinking' && !(native === 'diff' && onOpenDiff) && !settings?.commands?.includes(native);
      draftCommand.hidden = !needsCli;
      if (needsCli && draftCommand.dataset.command !== native) {
        draftCommand.dataset.command = native;
        draftCommand.replaceChildren(cliBadge(t(334, { command: '/' + native })));
      }
      const hasContent = Boolean(input.value.trim() || draft?.files.length || draft?.skills.length);
      const recording = send.dataset.recording === 'true';
      const transcribing = send.dataset.transcribing === 'true';
      const voiceMode = recording || transcribing || (!draft?.reads && !queueEdit && !hasContent && voiceSupported());
      const reading = draft?.reads > 0;
      form.inert = Boolean(queueEdit && sending);
      const sendDisabled = reading || !active || sending || Boolean(needsCli) || !hasContent;
      enqueue.hidden = Boolean(queueEdit || localAction || native) || provider !== 'codex' || !isBusy(current?.info?.status);
      enqueue.disabled = voiceMode || sendDisabled;
      applyActionButton(send, {
        voiceMode,
        symbol: reading ? '…' : queueEdit ? '✓' : '↑',
        label: reading ? t(1414) : voiceMode ? t(transcribing ? 1280 : recording ? 1256 : 1255) : t(queueEdit ? 1305 : 312),
        disabled: voiceMode ? (!active || sending || transcribing || reading) : sendDisabled,
      });
    }

    function finishQueueEdit() {
      if (!queueEdit) return;
      draft = queueEdit.original;
      queueEdit = null;
      editingBar.hidden = true;
      input.value = draft.text;
      renderFiles();
      fitDraft();
      updateControls();
      renderQueue();
    }

    function cancelQueueEdit() {
      if (!queueEdit || sending) return;
      if (queueEdit.resume) void action('resume-queue', { itemId: queueEdit.itemId });
      finishQueueEdit();
    }

    function canLeave() {
      if (!queueEdit) return true;
      if (sending) {
        window.alert(t(1422));
        return false;
      }
      if (!window.confirm(t(1415))) return false;
      cancelQueueEdit();
      return true;
    }

    async function editQueued(item) {
      if (queueLoading || queueEdit || sending) return;
      const session = active;
      queueLoading = true;
      const data = await action('get-queued', { itemId: item.id });
      queueLoading = false;
      if (!data) return;
      if (active !== session || sending) {
        if (data.resume) void action('resume-queue', { itemId: item.id }, session.id, null);
        return;
      }
      stopVoice();
      queueEdit = { original: draft, itemId: item.id, resume: data.resume };
      draft = { text: data.text, files: data.files, skills: data.skills };
      input.value = draft.text;
      editingBar.hidden = false;
      editingBar.replaceChildren(node('strong', 'web-queue-text', t(1306)), button(t(1307), cancelQueueEdit));
      renderFiles();
      renderQueue();
      fitDraft();
      updateControls();
      focusComposer();
    }

    function renderQueue() {
      const queued = current?.queued ?? [];
      const key = JSON.stringify([queued, current?.info?.connecting, current?.queuePaused, current?.turnId, queueEdit?.itemId, document.documentElement.lang]);
      if (key === previousQueued) return;
      previousQueued = key;
      queueBox.hidden = !queued.length;
      queueBox.replaceChildren();
      if (queued.length && current.queuePaused && !current.info?.connecting && !queueEdit) {
        const resume = button(t(1308), () => void action('resume-queue'));
        queueBox.append(resume);
      }
      for (const item of queued) {
        const row = node('div', 'web-queue-item');
        const preview = [item.text?.trim(), ...(item.files ?? [])].filter(Boolean).join(' · ');
        const text = node('span', 'web-queue-text', preview);
        text.title = preview;
        row.append(node('span', 'web-queue-badge', t(692)), text);
        function control(symbol, label, fn, danger = false) {
          const btn = button(symbol, async () => {
            btn.disabled = true;
            try { await fn(); } finally { btn.disabled = false; }
          }, danger ? 'icon-btn danger' : 'icon-btn');
          btn.title = t(label);
          btn.setAttribute('aria-label', btn.title);
          btn.disabled = Boolean(item.locked || queueEdit);
          row.append(btn);
        }
        if (item.editable) control('✎', 1306, () => editQueued(item));
        if (!current.info?.connecting) control('↑', item.interrupt ? 1310 : 1309, () => {
          if (item.interrupt && !confirm(t(1311))) return;
          return action('send-queued', { itemId: item.id, interrupt: item.interrupt, turnId: current.turnId });
        }, item.interrupt);
        control('×', 29, () => action('cancel-queued', { itemId: item.id }), true);
        queueBox.append(row);
      }
    }

    function renderApprovals() {
      const approvals = current?.approvals ?? [];
      const key = JSON.stringify([approvals, document.documentElement.lang]);
      if (key === previousApprovals) return;
      previousApprovals = key;
      window.UtaruChatApprovals(confirmation, approvals, t, action);
    }

    function updateScheduleBadge(summary) {
      if (!scheduleButton || !scheduleBadge) return;
      const missed = Number(summary?.missed || 0);
      const pending = Number(summary?.pending || 0);
      scheduleButton.dataset.state = missed ? 'missed' : pending ? 'pending' : 'empty';
      scheduleBadge.textContent = missed + pending ? String(missed + pending) : '';
      scheduleBadge.hidden = !missed && !pending;
      scheduleButton.dataset.missed = String(missed);
      scheduleButton.dataset.pending = String(pending);
      scheduleBadge.dataset.digits = String(scheduleBadge.textContent.length);
      UtaruLayout.clockLabel?.();
    }

    function scheduleScope() {
      const info = current?.info || active;
      if (!info?.profile || !info?.project || !info?.chat) return null;
      return { profile: info.profile, project: info.project, chat: info.chat };
    }

    function currentSchedule(view) {
      const scope = scheduleScope();
      return view && view === scheduleView && scheduleDialog.open && scope &&
        scope.profile === view.profile && scope.project === view.project && scope.chat === view.chat;
    }

    function unchangedTime() {
      if (!scheduleEditingId || scheduleKind !== 'time') return null;
      const item = scheduleItems.find(entry => entry.id === scheduleEditingId);
      return item?.status === 'pending' && item.wall?.hour === Number(scheduleHour.value) &&
        item.wall.minute === Number(scheduleMinute.value) ? item : null;
    }

    function showScheduleDate(valid) {
      scheduleDate.hidden = !scheduleMeta || !valid;
      if (scheduleDate.hidden) return;
      const { timezone, serverNow, fetchedAt } = scheduleMeta;
      const now = serverNow + Math.max(0, Date.now() - fetchedAt);
      let format;
      try {
        format = new Intl.DateTimeFormat('en-CA', {
          timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
        });
      } catch {
        // A browser may have older time zone data than the server.
        const wall = unchangedTime()?.wall;
        scheduleDate.hidden = !wall;
        if (wall) scheduleDate.textContent = wall.isoDate + ' ' + wall.time + ' · ' + timezone;
        return;
      }
      const original = unchangedTime();
      const duration = scheduleKind === 'timer' ? Number(scheduleTimerHours.value) * 60 + Number(scheduleTimerMinutes.value) : 0;
      const instant = original?.runAt ?? (now + duration * 60_000);
      const parts = Object.fromEntries(format.formatToParts(instant).map(part => [part.type, Number(part.value)]));
      let { year, month, day, hour, minute } = parts;
      if (!original && scheduleKind === 'time') {
        const currentMinute = hour * 60 + minute;
        hour = Number(scheduleHour.value);
        minute = Number(scheduleMinute.value);
        if (hour * 60 + minute <= currentMinute) day++;
      }
      const date = new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
      scheduleDate.textContent = date + ' ' + padTime(hour) + ':' + padTime(minute) + ' · ' + timezone;
    }

    function setScheduleKind(kind) {
      scheduleKind = kind === 'timer' ? 'timer' : 'time';
      scheduleTabTime?.classList.toggle('is-active', scheduleKind === 'time');
      scheduleTabTime?.setAttribute('aria-selected', String(scheduleKind === 'time'));
      scheduleTabTimer?.classList.toggle('is-active', scheduleKind === 'timer');
      scheduleTabTimer?.setAttribute('aria-selected', String(scheduleKind === 'timer'));
      if (scheduleTimeFields) scheduleTimeFields.hidden = scheduleKind !== 'time';
      if (scheduleTimerFields) scheduleTimerFields.hidden = scheduleKind !== 'timer';
      syncScheduleSubmit();
    }

    function syncScheduleModelOptions(preferredModel, preferredEffort) {
      if (!scheduleModelBtn || !scheduleModelList || !scheduleModelItems) return;
      const models = globalThis.UtaruSortModels ? globalThis.UtaruSortModels(current?.settings?.model?.values ?? []) : (current?.settings?.model?.values ?? []);
      if (preferredModel !== undefined) {
        scheduleSelectedModel = preferredModel && models.some(item => item.id === preferredModel) ? preferredModel : '';
      } else if (scheduleSelectedModel && !models.some(item => item.id === scheduleSelectedModel)) {
        scheduleSelectedModel = '';
      }
      const selectedModelObj = models.find(item => item.id === scheduleSelectedModel);
      const rawEfforts = Array.isArray(selectedModelObj?.efforts)
        ? selectedModelObj.efforts.map(id => ({ id, label: id }))
        : (current?.settings?.effort?.values ?? []);
      const efforts = globalThis.UtaruSortEfforts ? globalThis.UtaruSortEfforts(rawEfforts) : rawEfforts;
      if (!scheduleSelectedModel) {
        scheduleSelectedEffort = '';
      } else if (preferredEffort !== undefined) {
        scheduleSelectedEffort = preferredEffort && efforts.some(item => item.id === preferredEffort) ? preferredEffort : '';
      } else if (scheduleSelectedEffort && !efforts.some(item => item.id === scheduleSelectedEffort)) {
        scheduleSelectedEffort = '';
      }

      scheduleModelBtn.hidden = !models.length;
      scheduleModelBtn.disabled = !models.length;
      if (!models.length) {
        scheduleModelItems.replaceChildren();
        if (scheduleOrchestratorBtn) scheduleOrchestratorBtn.hidden = true;
        if (scheduleEffortTrigger) scheduleEffortTrigger.hidden = true;
        scheduleEffortList?.hidePopover();
        scheduleModelList.hidePopover();
        return;
      }

      const labelForModel = item => {
        const raw = item?.label || item?.id || '';
        return globalThis.UtaruModelLabel?.(raw) ?? raw;
      };
      const labelForEffort = id => {
        if (!id) return t(1276);
        const found = efforts.find(item => item.id === id);
        return Object.hasOwn(effortLabels, id) ? t(effortLabels[id]) : (found?.label || id);
      };

      const btnText = !selectedModelObj
        ? t(1279)
        : (scheduleSelectedEffort ? `${labelForModel(selectedModelObj)} · ${labelForEffort(scheduleSelectedEffort)}` : labelForModel(selectedModelObj));
      scheduleModelBtn.textContent = btnText;
      scheduleModelBtn.title = `${t(308)}: ${btnText}`;
      scheduleModelBtn.setAttribute('aria-label', scheduleModelBtn.title);

      const defaultEntry = node('button', 'web-menu-option', t(1279));
      defaultEntry.type = 'button';
      if (!scheduleSelectedModel) defaultEntry.setAttribute('aria-current', 'true');
      defaultEntry.onclick = () => {
        scheduleSelectedModel = '';
        scheduleSelectedEffort = '';
        scheduleEffortList?.hidePopover();
        scheduleModelList.hidePopover();
        syncScheduleModelOptions('', '');
      };

      scheduleModelItems.replaceChildren(defaultEntry, ...models.map(item => {
        const entry = node('button', 'web-menu-option', labelForModel(item));
        entry.type = 'button';
        if (item.id === scheduleSelectedModel) entry.setAttribute('aria-current', 'true');
        entry.onclick = () => {
          scheduleSelectedModel = item.id;
          scheduleModelList.hidePopover();
          syncScheduleModelOptions(scheduleSelectedModel, scheduleSelectedEffort);
        };
        return entry;
      }));

      if (scheduleOrchestratorBtn) {
        scheduleOrchestratorBtn.hidden = true;
      }

      if (scheduleEffortTrigger && scheduleEffortList) {
        const showEfforts = Boolean(scheduleSelectedModel) && efforts.length > 0;
        scheduleEffortTrigger.hidden = !showEfforts;
        if (!showEfforts) {
          scheduleEffortList.hidePopover();
        } else {
          scheduleEffortTrigger.replaceChildren(node('span', '', t(309)), node('span', 'web-submenu-arrow', '▸'));
          scheduleEffortList.setAttribute('aria-label', t(309));
          const defEffortBtn = node('button', 'web-menu-option', t(1276));
          defEffortBtn.type = 'button';
          if (!scheduleSelectedEffort) defEffortBtn.setAttribute('aria-current', 'true');
          defEffortBtn.onclick = () => {
            scheduleSelectedEffort = '';
            scheduleEffortList.hidePopover();
            scheduleModelList.hidePopover();
            syncScheduleModelOptions(scheduleSelectedModel, '');
          };
          scheduleEffortList.replaceChildren(defEffortBtn, ...efforts.map(item => {
            const entry = node('button', 'web-menu-option', labelForEffort(item.id));
            entry.type = 'button';
            if (item.id === scheduleSelectedEffort) entry.setAttribute('aria-current', 'true');
            entry.onclick = () => {
              scheduleSelectedEffort = item.id;
              scheduleEffortList.hidePopover();
              scheduleModelList.hidePopover();
              syncScheduleModelOptions(scheduleSelectedModel, item.id);
            };
            return entry;
          }));
        }
      }
    }

    function syncScheduleModeOptions(preferred) {
      if (!scheduleModeBtn || !scheduleModeList) return;
      const values = current?.settings?.mode?.values ?? [];
      scheduleModeBtn.hidden = !values.length;
      scheduleModeBtn.disabled = !values.length;
      if (!values.length) {
        scheduleSelectedMode = '';
        scheduleModeBtn.replaceChildren();
        scheduleModeList.replaceChildren();
        scheduleModeList.hidePopover();
        return;
      }
      if (preferred !== undefined) {
        scheduleSelectedMode = preferred && values.some(option => option.id === preferred)
          ? preferred
          : (current?.settings?.mode?.current || values[0].id);
      } else if (!scheduleSelectedMode || !values.some(option => option.id === scheduleSelectedMode)) {
        scheduleSelectedMode = current?.settings?.mode?.current || values[0].id;
      }
      const activeOption = values.find(option => option.id === scheduleSelectedMode);
      const heading = t(320);
      const label = activeOption ? `${heading}: ${modeText(activeOption)}` : heading;
      scheduleModeBtn.title = label;
      scheduleModeBtn.setAttribute('aria-label', label);
      scheduleModeBtn.replaceChildren(shieldIcon(scheduleSelectedMode));
      scheduleModeList.setAttribute('aria-label', heading);
      scheduleModeList.replaceChildren(...values.map(option => {
        const entry = node('button', 'web-menu-option');
        entry.type = 'button';
        if (option.id === scheduleSelectedMode) entry.setAttribute('aria-current', 'true');
        entry.append(shieldIcon(option.id), node('span', '', modeText(option)));
        entry.onclick = () => {
          scheduleSelectedMode = option.id;
          scheduleModeList.hidePopover();
          syncScheduleModeOptions(option.id);
        };
        return entry;
      }));
    }

    function syncScheduleSubmit() {
      if (!scheduleSubmit || !scheduleText) return;
      const hasText = Boolean(scheduleText.value.trim() || scheduleDraft.files.length || scheduleDraft.skills.length);
      let validWhen = false;
      if (scheduleKind === 'time') {
        const rawH = scheduleHour?.value.trim() ?? '';
        const rawM = scheduleMinute?.value.trim() ?? '';
        const h = Number(rawH);
        const m = Number(rawM);
        validWhen = rawH !== '' && rawM !== '' && Number.isInteger(h) && h >= 0 && h <= 23 && Number.isInteger(m) && m >= 0 && m <= 59;
      } else {
        const h = Number(scheduleTimerHours?.value || 0);
        const m = Number(scheduleTimerMinutes?.value || 0);
        validWhen = Number.isInteger(h) && h >= 0 && h <= 168 && Number.isInteger(m) && m >= 0 && m <= 59 && (h * 60 + m) > 0;
      }
      showScheduleDate(validWhen);
      scheduleForm.inert = scheduleBusy;
      const recording = scheduleSubmit.dataset.recording === 'true';
      const transcribing = scheduleSubmit.dataset.transcribing === 'true';
      const voiceMode = recording || transcribing || (!scheduleDraft.reads && !scheduleEditingId && !hasText && voiceSupported());
      const submitLabel = voiceMode
        ? t(transcribing ? 1280 : recording ? 1256 : 1255)
        : t(scheduleEditingId ? 723 : 722);
      applyActionButton(scheduleSubmit, {
        voiceMode,
        symbol: scheduleDraft.reads ? '…' : '↑',
        label: scheduleDraft.reads ? t(1414) : submitLabel,
        disabled: scheduleBusy || !scheduleMeta || scheduleDraft.reads > 0 || (voiceMode ? transcribing : !hasText || !validWhen),
      });
      if (scheduleCancelEdit) scheduleCancelEdit.hidden = !scheduleEditingId;
    }

    function fitScheduleText() {
      if (!scheduleText) return;
      scheduleText.style.height = 'auto';
      const style = getComputedStyle(scheduleText);
      const min = parseFloat(style.minHeight) || 76;
      const max = parseFloat(style.maxHeight) || 420;
      const next = Math.min(max, Math.max(min, scheduleText.scrollHeight));
      scheduleText.style.height = next + 'px';
    }

    function expandChevronIcon() {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('width', '14');
      svg.setAttribute('height', '14');
      svg.setAttribute('viewBox', '0 0 16 16');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '1.8');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      svg.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', 'M4 6l4 4 4-4');
      svg.append(path);
      return svg;
    }

    function resetScheduleForm(preserveKind = false) {
      if (voiceTargetInput === scheduleText) stopVoice();
      scheduleEditingId = null;
      scheduleDraft = { files: [], skills: [] };
      renderScheduledFiles();
      if (scheduleText) {
        scheduleText.value = '';
        fitScheduleText();
      }
      if (scheduleHour) scheduleHour.value = '';
      if (scheduleMinute) scheduleMinute.value = '';
      if (scheduleTimerHours) scheduleTimerHours.value = '0';
      if (scheduleTimerMinutes) scheduleTimerMinutes.value = '0';
      if (!preserveKind) setScheduleKind('time');
      syncScheduleModeOptions(current?.settings?.mode?.current);
      syncScheduleModelOptions('', '');
      syncScheduleSubmit();
    }

    function renderScheduleClock() {
      if (!scheduleClock || !scheduleMeta) return;
      const elapsedMs = Math.max(0, Date.now() - scheduleMeta.fetchedAt);
      const now = new Date(scheduleMeta.serverNow + elapsedMs);
      let timeText = scheduleMeta.serverWall?.time || '';
      try {
        timeText = new Intl.DateTimeFormat('en-GB', {
          timeZone: scheduleMeta.timezone,
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        }).format(now);
      } catch { /* Fall back to serverWall. */ }
      scheduleClock.textContent = t(720, { tz: scheduleMeta.timezone, time: timeText });
    }

    function renderScheduleItems(data) {
      const view = scheduleView;
      if (data) {
        scheduleMeta = {
          timezone: data.timezone || 'UTC',
          serverNow: data.serverNow || Date.now(),
          serverWall: data.serverWall || null,
          fetchedAt: Date.now(),
        };
        scheduleItems = Array.isArray(data.items) ? data.items : [];
        const pending = scheduleItems.filter(item => item.status === 'pending').length;
        const missed = scheduleItems.filter(item => item.status === 'missed').length;
        updateScheduleBadge({ pending, missed });
      }
      renderScheduleClock();
      if (!scheduleList || !scheduleEmpty) return;
      scheduleEmpty.hidden = scheduleItems.length > 0;
      const modeValues = current?.settings?.mode?.values ?? [];
      const todayIso = scheduleMeta?.serverWall?.isoDate;
      scheduleList.replaceChildren(...scheduleItems.map(item => {
        const row = node('div', 'schedule-item');
        row.dataset.status = item.status;
        const isExpanded = scheduleExpanded.has(item.id);
        if (isExpanded) row.dataset.expanded = 'true';
        const main = node('div', 'schedule-item-main');
        const meta = node('div', 'schedule-item-meta');
        const timeStr = item.wall?.time || '';
        const dateSuffix = item.wall?.isoDate && todayIso && item.wall.isoDate !== todayIso ? ` · ${item.wall.date}` : '';
        meta.append(node('span', 'schedule-item-time', `${timeStr}${dateSuffix}`));
        if (item.status === 'missed') {
          meta.append(node('span', 'schedule-item-badge is-missed', t(724)));
        }
        if (item.mode) {
          const modeObj = modeValues.find(opt => opt.id === item.mode) || { id: item.mode, label: item.mode };
          const badge = node('span', 'schedule-item-badge');
          badge.append(shieldIcon(modeObj.id), node('span', '', modeText(modeObj)));
          meta.append(badge);
        }
        if (item.model) {
          const modelObj = (current?.settings?.model?.values ?? []).find(opt => opt.id === item.model);
          const rawLabel = modelObj?.label || item.model;
          const mLabel = globalThis.UtaruModelLabel?.(rawLabel) ?? rawLabel;
          const eLabel = item.effort ? (Object.hasOwn(effortLabels, item.effort) ? t(effortLabels[item.effort]) : item.effort) : '';
          meta.append(node('span', 'schedule-item-badge', eLabel ? `${mLabel} · ${eLabel}` : mLabel));
        }
        main.append(meta, node('div', 'schedule-item-text', item.text));
        const actions = node('div', 'schedule-item-actions');
        if (item.labels?.length) main.append(node('div', 'schedule-item-meta', item.labels.join(' · ')));
        const editBtn = button('✎', async () => {
          if (!currentSchedule(view) || scheduleBusy) return;
          scheduleBusy = true;
          syncScheduleSubmit();
          try {
            const assets = await api('/schedule?' + new URLSearchParams({ ...view, id: item.id }));
            if (!currentSchedule(view)) return;
            if (voiceTargetInput === scheduleText) stopVoice();
            scheduleDraft = { files: assets.files || [], skills: (assets.skills || []).map((path, i) =>
              ({ path, name: assets.labels[i].slice(7) })) };
            renderScheduledFiles();
          } catch (error) {
            if (currentSchedule(view)) {
              scheduleError.hidden = false;
              scheduleError.textContent = errorText(error);
            }
            return;
          } finally {
            if (currentSchedule(view)) {
              scheduleBusy = false;
              syncScheduleSubmit();
            }
          }
          scheduleEditingId = item.id;
          setScheduleKind('time');
          if (scheduleHour && Number.isInteger(item.wall?.hour)) scheduleHour.value = padTime(item.wall.hour);
          if (scheduleMinute && Number.isInteger(item.wall?.minute)) scheduleMinute.value = padTime(item.wall.minute);
          if (scheduleText) {
            scheduleText.value = item.text;
            fitScheduleText();
          }
          syncScheduleModeOptions(item.mode || current?.settings?.mode?.current);
          syncScheduleModelOptions(item.model || '', item.effort || '');
          syncScheduleSubmit();
          scheduleText?.focus();
        }, 'icon-btn');
        editBtn.innerHTML=UtaruLayout.icon('edit',16);editBtn.title = t(726);
        editBtn.setAttribute('aria-label', t(726));
        const expandBtn = button('', () => {
          const next = !scheduleExpanded.has(item.id);
          if (next) scheduleExpanded.add(item.id);
          else scheduleExpanded.delete(item.id);
          row.toggleAttribute('data-expanded', next);
          if (next) row.dataset.expanded = 'true';
          expandBtn.setAttribute('aria-expanded', String(next));
          const label = t(next ? 1286 : 1285);
          expandBtn.title = label;
          expandBtn.setAttribute('aria-label', label);
        }, 'icon-btn schedule-expand-btn');
        expandBtn.append(expandChevronIcon());
        expandBtn.setAttribute('aria-expanded', String(isExpanded));
        const expandLabel = t(isExpanded ? 1286 : 1285);
        expandBtn.title = expandLabel;
        expandBtn.setAttribute('aria-label', expandLabel);
        const delBtn = button('×', async () => {
          if (!currentSchedule(view) || scheduleBusy) return;
          scheduleBusy = delBtn.disabled = true;
          syncScheduleSubmit();
          if (scheduleError) scheduleError.hidden = true;
          try {
            const next = await api('/schedule/delete', { ...view, id: item.id });
            if (!currentSchedule(view)) return;
            scheduleExpanded.delete(item.id);
            if (scheduleEditingId === item.id) resetScheduleForm(true);
            renderScheduleItems(next);
          } catch (error) {
            if (!currentSchedule(view)) return;
            delBtn.disabled = false;
            scheduleError.textContent = errorText(error);
            scheduleError.hidden = false;
          } finally {
            if (currentSchedule(view)) {
              scheduleBusy = false;
              syncScheduleSubmit();
            }
          }
        }, 'icon-btn danger');
        delBtn.title = t(29);
        delBtn.setAttribute('aria-label', t(29));
        delBtn.innerHTML=UtaruLayout.icon('trash',16);actions.append(editBtn, expandBtn, delBtn);
        row.append(main, actions);
        return row;
      }));
    }

    async function openScheduleDialog() {
      const scope = scheduleScope();
      if (!scope || !scheduleDialog) return;
      scheduleView = scope;
      scheduleItems = [];
      scheduleMeta = null;
      scheduleBusy = true;
      scheduleExpanded.clear();
      scheduleList.replaceChildren();
      scheduleEmpty.hidden = true;
      scheduleClock.textContent = '';
      if (scheduleError) scheduleError.hidden = true;
      resetScheduleForm(false);
      if (scheduleText) scheduleText.placeholder = t(727);
      addList.hidePopover();
      scheduleDialog.append(addList);
      if (!scheduleDialog.open) scheduleDialog.showModal();
      fitScheduleText();
      clearInterval(scheduleClockTimer);
      scheduleClockTimer = setInterval(() => {
        renderScheduleClock();
        syncScheduleSubmit();
      }, 15_000);
      try {
        const query = new URLSearchParams(scope).toString();
        const data = await api('/schedule?' + query);
        if (currentSchedule(scope)) renderScheduleItems(data);
      } catch (error) {
        if (currentSchedule(scope)) {
          scheduleError.textContent = errorText(error);
          scheduleError.hidden = false;
        }
      } finally {
        if (currentSchedule(scope)) {
          scheduleBusy = false;
          syncScheduleSubmit();
        }
      }
    }

    function receive(packet) {
      if (!active || packet.type !== 'web-chat') return;
      const before = current?.info?.status;
      const beforePhase = current?.phase;
      const previousLink = link;
      if (packet.info || packet.full) link = '';
      if (packet.info || packet.settings || packet.approvals || packet.queued || packet.scheduled || packet.steps || packet.phase !== undefined) current = { ...current, ...packet };
      if (packet.scheduled) updateScheduleBadge(packet.scheduled);
      if (packet.steps !== undefined) renderSteps(packet.steps);
      if (packet.info || packet.phase !== undefined) {
        if (packet.info) onSoundEvent?.(packet.info);
        if (packet.info && !isBusy(current?.info?.status)) autoExpandWorking = false;
        showElapsed(current?.info?.status, current?.taskElapsedMs, current?.phase);
      }
      const previousScroll = scroll.scrollTop;
      const follow = (pinnedBottom && (motion.following || previousScroll >= lastScrollTop)) || atBottom();
      // A full refresh can append replies as well as prepend history. Anchor the same message.
      let anchorId, anchorTop;
      if (packet.full && !follow) {
        for (const [id, row] of elements) {
          if (row.parentElement !== messages || row.hidden) continue;
          anchorId = id;
          anchorTop = row.offsetTop;
          break;
        }
      }
      const reset = packet.full && !records.size;
      if (reset) pinnedBottom = true;
      if (packet.full) {
        records.clear();
        userEnterStart.clear();
        messages.replaceChildren();
      }
      for (const item of packet.items ?? []) {
        const wasKnown = records.has(item.id);
        records.set(item.id, item);
        if (!packet.full && !wasKnown && item.role === 'user') {
          userEnterStart.set(item.id, performance.now());
        }
        if (item.role !== 'boundary') elements.set(item.id, message(item));
      }
      if (packet.full) for (const id of elements.keys()) if (!records.has(id)) elements.delete(id);
      if (packet.full || packet.items?.length || before !== current?.info?.status || previousLink !== link ||
          beforePhase?.kind !== current?.phase?.kind || beforePhase?.title !== current?.phase?.title) renderTimeline();
      updateControls();
      renderQueue();
      renderApprovals();
      sizeDock(false);
      if (reset) followLatest(false);
      else if (follow) followLatest();
      else if (packet.full) {
        motion.cancel();
        const anchor = elements.get(anchorId);
        const top = previousScroll + (anchor?.parentElement === messages ? anchor.offsetTop - anchorTop : 0);
        if (scroll.scrollTop !== top) scroll.scrollTop = top;
      }
      updateJump();
      if (before !== current?.info?.status && !localAction) serverChanged();
    }

    async function action(name, payload = {}, id = active?.id, runLocal = localAction) {
      if (!id) return false;
      try {
        if (runLocal) return runLocal(name, payload);
        return await api('/chat/' + name, { id, ...payload });
      } catch (error) {
        report(error);
        return false;
      }
    }

    function draftTarget(session) {
      if (!session || localAction || !session.profile || !session.project) return null;
      return { profile: session.profile, project: session.project, chat: session.chat || 'new' };
    }

    function draftMapKey(target) {
      return `${target.profile}/${target.project}/${target.chat}`;
    }

    function draftStorageKey(target) {
      return `utaru.draft.${target.profile}.${encodeURIComponent(target.project)}.${target.chat}`;
    }

    function skillObjectsFromPaths(paths) {
      if (!Array.isArray(paths)) return [];
      return paths.filter(p => typeof p === 'string' && p).map(p => ({
        path: p,
        name: knownSkillNames.get(p) || p.split('/').filter(Boolean).pop() || p,
      }));
    }

    function readLocalDraft(target) {
      try {
        const raw = localStorage.getItem(draftStorageKey(target));
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return null;
        return {
          text: typeof parsed.text === 'string' ? parsed.text : '',
          skills: skillObjectsFromPaths(parsed.skills),
          updatedAt: Number(parsed.updatedAt) || 0,
        };
      } catch {
        return null;
      }
    }

    function writeLocalDraft(target, entry) {
      if (!target || !entry) return;
      try {
        localStorage.setItem(draftStorageKey(target), JSON.stringify({
          text: entry.text || '',
          skills: (entry.skills || []).map(s => s.path).filter(Boolean),
          updatedAt: entry.updatedAt || 0,
        }));
      } catch {}
    }

    function flushDraftSync(keepalive = false) {
      clearTimeout(draftSyncTimer);
      for (const [key, pending] of pendingDrafts) {
        if (pending.sending && !keepalive) continue;
        pending.sending = true;
        const { payload } = pending;
        const request = keepalive ? fetch('/api/chat/draft', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          keepalive: true,
          credentials: 'same-origin',
        }).then(response => response.ok) : api('/chat/draft', payload).then(() => true);
        void request.catch(() => false).then(ok => {
          pending.sending = false;
          if (ok && pendingDrafts.get(key) === pending) pendingDrafts.delete(key);
        });
      }
    }

    function queueDraft(target, entry, immediate) {
      const payload = {
        ...target,
        text: entry.text || '',
        skills: (entry.skills || []).map(s => s.path).filter(Boolean),
        updatedAt: entry.updatedAt,
      };
      pendingDrafts.set(draftMapKey(target), { payload });
      clearTimeout(draftSyncTimer);
      if (immediate) flushDraftSync();
      else draftSyncTimer = setTimeout(() => flushDraftSync(), 800);
    }

    function scheduleDraftSync(session, entry, immediate = false) {
      if (queueEdit || !entry) return;
      const target = draftTarget(session);
      if (!target) return;
      // The server reserves the next millisecond for a successful send.
      entry.updatedAt = Math.max(Date.now(), (entry.updatedAt || 0) + 2);
      writeLocalDraft(target, entry);
      queueDraft(target, entry, immediate);
    }

    async function pullRemoteDraft(session) {
      const target = draftTarget(session);
      if (!target || queueEdit) return;
      const key = draftMapKey(target);
      const initialVersion = draft?.updatedAt;
      try {
        const q = `profile=${encodeURIComponent(target.profile)}&project=${encodeURIComponent(target.project)}&chat=${encodeURIComponent(target.chat)}`;
        const remote = await api('/chat/draft?' + q);
        if (!remote || queueEdit || localAction) return;
        const currentTarget = draftTarget(active);
        if (!currentTarget || draftMapKey(currentTarget) !== key || !draft) return;
        const remoteAt = Number(remote.updatedAt) || 0;
        const localAt = Number(draft.updatedAt) || 0;
        if (remoteAt > localAt) {
          if (draft.updatedAt !== initialVersion) return;
          pendingDrafts.delete(key);
          draft.revision = (draft.revision || 0) + 1;
          draft.text = typeof remote.text === 'string' ? remote.text : '';
          draft.skills = skillObjectsFromPaths(remote.skills);
          draft.updatedAt = remoteAt;
          writeLocalDraft(target, draft);
          input.value = draft.text;
          showCaret(Boolean(input.value));
          renderFiles();
          updateControls();
          fitDraft();
        } else if (localAt > remoteAt && !pendingDrafts.get(key)?.sending) {
          queueDraft(target, draft, true);
        }
      } catch {}
    }

    function renderFiles() {
      cards.render(files, draft?.files, draft?.skills, (kind, index) => {
        draft[kind].splice(index, 1);
        renderFiles();
        updateControls();
        if (kind === 'skills') scheduleDraftSync(active, draft);
      });
    }

    function renderScheduledFiles() {
      cards.render(scheduledFiles, scheduleDraft.files, scheduleDraft.skills, (kind, index) => {
        scheduleDraft[kind].splice(index, 1);
        renderScheduledFiles();
      });
      syncScheduleSubmit();
    }

    async function addFiles(list, destination = draft) {
      if (!destination) return;
      destination.reads = (destination.reads || 0) + 1;
      if (destination === draft) updateControls();
      if (destination === scheduleDraft) syncScheduleSubmit();
      try {
        await readAttachments(list, destination);
      } finally {
        destination.reads--;
        if (destination === draft) updateControls();
        if (destination === scheduleDraft) syncScheduleSubmit();
      }
    }

    async function readAttachments(list, destination) {
      const count = limits.count - destination.files.length;
      if (list.length > count) report(Object.assign(new Error(t(345)), { code: 'UTR-245' }));
      const result = await Promise.allSettled([...list].slice(0, count).map(file => readFile(file, current?.settings?.attachments)));
      for (const outcome of result) {
        if (destination.files.length >= limits.count) break;
        if (outcome.status === 'fulfilled') {
          const bytes = destination.files.reduce((sum, f) => sum + (f.data?.length || 0), 0);
          if (bytes + outcome.value.data.length > limits.total * 1024 * 1024 - 4096) {
            report(Object.assign(new Error(t(345)), { code: 'UTR-245' }));
            continue;
          }
          destination.files.push(outcome.value);
        }
        else report(Object.assign(new Error(t(345)), { code: 'UTR-245' }));
      }
      if (destination === scheduleDraft) renderScheduledFiles();
      if (destination === draft) {
        renderFiles();
        updateControls();
      }
    }

    function inputChanged() {
      if (stopArmed) setStopArmed(false);
      showCaret(Boolean(input.value));
      if (draft) {
        draft.text = input.value;
        draft.revision = (draft.revision || 0) + 1;
        scheduleDraftSync(active, draft);
      }
      fitDraft();
      updateControls();
    }

    async function submit(queue = false) {
      if (send.disabled || send.dataset.voiceMode === 'true') return;
      const id = active.id;
      const saved = draft;
      const text = input.value;
      if (queueEdit) {
        sending = true;
        updateControls();
        const ok = await action('edit-queued', { itemId: queueEdit.itemId, resume: queueEdit.resume,
          text, files: saved.files, skills: saved.skills.map(skill => skill.path) }, id);
        sending = false;
        if (active?.id === id && ok && draft === saved) finishQueueEdit();
        updateControls();
        return;
      }
      const name = slash(text);
      if (name === 'diff' && onOpenDiff && active?.project) {
        saved.text = '';
        input.value = '';
        scheduleDraftSync(active, saved, true);
        fitDraft();
        updateControls();
        onOpenDiff(active.project);
        return;
      }
      if (name === 'thinking') {
        saved.text = '';
        input.value = '';
        scheduleDraftSync(active, saved, true);
        fitDraft();
        updateControls();
        toggleThinking();
        return;
      }
      if (name === 'btw') {
        const question = text.trimStart().slice(name.length + 1).trim();
        if (question.length > 8000) return report({ code: 'UTR-245' });
        if (btwState?.loading) return;
        saved.text = '';
        input.value = '';
        scheduleDraftSync(active, saved, true);
        fitDraft();
        updateControls();
        if (question) void askBtw(question);
        else openBtw();
        return;
      }
      if (name && (draft.files.length || draft.skills.length)) {
        report(Object.assign(new Error(), { code: 'UTR-245' }));
        return;
      }
      const sentTarget = draftTarget(active);
      const sentAt = saved.updatedAt || 0;
      const revision = saved.revision;
      const sentSkills = new Set(saved.skills);
      const sentFiles = new Map(saved.files.map(file => [file, { ...file }]));
      sending = true;
      updateControls();
      const ready = settingsWrite ? await settingsWrite : true;
      const accepted = ready && active?.id === id && await (name ?
        action('command', { name, text: text.trimStart().slice(name.length + 1).trimStart() }, id) :
        action('prompt', {
          text, files: [...sentFiles.values()], skills: [...sentSkills].map(skill => skill.path), queue,
          draftUpdatedAt: sentAt, ...(sentTarget?.chat === 'new' ? { draftChat: 'new' } : {}),
        }, id));
      sending = false;
      if (accepted) {
        const clearText = saved.text === text && saved.revision === revision;
        const oldSkillCount = saved.skills.length;
        if (clearText) saved.text = '';
        saved.files = saved.files.filter(file => !sentFiles.has(file) || sentFiles.get(file).range !== file.range);
        saved.skills = saved.skills.filter(skill => !sentSkills.has(skill));
        if (sentTarget && (clearText || saved.skills.length !== oldSkillCount)) {
          const key = draftMapKey(sentTarget);
          if (!name && saved.updatedAt === sentAt) {
            pendingDrafts.delete(key);
            saved.updatedAt = sentAt ? sentAt + 1 : Date.now();
            const local = readLocalDraft(sentTarget);
            if (!local || local.updatedAt <= sentAt) writeLocalDraft(sentTarget, saved);
          } else {
            saved.updatedAt = Math.max(Date.now(), saved.updatedAt + 2);
            writeLocalDraft(sentTarget, saved);
            queueDraft(sentTarget, saved, true);
          }
        }
        if (saved === draft) {
          input.value = saved.text;
          showCaret(Boolean(saved.text));
          renderFiles();
          fitDraft();
        }
      }
      updateControls();
      if (accepted && active?.id === id) {
        jumpToLatest();
        requestAnimationFrame(() => { if (active?.id === id && pinnedBottom) followLatest(); });
      }
      if (active?.id === id) focusComposer();
    }

    function show(session, owner, action) {
      flushDraftSync(false);
      commandList.hidePopover();
      modeList.hidePopover();
      effortList.hidePopover();
      modelList.hidePopover();
      addList.hidePopover();
      edit.close();
      if (scheduleDialog.open) scheduleDialog.close();
      cancelQueueEdit();
      showCaret(false);
      queueEdit = null;
      editingBar.hidden = true;
      motion.cancel();
      active = session;
      link = session && !action ? 'connecting' : '';
      localAction = action;
      settingsWrite = undefined;
      wrapper.hidden = !session;
      current = null;
      settingsKey = previousApprovals = previousQueued = '';
      pinnedBottom = true;
      autoExpandWorking = false;
      lastScrollTop = 0;
      records.clear();
      elements.clear();
      groups.clear();
      userEnterStart.clear();
      messages.replaceChildren();
      jump.hidden = true;
      stopVoice();
      syncVoiceVisibility();
      btwState = null;
      renderBtw();
      renderSteps([]);
      setStopArmed(false);
      showElapsed(session?.status);
      syncLiveStatus(session?.status, false);
      updateScheduleBadge(null);
      if (!session) return;
      provider = owner?.provider;
      const target = draftTarget(session);
      const key = target ? draftMapKey(target) : (session.profile + '/' + (session.chat || session.id));
      if (!drafts.has(key)) drafts.set(key, { text: '', files: [], skills: [], updatedAt: 0 });
      draft = drafts.get(key);
      if (target) {
        const local = readLocalDraft(target);
        if (local && local.updatedAt > (draft.updatedAt || 0)) {
          draft.text = local.text;
          draft.skills = local.skills;
          draft.updatedAt = local.updatedAt;
        }
      }
      input.value = draft.text;
      input.placeholder = t(1738);
      renderFiles();
      renderTimeline();
      renderQueue();
      renderApprovals();
      updateControls();
      syncEnterHint();
      fitDraft();
      focusComposer();
      if (target) void pullRemoteDraft(session);
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushDraftSync(true);
      } else if (document.visibilityState === 'visible' && active && !localAction && !queueEdit) {
        void pullRemoteDraft(active);
      }
    });
    window.addEventListener('online', () => flushDraftSync());
    window.addEventListener('pagehide', () => flushDraftSync(true));

    input.addEventListener('input', inputChanged);
    input.addEventListener('blur', () => showCaret(false));
    if (scheduleButton) scheduleButton.onclick = () => void openScheduleDialog();
    if (scheduleClose) scheduleClose.onclick = () => scheduleDialog?.close();
    if (scheduleDialog) {
      scheduleDialog.addEventListener('close', () => {
        if (scheduleDialog.open) return;
        scheduleView = null;
        scheduleMeta = null;
        scheduleBusy = false;
        clearInterval(scheduleClockTimer);
        scheduleClockTimer = null;
        addList.hidePopover();
        scheduleModeList?.hidePopover();
        scheduleModelList?.hidePopover();
        scheduleEffortList?.hidePopover();
        if (voiceTargetInput === scheduleText) stopVoice();
        document.body.append(addList);
        scheduleDraft = { files: [], skills: [] };
        scheduleExpanded.clear();
        scheduledFiles.replaceChildren();
      });
      scheduleDialog.addEventListener('click', event => {
        if (event.target !== scheduleDialog) return;
        const { top, right, bottom, left } = scheduleDialog.getBoundingClientRect();
        if (event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom) {
          scheduleDialog.close();
        }
      });
    }
    if (scheduleTabTime) scheduleTabTime.onclick = () => setScheduleKind('time');
    if (scheduleTabTimer) scheduleTabTimer.onclick = () => setScheduleKind('timer');
    if (scheduleCancelEdit) scheduleCancelEdit.onclick = () => resetScheduleForm(true);
    send.onclick = event => {
      if (send.dataset.voiceMode !== 'true') return;
      event.preventDefault();
      void toggleVoice(send, input);
    };
    if (scheduleSubmit) {
      scheduleSubmit.onclick = event => {
        if (scheduleSubmit.dataset.voiceMode !== 'true') return;
        event.preventDefault();
        void toggleVoice(scheduleSubmit, scheduleText);
      };
    }
    if (orchestratorBtn) {
      orchestratorBtn.onclick = () => {
        modelList.hidePopover();
        if (active?.profile) {
          onOpenOrchestrator?.(active.profile, current?.settings?.model?.values ?? [], current?.settings?.effort?.values ?? []);
        }
      };
    }
    if (scheduleOrchestratorBtn) {
      scheduleOrchestratorBtn.onclick = () => {
        scheduleModelList?.hidePopover();
        if (active?.profile) {
          onOpenOrchestrator?.(active.profile, current?.settings?.model?.values ?? [], current?.settings?.effort?.values ?? []);
        }
      };
    }
    if (scheduleModelList && scheduleEffortTrigger && scheduleEffortList) {
      bindSubmenu(scheduleModelList, scheduleEffortTrigger, scheduleEffortList);
    }
    const leadingInvisiblePattern = /(^|\n)([ \t\u00A0\u1680\u2000-\u200D\u202F\u205F\u2060\u3000\uFEFF]+)/g;
    function normalizeLeadingInvisible(text) {
      return String(text || '').replace(leadingInvisiblePattern, (_, nl, ws) =>
        nl + ws
          .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
          .replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g, ' '));
    }
    scheduleText?.addEventListener('input', () => {
      fitScheduleText();
      syncScheduleSubmit();
    });
    scheduleText?.addEventListener('paste', event => {
      const rawText = event.clipboardData?.getData('text/plain');
      if (!rawText) return;
      const cleaned = normalizeLeadingInvisible(rawText);
      if (cleaned === rawText) return;
      event.preventDefault();
      const start = scheduleText.selectionStart ?? scheduleText.value.length;
      const end = scheduleText.selectionEnd ?? start;
      scheduleText.setRangeText(cleaned, start, end, 'end');
      fitScheduleText();
      syncScheduleSubmit();
    });
    for (const field of [scheduleHour, scheduleMinute, scheduleTimerHours, scheduleTimerMinutes]) {
      field?.addEventListener('input', () => {
        const digits = field.value.replace(/\D+/g, '');
        const next = digits.slice(field === scheduleTimerHours ? -3 : -2);
        if (field.value !== next) field.value = next;
        syncScheduleSubmit();
      });
    }
    if (scheduleForm) {
      scheduleForm.onsubmit = async event => {
        event.preventDefault();
        if (scheduleSubmit?.disabled || scheduleSubmit?.dataset.voiceMode === 'true') return;
        const scope = scheduleView;
        if (!currentSchedule(scope) || scheduleBusy) return;
        scheduleBusy = true;
        if (scheduleError) scheduleError.hidden = true;
        syncScheduleSubmit();
        const rawScheduleText = normalizeLeadingInvisible(scheduleText.value);
        const payload = {
          text: rawScheduleText.trim() ? rawScheduleText.replace(/^(?:\r?\n)+/, '').trimEnd() : '',
          files: scheduleDraft.files,
          skills: scheduleDraft.skills.map(skill => skill.path),
          mode: scheduleModeBtn?.hidden ? null : (scheduleSelectedMode || null),
          model: scheduleModelBtn?.hidden ? null : (scheduleSelectedModel || null),
          effort: scheduleModelBtn?.hidden || !scheduleSelectedModel ? null : (scheduleSelectedEffort || null),
          kind: scheduleKind,
          ...(scheduleKind === 'time'
            ? { hour: Number(scheduleHour.value.trim()), minute: Number(scheduleMinute.value.trim()) }
            : { hours: Number(scheduleTimerHours.value || 0), minutes: Number(scheduleTimerMinutes.value || 0) }),
        };
        try {
          const original = unchangedTime();
          if (original) payload.originalRunAt = original.runAt;
          const data = scheduleEditingId
            ? await api('/schedule/update', { ...scope, id: scheduleEditingId, ...payload })
            : await api('/schedule', { ...scope, ...payload });
          if (!currentSchedule(scope)) return;
          resetScheduleForm(true);
          renderScheduleItems(data);
        } catch (error) {
          if (currentSchedule(scope)) {
            scheduleError.textContent = errorText(error);
            scheduleError.hidden = false;
          }
        } finally {
          if (currentSchedule(scope)) {
            scheduleBusy = false;
            syncScheduleSubmit();
          }
        }
      };
    }
    document.addEventListener('pointerdown', event => {
      showCaret(event.target === input);
      if (stopArmed && !cancel.contains(event.target)) setStopArmed(false);
    }, { capture: true, passive: true });
    input.addEventListener('focus', () => { if (stopArmed) setStopArmed(false); });
    window.addEventListener('focus', () => focusComposer());
    window.addEventListener('resize', () => {
      syncEnterHint();
      fitDraft();
      if (scheduleDialog?.open) fitScheduleText();
    });
    document.addEventListener('close', event => {
      if (event.target.matches('dialog')) requestAnimationFrame(() => focusComposer());
    }, true);
    document.addEventListener('toggle', event => {
      if (event.newState === 'closed' && event.target.matches('[popover]')) requestAnimationFrame(() => focusComposer());
    }, true);
    document.addEventListener('focusout', event => {
      if (event.target !== input && isEditor(event.target) && !event.relatedTarget) requestAnimationFrame(() => focusComposer());
    });
    document.addEventListener('click', event => {
      if (event.detail && !event.defaultPrevented && !document.getSelection()?.toString() &&
          !event.target.closest('button, a[href], summary, input, textarea, select, [contenteditable], [tabindex]:not(#web-chat-scroll)')) {
        focusComposer(form.contains(event.target));
      }
    });
    document.addEventListener('keydown', event => {
      if (event.target === input || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.isComposing ||
          event.key.length !== 1 || (event.key === ' ' && event.target.closest?.('button, summary')) || !focusComposer(true)) return;
      event.preventDefault();
      input.setRangeText(event.key, input.selectionStart, input.selectionEnd, 'end');
      inputChanged();
    });
    const ruListLetters = 'АБВГДЕЖЗИКЛМНОПРСТУФХЦЧШЩЭЮЯ';
    function nextRuListLetter(ch) {
      if (ch === 'Ё') return 'Ж';
      if (ch === 'Й') return 'К';
      if (ch === 'Ъ' || ch === 'Ы' || ch === 'Ь') return 'Э';
      const idx = ruListLetters.indexOf(ch);
      return idx >= 0 && idx + 1 < ruListLetters.length ? ruListLetters[idx + 1] : null;
    }
    function nextEnListLetter(ch) {
      const code = ch ? ch.charCodeAt(0) : 0;
      return code >= 65 && code < 90 ? String.fromCharCode(code + 1) : null;
    }
    function advanceListMarker(kind, marker) {
      if (kind === 'num') return String(Number(marker) + 1);
      if (kind === 'ru') return nextRuListLetter(marker);
      if (kind === 'en') return nextEnListLetter(marker);
      return null;
    }
    function renumberFollowingListLines(after, indent, kind, expectedStart, targetStart) {
      const firstNl = after.indexOf('\n');
      if (firstNl < 0) return after;
      const restOfLine = after.slice(0, firstNl);
      const lines = after.slice(firstNl + 1).split('\n');
      const regex = kind === 'num'
        ? /^([ \t]*)(\d+)(\.[ \t]+.*)$/
        : kind === 'ru'
          ? /^([ \t]*)([А-ЯЁ])(\.[ \t]+.*)$/
          : kind === 'en'
            ? /^([ \t]*)([A-Z])(\.[ \t]+.*)$/
            : null;
      if (!regex) return after;
      let expected = expectedStart;
      let target = targetStart;
      let changed = false;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line.trim()) break;
        const m = regex.exec(line);
        if (m && m[1] === indent) {
          if (expected && target && m[2] === expected) {
            lines[i] = `${m[1]}${target}${m[3]}`;
            changed = true;
            expected = advanceListMarker(kind, expected);
            target = advanceListMarker(kind, target);
            continue;
          }
          break;
        }
        if (line.startsWith(indent) && line.length > indent.length && (line[indent.length] === ' ' || line[indent.length] === '\t')) {
          continue;
        }
        break;
      }
      return changed ? `${restOfLine}\n${lines.join('\n')}` : after;
    }
    function autoContinueListOnEnter() {
      const start = input.selectionStart ?? input.value.length;
      const end = input.selectionEnd ?? start;
      const before = input.value.slice(0, start);
      const after = input.value.slice(end);
      const lineStart = before.lastIndexOf('\n') + 1;
      const currentLine = before.slice(lineStart);
      const restOfLine = after.split('\n', 1)[0];
      let indent = '';
      let kind = null;
      let currentMarker = null;
      let nextMarker = null;
      let nextNextMarker = null;
      let nextPrefix = null;
      let isEmptyBody = false;
      const numMatch = /^([ \t]*)(\d+)\.[ \t]+(.*)$/.exec(currentLine);
      const ruMatch = !numMatch && /^([ \t]*)([А-ЯЁ])\.[ \t]+(.*)$/.exec(currentLine);
      const enMatch = !numMatch && !ruMatch && /^([ \t]*)([A-Z])\.[ \t]+(.*)$/.exec(currentLine);
      const bulletMatch = !numMatch && !ruMatch && !enMatch && /^([ \t]*)-[ \t]+(.*)$/.exec(currentLine);
      if (numMatch) {
        indent = numMatch[1];
        kind = 'num';
        currentMarker = numMatch[2];
        nextMarker = String(Number(numMatch[2]) + 1);
        nextNextMarker = String(Number(numMatch[2]) + 2);
        isEmptyBody = !numMatch[3].trim();
        nextPrefix = `${indent}${nextMarker}. `;
      } else if (ruMatch) {
        indent = ruMatch[1];
        kind = 'ru';
        currentMarker = ruMatch[2];
        nextMarker = nextRuListLetter(ruMatch[2]);
        nextNextMarker = nextMarker ? nextRuListLetter(nextMarker) : null;
        isEmptyBody = !ruMatch[3].trim();
        if (nextMarker) nextPrefix = `${indent}${nextMarker}. `;
      } else if (enMatch) {
        indent = enMatch[1];
        kind = 'en';
        currentMarker = enMatch[2];
        nextMarker = nextEnListLetter(enMatch[2]);
        nextNextMarker = nextMarker ? nextEnListLetter(nextMarker) : null;
        isEmptyBody = !enMatch[3].trim();
        if (nextMarker) nextPrefix = `${indent}${nextMarker}. `;
      } else if (bulletMatch) {
        indent = bulletMatch[1];
        isEmptyBody = !bulletMatch[2].trim();
        nextPrefix = `${indent}- `;
      } else {
        return false;
      }
      if (isEmptyBody) {
        if (restOfLine.trim()) return false;
        const updatedAfter = kind && nextMarker && currentMarker
          ? renumberFollowingListLines(after, indent, kind, nextMarker, currentMarker)
          : after;
        const nextVal = input.value.slice(0, lineStart) + updatedAfter;
        input.value = nextVal;
        input.selectionStart = input.selectionEnd = lineStart;
        inputChanged();
        return true;
      }
      if (!nextPrefix) return false;
      const updatedAfter = kind && nextMarker && nextNextMarker
        ? renumberFollowingListLines(after, indent, kind, nextMarker, nextNextMarker)
        : after;
      const insert = '\n' + nextPrefix;
      const nextVal = before + insert + updatedAfter;
      const nextPos = before.length + insert.length;
      input.value = nextVal;
      input.selectionStart = input.selectionEnd = nextPos;
      inputChanged();
      return true;
    }
    input.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
      const shouldSubmit = isMobileDevice() ? event.shiftKey : !event.shiftKey;
      if (!shouldSubmit) {
        if (autoContinueListOnEnter()) event.preventDefault();
        return;
      }
      event.preventDefault();
      void submit();
    });
    input.addEventListener('paste', event => {
      const pasted = event.clipboardData?.files?.length
        ? [...event.clipboardData.files]
        : [...(event.clipboardData?.items ?? [])].filter(item => item.kind === 'file').map(item => item.getAsFile()).filter(Boolean);
      if (pasted.length) { event.preventDefault(); void addFiles(pasted); return; }
      const rawText = event.clipboardData?.getData('text/plain');
      if (!rawText) return;
      const cleaned = normalizeLeadingInvisible(rawText);
      if (cleaned === rawText) return;
      event.preventDefault();
      const start = input.selectionStart ?? input.value.length;
      const end = input.selectionEnd ?? start;
      input.setRangeText(cleaned, start, end, 'end');
      inputChanged();
    });
    let dragDepth = 0;
    function setDropping(dropping) {
      if (dropping) form.dataset.dropping = 'true';
      else delete form.dataset.dropping;
    }
    form.ondragenter = event => {
      if (attach.disabled || !event.dataTransfer?.types?.includes('Files')) return;
      event.preventDefault();
      dragDepth++;
      setDropping(true);
    };
    form.ondragover = event => {
      if (attach.disabled || !event.dataTransfer?.types?.includes('Files')) return;
      event.preventDefault();
      setDropping(true);
    };
    form.ondragleave = event => {
      if (!dragDepth) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth || !form.contains(event.relatedTarget)) {
        dragDepth = 0;
        setDropping(false);
      }
    };
    form.ondrop = event => {
      dragDepth = 0;
      setDropping(false);
      if (attach.disabled || !event.dataTransfer?.files?.length) return;
      event.preventDefault();
      void addFiles(event.dataTransfer.files);
    };
    window.addEventListener('dragend', () => {
      dragDepth = 0;
      setDropping(false);
    });
    enqueue.onclick = () => void submit(true);
    form.onsubmit = event => { event.preventDefault(); void submit(); };
    byId('add-file').onclick = () => {
      addList.hidePopover();
      (scheduleDialog.open ? schedulePicker : picker).click();
    };
    schedulePicker.onchange = () => {
      void addFiles(schedulePicker.files, scheduleDraft);
      schedulePicker.value = '';
    };
    async function loadSkills() {
      try {
        const destination = scheduleDialog.open ? scheduleDraft : draft;
        if (!destination) return;
        const skills = await api('/skills?project=' + encodeURIComponent(active.project));
        if (!addList.matches(':popover-open') || destination !== (scheduleDialog.open ? scheduleDraft : draft)) return;
        skills.forEach(skill => { if (skill.path && skill.name) knownSkillNames.set(skill.path, skill.name); });
        skillsList.replaceChildren(...skills.map(skill => {
          const entry = button(skill.name, () => {
            if (!destination.skills.some(item => item.path === skill.path)) destination.skills.push(skill);
            addList.hidePopover();
            if (destination === scheduleDraft) {
              renderScheduledFiles();
              scheduleText.focus();
              return;
            }
            renderFiles();
            updateControls();
            scheduleDraftSync(active, draft);
            focusComposer();
          }, 'web-menu-option');
          const fallback = node('span', 'skill-fallback');
          fallback.innerHTML = UtaruLayout.icon('layers', 18);
          if (skill.icon) {
            const icon = document.createElement('img');
            icon.className = 'skill-png';
            icon.width = icon.height = 21;
            icon.alt = '';
            icon.onerror = () => icon.replaceWith(fallback);
            icon.src = skill.icon;
            entry.prepend(icon);
          } else entry.prepend(fallback);
          entry.title = skill.path;
          entry.disabled = destination.skills.some(item => item.path === skill.path);
          return entry;
        }));
        if (!skills.length) skillsList.append(node('span', 'web-menu-option', t(745)));
        skillsList.dispatchEvent(new CustomEvent('submenu-position'));
      } catch (error) { report(error); }
    }
    const addBtw = byId('add-btw');
    addBtw.onclick = () => {
      addList.hidePopover();
      openBtw();
    };
    addList.addEventListener('beforetoggle', event => {
      if (event.newState === 'open') addBtw.hidden = scheduleDialog.open || provider !== 'codex';
    });
    addList.addEventListener('toggle', event => {
      if (event.newState === 'open') {
        skillsList.replaceChildren(node('span', 'web-menu-option', '…'));
        void loadSkills();
      }
    });
    picker.onchange = () => { void addFiles(picker.files); picker.value = ''; };
    history.onclick = () => {
      history.disabled = true;
      void action('history').finally(() => { history.disabled = false; });
    };
    cancel.onclick = () => {
      if (stopArmed) {
        setStopArmed(false);
        void action('cancel');
      } else {
        setStopArmed(true);
      }
    };
    cancel.addEventListener('transitionend', () => sizeDock(false));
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
    scroll.addEventListener('scroll', () => {
      const currentTop = scroll.scrollTop;
      if (!motion.following) {
        if (atBottom()) {
          pinnedBottom = true;
        } else if (currentTop < lastScrollTop) {
          pinnedBottom = false;
        }
      }
      lastScrollTop = currentTop;
      updateJump();
    }, { passive: true });
    scroll.addEventListener('wheel', event => {
      if (event.deltaY < 0 && !event.ctrlKey && !event.shiftKey && scroll.scrollTop > 0) {
        for (let node = event.target; node && node !== scroll; node = node.parentElement) {
          if (node.scrollTop > 0) return;
        }
        pinnedBottom = false;
      }
    }, { passive: true });
    const transcriptResize = new ResizeObserver(() => {
      if (pinnedBottom) followLatest();
      updateJump();
    });
    transcriptResize.observe(messages);
    // The status width animates while scrolling. Only its height affects the transcript.
    let statusHeight;
    const dockResize = new ResizeObserver(entries => {
      const status = entries.find(entry => entry.target === statusBar);
      if (status && entries.length === 1 && status.contentRect.height === statusHeight) return;
      if (status) statusHeight = status.contentRect.height;
      sizeDock();
    });
    dockResize.observe(dock);
    dockResize.observe(scroll);
    dockResize.observe(cancel);
    dockResize.observe(form);
    if (statusBar) dockResize.observe(statusBar);
    syncVoiceVisibility();
    function applySetting(kind, value, revert) {
      const option = current?.settings?.[kind];
      const previous = option?.current;
      const previousEffort = current?.settings?.effort ? {
        ...current.settings.effort,
        values: [...(current.settings.effort.values ?? [])],
      } : null;
      if (option) option.current = value;
      if (kind === 'model' && current?.settings?.effort) {
        const picked = current.settings.model?.values?.find(item => item.id === value);
        if (Array.isArray(picked?.efforts)) {
          const levels = picked.efforts;
          const prevEffortId = current.settings.effort.current;
          const nextEffortId = !levels.length ? ''
            : (picked.defaultEffort && levels.includes(picked.defaultEffort)) ? picked.defaultEffort
            : levels.includes(prevEffortId) ? prevEffortId
            : levels.includes('high') ? 'high'
            : levels.includes('medium') ? 'medium'
            : levels[0];
          current.settings.effort = {
            values: levels.map(id => ({ id, label: id })),
            current: nextEffortId,
          };
        }
      }
      settingsKey = '';
      updateControls();
      const id = active?.id;
      const runLocal = localAction ?? null;
      const request = Promise.resolve(settingsWrite).then(() => action('settings', { kind, value }, id, runLocal));
      settingsWrite = request;
      void request.then(success => {
        if (settingsWrite !== request) return;
        settingsWrite = undefined;
        if (!success) {
          if (option) option.current = previous;
          if (kind === 'model' && previousEffort && current?.settings) current.settings.effort = previousEffort;
          settingsKey = '';
          revert();
        }
      });
    }

    async function forkChat(itemId) {
      if (!active || current?.info?.status !== 'idle' || !current?.settings?.canFork) return;
      const session = active.id;
      const res = await action('fork', { itemId });
      if (res?.chat && active?.id === session) {
        try { await onOpenFork(res, session); } catch (error) { report(error); }
      }
    }

    function toggleThinking(next) {
      showThinking = typeof next === 'boolean' ? next : !showThinking;
      localStorage.setItem('utaru.showThinking', String(showThinking));
      const follow = pinnedBottom || atBottom();
      for (const [id, item] of records) {
        if (item.role === 'thought') {
          const el = elements.get(id);
          if (el && el.tagName === 'DETAILS') el.open = showThinking;
        }
      }
      renderTimeline();
      if (follow) followLatest();
      updateJump();
      return showThinking;
    }

    bindSubmenu(addList, skillsTrigger, skillsList);
    return { show, canLeave, receive, connection, fitDraft, syncVoice: syncVoiceVisibility, showThinking: () => showThinking, toggleThinking, fork: forkChat, canFork: () => Boolean(current?.settings?.canFork), status: () => current?.info?.status, sizeDock: () => sizeDock(false), setDensity: value => {
      if (density === value) return;
      const follow = pinnedBottom || atBottom();
      density = value;
      renderTimeline();
      if (follow) followLatest();
      updateJump();
    }, language: () => {
      input.placeholder = t(1738);
      delete draftCommand.dataset.command;
      if (active) {
        renderFiles();
        showElapsed(current?.info?.status, current?.taskElapsedMs, current?.phase);
      }
      for (const [id, item] of records) {
        if (item.role !== 'boundary') elements.set(id, message(item));
      }
      renderTimeline();
      updateControls();
      renderQueue();
      renderApprovals();
      if (scheduleDialog?.open) {
        if (scheduleText) scheduleText.placeholder = t(727);
        syncScheduleModeOptions(scheduleSelectedMode);
        syncScheduleModelOptions(scheduleSelectedModel, scheduleSelectedEffort);
        syncScheduleSubmit();
        renderScheduleItems();
      }
    } };
  };
})();
