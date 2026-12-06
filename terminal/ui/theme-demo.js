'use strict';

(() => {
  const story = [
    ['user', 440], ['agent', 441], ['thought', 442], ['tool', 443, 463, 'failed'], ['agent', 444],
    ['user', 445], ['user', 446], ['user', 447], ['user', 448], ['agent', 449],
    ['thought', 450], ['tool', 451, 464, 'completed'], ['thought', 452], ['tool', 453, 465, 'completed'],
    ['user', 454], ['user', 455], ['thought', 456], ['tool', 457, 466, 'completed'],
    ['user', 458], ['user', 459], ['user', 460], ['agent', 461],
  ];

  window.UtaruThemeDemo = function ({ t, receive }) {
    const info = { id: 'theme-demo', profile: 'theme-demo', chat: 'json', mode: 'resume', view: 'utaru', status: 'idle' };
    const settings = { commands: ['compact'], attachments: { text: true, image: true },
      model: { current: 'demo', values: [{ id: 'demo', label: t(433) }] },
      effort: { current: 'medium', values: ['low', 'medium', 'high'].map(id => ({ id, label: id })) } };
    const messages = [];
    const started = Date.now() - 13 * 60_000;
    let task, timer, next = 0;
    const packet = payload => receive({ type: 'web-chat', info: { ...info }, settings, approvals: [], ...payload });
    const text = id => t(id).replaceAll('\\n', '\n');

    function show() {
      settings.model.values[0].label = t(433);
      const items = story.map(([role, id, label, status], index) => ({
        id: 'demo-' + id, role, text: text(id), title: label ? t(label) : undefined, status,
        sentAt: role === 'user' ? started + index * 35_000 : undefined,
        ...(id === 461 && { final: true, durationMs: 91_000 }),
      }));
      packet({ full: true, items: items.concat(messages.map(item => ({
        ...item, text: item.textId ? t(item.textId) : item.text,
      }))), taskElapsedMs: task ? Date.now() - task.started : null });
    }

    function finish(cancelled) {
      if (!task) return;
      clearTimeout(timer);
      const durationMs = Date.now() - task.started;
      const item = !cancelled && { id: task.id + '-reply', role: 'agent', textId: 434, text: t(434), final: true, durationMs };
      task = undefined;
      info.status = 'idle';
      if (item) messages.push(item);
      packet({ taskElapsedMs: durationMs, items: item ? [item] : [] });
    }

    function act(action, payload) {
      if (action === 'settings') {
        const option = settings[payload.kind];
        if (option?.values.some(value => value.id === payload.value)) option.current = payload.value;
        packet({});
      } else if (action === 'cancel') {
        finish(true);
      } else if (action === 'prompt' || action === 'command') {
        const item = { id: 'demo-interaction-' + ++next, role: 'user', text: payload.text, sentAt: Date.now(),
          files: payload.files?.map(file => file.name) };
        messages.push(item);
        task = { id: item.id, started: Date.now() };
        info.status = 'working';
        packet({ items: [item], taskElapsedMs: 0 });
        timer = setTimeout(() => finish(false), 1200);
      }
      return true;
    }

    return { info, show, act, close: () => clearTimeout(timer) };
  };
})();
