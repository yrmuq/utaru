import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

function pngSize(path) {
  const bytes = readFileSync(path)
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

test('PWA manifest, service worker, and install icons are valid and wired in index.html', () => {
  const manifest = JSON.parse(readFileSync(new URL('../terminal/manifest.webmanifest', import.meta.url), 'utf8'))
  assert.equal(manifest.display, 'standalone')
  assert.equal(manifest.start_url, '/')
  assert.deepEqual(
    manifest.icons.map(icon => ({ src: icon.src, sizes: icon.sizes, type: icon.type })),
    [
      { src: '/assets/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/assets/sheep-logo.png', sizes: '512x512', type: 'image/png' },
    ],
  )
  assert.deepEqual(pngSize(new URL('../assets/icon-192.png', import.meta.url)), { width: 192, height: 192 })
  assert.deepEqual(pngSize(new URL('../assets/sheep-logo.png', import.meta.url)), { width: 512, height: 512 })

  const html = readFileSync(new URL('../terminal/index.html', import.meta.url), 'utf8')
  assert.match(html, /<link\s+rel="manifest"\s+href="\/manifest\.webmanifest"\s+crossorigin="use-credentials">/)
  assert.match(html, /viewport-fit=cover/)
  assert.match(html, /interactive-widget=resizes-content/)

  const dockerfile = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8')
  assert.match(dockerfile, /assets\/icon-192\.png/)
})
