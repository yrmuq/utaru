(function (root) {
  function placeholders(text) {
    return (String(text || '').match(/\{[A-Za-z0-9_]+\}/g) || []).sort().join('\n');
  }

  function parseCatalog(text) {
    const catalog = { code: '', name: '', entries: {} };
    String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).forEach(function (line) {
      const trimmed = line.trim();
      if (!trimmed) return;
      if (trimmed.charAt(0) === ';') {
        const code = trimmed.match(/^;\s*code\s*=\s*(.+)$/i);
        const name = trimmed.match(/^;\s*name\s*=\s*(.+)$/i);
        if (code) catalog.code = code[1].trim();
        if (name) catalog.name = name[1].trim();
        return;
      }
      const match = trimmed.match(/^(\d+)\s*=\s*(.*?)\s*=\s*(.*)$/);
      if (!match) return;
      catalog.entries[match[1]] = { en: match[2], text: match[3] };
    });
    return catalog;
  }

  function translate(catalog, id, vars) {
    const entry = catalog && catalog.entries && catalog.entries[String(id)];
    if (!entry) return '';
    let text = entry.text;
    if (!text || placeholders(text) !== placeholders(entry.en)) text = entry.en;
    if (vars) {
      Object.keys(vars).forEach(function (key) {
        text = text.split('{' + key + '}').join(String(vars[key]));
      });
    }
    return text;
  }

  function errorId(code) {
    const number = /^UTR-([0-9]{3})$/.exec(code)?.[1];
    if (!number) return null;
    if (+number >= 702 && +number <= 708) return 1826 + Number(number) - 702;
    if (number === '709') return 1835;
    if (number === '700' || number === '701') return 1836 + Number(number) - 700;
    if (+number >= 710 && +number <= 713) return 1838 + Number(number) - 710;
    if (number === '681') return 1430;
    if (number === '682') return 1431;
    if (+number >= 600 && +number < 700) return 1000 + Number(number);
    const scheduled = { 255: 757, 256: 758, 257: 759, 258: 760 };
    return scheduled[number] ?? 100 + Number(number);
  }

  const api = { parseCatalog, translate, placeholders, errorId };
  root.TerminalI18n = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
