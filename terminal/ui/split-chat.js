'use strict';

(function () {
  function node(tag, className = '', text = '') {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    return el;
  }

  function btn(text, title, onclick, className = 'icon-btn') {
    const el = node('button', className, text);
    el.type = 'button';
    if (title) {
      el.title = title;
      el.setAttribute('aria-label', title);
    }
    el.onclick = onclick;
    return el;
  }

  window.UtaruSplitChat = function ({ pane, resizer, t, api, report, activityDot, avatar, onPromote, onClose, getTitle, getScale }) {
    let active = null;
    let owner = null;
    let socket = null;
    let reconnectTimer = null;
    let pingTimer = null;
    let records = new Map();
    let current = null;
    let sending = false;
    let drag = null;

    const savedWidth = Number(localStorage.getItem('utaru.splitWidth'));
    if (Number.isFinite(savedWidth) && savedWidth >= 280) {
      pane.style.flexBasis = `${Math.round(savedWidth)}px`;
    }

    const header = node('header', 'split-chat-header');
    const identity = node('div', 'split-chat-identity');
    const headerActions = node('div', 'split-chat-actions');
    const promoteBtn = btn('⇄', '', () => {
      if (active) onPromote?.(active.id);
    });
    const closeBtn = btn('×', '', () => close());
    headerActions.append(promoteBtn, closeBtn);
    header.append(identity, headerActions);

    const scroll = node('div', 'split-chat-scroll');
    const itemsBox = node('div', 'split-chat-items');
    scroll.append(itemsBox);

    const stepsBox = node('div', 'split-chat-steps');
    stepsBox.hidden = true;
    const approvalsBox = node('div', 'split-chat-approvals');
    approvalsBox.hidden = true;

    const form = node('form', 'split-chat-composer');
    const input = node('textarea', 'split-chat-input');
    input.rows = 2;
    input.maxLength = 200000;
    const composerActions = node('div', 'split-chat-composer-actions');
    const cancelBtn = btn('', '', () => {
      if (!active) return;
      void api('/chat/cancel', { id: active.id }).catch(report);
    }, 'action split-chat-cancel');
    cancelBtn.hidden = true;
    const sendBtn = node('button', 'action split-chat-send');
    sendBtn.type = 'submit';
    sendBtn.append(node('span', '', '↑'));
    composerActions.append(cancelBtn, sendBtn);
    form.append(input, composerActions);

    pane.replaceChildren(header, scroll, stepsBox, approvalsBox, form);

    function nearBottom() {
      return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 64;
    }

    function scrollToBottom() {
      scroll.scrollTop = scroll.scrollHeight - scroll.clientHeight;
    }

    function clearSocket() {
      clearTimeout(reconnectTimer);
      clearInterval(pingTimer);
      reconnectTimer = pingTimer = null;
      const stale = socket;
      socket = null;
      if (stale) {
        try {
          if (stale.readyState === WebSocket.OPEN) stale.send(JSON.stringify({ viewing: false }));
          stale.close();
        } catch {}
      }
    }

    function renderHeader() {
      promoteBtn.title = t(1271);
      promoteBtn.setAttribute('aria-label', t(1271));
      closeBtn.title = t(1272);
      closeBtn.setAttribute('aria-label', t(1272));
      cancelBtn.textContent = t(313);
      input.placeholder = t(307);
      sendBtn.title = t(312);
      sendBtn.setAttribute('aria-label', t(312));
      identity.replaceChildren();
      if (!active) return;
      const title = getTitle?.(active) || active.project || t(39);
      const status = current?.info?.status || active.status || 'idle';
      identity.append(avatar(owner));
      const label = node('span', 'split-chat-title', title);
      label.title = title;
      identity.append(label, activityDot(status));
    }

    function copyBlock(text) {
      return window.TerminalClipboard?.copy(text);
    }

    function renderItem(item) {
      if (item.role === 'boundary') return null;
      const hasText = Boolean(item.text?.trim());
      const titleText = item.title || '';
      if (item.role === 'user' || item.role === 'agent') {
        if (!hasText && !item.files?.length) return null;
        const article = node('article', 'web-message split-chat-message');
        article.dataset.role = item.role;
        const body = node('div', 'web-message-body');
        if (hasText) {
          body.append(window.UtaruChatMarkup ? window.UtaruChatMarkup(item.text, copyBlock, active?.project) : node('p', '', item.text));
        }
        article.append(body);
        return article;
      }
      const details = node('details', 'web-message split-chat-message');
      details.dataset.role = item.role;
      const summary = node('summary', '', titleText || item.role);
      if (item.autoReview) {
        const escalated = item.autoReview.decision === 'escalated';
        const badge = node('span', 'web-autoreview-badge', t(escalated ? 1253 : 1252));
        badge.dataset.decision = escalated ? 'escalated' : 'approved';
        if (item.autoReview.reason) badge.title = item.autoReview.reason;
        summary.append(badge);
      }
      details.append(summary);
      if (hasText) {
        const body = node('div', 'web-message-body');
        body.append(node('pre', '', item.text));
        details.append(body);
      }
      return details;
    }

    function renderTranscript() {
      const follow = nearBottom();
      const rendered = [];
      for (const item of records.values()) {
        const el = renderItem(item);
        if (el) rendered.push(el);
      }
      itemsBox.replaceChildren(...rendered);
      if (follow) scrollToBottom();
    }

    function renderSteps() {
      const steps = Array.isArray(current?.steps) ? current.steps : [];
      if (!steps.length) {
        stepsBox.hidden = true;
        stepsBox.replaceChildren();
        return;
      }
      const done = steps.filter(s => s.status === 'done').length;
      const details = node('details', 'web-steps-details');
      details.append(node('summary', 'web-steps-summary', t(1248, { done, total: steps.length })));
      const ul = node('ul', 'web-steps-list');
      for (const step of steps) {
        const li = node('li', 'web-step-item');
        li.dataset.status = step.status || 'pending';
        const mark = step.status === 'done' ? '✓' : step.status === 'in_progress' ? '●' : step.status === 'failed' ? '×' : '○';
        li.append(node('span', 'web-step-mark', mark), node('span', 'web-step-title', step.title));
        ul.append(li);
      }
      details.append(ul);
      stepsBox.replaceChildren(details);
      stepsBox.hidden = false;
    }

    function renderApprovals() {
      const list = Array.isArray(current?.approvals) ? current.approvals : [];
      if (!list.length) {
        approvalsBox.hidden = true;
        approvalsBox.replaceChildren();
        return;
      }
      approvalsBox.replaceChildren(...list.map(entry => {
        const card = node('div', 'split-approval-card');
        card.append(node('strong', '', entry.title || ''));
        if (entry.text) card.append(node('pre', 'split-approval-text', entry.text));
        const row = node('div', 'split-approval-options');
        for (const opt of entry.options ?? []) {
          row.append(btn(opt.label || opt.id, '', async () => {
            try {
              await api('/chat/answer', { id: active.id, requestId: entry.id, optionId: opt.id });
            } catch (error) { report(error); }
          }, 'action'));
        }
        card.append(row);
        return card;
      }));
      approvalsBox.hidden = false;
    }

    function updateControls() {
      const status = current?.info?.status || active?.status || 'idle';
      const busy = status === 'working' || status === 'waiting';
      cancelBtn.hidden = !busy;
      sendBtn.disabled = sending || !active || !input.value.trim();
    }

    function receive(packet) {
      if (!active || packet.type !== 'web-chat') return;
      if (packet.info || packet.approvals || packet.steps || packet.phase !== undefined) {
        current = { ...current, ...packet };
      }
      if (packet.full) records.clear();
      for (const item of packet.items ?? []) records.set(item.id, item);
      renderHeader();
      if (packet.full || packet.items?.length) renderTranscript();
      renderSteps();
      renderApprovals();
      updateControls();
    }

    function connect(id) {
      clearSocket();
      const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${scheme}//${location.host}/ws/${id}`);
      socket = ws;
      ws.onopen = () => {
        if (socket !== ws || active?.id !== id) return;
        ws.send(JSON.stringify({ viewing: document.visibilityState === 'visible' }));
        pingTimer = setInterval(() => {
          if (socket === ws && ws.readyState === WebSocket.OPEN) {
            try { ws.send(JSON.stringify({ ping: true })); } catch {}
          }
        }, 25_000);
      };
      ws.onmessage = event => {
        if (socket !== ws || active?.id !== id || typeof event.data !== 'string') return;
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'web-chat') receive(msg);
          else if (msg.type === 'web-chat-closed') close();
        } catch {}
      };
      ws.onclose = () => {
        if (socket !== ws || active?.id !== id) return;
        clearInterval(pingTimer);
        pingTimer = null;
        reconnectTimer = setTimeout(() => {
          if (active?.id === id) connect(id);
        }, 1800);
      };
    }

    async function submit() {
      const text = input.value.trim();
      if (!active || sending || !text) return;
      sending = true;
      updateControls();
      try {
        await api('/chat/prompt', { id: active.id, text, files: [], skills: [] });
        input.value = '';
      } catch (error) {
        report(error);
      } finally {
        sending = false;
        updateControls();
        input.focus();
      }
    }

    form.onsubmit = event => {
      event.preventDefault();
      void submit();
    };
    input.addEventListener('input', updateControls);
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        void submit();
      }
    });

    if (resizer) {
      resizer.onpointerdown = event => {
        if (event.button !== 0 || !event.isPrimary) return;
        const scale = getScale?.() || 1;
        drag = { id: event.pointerId, startX: event.clientX, startWidth: pane.getBoundingClientRect().width / scale, scale };
        resizer.setPointerCapture(event.pointerId);
        resizer.classList.add('dragging');
        event.preventDefault();
      };
      resizer.onpointermove = event => {
        if (!drag || event.pointerId !== drag.id) return;
        const parentWidth = (pane.parentElement?.getBoundingClientRect().width || innerWidth) / drag.scale;
        const nextWidth = Math.max(280, Math.min(parentWidth * 0.7, drag.startWidth + (drag.startX - event.clientX) / drag.scale));
        pane.style.flexBasis = `${Math.round(nextWidth)}px`;
      };
      resizer.onlostpointercapture = () => {
        if (!drag) return;
        const width = parseFloat(pane.style.flexBasis);
        if (Number.isFinite(width) && width >= 280) localStorage.setItem('utaru.splitWidth', String(Math.round(width)));
        drag = null;
        resizer.classList.remove('dragging');
      };
    }

    function open(session, sessionOwner) {
      if (!session) return close();
      if (active?.id === session.id) {
        owner = sessionOwner;
        renderHeader();
        return;
      }
      active = session;
      owner = sessionOwner;
      current = { info: session };
      records.clear();
      itemsBox.replaceChildren();
      stepsBox.hidden = true;
      approvalsBox.hidden = true;
      input.value = '';
      pane.hidden = false;
      if (resizer) resizer.hidden = false;
      renderHeader();
      updateControls();
      connect(session.id);
    }

    function close() {
      const had = Boolean(active);
      active = null;
      owner = null;
      current = null;
      records.clear();
      clearSocket();
      pane.hidden = true;
      if (resizer) resizer.hidden = true;
      itemsBox.replaceChildren();
      stepsBox.hidden = true;
      approvalsBox.hidden = true;
      if (had) onClose?.();
    }

    function sync(sessions) {
      if (!active) return;
      const live = sessions?.find(item => item.id === active.id);
      if (!live) return close();
      active = live;
      renderHeader();
    }

    return {
      open,
      close,
      sync,
      sessionId: () => active?.id || null,
      language: () => {
        renderHeader();
        renderSteps();
        if (active) renderTranscript();
      },
    };
  };
})();
