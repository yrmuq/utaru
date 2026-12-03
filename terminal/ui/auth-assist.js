/* Shown only while an OAuth URL is in the terminal. Wording from agy is ignored. */
(function () {
  var terms = [];

  function label(id, fallback) {
    var value = window.terminalText && window.terminalText(id);
    return value || fallback;
  }

  function copyText(text, term) {
    if (window.TerminalClipboard && window.TerminalClipboard.copy) {
      return window.TerminalClipboard.copy(text, term);
    }
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return false; });
    }
    return Promise.resolve(false);
  }

  function openUrl(url) {
    var target;
    try { target = new URL(url); } catch { return; }
    if (target.protocol === 'https:' || target.protocol === 'http:') {
      window.open(target.href, '_blank', 'noopener,noreferrer');
    }
  }

  function sendCode(term, code) {
    var previous = term.options.ignoreBracketedPasteMode;
    term.options.ignoreBracketedPasteMode = true;
    try {
      term.paste(code + '\r');
    } finally {
      term.options.ignoreBracketedPasteMode = previous;
    }
    term.focus();
  }

  function rowsBetween(term, start, end) {
    var buffer = term.buffer.active;
    var rows = [];
    for (var i = start; i <= end; i++) {
      var line = buffer.getLine(i);
      if (!line) continue;
      rows.push({ text: line.translateToString(true), wrapped: !!line.isWrapped, y: i + 1 });
    }
    return rows;
  }

  function tailRows(term) {
    var last = term.buffer.active.length - 1;
    if (last < 0) return [];
    return rowsBetween(term, Math.max(0, last - 199), last);
  }

  function register(term) {
    if (!term || term.__authLinks || !term.registerLinkProvider) return;
    term.__authLinks = true;
    term.options.linkHandler = { activate: function (event, url) { openUrl(url); } };
    term.registerLinkProvider({
      provideLinks: function (y, callback) {
        var api = window.TerminalAuthText;
        if (!api) {
          callback(undefined);
          return;
        }
        var last = term.buffer.active.length - 1;
        var center = y - 1;
        var links = api.linksForLine(rowsBetween(term, Math.max(0, center - 80), Math.min(last, center + 80)), y);
        callback(links.map(function (link) {
          return {
            range: link.range,
            text: link.url,
            activate: function () { openUrl(link.url); }
          };
        }));
      }
    });
  }

  function attach(term) {
    register(term);
    var root = term.element;
    var wrap = root && root.parentElement;
    if (!wrap || wrap.querySelector('.auth-bar')) return;
    var bar = document.createElement('form');
    bar.className = 'auth-bar';
    bar.hidden = true;
    bar.innerHTML = [
      '<button type="button" data-act="copy"></button>',
      '<button type="button" data-act="open"></button>',
      '<input type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done" />',
      '<button type="submit" data-act="insert"></button>',
      '<button type="button" class="auth-dismiss" data-act="dismiss">&times;</button>'
    ].join('');
    wrap.appendChild(bar);
    var copyBtn = bar.querySelector('[data-act="copy"]');
    var openBtn = bar.querySelector('[data-act="open"]');
    var insertBtn = bar.querySelector('[data-act="insert"]');
    var dismissBtn = bar.querySelector('[data-act="dismiss"]');
    var input = bar.querySelector('input');
    var currentUrl = '';
    var dismissedUrl = '';
    var copying = false;
    var copiedTimer;

    function paint() {
      if (!copying) copyBtn.textContent = label(23, 'Copy link');
      openBtn.textContent = label(24, 'Open link');
      insertBtn.textContent = label(26, 'Insert');
      dismissBtn.title = label(27, 'Dismiss');
      dismissBtn.setAttribute('aria-label', dismissBtn.title);
      if (document.activeElement !== input) input.placeholder = label(25, 'Authorization code');
    }

    function dismiss() {
      dismissedUrl = currentUrl;
      bar.hidden = true;
      term.focus();
    }

    function scan() {
      var api = window.TerminalAuthText;
      // shortcut: bar requires an OAuth URL, upgrade if agy switches to a code with no link
      currentUrl = api ? api.authorizationUrl(tailRows(term)) : '';
      if (!currentUrl) {
        dismissedUrl = '';
        bar.hidden = true;
        return;
      }
      if (currentUrl === dismissedUrl) {
        bar.hidden = true;
        return;
      }
      bar.hidden = false;
      paint();
    }

    var timer;
    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(scan, 150);
    }

    copyBtn.addEventListener('click', function () {
      if (!currentUrl) return;
      var targetUrl = currentUrl;
      copyText(targetUrl, term).then(function (ok) {
        if (!ok || currentUrl !== targetUrl) return;
        copying = true;
        copyBtn.textContent = label(43, 'Copied');
        clearTimeout(copiedTimer);
        copiedTimer = setTimeout(function () {
          copying = false;
          paint();
        }, 1500);
      });
    });
    openBtn.addEventListener('click', function () {
      if (currentUrl) openUrl(currentUrl);
    });
    dismissBtn.addEventListener('click', dismiss);
    bar.addEventListener('submit', function (event) {
      event.preventDefault();
      var api = window.TerminalAuthText;
      var code = api ? api.authorizationEntry(input.value) : '';
      if (!code) return;
      sendCode(term, code);
      input.value = '';
      dismiss();
    });
    root.addEventListener('paste', function (event) {
      if (bar.hidden) return;
      var data = event.clipboardData;
      var text = data ? data.getData('text/plain') : '';
      var api = window.TerminalAuthText;
      var code = api && text ? api.pasteReplacement(text) : '';
      if (!code) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      sendCode(term, code);
      dismiss();
    }, true);

    if (term.onWriteParsed) term.onWriteParsed(schedule);
    term.__authScan = scan;
    if (terms.indexOf(term) === -1) terms.push(term);
    schedule();
  }

  function refresh() {
    terms.forEach(function (term) {
      if (term.__authScan) term.__authScan();
    });
  }

  function install() {
    if (typeof Terminal === 'undefined' || !Terminal.prototype) return false;
    var original = Terminal.prototype.open;
    if (original.__authBar) return true;
    function wrappedOpen() {
      var result = original.apply(this, arguments);
      attach(this);
      return result;
    }
    wrappedOpen.__authBar = true;
    Terminal.prototype.open = wrappedOpen;
    var dispose = Terminal.prototype.dispose;
    Terminal.prototype.dispose = function () {
      var index = terms.indexOf(this);
      if (index !== -1) terms.splice(index, 1);
      return dispose.apply(this, arguments);
    };
    return true;
  }

  window.TerminalAuth = { register: register, refresh: refresh };
  if (!install()) {
    var timer = setInterval(function () {
      if (install()) clearInterval(timer);
    }, 20);
  }
})();
