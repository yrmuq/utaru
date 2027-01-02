'use strict'
window.UtaruLayout = (() => {
  // Original 24-unit drawings. Color and sizing follow their surrounding controls.
  const utaruIconPaths = (() => {
    const path = (d) => '<path d="' + d + '"/>'
    const circle = (x, y, r) => '<circle cx="' + x + '" cy="' + y + '" r="' + r + '"/>'
    const rect = (x, y, w, h, r) =>
      '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + r + '"/>'
    const solid = (d) => '<path stroke="none" fill="currentColor" fill-rule="evenodd" d="' + d + '"/>'
    const dot = (x, y, r = 1.5) =>
      '<circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="currentColor" stroke="none"/>'
    const disk = circle(12, 12, 9.5)
    const windowFrame = rect(2, 3.5, 20, 17, 3)
    const cloud = path('M7 20a5 5 0 0 1-1.6-9.74A7.2 7.2 0 0 1 19.5 9 5.7 5.7 0 0 1 17 20Z')
    return {
      grid: rect(3, 3, 7, 7, 1.8) + rect(14, 3, 7, 7, 1.8) + rect(3, 14, 7, 7, 1.8) + rect(14, 14, 7, 7, 1.8),
      monitor: rect(2, 3, 20, 14, 2.7) + path('M12 17v4M8 21h8'),
      phone: rect(5.5, 1.8, 13, 20.4, 3.2) + path('M10.5 18.7h3'),
      star: path('M12 2.2l3.1 6.3 7 1-5.06 4.93 1.2 6.97L12 18.1l-6.24 3.3 1.2-6.97L1.9 9.5l7-1z'),
      heart: path('M12 20.8 4 13C-2 6.6 6.5-.1 12 6.3 17.5-.1 26 6.6 20 13Z'),
      x: path('m5.5 5.5 13 13m0-13-13 13'),
      left: path('m15 5.5-6.5 6.5 6.5 6.5'),
      right: path('m9 5.5 6.5 6.5L9 18.5'),
      down: path('m5.5 9 6.5 6.5L18.5 9'),
      up: path('m5.5 15 6.5-6.5 6.5 6.5'),
      plus: path('M4 12h16M12 4v16'),
      minus: path('M4 12h16'),
      chat: path('M7 3h10a5 5 0 0 1 5 5v5a5 5 0 0 1-5 5H9l-5.5 3.3V16.6A5 5 0 0 1 2 13V8a5 5 0 0 1 5-5Z'),
      chats: path(
        'M17 11a4 4 0 0 1-4 4H8l-4.5 3V14A4 4 0 0 1 2 11V7a4 4 0 0 1 4-4h7a4 4 0 0 1 4 4ZM10 19h6l4.5 2.5V18A4 4 0 0 0 22 15v-4a4 4 0 0 0-1.5-3.1',
      ),
      folder: path('M2 6.5a3 3 0 0 1 3-3h4l3 3h7a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3Z'),
      folders: path(
        'M6 4.8a2.3 2.3 0 0 1 2.3-2.3H12L14.5 5h5.2A2.3 2.3 0 0 1 22 7.3v7.4a2.3 2.3 0 0 1-2.3 2.3H8.3A2.3 2.3 0 0 1 6 14.7ZM2 7.5V18a3 3 0 0 0 3 3h12',
      ),
      settings:
        path(
          'M10 2h4l.65 2.5 2.2 1.25 2.45-.7 2 3.5-1.8 1.8v3.3l1.8 1.8-2 3.5-2.45-.7-2.2 1.25L14 22h-4l-.65-2.5-2.2-1.25-2.45.7-2-3.5 1.8-1.8v-3.3L2.7 8.55l2-3.5 2.45.7 2.2-1.25Z',
        ) + circle(12, 12, 3.35),
      sliders: path('M2.5 6.5H6m5 0h10.5m-19 11H13m5 0h3.5') + circle(8.5, 6.5, 2.5) + circle(15.5, 17.5, 2.5),
      user: circle(12, 7, 4.35) + path('M4 21a7 7 0 0 1 7-6.5h2a7 7 0 0 1 7 6.5'),
      users:
        circle(9, 7, 4) +
        path('M2 21a6.5 6.5 0 0 1 6.5-6.5h1A6.5 6.5 0 0 1 16 21M16 3.3a4 4 0 0 1 0 7.6m2 4a6.5 6.5 0 0 1 4 6.1'),
      search: circle(10, 10, 7.4) + path('m15.4 15.4 5.9 5.9'),
      dots: dot(5, 12) + dot(12, 12) + dot(19, 12),
      menu: path('M3 5.5h18M3 12h18M3 18.5h18'),
      panel: windowFrame + path('M9 3.5v17'),
      rightPanel: windowFrame + path('M15 3.5v17'),
      arrowUp: path('M12 20V4m-7 7 7-7 7 7'),
      send: path('M2 11 22 2l-8.5 20-3-8.5ZM10.5 13.5 22 2'),
      mic: rect(8.5, 2, 7, 13, 3.5) + path('M5 11a7 7 0 0 0 14 0m-7 7v4'),
      clip: path(
        'm20.6 11.6-8.2 8.2a6 6 0 1 1-8.5-8.5l8.4-8.4a4 4 0 1 1 5.7 5.7l-8.4 8.5a2 2 0 0 1-2.9-2.9l7.8-7.8',
      ),
      clock: disk + path('M12 6.5V12l4 2.4'),
      calendar:
        rect(3, 4.5, 18, 17, 3) + path('M7.5 2v5m9-5v5M3 10h18') + dot(8, 14, 1) + dot(12, 14, 1) + dot(8, 18, 1),
      shield: path('M12 2Q8 5 3.5 5v6.2C3.5 16 7 19.6 12 22c5-2.4 8.5-6 8.5-10.8V5Q16 5 12 2Z'),
      bell: path(
        'M5 9a7 7 0 1 1 14 0c0 3.7.7 5.4 2 7.4.4.7.1 1.6-.9 1.6H3.9c-1 0-1.3-.9-.9-1.6C4.3 14.4 5 12.7 5 9ZM10 21a3 3 0 0 0 4 0',
      ),
      lock: rect(4, 10, 16, 12, 2.8) + path('M7 10V7a5 5 0 0 1 10 0v3m-5 5v2'),
      palette:
        path(
          'M12 2a10 10 0 1 0 0 20c1.9 0 2.7-1.6 1.7-3.2-1.2-2-.35-3.8 2-3.8H18c2.4 0 4-1.8 4-4.3C22 6 17 2 12 2Z',
        ) +
        dot(6.6, 12.5, 1.35) +
        dot(9, 7.8, 1.35) +
        dot(14, 6.8, 1.35) +
        dot(17.7, 10.4, 1.35),
      sun:
        circle(12, 12, 4.6) + path('M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5'),
      moon: path('M21 14A9.5 9.5 0 0 1 10 3a9.3 9.3 0 1 0 11 11Z'),
      terminal: windowFrame + path('m6.3 8.5 3.5 3.5-3.5 3.5M13 15.5h4.5'),
      code: path('m7 6-5.2 6L7 18m10-12 5.2 6-5.2 6M14 3l-4 18'),
      check: path('M3.5 12.5 9 18 20.5 6.5'),
      copy:
        rect(8.5, 8.5, 13, 13, 2.8) +
        path('M15.5 5.5v-.4a2.6 2.6 0 0 0-2.6-2.6H5.1a2.6 2.6 0 0 0-2.6 2.6v7.8a2.6 2.6 0 0 0 2.6 2.6h.4'),
      refresh: path('M3.5 9a9 9 0 0 1 15-3L21 8.5M21 3v5.5h-5.5m5 6.5a9 9 0 0 1-15 3L3 15.5m0 5.5v-5.5h5.5'),
      trash: path(
        'M3 6h18M9 6V3h6v3m3.7 0-.8 13a2.5 2.5 0 0 1-2.5 2.4H8.6A2.5 2.5 0 0 1 6.1 19L5.3 6m5 4v7m3.4-7v7',
      ),
      edit: path('M3 21l1-5L16.8 3.2a2.1 2.1 0 0 1 3 0l1 1a2.1 2.1 0 0 1 0 3L8 20Zm11.5-15.5 4 4M13 21h8'),
      globe: disk + path('M2.5 12h19M12 2.5c-5.8 5-5.8 14 0 19 5.8-5 5.8-14 0-19Z'),
      bolt: path('M14 2 4 13.2h7L10 22l10-11.2h-7Z'),
      layers: path('m12 2 10 5-10 5L2 7ZM2 12l10 5 10-5M2 17l10 5 10-5'),
      box: path('m12 2 9 5v10l-9 5-9-5V7Zm-9 5 9 5 9-5m-9 5v10M7.5 4.5l9 5'),
      activity: path('M2 12h4.8L10 3l4 18 3.2-9H22'),
      wifi: path('M2 8a15 15 0 0 1 20 0M5.5 12a10 10 0 0 1 13 0m-9.6 3.8a5 5 0 0 1 6.2 0') + dot(12, 19.5),
      info: disk + dot(12, 8, 1.15) + path('M11 12h1v4.5h1'),
      help: disk + path('M9.3 9a2.8 2.8 0 1 1 4.3 2.3c-1 .6-1.6 1-1.6 2.3') + dot(12, 17, 1.1),
      git:
        path(
          'M10.5 2.7a2.1 2.1 0 0 1 3 0l7.8 7.8a2.1 2.1 0 0 1 0 3l-7.8 7.8a2.1 2.1 0 0 1-3 0l-7.8-7.8a2.1 2.1 0 0 1 0-3ZM8.1 5.2l8.4 8.4M11 8.1v8.4',
        ) +
        dot(11, 8.1, 1.8) +
        dot(11, 16.5, 1.8) +
        dot(16.5, 13.6, 1.8),
      branch:
        circle(6, 5, 2.7) +
        circle(6, 19, 2.7) +
        circle(18, 5, 2.7) +
        path('M6 7.7v8.6M18 7.7c0 6.7-12 1.7-12 8.6'),
      github: solid(
        'M12 1.3a10.7 10.7 0 0 0-3.4 20.86c.55.17.71-.23.71-.53v-2.04c-3.23.68-3.91-1.42-3.91-1.42-.44-1.13-1.14-1.47-1.14-1.47-.95-.66.07-.66.07-.66 1.07.09 1.62 1.09 1.62 1.09.95 1.64 2.5 1.18 3.42.89.08-.74.43-1.21.74-1.51-2.78-.3-5.22-1.41-5.22-5.73 0-1.23.46-2.36 1.24-3.15-.17-.52-.57-1.71.18-3.21 1.18-.05 2.57.8 3.22 1.2 1.63-.43 3.31-.43 4.94 0 .65-.4 2.04-1.25 3.22-1.2.75 1.5.35 2.69.18 3.21.78.79 1.24 1.92 1.24 3.15 0 4.32-2.44 5.43-5.22 5.73.5.45.8 1.2.8 2.1v3.02c0 .3.16.7.71.53A10.7 10.7 0 0 0 12 1.3Z',
      ),
      bot: rect(4, 7, 16, 13, 3.8) + path('M12 7V3M10 3h4M2 12v3m20-3v3M9 12v2m6-2v2'),
      spark: path(
        'M10 4c1.2 6.6 2.4 7.8 9 9-6.6 1.2-7.8 2.4-9 9-1.2-6.6-2.4-7.8-8-9 5.6-1.2 6.8-2.4 8-9ZM19 2v5m-2.5-2.5h5',
      ),
      eye: path('M1.8 12C7 2.4 17 2.4 22.2 12 17 21.6 7 21.6 1.8 12Z') + circle(12, 12, 3),
      expand: path('M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6'),
      shrink: path('M3 9h6V3m6 0v6h6M3 15h6v6m6 0v-6h6'),
      checkCircle: disk + path('m7.7 12.2 2.9 2.9 5.8-6'),
      alert:
        path('M10.15 4.05a2.1 2.1 0 0 1 3.7 0l8 13.9A2.1 2.1 0 0 1 20 21H4a2.1 2.1 0 0 1-1.85-3.05ZM12 9v4') +
        dot(12, 17, 1.1),
      filter: path('M2.5 4h19L14 12.5V19l-4 2v-8.5Z'),
      pin: path('M15 2.5 21.5 9l-3.3.8-4 4-.8 4.8-8-8 4.8-.8 4-4ZM9.4 14.6 2.5 21.5'),
      book: path('M12 6C9 3.5 5.5 3.5 2 4v15c3.5-.5 7-.5 10 2 3-2.5 6.5-2.5 10-2V4c-3.5-.5-7-.5-10 2Zm0 0v15'),
      file: path(
        'M7 2h6l6 6v11.5a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 5 19.5v-15A2.5 2.5 0 0 1 7 2Zm6 0v6h6M9 13h6m-6 4h4',
      ),
      archive: rect(2, 3, 20, 5, 1.6) + path('M4 8v10a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3V8m-10 5h4'),
      home: path('M3 11 12 3l9 8v8a2 2 0 0 1-2 2h-4v-7H9v7H5a2 2 0 0 1-2-2Z'),
      more: dot(12, 5) + dot(12, 12) + dot(12, 19),
      back: path('M20.5 12h-17m7-7-7 7 7 7'),
      key: path('M10.5 9a5.8 5.8 0 1 1 4.5 4.5l-3 3H9V19H7v2.5H2.5V17Z') + dot(17, 7, 1.25),
      database:
        '<ellipse cx="12" cy="5.6" rx="8.5" ry="3.3"/>' +
        path('M3.5 5.6v12.8c0 4.4 17 4.4 17 0V5.6M3.5 12c0 4.4 17 4.4 17 0'),
      wrench: path(
        'M12 5a6.6 6.6 0 0 1 6.7-2.2l-4.1 4.1.5 2 2 .5 4.1-4.1a6.6 6.6 0 0 1-8 8L6 20.5a2.1 2.1 0 1 1-3-3l7.2-7.2A6.6 6.6 0 0 1 12 5Z',
      ),
      link: path(
        'm10.5 6.5 2.4-2.4a5 5 0 1 1 7 7l-2.4 2.4a5 5 0 0 1-7 0m3 4-2.4 2.4a5 5 0 1 1-7-7l2.4-2.4a5 5 0 0 1 7 0',
      ),
      arrowRight: path('M3.5 12h17m-7-7 7 7-7 7'),
      logout: path('M10 3H6a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3h4m-1-9h13m-5-5 5 5-5 5'),
      cloud,
      stop: rect(5, 5, 14, 14, 2.2),
      compass: disk + path('m16.5 7.5-2.7 6.3-6.3 2.7 2.7-6.3Z'),
      chart: path('M3 3v16a2 2 0 0 0 2 2h16M8 16v-5m5 5V5m5 11V8'),
      grok: path('M19 8a8 8 0 1 0 1 4h-7m9-10-9 9'),
      codex: cloud + path('m8 10.5 2.8 2.8L8 16m5-1h4'),
      android:
        path('m5.9 4.3 2.5 4.4m9.7-4.4-2.5 4.4') +
        solid(
          'M1 18a11 11 0 0 1 22 0ZM6 13a1.2 1.2 0 1 0 2.4 0 1.2 1.2 0 1 0-2.4 0Zm9.6 0a1.2 1.2 0 1 0 2.4 0 1.2 1.2 0 1 0-2.4 0Z',
        ),
      web:
        windowFrame +
        path('M2 9h20') +
        dot(5.4, 6.3, 0.85) +
        dot(8.5, 6.3, 0.85) +
        path('m9.5 12.4-2.6 2.3 2.6 2.4m5-4.7 2.6 2.3-2.6 2.4'),
    }
  })()

  function i(name, size = 20) {
    const d = Number(size) > 0 && Number.isFinite(Number(size)) ? Number(size) : 20
    const body = Object.prototype.hasOwnProperty.call(utaruIconPaths, name)
      ? utaruIconPaths[name]
      : utaruIconPaths.help
    return (
      '<svg class="ic" xmlns="http://www.w3.org/2000/svg" width="' +
      d +
      '" height="' +
      d +
      '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      body +
      '</svg>'
    )
  }

  return { icon: i }
})()
