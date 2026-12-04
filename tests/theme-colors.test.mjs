import assert from 'node:assert/strict'
import { test } from 'node:test'
import catalog from '../terminal/themes.json' with { type: 'json' }
import '../terminal/ui/theme-colors.js'

function luminance(hex) {
  const weights = [0.2126, 0.7152, 0.0722]
  return hex.match(/[0-9a-f]{2}/gi).reduce((sum, byte, index) => {
    const channel = parseInt(byte, 16) / 255
    const linear = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    return sum + weights[index] * linear
  }, 0)
}

test('all account themes keep interface text readable on each browser background', () => {
  const { interfaceColors, isDark } = globalThis.UtaruTheme
  for (const [provider, themes] of Object.entries(catalog)) {
    for (const [name, palette] of Object.entries(themes)) {
      if (!palette) continue
      const colors = interfaceColors(palette)
      for (const text of ['foreground', 'accent', 'subtle', 'danger', 'warn']) {
        for (const surface of ['bar', 'tab', 'active', 'background']) {
          const [low, high] = [luminance(colors[text]), luminance(colors[surface])].sort((a, b) => a - b)
          assert.ok((high + 0.05) / (low + 0.05) >= 4.5, `${provider} ${name}: ${text} on ${surface}`)
        }
      }
    }
  }
  assert.equal(isDark(catalog.codex['solarized-dark'][0]), true)
  assert.equal(isDark(catalog.codex['solarized-light'][0]), false)
})
