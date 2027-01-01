/* terminal-copy-selection: a drag selects text even while the CLI has mouse reporting on.
   Releasing the button copies the text, clears the highlight, and shows "copied".
   A plain click is replayed through xterm's link and mouse handlers. */
(function () {
  let banner;
  let bannerTimer;

  function legacyCopy(text, term) {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.setAttribute('inputmode', 'none');
    area.setAttribute('aria-hidden', 'true');
    area.dataset.utaruCopyHelper = 'true';
    area.style.position = 'fixed';
    area.style.top = '0';
    area.style.left = '0';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.focus({ preventScroll: true });
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (err) {}
    area.blur();
    area.remove();
    if (term && term.focus) term.focus({ preventScroll: true });
    return ok;
  }

  function copyRawText(text, term) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(
        function () { return true; },
        function () { return legacyCopy(text, term); }
      );
    }
    return Promise.resolve(legacyCopy(text, term));
  }

  function copyText(text, term) {
    if (window.TerminalAuthText && window.TerminalAuthText.textForClipboard) {
      text = window.TerminalAuthText.textForClipboard(text);
    }
    return copyRawText(text, term);
  }

  function localizeNotice() {
    if (banner) banner.textContent = (window.terminalText && window.terminalText(43)) || 'Copied';
  }

  function showCopied(term) {
    const theme = (term && term.options && term.options.theme) || {};
    const background = theme.background || '#141414';
    const foreground = theme.foreground || '#e1e1e1';
    if (!banner) {
      banner = document.createElement('div');
      banner.className = 'clipboard-notice';
      document.body.appendChild(banner);
    }
    localizeNotice();
    banner.style.cssText = [
      'position:fixed',
      'right:16px',
      'bottom:16px',
      'z-index:40',
      'padding:8px 13px',
      'border-radius:5px',
      'border:1px solid ' + foreground,
      'background:' + background,
      'color:' + foreground,
      'font:17px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace',
      'pointer-events:none',
      'opacity:1',
      'transition:opacity .25s linear'
    ].join(';');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(function () {
      if (banner) banner.style.opacity = '0';
    }, 2000);
  }

  function copyAndNotify(text, term) {
    copyText(text, term).then(function (ok) {
      if (!ok) return;
      if (term && term.clearSelection) term.clearSelection();
      showCopied(term);
      if (term && term.focus) term.focus();
    });
  }

  const replayed = new WeakSet();

  function mouseInit(type, x, y, forceSelection, detail, bubbles = true) {
    const option = forceSelection && navigator.platform.startsWith('Mac');
    const event = new MouseEvent(type, {
      bubbles,
      cancelable: true,
      view: window,
      button: 0,
      buttons: type === 'mousedown' ? 1 : 0,
      clientX: x,
      clientY: y,
      shiftKey: forceSelection && !option,
      altKey: option,
      detail: detail || 1
    });
    replayed.add(event);
    return event;
  }

  function attachMouseCopy(term) {
    const root = term.element;
    if (!root || root.__terminalMouseCopy) return;
    const screen = root.querySelector('.xterm-screen');
    if (!screen) return;
    root.__terminalMouseCopy = true;

    screen.addEventListener('mousedown', function (event) {
      if (replayed.has(event)) return;
      if (event.button !== 0 || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
      event.stopImmediatePropagation();
      event.preventDefault();

      const startX = event.clientX;
      const startY = event.clientY;
      const word = event.detail >= 2;
      // Outside mouse reporting, Shift extends an existing selection instead of starting one.
      const force = term.modes.mouseTrackingMode !== 'none';
      let drag = word;
      if (word) root.dispatchEvent(mouseInit('mousedown', startX, startY, force, event.detail));

      function detach() {
        document.removeEventListener('mousemove', move, true);
        document.removeEventListener('mouseup', up, true);
        window.removeEventListener('blur', cancel);
      }

      function cancel() {
        detach();
      }

      function move(ev) {
        if (drag) return;
        if (Math.abs(ev.clientX - startX) + Math.abs(ev.clientY - startY) < 4) return;
        drag = true;
        root.dispatchEvent(mouseInit('mousedown', startX, startY, force, 1));
      }

      function up(ev) {
        if (ev.button !== 0) return;
        detach();
        const link = screen.classList.contains('xterm-cursor-pointer');
        if (!drag) {
          // Replay the press before the real release reaches xterm's link handler.
          screen.dispatchEvent(mouseInit('mousedown', startX, startY, false, 1, !link));
          return;
        }
        if (link && screen.contains(ev.target)) {
          ev.stopPropagation();
          root.dispatchEvent(mouseInit('mouseup', ev.clientX, ev.clientY, false, 1));
        }
        const text = term.getSelection();
        if (text) copyAndNotify(text, term);
      }

      document.addEventListener('mousemove', move, true);
      document.addEventListener('mouseup', up, true);
      window.addEventListener('blur', cancel);
    }, true);
  }

  function attach(term, multiline) {
    const theme = term.options.theme || {};
    if (theme.selectionBackground && !theme.selectionInactiveBackground) {
      term.options.theme = Object.assign({}, theme, {
        selectionInactiveBackground: theme.selectionBackground
      });
    }
    term.attachCustomKeyEventHandler(function (event) {
      const plainCtrl = event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey;
      const plainMeta = event.metaKey && !event.shiftKey && !event.altKey && !event.ctrlKey;
      const pasteKey = event.key === 'v' || event.key === 'V' || event.code === 'KeyV'
        || event.charCode === 22 || event.which === 22;
      if (plainCtrl && pasteKey) {
        // Let the browser insert clipboard text instead of sending Ctrl+V to the CLI.
        return false;
      }
      const copyKey = event.key === 'c' || event.key === 'C' || event.code === 'KeyC'
        || event.charCode === 3 || event.which === 3;
      if ((plainCtrl || plainMeta) && copyKey && term.hasSelection()) {
        if (event.type === 'keydown') copyAndNotify(term.getSelection(), term);
        return false;
      }
      if (multiline && event.key === 'Enter' && event.shiftKey && !event.altKey &&
          !event.ctrlKey && !event.metaKey && !event.isComposing) {
        event.preventDefault();
        if (event.type === 'keydown') term.input('\n', true);
        return false;
      }
      return true;
    });
    if (term.parser && term.parser.registerOscHandler) {
      term.parser.registerOscHandler(52, function (data) {
        const parts = String(data).split(';');
        if (parts.length < 2 || parts[1] === '?') return false;
        try {
          const bytes = Uint8Array.from(atob(parts[1]), function (ch) { return ch.charCodeAt(0); });
          const text = new TextDecoder().decode(bytes);
          if (text) copyRawText(text, term);
        } catch (err) {}
        return true;
      });
    }
    attachMouseCopy(term);
  }

  window.TerminalClipboard = { attach: attach, copy: copyRawText, localizeNotice: localizeNotice };
})();
