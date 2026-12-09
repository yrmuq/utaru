'use strict';

(() => {
  const sampleImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAD1ElEQVR42g3MkcLuIACA4XNJPwwGg8FgMAiCIAiCIAiCIAiCIBgMBoPBYDB8L/B8zwU8//4Eg2AUTIJZsAhWwSYQAilQAi0wAitwAi8IgihIgiwogipogi749ycZJKNkksySRbJKNomQSImSaImRWImTeEmQREmSZEmRVEmTdPmLFINiVEyKWbEoVsWmEAqpUAqtMAqrcAqvCIqoSIqsKIqqaIqufpFm0IyaSTNrFs2q2TRCIzVKozVGYzVO4zVBEzVJkzVFUzVN0/UvMgyG0TAZZsNiWA2bQRikQRm0wRiswRm8IRiiIRmyoRiqoRm6+UWWwTJaJstsWSyrZbMIi7Qoi7YYi7U4i7cES7QkS7YUS7U0S7e/yDE4RsfkmB2LY3VsDuGQDuXQDuOwDufwjuCIjuTIjuKojubo7hd5Bs/omTyzZ/Gsns0jPNKjPNpjPNbjPN4TPNGTPNlTPNXTPN3/osAQGANTYA4sgTWwBURABlRAB0zABlzAB0IgBlIgB0qgBlqgh18UGSJjZIrMkSWyRraIiMiIiuiIidiIi/hIiMRIiuRIidRIi/T4ixJDYkxMiTmxJNbElhAJmVAJnTAJm3AJnwiJmEiJnCiJmmiJnn5RZsiMmSkzZ5bMmtkyIiMzKqMzJmMzLuMzIRMzKZMzJVMzLdPzLyoMhbEwFebCUlgLW0EUZEEVdMEUbMEVfCEUYiEVcqEUaqEVevlFlaEyVqbKXFkqa2WriIqsqIqumIqtuIqvhEqspEqulEqttEqvv6gxNMbG1JgbS2NtbA3RkA3V0A3TsA3X8I3QiI3UyI3SqI3W6O0XdYbO2Jk6c2fprJ2tIzqyozq6Yzq24zq+Ezqxkzq5Uzq10zq9/6KdYWfcmXbmnWVn3dl2xI7cUTt6x+zYHbfjd8JO3Ek7eafs1J220/dfdDAcjAfTwXywHKwH24E4kAfqQB+YA3vgDvxBOIgH6SAflIN60A768YtOhpPxZDqZT5aT9WQ7ESfyRJ3oE3NiT9yJPwkn8SSd5JNyUk/aST9/0cVwMV5MF/PFcrFebBfiQl6oC31hLuyFu/AX4SJepIt8US7qRbvo1y+6GW7Gm+lmvllu1pvtRtzIG3Wjb8yNvXE3/ibcxJt0k2/KTb1pN/3+RQ/Dw/gwPcwPy8P6sD2IB/mgHvSDebAP7sE/hIf4kB7yQ3moD+2hP7/oZXgZX6aX+WV5WV+2F/EiX9SLfjEv9sW9+JfwEl/SS34pL/WlvfT3F30MH+PH9DF/LB/rx/YhPuSH+tAf5sN+uA//ET7iR/rIH+WjfrSP/vEfm0GELqNGd70AAAAASUVORK5CYII=';
  const story = [
    ['user', 440, undefined, undefined, undefined, [{ type: 'image', url: sampleImage, name: 'preview.png' }, 'notes.txt']],
    ['agent', 441],
    ['thought', 442],
    ['tool', 443, 463, 'failed'],
    ['agent', 444],
    ['user', 445], ['user', 446], ['user', 447], ['user', 448],
    ['agent', 449],
    ['thought', 450],
    ['tool', 451, 464, 'completed'],
    ['thought', 452],
    ['tool', 453, 465, 'completed'],
    ['tool', 468, 467, 'completed', true],
    ['user', 454], ['user', 455],
    ['thought', 456],
    ['tool', 457, 466, 'completed'],
    ['plan', 462],
    ['native', null, '/status'],
    ['error', 469],
    ['user', 458], ['user', 459], ['user', 460],
    ['agent', 461],
  ];

  window.UtaruThemeDemo = function ({ t, receive }) {
    const info = { id: 'theme-demo', profile: 'theme-demo', chat: 'json', mode: 'resume', view: 'utaru', status: 'idle' };
    const settings = {
      history: true,
      commands: ['compact', 'status'],
      attachments: { text: true, image: true },
      mode: {
        current: 'auto-review',
        values: ['ask', 'auto-review', 'accept-edits', 'plan', 'never'].map(id => ({ id, label: id })),
      },
      model: { current: 'demo', values: [{ id: 'demo', label: t(433) }] },
      effort: { current: 'medium', values: ['low', 'medium', 'high'].map(id => ({ id, label: id })) },
    };
    const messages = [];
    const started = Date.now() - 13 * 60_000;
    let task, timer, next = 0, approvalActive = true;
    const approvals = () => (approvalActive ? [{
      id: 'demo-approval',
      title: t(570),
      text: t(571),
      options: [
        { id: 'allow', label: 'allow' },
        { id: 'allow-session', label: 'allow for session' },
        { id: 'deny', label: 'deny' },
      ],
    }, {
      id: 'demo-vault-approval',
      tone: 'vault',
      title: 'SSH · prod',
      text: 'uptime',
      options: [
        { id: 'allow', label: 'allow', kind: 'allow_once' },
        { id: 'always', label: 'always allow', kind: 'allow_always' },
        { id: 'deny', label: 'deny', kind: 'reject_once' },
      ],
    }] : []);
    const packet = payload => receive({ type: 'web-chat', info: { ...info }, settings, approvals: approvals(), ...payload });
    const text = id => (id ? t(id).replaceAll('\\n', '\n') : '');

    function show() {
      settings.model.values[0].label = t(433);
      const items = story.map(([role, id, label, status, warning, files], index) => ({
        id: 'demo-' + index,
        role,
        text: text(id),
        title: typeof label === 'number' ? t(label) : label,
        status,
        ...(warning && { warning: true }),
        ...(files && { files }),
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
      } else if (action === 'answer') {
        approvalActive = false;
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
