'use strict';

(function (root) {
  function cells(line) {
    const parts = line?.trim().match(/\\[|\\]|\x60[^\x60]+\x60|\||[^\x60|\\]+|[\x60\\]/g) ?? [];
    if (!parts.includes('|')) return null;
    const values = [''];
    for (const part of parts) {
      if (part === '|') values.push('');
      else values[values.length - 1] += part.replace(/\\([|\\])/g, '$1');
    }
    if (parts[0] === '|') values.shift();
    if (parts.at(-1) === '|') values.pop();
    return values.map(value => value.trim());
  }

  function read(lines, start) {
    const headers = cells(lines[start]);
    const marks = cells(lines[start + 1]);
    if (!headers?.length || marks?.length !== headers.length || !marks.every(mark => /^:?-+:?$/.test(mark))) return null;
    const alignment = marks.map(mark => mark.endsWith(':') ? (mark.startsWith(':') ? 'center' : 'right') : 'left');
    const rows = [];
    let end = start + 2;
    while (end < lines.length) {
      const values = cells(lines[end]);
      if (!values) break;
      rows.push(headers.map((_, column) => values[column] ?? ''));
      end++;
    }
    return { headers, alignment, rows, end };
  }

  root.UtaruChatTable = { read };
})(globalThis);
