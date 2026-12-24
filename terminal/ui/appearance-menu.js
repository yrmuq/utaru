'use strict';

window.UtaruAppearanceMenu = function ({ button, menu, position, preview = () => {}, commit, action }) {
  const options = () => [...menu.querySelectorAll('button[data-value]:not(:disabled)')];
  const speakerSvg = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>';

  function select(value) {
    for (const option of options()) {
      const selected = option.dataset.value === value;
      option.setAttribute('aria-checked', String(selected));
      if (selected) {
        button.textContent = option.textContent;
        button.title = option.textContent;
      }
    }
  }

  function render(groups, value) {
    const focused = menu.contains(document.activeElement) ? document.activeElement.dataset.value : undefined;
    const contents = document.createDocumentFragment();
    for (const [label, choices] of groups) {
      if (!choices.length) continue;
      const wrapper = label ? document.createElement('div') : contents;
      if (label) {
        wrapper.className = 'theme-group';
        wrapper.setAttribute('role', 'group');
        wrapper.setAttribute('aria-label', label);
        const heading = document.createElement('div');
        heading.className = 'theme-group-title';
        heading.setAttribute('aria-hidden', 'true');
        heading.textContent = label;
        wrapper.append(heading);
      }
      for (const choice of choices) {
        const [id, name, meta] = choice;
        const option = document.createElement('button');
        option.type = 'button';
        option.dataset.value = id;
        option.setAttribute('role', 'menuitemradio');
        option.textContent = name;
        if (meta?.disabled || meta?.legacy) {
          option.disabled = true;
          option.setAttribute('aria-disabled', 'true');
          if (meta.legacyTitle) option.title = meta.legacyTitle;
        } else {
          option.onpointerenter = event => { if (event.pointerType === 'mouse') preview(id); };
          option.onclick = () => { menu.hidePopover(); commit(id); };
        }
        if (meta?.legacy) {
          const row = document.createElement('div');
          row.className = 'appearance-option-row';
          row.dataset.legacy = 'true';
          const badge = document.createElement('span');
          badge.className = 'appearance-legacy-badge';
          badge.textContent = '!';
          badge.tabIndex = 0;
          badge.setAttribute('role', 'img');
          if (meta.legacyTitle) {
            badge.title = meta.legacyTitle;
            badge.setAttribute('aria-label', meta.legacyTitle);
          }
          row.append(option, badge);
          wrapper.append(row);
        } else if (action && (!action.show || action.show(id))) {
          const row = document.createElement('div');
          row.className = 'appearance-option-row';
          const previewButton = document.createElement('button');
          previewButton.type = 'button';
          previewButton.className = 'icon-btn appearance-preview-sound';
          previewButton.innerHTML = speakerSvg;
          const labelText = typeof action.label === 'function' ? action.label() : (action.label || name);
          previewButton.title = labelText;
          previewButton.setAttribute('aria-label', `${labelText}: ${name}`);
          previewButton.onclick = event => {
            event.stopPropagation();
            action.onClick(id);
          };
          row.append(option, previewButton);
          wrapper.append(row);
        } else {
          wrapper.append(option);
        }
      }
      if (label) contents.append(wrapper);
    }
    menu.replaceChildren(contents);
    select(value);
    if (focused !== undefined) options().find(item => item.dataset.value === focused)?.focus();
    if (menu.matches(':popover-open')) position();
  }

  let syncOpening = false;
  button.addEventListener('click', event => {
    event.preventDefault();
    if (menu.matches(':popover-open')) {
      menu.hidePopover();
      return;
    }
    syncOpening = true;
    menu.style.visibility = 'hidden';
    try {
      menu.showPopover();
      position();
    } finally {
      menu.style.visibility = '';
      syncOpening = false;
    }
    (menu.querySelector('[aria-checked="true"]') ?? options()[0])?.focus({ preventScroll: true });
  });

  menu.addEventListener('pointerleave', event => { if (event.pointerType === 'mouse') preview(null); });
  menu.addEventListener('beforetoggle', event => {
    if (event.newState === 'open' && !syncOpening) menu.style.visibility = 'hidden';
    if (event.newState === 'closed') {
      menu.style.visibility = '';
      preview(null);
    }
  });
  menu.addEventListener('toggle', event => {
    button.setAttribute('aria-expanded', String(event.newState === 'open'));
    if (event.newState !== 'open') return;
    position();
    menu.style.visibility = '';
    if (!menu.contains(document.activeElement)) {
      (menu.querySelector('[aria-checked="true"]') ?? options()[0])?.focus({ preventScroll: true });
    }
  });
  menu.addEventListener('keydown', event => {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const items = options();
    if (!items.length) return;
    const active = items.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
      (active + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
    event.preventDefault();
    items[next].focus();
    preview(items[next].dataset.value);
  });
  return { render, select };
};
