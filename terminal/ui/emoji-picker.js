'use strict';

(function () {
  const categories = [
    { id: 0, icon: '😀', ru: 'Смайлы', en: 'Smileys' },
    { id: 1, icon: '👋', ru: 'Люди', en: 'People' },
    { id: 3, icon: '🌿', ru: 'Природа', en: 'Nature' },
    { id: 4, icon: '🍕', ru: 'Еда', en: 'Food' },
    { id: 5, icon: '✈️', ru: 'Места', en: 'Travel' },
    { id: 6, icon: '⚽', ru: 'Занятия', en: 'Activities' },
    { id: 7, icon: '💡', ru: 'Предметы', en: 'Objects' },
    { id: 8, icon: '❤️', ru: 'Символы', en: 'Symbols' },
    { id: 9, icon: '🚩', ru: 'Флаги', en: 'Flags' },
  ];
  const categoryIds = new Set(categories.map(c => c.id));
  const hiddenFelines = new Set(['😺', '😸', '😹', '😻', '😼', '😽', '🙀', '😿', '😾', '🐱', '🐈', '🐈‍⬛', '🦁', '🐯', '🐅', '🐆']);
  const felineDescPattern = /\b(cat|cats|kitten|kitty|lion|tiger|leopard|panther|jaguar|cheetah|puma|lynx|cougar|bobcat|ocelot|feline)\b/i;
  let catalogPromise = null;

  function isHiddenFeline(emoji, group, enLabel) {
    if (hiddenFelines.has(emoji)) return true;
    return (group === 0 || group === 3) && felineDescPattern.test(String(enLabel || ''));
  }

  function norm(text) {
    return String(text || '').toLowerCase().replace(/ё/g, 'е');
  }

  function loadCatalog() {
    if (catalogPromise) return catalogPromise;
    catalogPromise = Promise.all([
      fetch('/vendor/emoji-en.json', { credentials: 'same-origin' }).then(r => (r.ok ? r.json() : [])),
      fetch('/vendor/emoji-ru.json', { credentials: 'same-origin' }).then(r => (r.ok ? r.json() : [])).catch(() => []),
    ]).then(([enList, ruList]) => {
      const ruByHex = new Map();
      for (const item of Array.isArray(ruList) ? ruList : []) {
        if (item?.hexcode) ruByHex.set(item.hexcode, item);
      }
      const entries = [];
      const seen = new Set();
      for (const item of Array.isArray(enList) ? enList : []) {
        if (!item?.emoji || item.group === undefined || item.group === 2) continue;
        if (isHiddenFeline(item.emoji, item.group, item.label)) continue;
        if (seen.has(item.emoji)) continue;
        seen.add(item.emoji);
        const ru = ruByHex.get(item.hexcode);
        const groupId = categoryIds.has(item.group) ? item.group : 8;
        const parts = [
          item.emoji,
          item.label || '',
          ...(Array.isArray(item.tags) ? item.tags : []),
          ru?.label || '',
          ...(Array.isArray(ru?.tags) ? ru.tags : []),
        ];
        entries.push({
          emoji: item.emoji,
          groupId,
          search: norm(parts.join(' ')),
        });
      }
      return entries;
    }).catch(() => {
      catalogPromise = null;
      return [];
    });
    return catalogPromise;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function open({ current = null, language = 'en', onSelect = () => {} } = {}) {
    const isRu = String(language || '').toLowerCase().startsWith('ru');
    const dialog = el('dialog', 'emoji-picker-dialog');
    const header = el('div', 'emoji-picker-header');
    const title = el('h3', 'emoji-picker-title', isRu ? 'Выбор эмодзи' : 'Choose emoji');
    const actions = el('div', 'emoji-picker-header-actions');

    const close = () => {
      if (dialog.open) dialog.close();
      dialog.remove();
    };

    if (current) {
      const clearBtn = el('button', 'action danger emoji-picker-clear', isRu ? 'Убрать' : 'Clear');
      clearBtn.type = 'button';
      clearBtn.onclick = () => { onSelect(null); close(); };
      actions.append(clearBtn);
    }

    const closeBtn = el('button', 'icon-btn emoji-picker-close', '×');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', isRu ? 'Закрыть' : 'Close');
    closeBtn.onclick = close;
    actions.append(closeBtn);
    header.append(title, actions);

    const search = el('input', 'emoji-picker-search');
    search.type = 'search';
    search.placeholder = isRu ? 'Поиск эмодзи…' : 'Search emoji…';
    search.autocomplete = 'off';

    const tabs = el('div', 'emoji-picker-tabs');
    const catLabel = el('div', 'emoji-picker-cat-label', isRu ? categories[0].ru : categories[0].en);
    const pager = el('div', 'emoji-picker-pager');
    const results = el('div', 'emoji-picker-grid emoji-picker-results');
    results.hidden = true;
    const status = el('div', 'emoji-picker-empty', isRu ? 'Загрузка…' : 'Loading…');

    const tabButtons = [];
    let activeIdx = 0;

    function setActiveTab(idx, scrollPager) {
      activeIdx = Math.max(0, Math.min(categories.length - 1, idx));
      tabButtons.forEach((btn, i) => btn.classList.toggle('active', i === activeIdx));
      catLabel.textContent = isRu ? categories[activeIdx].ru : categories[activeIdx].en;
      tabButtons[activeIdx]?.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
      if (scrollPager && pager.clientWidth > 0) {
        pager.scrollTo({ left: activeIdx * pager.clientWidth, behavior: 'smooth' });
      }
    }

    categories.forEach((cat, idx) => {
      const btn = el('button', 'emoji-picker-tab', cat.icon);
      btn.type = 'button';
      btn.title = isRu ? cat.ru : cat.en;
      if (idx === 0) btn.classList.add('active');
      btn.onclick = () => setActiveTab(idx, true);
      tabButtons.push(btn);
      tabs.append(btn);
    });

    let scrollTimer = null;
    pager.addEventListener('scroll', () => {
      if (!pager.clientWidth) return;
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => {
        const idx = Math.round(pager.scrollLeft / pager.clientWidth);
        if (idx !== activeIdx) setActiveTab(idx, false);
      }, 60);
    }, { passive: true });

    function makeEmojiBtn(emoji) {
      const btn = el('button', 'emoji-picker-cell', emoji);
      btn.type = 'button';
      if (emoji === current) btn.classList.add('current');
      btn.onclick = () => { onSelect(emoji); close(); };
      return btn;
    }

    let loadedEntries = [];
    function renderSearch() {
      const q = norm(search.value.trim());
      if (!q) {
        results.hidden = true;
        tabs.hidden = false;
        catLabel.hidden = false;
        pager.hidden = false;
        status.hidden = true;
        return;
      }
      tabs.hidden = true;
      catLabel.hidden = true;
      pager.hidden = true;
      const tokens = q.split(/\s+/).filter(Boolean);
      const matched = loadedEntries.filter(entry => tokens.every(tok => entry.search.includes(tok)));
      results.replaceChildren(...matched.slice(0, 240).map(entry => makeEmojiBtn(entry.emoji)));
      if (!matched.length) {
        results.hidden = true;
        status.textContent = isRu ? 'Ничего не найдено' : 'No emojis found';
        status.hidden = false;
      } else {
        status.hidden = true;
        results.hidden = false;
      }
    }

    search.addEventListener('input', renderSearch);
    dialog.addEventListener('click', event => {
      if (event.target === dialog) close();
    });
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      close();
    });

    dialog.append(header, search, tabs, catLabel, pager, results, status);
    document.body.append(dialog);
    dialog.showModal();
    search.focus();

    void loadCatalog().then(entries => {
      loadedEntries = entries;
      const byGroup = new Map(categories.map(c => [c.id, []]));
      for (const entry of entries) {
        byGroup.get(entry.groupId)?.push(entry);
      }
      pager.replaceChildren(...categories.map(cat => {
        const page = el('div', 'emoji-picker-page');
        const grid = el('div', 'emoji-picker-grid');
        for (const entry of byGroup.get(cat.id) || []) {
          grid.append(makeEmojiBtn(entry.emoji));
        }
        page.append(grid);
        return page;
      }));
      status.hidden = true;
      if (search.value.trim()) renderSearch();
    });
  }

  window.UtaruEmojiPicker = { open, loadCatalog };
})();
