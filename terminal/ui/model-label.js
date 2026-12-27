(function () {
  const effortOrder = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
  const versionOrder = new Intl.Collator('en', { numeric: true });
  const weakTier2 = /\b(?:nano|lite|mini|micro|haiku)\b/i;
  const weakTier1 = /\b(?:flash|fast|spark)\b/i;
  const strongTier1 = /\b(?:pro|plus)\b/i;
  const strongTier2 = /\b(?:opus|max|ultra|hydrogen)\b/i;

  function capitalize(word) {
    if (!word) return '';
    if (word === word.toUpperCase() && word.length <= 3) return word;
    return word[0].toUpperCase() + word.slice(1);
  }

  function titleWords(text) {
    return text.split(/[\s_-]+/).filter(Boolean).map(capitalize).join(' ');
  }

  function formatModelLabel(raw) {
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
  }

  function modelTier(text) {
    let score = 0;
    if (weakTier2.test(text)) score -= 2;
    else if (weakTier1.test(text)) score -= 1;
    if (strongTier2.test(text)) score += 2;
    else if (strongTier1.test(text)) score += 1;
    return score;
  }

  function modelVersion(text) {
    return /\b(\d+(?:\.\d+)*)\b/.exec(text)?.[1] ?? '';
  }

  function isHiddenModel(entry) {
    return /orchestrator/i.test(String(entry?.id ?? '')) || /orchestrator/i.test(String(entry?.label ?? ''));
  }

  function sortModels(models) {
    return models.filter(entry => !isHiddenModel(entry)).map((entry, index) => {
      const formatted = formatModelLabel(entry.label || entry.id);
      const source = `${formatted} ${entry.id ?? ''}`;
      return {
        entry,
        index,
        tier: modelTier(source),
        version: modelVersion(formatted) || modelVersion(String(entry.id ?? '').replaceAll('-', '.')),
      };
    }).sort((a, b) => (b.tier - a.tier) ||
      versionOrder.compare(b.version, a.version) ||
      (a.index - b.index))
      .map(item => item.entry);
  }

  function sortEfforts(efforts) {
    return efforts.map((entry, index) => {
      const rank = effortOrder.indexOf(entry.id);
      return { entry, index, rank: rank === -1 ? -1 : rank };
    }).sort((a, b) => (b.rank - a.rank) || (a.index - b.index))
      .map(item => item.entry);
  }

  globalThis.UtaruModelLabel = formatModelLabel;
  globalThis.UtaruSortModels = sortModels;
  globalThis.UtaruSortEfforts = sortEfforts;
})();
