'use strict';

/* Utaru unified UI design behaviors (Menu 6.1, Switch 4.12 glide, Tabs 7 dock, Slider 3.1.1) */
(() => {
  const CHEVRON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  const selectValueDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  const rangeValueDesc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  const openMenus = new Set();

  /* -----------------------------------------------------------------------
     1. Switch 4.12 liquid stretchy glide on every UI checkbox toggle
     ----------------------------------------------------------------------- */
  document.addEventListener('change', event => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.type !== 'checkbox') return;
    if (target.closest('.web-message-body') || target.hasAttribute('data-native-checkbox')) return;
    clearTimeout(target._uiGlideTimer);
    target.classList.add('ui-gliding');
    target._uiGlideTimer = setTimeout(() => target.classList.remove('ui-gliding'), 115);
  }, true);

  /* -----------------------------------------------------------------------
     2. Menu 6.1 (Soft Pill Compact) progressive enhancement for <select>
     ----------------------------------------------------------------------- */
  function positionMenu(trigger, list) {
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const scale = list.currentCSSZoom || Number.parseFloat(getComputedStyle(list.parentElement).zoom) || 1;
    const margin = 8;
    const available = (vw - 2 * margin) / scale;
    list.style.minWidth = `${Math.min(available, rect.width / scale)}px`;
    list.style.maxWidth = `${Math.min(320, available)}px`;
    list.style.maxHeight = `${Math.min(320, vh * 0.6 / scale)}px`;
    list.style.left = '0px';
    list.style.top = '0px';
    const listRect = list.getBoundingClientRect();
    const spaceBelow = vh - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const top = (spaceBelow >= listRect.height || spaceBelow >= spaceAbove)
      ? Math.min(vh - listRect.height - margin, rect.bottom + 6)
      : Math.max(margin, rect.top - listRect.height - 6);
    const preferredLeft = rect.left + rect.width > vw - margin
      ? rect.right - listRect.width
      : rect.left;
    const left = Math.max(margin, Math.min(preferredLeft, vw - listRect.width - margin));
    list.dataset.from = top < rect.top ? 'bottom' : 'top';
    list.style.top = `${Math.max(margin, top) / scale}px`;
    list.style.left = `${left / scale}px`;
  }

  function closeAllMenus(exceptWrap = null) {
    for (const entry of [...openMenus]) {
      if (entry.wrap === exceptWrap) continue;
      entry.close();
    }
  }

  function enhanceSelect(select) {
    if (!(select instanceof HTMLSelectElement)) return;
    if (select._uiMenuEnhanced) return;
    if (select.multiple || select.size > 1) return;
    if (select.closest('#web-chat-composer') || select.hasAttribute('data-native-select')) return;
    select._uiMenuEnhanced = true;

    const wrap = document.createElement('div');
    wrap.className = 'ui-menu-wrap';

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'ui-menu-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    const valSpan = document.createElement('span');
    valSpan.className = 'ui-menu-val';
    trigger.append(valSpan);
    trigger.insertAdjacentHTML('beforeend', CHEVRON_SVG);

    const list = document.createElement('div');
    list.className = 'ui-menu-list';
    list.setAttribute('role', 'listbox');
    if (typeof list.showPopover === 'function') list.setAttribute('popover', 'manual');

    wrap.append(trigger, list);
    select.classList.add('ui-select-native');
    select.tabIndex = -1;
    select.setAttribute('aria-hidden', 'true');
    select.insertAdjacentElement('afterend', wrap);

    const syncVisibility = () => {
      wrap.hidden = select.hidden;
      trigger.disabled = select.disabled;
      if (select.getAttribute('aria-label')) trigger.setAttribute('aria-label', select.getAttribute('aria-label'));
      if (select.title) trigger.title = select.title;
    };

    function focusOption(direction) {
      const options = [...list.querySelectorAll('.ui-menu-opt:not(:disabled)')];
      const index = options.indexOf(document.activeElement);
      const target = direction === 'Home' ? options[0] : direction === 'End' ? options.at(-1)
        : direction === 'ArrowUp' ? options[index > 0 ? index - 1 : options.length - 1]
        : direction === 'ArrowDown' ? options[index + 1] ?? options[0]
        : options.find(option => option.classList.contains('selected')) ?? options[0];
      if (!target) return;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'nearest' });
    }

    const rebuildOptions = () => {
      const refocus = list.contains(document.activeElement);
      const selectedValue = select.value;
      const frag = document.createDocumentFragment();
      let selectedText = '';
      for (const opt of select.options) {
        if (opt.hidden) continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ui-menu-opt';
        btn.setAttribute('role', 'option');
        btn.tabIndex = -1;
        btn.dataset.value = opt.value;
        btn.textContent = opt.textContent;
        btn.disabled = opt.disabled;
        const isSel = opt.value === selectedValue;
        if (isSel) {
          btn.classList.add('selected');
          btn.setAttribute('aria-selected', 'true');
          selectedText = opt.textContent;
        }
        btn.addEventListener('click', event => {
          event.stopPropagation();
          if (opt.disabled) return;
          const changed = select.value !== opt.value;
          selectValueDesc.set.call(select, opt.value);
          syncSelection();
          close(true);
          if (changed) {
            select.dispatchEvent(new Event('input', { bubbles: true }));
            select.dispatchEvent(new Event('change', { bubbles: true }));
          }
        });
        frag.append(btn);
      }
      list.replaceChildren(frag);
      valSpan.textContent = selectedText || select.options[select.selectedIndex]?.textContent || '';
      syncVisibility();
      if (refocus) focusOption();
    };

    const syncSelection = () => {
      const current = select.value;
      let label = '';
      for (const btn of list.querySelectorAll('.ui-menu-opt')) {
        const active = btn.dataset.value === current;
        btn.classList.toggle('selected', active);
        btn.setAttribute('aria-selected', String(active));
        if (active) label = btn.textContent;
      }
      if (!label && select.selectedIndex >= 0) {
        label = select.options[select.selectedIndex]?.textContent || '';
      }
      valSpan.textContent = label;
    };

    const entry = {
      trigger,
      wrap,
      list,
      close,
    };

    function close(restoreFocus = false) {
      if (!wrap.classList.contains('open')) return;
      wrap.classList.remove('open');
      trigger.setAttribute('aria-expanded', 'false');
      list.classList.remove('open');
      if (typeof list.hidePopover === 'function' && list.matches(':popover-open')) {
        try { list.hidePopover(); } catch { /* ignore */ }
      }
      if (list.parentNode !== wrap && wrap.isConnected) wrap.append(list);
      else if (!wrap.isConnected) list.remove();
      openMenus.delete(entry);
      if (restoreFocus && trigger.isConnected) trigger.focus({ preventScroll: true });
    }

    function open() {
      if (select.disabled) return;
      closeAllMenus(wrap);
      rebuildOptions();
      wrap.classList.add('open');
      trigger.setAttribute('aria-expanded', 'true');
      // Only descendants of the active modal can receive clicks, even in the top layer.
      const host = wrap.closest('dialog[open]') || document.body;
      host.append(list);
      list.classList.add('open');
      if (typeof list.showPopover === 'function') {
        try { list.showPopover(); } catch { /* ignore */ }
      }
      positionMenu(trigger, list);
      openMenus.add(entry);
      focusOption();
    }

    trigger.addEventListener('keydown', event => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      if (!wrap.classList.contains('open')) open();
      else focusOption(event.key);
    });
    list.addEventListener('keydown', event => {
      if (event.key === 'Tab' || event.key === 'Escape') {
        event.preventDefault();
        close(true);
      } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        focusOption(event.key);
      }
    });

    trigger.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      if (wrap.classList.contains('open')) close();
      else open();
    });

    select.addEventListener('change', syncSelection);
    if (selectValueDesc) {
      Object.defineProperty(select, 'value', {
        configurable: true,
        get() { return selectValueDesc.get.call(this); },
        set(v) {
          selectValueDesc.set.call(this, v);
          syncSelection();
        },
      });
    }

    const obs = new MutationObserver(() => rebuildOptions());
    obs.observe(select, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'disabled', 'aria-label', 'title'] });
    rebuildOptions();
  }

  document.addEventListener('click', event => {
    for (const entry of [...openMenus]) {
      if (!entry.wrap.contains(event.target) && !entry.list.contains(event.target)) entry.close();
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && openMenus.size) {
      event.preventDefault();
      for (const entry of openMenus) entry.close(true);
    }
  });
  document.addEventListener('close', event => {
    for (const entry of openMenus) {
      if (entry.list.parentNode === event.target) entry.close();
    }
  }, true);
  window.addEventListener('resize', () => closeAllMenus());
  window.addEventListener('scroll', event => {
    for (const entry of openMenus) {
      if (entry.list.contains(event.target)) continue;
      if (!event.target.contains(entry.trigger)) continue;
      const bounds = entry.trigger.getBoundingClientRect();
      const host = entry.trigger.closest('dialog[open]')?.getBoundingClientRect();
      if (bounds.bottom <= (host?.top ?? 0) || bounds.top >= (host?.bottom ?? innerHeight)) entry.close();
      else positionMenu(entry.trigger, entry.list);
    }
  }, true);

  /* -----------------------------------------------------------------------
     3. Tabs 7 (Arc Floating Dock + Liquid Stretchy Gliding Pill)
     ----------------------------------------------------------------------- */
  function enhanceTabDock(dock) {
    if (!(dock instanceof HTMLElement) || dock._uiTabEnhanced) return;
    if (dock.closest('#web-chat-composer')) return;
    dock._uiTabEnhanced = true;
    dock.classList.add('ui-tab-dock');

    let pill = dock.querySelector(':scope > .ui-tab-pill');
    if (!pill) {
      pill = document.createElement('span');
      pill.className = 'ui-tab-pill';
      pill.setAttribute('aria-hidden', 'true');
      dock.prepend(pill);
    }

    let currentBtn = null;
    let glideTimer = 0;
    let scheduled = false;

    const getButtons = () => [...dock.querySelectorAll(':scope > button')];
    const getActive = () => getButtons().find(b =>
      !b.hidden && (
        b.getAttribute('aria-selected') === 'true' ||
        b.getAttribute('aria-pressed') === 'true' ||
        b.classList.contains('active')
      )
    ) || getButtons().find(b => !b.hidden);

    const place = (left, width, sy = 1) => {
      const nextW = `${width}px`;
      const nextT = `translateX(${left}px) scaleY(${sy})`;
      if (pill.style.width !== nextW) pill.style.width = nextW;
      if (pill.style.transform !== nextT) pill.style.transform = nextT;
    };

    const syncButtons = () => {
      for (const btn of getButtons()) {
        if (!btn.classList.contains('ui-tab-btn')) btn.classList.add('ui-tab-btn');
      }
    };

    const setGliding = on => {
      if (on) {
        if (!pill.classList.contains('gliding')) pill.classList.add('gliding');
      } else if (pill.classList.contains('gliding')) {
        pill.classList.remove('gliding');
      }
    };

    const move = (target, instant) => {
      syncButtons();
      if (!target || target.offsetWidth === 0) {
        if (pill.style.width !== '0px') pill.style.width = '0px';
        return;
      }
      clearTimeout(glideTimer);
      if (instant || !currentBtn || currentBtn === target || currentBtn.offsetWidth === 0) {
        if (instant) pill.style.transition = 'none';
        setGliding(false);
        place(target.offsetLeft, target.offsetWidth, 1);
        if (instant) requestAnimationFrame(() => { pill.style.transition = ''; });
        currentBtn = target;
        return;
      }
      const fromL = currentBtn.offsetLeft;
      const fromW = currentBtn.offsetWidth;
      const toL = target.offsetLeft;
      const toW = target.offsetWidth;
      const dist = Math.abs(toL - fromL);
      const stretch = Math.min(dist * 0.45, 34);
      const midW = Math.max(fromW, toW) + stretch;
      const midL = toL > fromL ? fromL + dist * 0.30 : (fromL + fromW - dist * 0.30) - midW;
      setGliding(true);
      place(midL, midW, 0.91);
      glideTimer = setTimeout(() => {
        setGliding(false);
        place(toL, toW, 1);
      }, 115);
      currentBtn = target;
    };

    const scheduleSync = () => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        const next = getActive();
        move(next, !currentBtn || currentBtn.offsetWidth === 0);
      });
    };

    syncButtons();

    const obs = new MutationObserver(records => {
      let relevant = false;
      for (const rec of records) {
        if (rec.target === pill) continue;
        if (rec.type === 'childList') {
          relevant = true;
          break;
        }
        if (rec.type === 'attributes' && rec.target instanceof HTMLButtonElement && rec.target.parentNode === dock) {
          relevant = true;
          break;
        }
      }
      if (relevant) scheduleSync();
    });
    obs.observe(dock, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-selected', 'aria-pressed', 'class', 'hidden'] });

    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => {
        const next = getActive();
        if (next && next.offsetWidth > 0) move(next, true);
      });
      ro.observe(dock);
    }

    scheduleSync();
  }

  /* -----------------------------------------------------------------------
     4. Slider 3.1.1 (26px Filled Capsule + Semi-Transparent Ball Stretching Right)
     ----------------------------------------------------------------------- */
  function enhanceSlider(input) {
    if (!(input instanceof HTMLInputElement) || input.type !== 'range') return;
    if (input._uiSliderEnhanced) return;
    if (input.hasAttribute('data-native-slider')) return;
    input._uiSliderEnhanced = true;

    const wrap = document.createElement('div');
    wrap.className = 'ui-sl';
    const track = document.createElement('div');
    track.className = 'ui-sl-track';
    const fill = document.createElement('div');
    fill.className = 'ui-sl-fill';
    const ball = document.createElement('div');
    ball.className = 'ui-sl-ball';
    fill.append(ball);
    track.append(fill);

    input.parentNode.insertBefore(wrap, input);
    wrap.append(track, input);

    const calcPercent = () => {
      const min = Number(input.min || 0);
      const max = Number(input.max || 100);
      const val = Number(input.value || 0);
      return max > min ? Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)) : 0;
    };

    let prev = Number(input.value || 0);
    let relaxTimer = 0;

    const sync = (animateDir = false) => {
      const v = Number(input.value || 0);
      if (animateDir) {
        if (v > prev) {
          wrap.classList.add('dragging-right');
          clearTimeout(relaxTimer);
          relaxTimer = setTimeout(() => wrap.classList.remove('dragging-right'), 180);
        } else if (v < prev) {
          clearTimeout(relaxTimer);
          wrap.classList.remove('dragging-right');
        }
      }
      prev = v;
      wrap.style.setProperty('--p', String(calcPercent()));
    };

    input.addEventListener('input', () => sync(true));
    input.addEventListener('change', () => sync(false));
    input.addEventListener('pointerdown', () => wrap.classList.add('dragging'));
    const endDrag = () => {
      clearTimeout(relaxTimer);
      wrap.classList.remove('dragging', 'dragging-right');
    };
    input.addEventListener('pointerup', endDrag);
    input.addEventListener('pointercancel', endDrag);
    input.addEventListener('blur', endDrag);

    if (rangeValueDesc) {
      Object.defineProperty(input, 'value', {
        configurable: true,
        get() { return rangeValueDesc.get.call(this); },
        set(v) {
          rangeValueDesc.set.call(this, v);
          sync(false);
        },
      });
    }
    sync(false);
  }

  /* -----------------------------------------------------------------------
     5. Bootstrap & MutationObserver for dynamic dialogs / tabs / selects
     ----------------------------------------------------------------------- */
  function scan(root = document) {
    if (!(root instanceof Element || root instanceof Document)) return;
    if (root instanceof HTMLSelectElement) enhanceSelect(root);
    else root.querySelectorAll('select').forEach(enhanceSelect);

    if (root instanceof HTMLInputElement && root.type === 'range') enhanceSlider(root);
    else root.querySelectorAll('.sound-volume-control input[type="range"]').forEach(enhanceSlider);

    const tabSelector = '.settings-tabs, .schedule-kind-tabs';
    if (root instanceof HTMLElement && root.matches(tabSelector)) enhanceTabDock(root);
    else root.querySelectorAll(tabSelector).forEach(enhanceTabDock);
  }

  function init() {
    scan(document);
    const pending = new Set();
    let scanScheduled = false;
    const flushScan = () => {
      scanScheduled = false;
      const nodes = [...pending];
      pending.clear();
      for (const node of nodes) {
        if (node.isConnected) scan(node);
      }
    };
    const bodyObs = new MutationObserver(records => {
      for (const rec of records) {
        for (const node of rec.addedNodes) {
          if (!(node instanceof Element)) continue;
          if (node.closest('.ui-menu-wrap, .ui-menu-list, .ui-sl, .ui-tab-pill')) continue;
          pending.add(node);
        }
      }
      if (pending.size && !scanScheduled) {
        scanScheduled = true;
        requestAnimationFrame(flushScan);
      }
    });
    if (document.body) bodyObs.observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
