'use strict';

window.UtaruAppearanceMenu = function ({ button, menu, position, preview, commit }) {
  const options = () => [...menu.querySelectorAll('button[data-value]')];

  function select(value) {
    for (const option of options()) {
      const selected = option.dataset.value === value;
      option.setAttribute('aria-checked', String(selected));
      if (selected) button.textContent = option.textContent;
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
      for (const [id, name] of choices) {
        const option = document.createElement('button');
        option.type = 'button';
        option.dataset.value = id;
        option.setAttribute('role', 'menuitemradio');
        option.textContent = name;
        option.onpointerenter = event => { if (event.pointerType === 'mouse') preview(id); };
        option.onclick = () => { menu.hidePopover(); commit(id); };
        wrapper.append(option);
      }
      if (label) contents.append(wrapper);
    }
    menu.replaceChildren(contents);
    select(value);
    if (focused !== undefined) options().find(item => item.dataset.value === focused)?.focus();
    if (menu.matches(':popover-open')) position();
  }

  menu.addEventListener('pointerleave', event => { if (event.pointerType === 'mouse') preview(null); });
  menu.addEventListener('beforetoggle', event => {
    if (event.newState === 'closed') preview(null);
  });
  menu.addEventListener('toggle', event => {
    if (event.newState !== 'open') return;
    position();
    (menu.querySelector('[aria-checked="true"]') ?? options()[0])?.focus();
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
