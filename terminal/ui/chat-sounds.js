(function () {
  const CHANNELS = {
    done: {
      selectId: 'sound-done', volumeId: 'sound-done-volume', valueId: 'sound-done-volume-value',
      soundKey: 'soundWorkDone', volumeKey: 'soundWorkDoneVolume', defaultSound: 'chime.wav', defaultVolume: 70,
    },
    waiting: {
      selectId: 'sound-waiting', volumeId: 'sound-waiting-volume', valueId: 'sound-waiting-volume-value',
      soundKey: 'soundNeedsInput', volumeKey: 'soundNeedsInputVolume', defaultSound: 'bell.wav', defaultVolume: 70,
    },
    error: {
      selectId: 'sound-error', volumeId: 'sound-error-volume', valueId: 'sound-error-volume-value',
      soundKey: 'soundTaskError', volumeKey: 'soundTaskErrorVolume', defaultSound: 'error.wav', defaultVolume: 70,
    },
  };

  function defaultPlay(file, volume) {
    if (typeof Audio !== 'function') return;
    const audio = new Audio('/sounds/' + encodeURIComponent(file));
    audio.volume = volume;
    audio.play().catch(() => {});
    return audio;
  }

  globalThis.UtaruChatSounds = function ({ t, updatePreferences, playAudio = defaultPlay }) {
    const byId = id => document.getElementById(id);
    const seen = new Map();
    const state = Object.fromEntries(Object.entries(CHANNELS).map(([kind, cfg]) => [kind, {
      sound: cfg.defaultSound,
      volume: cfg.defaultVolume,
    }]));
    let availableSounds = [];
    let primed = false;
    let previewAudio = null;

    function soundLabel(file) {
      return file.replace(/\.[^.]+$/, '');
    }

    function play(kind, preview = false) {
      const entry = state[kind];
      if (!entry || entry.sound === 'none' || entry.volume <= 0) return;
      if (availableSounds.length && !availableSounds.includes(entry.sound)) return;
      if (preview && previewAudio && typeof previewAudio.pause === 'function') {
        previewAudio.pause();
      }
      const playing = playAudio(entry.sound, Math.max(0, Math.min(1, entry.volume / 100)));
      if (preview) previewAudio = playing ?? null;
    }

    function renderChannel(kind) {
      const cfg = CHANNELS[kind];
      const select = byId(cfg.selectId);
      const slider = byId(cfg.volumeId);
      const readout = byId(cfg.valueId);
      if (!select || !slider || !readout) return;

      const options = [['none', t(531)], ...availableSounds.map(file => [file, soundLabel(file)])];
      select.replaceChildren(...options.map(([value, label]) => {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        return option;
      }));
      const desired = state[kind].sound;
      const valid = desired === 'none' || availableSounds.includes(desired);
      const selected = valid ? desired : (availableSounds.includes(cfg.defaultSound) ? cfg.defaultSound : 'none');
      state[kind].sound = selected;
      select.value = selected;

      slider.value = String(state[kind].volume);
      readout.textContent = state[kind].volume + '%';
    }

    function renderAll() {
      for (const kind of Object.keys(CHANNELS)) renderChannel(kind);
    }

    for (const [kind, cfg] of Object.entries(CHANNELS)) {
      const select = byId(cfg.selectId);
      const slider = byId(cfg.volumeId);
      const readout = byId(cfg.valueId);
      if (select) {
        select.onchange = () => {
          state[kind].sound = select.value;
          updatePreferences({ [cfg.soundKey]: select.value });
          play(kind, true);
        };
      }
      if (slider) {
        slider.oninput = () => {
          state[kind].volume = Number(slider.value);
          if (readout) readout.textContent = state[kind].volume + '%';
        };
        slider.onchange = () => {
          const volume = Math.round(Math.max(0, Math.min(100, Number(slider.value))));
          state[kind].volume = volume;
          if (readout) readout.textContent = volume + '%';
          updatePreferences({ [cfg.volumeKey]: volume });
          play(kind, true);
        };
      }
    }

    renderAll();

    return {
      setSounds(sounds) {
        availableSounds = Array.isArray(sounds) ? [...sounds] : [];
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
