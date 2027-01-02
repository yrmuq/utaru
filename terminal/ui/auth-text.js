(function (root) {
  // Join only a URL broken at the end of a line. Prompt words must not become part of the link.
  function isUrlContinuation(token, authFragment) {
    if (!token || /^https?:\/\//i.test(token)) return false;
    if (authFragment) return true;
    if (/[/?&=%]/.test(token)) return true;
    if (!/^[A-Za-z0-9_-]+$/.test(token)) return false;
    if (/[0-9_]/.test(token) && token.length >= 8) return true;
    return token.length >= 24;
  }

  function logicalLines(rows) {
    var logical = [];
    (rows || []).forEach(function (row) {
      if (row.wrapped && logical.length) {
        var last = logical[logical.length - 1];
        last.text += row.text;
        last.rows.push(row);
      } else {
        logical.push({ text: row.text || '', rows: [row] });
      }
    });
    return logical;
  }

  function point(logical, index) {
    var offset = 0;
    var rows = logical.rows;
    for (var i = 0; i < rows.length; i++) {
      var len = rows[i].text.length;
      if (index < offset + len) return { y: rows[i].y, x: index - offset + 1 };
      offset += len;
    }
    var last = rows[rows.length - 1];
    return { y: last.y, x: Math.max(1, last.text.length) };
  }

  function extractUrls(rows) {
    var logical = logicalLines(rows);
    var found = [];
    logical.forEach(function (line, index) {
      var source = line.text;
      var match;
      var re = /https?:\/\/\S*/gi;
      while ((match = re.exec(source))) {
        var part = match[0];
        if (!part) {
          re.lastIndex += 1;
          continue;
        }
        var url = part;
        var endLine = line;
        var endIndex = match.index + part.length - 1;
        var trimmedLength = source.replace(/\s+$/, '').length;
        if (match.index + part.length === trimmedLength) {
          for (var next = index + 1; next < logical.length; next++) {
            var raw = logical[next].text;
            var lead = raw.length - raw.replace(/^\s+/, '').length;
            var token = (raw.slice(lead).match(/^[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+/) || [''])[0];
            var trimmed = raw.replace(/\s+$/, '');
            var sole = lead + token.length === trimmed.length;
            if (!isUrlContinuation(token, sole && isAuthUrl(url))) break;
            url += token;
            endLine = logical[next];
            endIndex = lead + token.length - 1;
            if (lead + token.length < raw.replace(/\s+$/, '').length) break;
          }
        }
        found.push({
          url: url,
          range: { start: point(line, match.index), end: point(endLine, endIndex) }
        });
      }
    });
    return found;
  }

  function isAuthUrl(url) {
    return /[?&]code_challenge=/i.test(url)
      || /[?&]response_type=code\b/i.test(url)
      || /^https:\/\/accounts\.google\.com\//i.test(url)
      || /^https:\/\/accounts\.x\.ai\/oauth2\/device(?:\?|$)/i.test(url)
      || /^https:\/\/auth\.openai\.com\//i.test(url)
      || /^https:\/\/[^/?#]*antigravity\.google\/[^?#]*oauth/i.test(url);
  }

  function authorizationUrl(rows) {
    var best = '';
    var bestRank = -1;
    extractUrls(rows).forEach(function (item) {
      if (!isAuthUrl(item.url)) return;
      var rank = item.url.length;
      if (/[?&]code_challenge=/i.test(item.url)) rank += 100000;
      else if (/[?&]response_type=code\b/i.test(item.url)) rank += 50000;
      else if (/\/device\b/i.test(item.url)) rank += 25000;
      if (rank > bestRank) {
        best = item.url;
        bestRank = rank;
      }
    });
    return best;
  }

  function linksForLine(rows, y) {
    return extractUrls(rows).filter(function (item) {
      return item.range.start.y <= y && y <= item.range.end.y;
    });
  }

  function textForClipboard(text) {
    var source = String(text || '').replace(/\r\n/g, '\n');
    var rows = source.split('\n').map(function (line, index) {
      return { text: line, wrapped: false, y: index + 1 };
    });
    var urls = extractUrls(rows);
    if (urls.length !== 1) return source;
    var url = urls[0].url;
    var leftover = source.replace(/\s+/g, '').split(url).join('');
    if (leftover.length === 0 || (url.length >= 40 && leftover.length <= 40)) return url;
    return source;
  }

  function authorizationCode(text) {
    var compact = String(text || '').replace(/\s+/g, '');
    if (!compact) return '';
    if (/^https?:\/\//i.test(compact)) {
      try {
        var code = new URL(compact).searchParams.get('code');
        if (code) return code;
      } catch (err) {}
    }
    var embedded = compact.match(/[?&#]code=([^&#]+)/);
    if (embedded) {
      try { return decodeURIComponent(embedded[1]); } catch (err) { return embedded[1]; }
    }
    return compact;
  }

  // The sign-in field accepts a code or a callback URL. The login URL is not a code.
  function authorizationEntry(text) {
    var compact = String(text || '').replace(/\s+/g, '');
    if (!compact) return '';
    if (/^https?:\/\//i.test(compact)) {
      if (!/[?&#]code=/.test(compact)) return '';
      var fromUrl = authorizationCode(text);
      if (!fromUrl || /^https?:/i.test(fromUrl)) return '';
      return fromUrl;
    }
    if (!/^[A-Za-z0-9_\-./%]+$/.test(compact) || compact.length < 6 || compact.length > 2048) return '';
    return compact;
  }

  // A paste into the terminal may be a wrapped code or a callback URL. Ordinary text stays as typed.
  function pasteReplacement(text) {
    var raw = String(text || '');
    if (/[ \t]/.test(raw) && !/^https?:\/\//i.test(raw.trim())) return '';
    return authorizationEntry(raw);
  }

  var api = {
    extractUrls: extractUrls,
    isAuthUrl: isAuthUrl,
    authorizationUrl: authorizationUrl,
    linksForLine: linksForLine,
    textForClipboard: textForClipboard,
    authorizationCode: authorizationCode,
    authorizationEntry: authorizationEntry,
    pasteReplacement: pasteReplacement
  };
  root.TerminalAuthText = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
