(function () {
  const CHANNELS = {
    done: {
      category: 'done',
      selectId: 'sound-done', menuId: 'sound-done-menu', playId: 'sound-done-play',
      volumeId: 'sound-done-volume', valueId: 'sound-done-volume-value',
      soundKey: 'soundWorkDone', volumeKey: 'soundWorkDoneVolume',
      defaultSound: 'notifications/done/chime.wav', defaultVolume: 70,
    },
    waiting: {
      category: 'attention',
      selectId: 'sound-waiting', menuId: 'sound-waiting-menu', playId: 'sound-waiting-play',
      volumeId: 'sound-waiting-volume', valueId: 'sound-waiting-volume-value',
      soundKey: 'soundNeedsInput', volumeKey: 'soundNeedsInputVolume',
      defaultSound: 'notifications/attention/bell.wav', defaultVolume: 70,
    },
    error: {
      category: 'error',
      selectId: 'sound-error', menuId: 'sound-error-menu', playId: 'sound-error-play',
      volumeId: 'sound-error-volume', valueId: 'sound-error-volume-value',
      soundKey: 'soundTaskError', volumeKey: 'soundTaskErrorVolume',
      defaultSound: 'notifications/error/error.wav', defaultVolume: 70,
    },
  };
  const speakerSvg = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>';

  function defaultPlay(file, volume) {
    if (typeof Audio !== 'function') return;
    const path = file.split('/').map(encodeURIComponent).join('/');
    const audio = new Audio('/sounds/' + path);
    audio.volume = volume;
    audio.play().catch(() => {});
    return audio;
  }

  globalThis.UtaruChatSounds = function ({ t, updatePreferences, positionMenu = () => {}, playAudio = defaultPlay }) {
    const byId = id => (typeof document !== 'undefined' ? document.getElementById(id) : null);
    const seen = new Map();
    const state = Object.fromEntries(Object.entries(CHANNELS).map(([kind, cfg]) => [kind, {
      sound: cfg.defaultSound,
      volume: cfg.defaultVolume,
    }]));
    const pickers = {};
    let availableSounds = null;
    let soundsEnabled = typeof localStorage === 'undefined' || localStorage.getItem('utaru.soundNotificationsEnabled') !== 'false';
    let primed = false;
    let previewAudio = null;

    function syncSoundsMaster() {
      const toggle = byId('sound-notifications-enabled');
      const wrap = byId('sound-channels-wrap');
      if (toggle) toggle.checked = soundsEnabled;
      if (wrap) wrap.hidden = !soundsEnabled;
    }

    function soundLabel(file) {
      return file.split('/').pop().replace(/\.[^.]+$/, '');
    }

    function soundsFor(kind) {
      if (Array.isArray(availableSounds)) return availableSounds;
      return Array.isArray(availableSounds?.[CHANNELS[kind].category]) ? availableSounds[CHANNELS[kind].category] : [];
    }

    function resolveSound(kind, desired) {
      const cfg = CHANNELS[kind];
      const list = soundsFor(kind);
      if (desired === 'none' || list.includes(desired)) return desired;
      if (desired && !desired.includes('/')) {
        const migrated = `notifications/${cfg.category}/${desired}`;
        if (list.includes(migrated)) return migrated;
      }
      if (list.includes(cfg.defaultSound)) return cfg.defaultSound;
      return list[0] ?? 'none';
    }

    function playFile(file, volume, preview = false) {
      if (!file || file === 'none' || volume <= 0) return;
      if (preview && previewAudio && typeof previewAudio.pause === 'function') {
        previewAudio.pause();
      }
      const playing = playAudio(file, Math.max(0, Math.min(1, volume / 100)));
      if (preview) previewAudio = playing ?? null;
    }

    function play(kind, preview = false) {
      if (!preview && !soundsEnabled) return;
      const entry = state[kind];
      if (!entry || entry.sound === 'none' || entry.volume <= 0) return;
      const list = soundsFor(kind);
      if (list.length && !list.includes(entry.sound)) return;
      playFile(entry.sound, entry.volume, preview);
    }

    function updatePlayButton(kind) {
      const btn = byId(CHANNELS[kind].playId);
      if (btn) btn.disabled = state[kind].sound === 'none' || state[kind].volume <= 0;
    }

    function renderChannel(kind) {
      const cfg = CHANNELS[kind];
      const button = byId(cfg.selectId);
      const slider = byId(cfg.volumeId);
      const readout = byId(cfg.valueId);
      if (!button || !slider || !readout || !availableSounds) return;

      const list = soundsFor(kind);
      const selected = resolveSound(kind, state[kind].sound);
      state[kind].sound = selected;
      const options = [['none', t(531)], ...list.map(file => [file, soundLabel(file)])];

      if (pickers[kind]) {
        pickers[kind].render([['', options]], selected);
      } else {
        button.replaceChildren(...options.map(([value, label]) => {
          const option = document.createElement('option');
          option.value = value;
          option.textContent = label;
          return option;
        }));
        button.value = selected;
      }

      slider.value = String(state[kind].volume);
      slider.style?.setProperty('--range-fill', state[kind].volume + '%');
      readout.textContent = state[kind].volume + '%';
      updatePlayButton(kind);
    }

    function renderAll() {
      for (const kind of Object.keys(CHANNELS)) renderChannel(kind);
    }

    for (const [kind, cfg] of Object.entries(CHANNELS)) {
      const button = byId(cfg.selectId);
      const menu = byId(cfg.menuId);
      const playBtn = byId(cfg.playId);
      const slider = byId(cfg.volumeId);
      const readout = byId(cfg.valueId);
      if (playBtn) {
        playBtn.innerHTML = speakerSvg;
        playBtn.onclick = () => play(kind, true);
      }
      if (button && menu && globalThis.UtaruAppearanceMenu) {
        pickers[kind] = globalThis.UtaruAppearanceMenu({
          button,
          menu,
          position: () => positionMenu(menu, button),
          commit: value => {
            state[kind].sound = value;
            pickers[kind].select(value);
            updatePlayButton(kind);
            updatePreferences({ [cfg.soundKey]: value });
            play(kind, true);
          },
          action: {
            show: id => id !== 'none',
            label: () => t(547),
            onClick: file => playFile(file, state[kind].volume, true),
          },
        });
      } else if (button) {
        button.onchange = () => {
          state[kind].sound = button.value;
          updatePlayButton(kind);
          updatePreferences({ [cfg.soundKey]: button.value });
          play(kind, true);
        };
      }
      if (slider) {
        slider.oninput = () => {
          state[kind].volume = Number(slider.value);
          slider.style?.setProperty('--range-fill', state[kind].volume + '%');
          if (readout) readout.textContent = state[kind].volume + '%';
          updatePlayButton(kind);
        };
        slider.onchange = () => {
          const volume = Math.round(Math.max(0, Math.min(100, Number(slider.value))));
          state[kind].volume = volume;
          slider.style?.setProperty('--range-fill', volume + '%');
          if (readout) readout.textContent = volume + '%';
          updatePlayButton(kind);
          updatePreferences({ [cfg.volumeKey]: volume });
          play(kind, true);
        };
      }
    }

    const masterToggle = byId('sound-notifications-enabled');
    if (masterToggle) {
      masterToggle.onchange = () => {
        soundsEnabled = masterToggle.checked;
        try { localStorage.setItem('utaru.soundNotificationsEnabled', String(soundsEnabled)); } catch { /* ignore */ }
        syncSoundsMaster();
      };
    }
    syncSoundsMaster();
    renderAll();

    return {
      setSounds(sounds) {
        if (Array.isArray(sounds)) availableSounds = [...sounds];
        else if (sounds && typeof sounds === 'object') availableSounds = { ...sounds };
        else availableSounds = {};
        renderAll();
      },
      applyPreferences(prefs = {}) {
        for (const [kind, cfg] of Object.entries(CHANNELS)) {
          if (typeof prefs[cfg.soundKey] === 'string') state[kind].sound = prefs[cfg.soundKey];
          if (Number.isFinite(prefs[cfg.volumeKey])) {
            state[kind].volume = Math.round(Math.max(0, Math.min(100, prefs[cfg.volumeKey])));
          }
        }
        renderAll();
      },
      language() {
        renderAll();
      },
      observeSessions(sessions = []) {
        if (!primed) {
          primed = true;
          for (const session of sessions) {
            if (session?.id && session.soundEvent?.seq) seen.set(session.id, session.soundEvent.seq);
          }
          return;
        }
        for (const session of sessions) this.notify(session);
      },
      notify(session) {
        const event = session?.soundEvent;
        if (!session?.id || !event?.seq) return;
        const previous = seen.get(session.id) ?? 0;
        if (event.seq <= previous) return;
        seen.set(session.id, event.seq);
        if (primed && Object.hasOwn(CHANNELS, event.kind)) play(event.kind);
      },
    };
  };
})();
