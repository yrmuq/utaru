'use strict';

(() => {
  const clamp = (value, max = 1) => Math.min(Math.max(value, 0), max);
  const labels = {
    background: 416,
    header: 549,
    sidebar: 550,
    windows: 551,
    status: 552,
    menu: 546,
    submenu: 610,
    approval: 553,
    vault_approval: 697,
    input: 430,
    code: 429,
    agent_message: 428,
    accent: 422,
    link: 611,
    warning: 425,
    success: 424,
    error: 426,
    light_text: 604,
    dark_text: 605,
    light_muted: 606,
    dark_muted: 607,
    border: 423,
    light_border: 608,
    dark_border: 609,
    buttons: 418,
    selected: 419,
  };
  const firstUnreviewed = 'selected';
  const validImageName = /\.(?:png|jpe?g|webp|gif|avif)$/i;
  const maxImageBytes = 5 * 1024 * 1024;

  function toHsv(hex) {
    const [red, green, blue] = hex.slice(1).match(/../g).map(value => parseInt(value, 16) / 255);
    const value = Math.max(red, green, blue);
    const delta = value - Math.min(red, green, blue);
    let hue = 0;
    if (delta) {
      if (value === red) hue = (green - blue) / delta;
      else if (value === green) hue = (blue - red) / delta + 2;
      else hue = (red - green) / delta + 4;
    }
    return { hue: Math.round((hue + 6) * 60) % 360, saturation: value ? delta / value : 0, value };
  }

  function toHex({ hue, saturation, value }) {
    const chroma = value * saturation;
    const position = hue / 60;
    const second = chroma * (1 - Math.abs(position % 2 - 1));
    const channels = [[chroma, second, 0], [second, chroma, 0], [0, chroma, second],
      [0, second, chroma], [second, 0, chroma], [chroma, 0, second]][Math.floor(position)];
    return '#' + channels.map(channel => Math.round((channel + value - chroma) * 255).toString(16).padStart(2, '0')).join('');
  }

  window.UtaruThemeEditor = function ({ t, themes, palette, preview, save, end, errorText, scale }) {
    const byId = id => document.getElementById('theme-editor' + id);
    const dialog = byId('');
    const form = byId('-form');
    const source = byId('-source');
    const name = byId('-name');
    const nameRow = byId('-name-row');
    const tone = byId('-tone');
    const bgEnabled = byId('-bg-enabled');
    const bgFields = byId('-bg-fields');
    const bgMode = byId('-bg-mode');
    const bgPick = byId('-bg-pick');
    const bgFile = byId('-bg-file');
    const bgName = byId('-bg-name');
    const handle = byId('-handle');
    const spectrum = byId('-spectrum');
    const hue = byId('-hue');
    const error = byId('-error');
    const submit = form.querySelector('button[type="submit"]');
    const fields = new Map();
    let colors, selected, hsv, drag, pendingImage = null, saving = false;

    function emitPreview() {
      if (!colors) return;
      const mode = tone.value === 'White' ? 'light' : 'dark';
      const backgroundImage = bgEnabled.checked && pendingImage?.url
        ? { file: pendingImage.fileName, mode: bgMode.value, url: pendingImage.url }
        : null;
      preview({ tone: tone.value, mode, colors: { ...colors }, backgroundImage });
    }

    function paintPicker() {
      hue.value = hsv.hue;
      spectrum.style.setProperty('--picker-hue', hsv.hue);
      spectrum.style.setProperty('--picker-x', (hsv.saturation * 100) + '%');
      spectrum.style.setProperty('--picker-y', ((1 - hsv.value) * 100) + '%');
    }

    function pick(key) {
      selected = key;
      hsv = toHsv(colors[key]);
      for (const [region, field] of fields) field.swatch.setAttribute('aria-pressed', String(region === key));
      paintPicker();
    }

    function setColor(key, value) {
      colors[key] = value;
      fields.get(key).swatch.style.setProperty('--swatch', value);
      emitPreview();
    }

    function applyPicker() {
      const value = toHex(hsv);
      fields.get(selected).input.value = value;
      setColor(selected, value);
      paintPicker();
    }

    const divider = document.createElement('div');
    divider.className = 'theme-editor-divider';
    for (const key of Object.keys(labels)) {
      if (key === firstUnreviewed) byId('-colors').append(divider);
      const row = document.createElement('div');
      row.className = 'theme-editor-row';
      const label = document.createElement('label');
      const swatch = document.createElement('button');
      swatch.type = 'button';
      swatch.className = 'theme-editor-swatch';
      swatch.onclick = () => pick(key);
      const input = document.createElement('input');
      input.id = 'theme-color-' + key;
      input.type = 'text';
      input.required = true;
      input.maxLength = 7;
      input.pattern = '#?[0-9A-Fa-f]{6}';
      input.spellcheck = false;
      input.autocomplete = 'off';
      input.addEventListener('focus', () => pick(key));
      input.oninput = () => {
        if (!input.validity.valid) return;
        const value = '#' + input.value.replace(/^#/, '').toLowerCase();
        setColor(key, value);
        pick(key);
      };
      label.htmlFor = input.id;
      row.append(label, swatch, input);
      byId('-colors').append(row);
      fields.set(key, { label, swatch, input });
    }

    tone.onchange = emitPreview;
    bgEnabled.onchange = () => {
      bgFields.hidden = !bgEnabled.checked;
      error.hidden = true;
      emitPreview();
    };
    bgMode.onchange = () => {
      if (pendingImage) pendingImage.mode = bgMode.value;
      emitPreview();
    };
    bgPick.onclick = () => bgFile.click();
    bgFile.onchange = () => {
      const file = bgFile.files?.[0];
      bgFile.value = '';
      if (!file) return;
      if (!validImageName.test(file.name) || file.size > maxImageBytes) {
        error.textContent = t(565);
        error.hidden = false;
        return;
      }
      const reader = new FileReader();
      reader.onerror = () => {
        error.textContent = t(565);
        error.hidden = false;
      };
      reader.onload = () => {
        const result = String(reader.result || '');
        const comma = result.indexOf(',');
        if (comma < 0) return;
        pendingImage = {
          fileName: file.name,
          mode: bgMode.value,
          data: result.slice(comma + 1),
          url: result,
        };
        bgName.textContent = file.name;
        bgName.title = file.name;
        error.hidden = true;
        emitPreview();
      };
      reader.readAsDataURL(file);
    };

    hue.oninput = () => { hsv.hue = Number(hue.value); applyPicker(); };
    const selectPoint = event => {
      const bounds = spectrum.getBoundingClientRect();
      hsv.saturation = clamp((event.clientX - bounds.left) / bounds.width);
      hsv.value = 1 - clamp((event.clientY - bounds.top) / bounds.height);
      applyPicker();
    };
    spectrum.onpointerdown = event => {
      if (event.button !== 0 || !event.isPrimary) return;
      spectrum.setPointerCapture(event.pointerId);
      selectPoint(event);
    };
    spectrum.onpointermove = event => {
      if (spectrum.hasPointerCapture(event.pointerId)) selectPoint(event);
    };
    spectrum.onkeydown = event => {
      const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowDown: [0, -1], ArrowUp: [0, 1] };
      if (!directions[event.key]) return;
      event.preventDefault();
      const [x, y] = directions[event.key];
      const step = event.shiftKey ? 0.1 : 0.01;
      hsv.saturation = clamp(hsv.saturation + x * step);
      hsv.value = clamp(hsv.value + y * step);
      applyPicker();
    };

    function position(x, y) {
      const bounds = dialog.getBoundingClientRect();
      dialog.style.left = (6 + clamp(x - 6, Math.max(0, innerWidth - bounds.width - 12))) / scale() + 'px';
      dialog.style.top = (6 + clamp(y - 6, Math.max(0, innerHeight - bounds.height - 12))) / scale() + 'px';
    }

    handle.onpointerdown = event => {
      if (event.button !== 0 || !event.isPrimary || event.target.closest('button')) return;
      const bounds = dialog.getBoundingClientRect();
      drag = { id: event.pointerId, x: event.clientX - bounds.left, y: event.clientY - bounds.top };
      handle.setPointerCapture(event.pointerId);
      event.preventDefault();
    };
    handle.onpointermove = event => {
      if (event.pointerId === drag?.id) position(event.clientX - drag.x, event.clientY - drag.y);
    };
    handle.onlostpointercapture = () => { drag = null; };
    const close = () => { if (!saving && dialog.open) dialog.close(); };
    byId('-close').onclick = close;
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    window.addEventListener('keydown', event => {
      if (event.key === 'Escape' && dialog.open && !document.querySelector(':popover-open, dialog[open]:not(#theme-editor)') &&
          !event.defaultPrevented) close();
    });
    window.addEventListener('resize', () => {
      if (dialog.open) {
        const bounds = dialog.getBoundingClientRect();
        position(bounds.left, bounds.top);
      }
    });
    dialog.addEventListener('close', () => { if (!dialog.open) end(); });
    form.onsubmit = async event => {
      event.preventDefault();
      if (saving) return;
      if (bgEnabled.checked && !pendingImage?.fileName) {
        error.textContent = t(566);
        error.hidden = false;
        return;
      }
      saving = submit.disabled = source.disabled = tone.disabled = true;
      error.hidden = true;
      try {
        await save({
          id: source.value,
          name: name.value,
          tone: tone.value,
          colors: { ...colors },
          backgroundImage: bgEnabled.checked
            ? {
                enabled: true,
                fileName: pendingImage.fileName,
                mode: bgMode.value,
                ...(pendingImage.data ? { data: pendingImage.data } : {}),
              }
            : { enabled: false },
        });
        dialog.close();
      } catch (fault) {
        error.textContent = errorText(fault);
        error.hidden = false;
      } finally { saving = submit.disabled = source.disabled = tone.disabled = false; }
    };

    function renderSources() {
      const selectedOption = source.selectedOptions[0];
      source.replaceChildren(
        new Option(t(436), ''),
        ...Array.from(themes(), theme => new Option(theme.legacy ? `${theme.name} (${t(568)})` : theme.name, theme.id)),
      );
      if (!selectedOption?.value) return;
      if (dialog.open && ![...source.options].some(option => option.value === selectedOption.value)) source.append(selectedOption);
      source.value = selectedOption.value;
    }

    function renderSelectOptions() {
      const currentTone = tone.value || 'Black';
      tone.replaceChildren(new Option(t(556), 'Black'), new Option(t(557), 'White'));
      tone.value = currentTone;
      const currentMode = bgMode.value || 'stretch';
      bgMode.replaceChildren(new Option(t(560), 'stretch'), new Option(t(561), 'tile'));
      bgMode.value = currentMode;
      if (!pendingImage?.fileName) bgName.textContent = t(564);
    }

    function language() {
      renderSources();
      renderSelectOptions();
      divider.textContent = t(554);
      for (const [key, field] of fields) {
        const area = t(labels[key]) || key;
        field.label.textContent = area;
        field.swatch.setAttribute('aria-label', t(431, { area }));
      }
    }

    function loadSource() {
      const loaded = palette(source.value);
      colors = loaded.colors;
      nameRow.hidden = Boolean(source.value);
      name.required = !source.value;
      tone.value = loaded.tone === 'White' ? 'White' : 'Black';
      if (loaded.backgroundImage?.file) {
        pendingImage = {
          fileName: loaded.backgroundImage.file,
          mode: loaded.backgroundImage.mode || 'stretch',
          url: loaded.backgroundImage.url,
          data: null,
        };
        bgEnabled.checked = true;
        bgFields.hidden = false;
        bgMode.value = pendingImage.mode;
        bgName.textContent = pendingImage.fileName;
        bgName.title = pendingImage.fileName;
      } else {
        pendingImage = null;
        bgEnabled.checked = false;
        bgFields.hidden = true;
        bgMode.value = 'stretch';
        bgName.textContent = t(564);
        bgName.title = '';
      }
      error.hidden = true;
      for (const [key, field] of fields) {
        field.input.value = colors[key];
        field.swatch.style.setProperty('--swatch', colors[key]);
      }
      pick('background');
      emitPreview();
    }
    source.onchange = loadSource;

    function open() {
      if (dialog.open) return;
      name.value = '';
      source.value = '';
      language();
      loadSource();
      dialog.show();
      const workspace = document.getElementById('workspace').getBoundingClientRect();
      const bounds = dialog.getBoundingClientRect();
      const narrow = matchMedia('(max-width: 680px)').matches;
      position(
        narrow ? Math.max(6, (innerWidth - bounds.width) / 2) : workspace.left - bounds.width + 18,
        narrow ? Math.max(6, (innerHeight - bounds.height) / 2) : workspace.top + 12,
      );
      name.focus();
    }

    return { open, close, language, renderSources };
  };
})();
