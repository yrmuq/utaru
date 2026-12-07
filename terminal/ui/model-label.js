(function () {
  function capitalize(word) {
    if (!word) return '';
    if (word === word.toUpperCase() && word.length <= 3) return word;
    return word[0].toUpperCase() + word.slice(1);
  }

  function titleWords(text) {
    return text.split(/[\s_-]+/).filter(Boolean).map(capitalize).join(' ');
  }

  globalThis.UtaruModelLabel = function formatModelLabel(raw) {
    if (typeof raw !== 'string') return '';
    const text = raw.trim();
    if (!text) return '';
    const vendor = /^(gemini|gpt|claude)[\s_-]+(.+)$/i.exec(text);
    if (!vendor) return text;
    const rest = vendor[2].trim();
    const versionFirst = /^(\d+(?:[.-]\d+)*)[\s_-]+(.+)$/.exec(rest);
    if (versionFirst) {
      const version = versionFirst[1].replaceAll('-', '.');
      const words = titleWords(versionFirst[2]);
      return words ? `${words} ${version}` : text;
    }
    const wordsFirst = /^([a-z][a-z\s_-]*?)[\s_-]+(\d+(?:[.-]\d+)*)$/i.exec(rest);
    if (wordsFirst) {
      const words = titleWords(wordsFirst[1]);
      const version = wordsFirst[2].replaceAll('-', '.');
      return words ? `${words} ${version}` : text;
    }
    if (/^\d+(?:[.-]\d+)*$/.test(rest)) {
      const prefix = vendor[1].toLowerCase() === 'gpt' ? 'GPT' : capitalize(vendor[1]);
      return `${prefix} ${rest.replaceAll('-', '.')}`;
    }
    return titleWords(rest) || text;
  };
})();
