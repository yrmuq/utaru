'use strict'

;(function (root) {
  function rgb(hex) {
    return [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16))
  }

  function mix(from, to, amount) {
    const end = rgb(to)
    return '#' + rgb(from).map((value, index) =>
      Math.round(value + (end[index] - value) * amount).toString(16).padStart(2, '0')).join('')
  }

  function luminance(hex) {
    const [red, green, blue] = rgb(hex).map(value => {
      const channel = value / 255
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue
  }

  function isDark(background) {
    return luminance(background) < 0.179
  }

  function contrastText(color, backgrounds) {
    const surfaces = backgrounds.map(luminance)
    const contrast = value => {
      const light = luminance(value)
      return Math.min(...surfaces.map(surface => (Math.max(light, surface) + 0.05) / (Math.min(light, surface) + 0.05)))
    }
    if (contrast(color) >= 4.5) return color
    const endpoint = contrast('#ffffff') > contrast('#000000') ? '#ffffff' : '#000000'
    for (let step = 1; step < 20; step++) {
      const candidate = mix(color, endpoint, step / 20)
      if (contrast(candidate) >= 4.5) return candidate
    }
    return endpoint
  }

  function interfaceColors([background, foreground, accent]) {
    const bar = mix(background, foreground, 0.05)
    const tab = mix(background, foreground, 0.09)
    const active = mix(background, accent, 0.18)
    const surfaces = [background, bar, tab, active]
    return {
      background, bar, tab, active, border: mix(background, foreground, 0.24),
      foreground: contrastText(foreground, surfaces),
      accent: contrastText(accent, surfaces),
      subtle: contrastText(mix(background, foreground, 0.76), surfaces),
      danger: contrastText(isDark(background) ? '#f38ba8' : '#a81e40', surfaces),
      warn: contrastText(isDark(background) ? '#f59e0b' : '#87540d', surfaces),
    }
  }

  root.UtaruTheme = { isDark, interfaceColors }
})(globalThis)
