// Minimal QR code SVG generator (Byte mode, ECC Level L, Versions 1..10).
const CAPACITIES = [0, 17, 32, 53, 78, 106, 134, 154, 192, 230, 271]
const TOTAL_CODEWORDS = [0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346]
const EC_CODEWORDS_PER_BLOCK = [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18]
const BLOCK_COUNTS = [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4]
const ALIGNMENTS = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]]

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x = x & 0x80 ? ((x << 1) ^ 0x11d) & 0xff : (x << 1) & 0xff
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]
}

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function rsGenerator(degree) {
  let poly = [1]
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0)
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i])
    }
    poly = next
  }
  return poly
}

function rsRemainder(data, ecCount) {
  const gen = rsGenerator(ecCount)
  const buf = new Uint8Array(data.length + ecCount)
  buf.set(data)
  for (let i = 0; i < data.length; i++) {
    const factor = buf[i]
    if (!factor) continue
    for (let j = 0; j < gen.length; j++) buf[i + j] ^= gfMul(gen[j], factor)
  }
  return buf.slice(data.length)
}

function encodeBits(bytes, version) {
  const bits = []
  const push = (value, count) => {
    for (let i = count - 1; i >= 0; i--) bits.push((value >> i) & 1)
  }
  push(0b0100, 4) // Byte mode
  push(bytes.length, version >= 10 ? 16 : 8)
  for (const byte of bytes) push(byte, 8)
  const totalDataBytes = TOTAL_CODEWORDS[version] - EC_CODEWORDS_PER_BLOCK[version] * BLOCK_COUNTS[version]
  const maxBits = totalDataBytes * 8
  push(0, Math.min(4, maxBits - bits.length))
  while (bits.length % 8 !== 0) bits.push(0)
  const padBytes = [0xec, 0x11]
  for (let i = 0; bits.length < maxBits; i++) push(padBytes[i % 2], 8)
  const data = new Uint8Array(totalDataBytes)
  for (let i = 0; i < totalDataBytes; i++) {
    let val = 0
    for (let b = 0; b < 8; b++) val = (val << 1) | bits[i * 8 + b]
    data[i] = val
  }
  return data
}

function interleave(data, version) {
  const blocks = BLOCK_COUNTS[version]
  const ecCount = EC_CODEWORDS_PER_BLOCK[version]
  const shortLen = Math.floor(data.length / blocks)
  const longStart = blocks - (data.length % blocks)
  const dataBlocks = []
  const ecBlocks = []
  let offset = 0
  for (let i = 0; i < blocks; i++) {
    const len = shortLen + (i >= longStart ? 1 : 0)
    const slice = data.slice(offset, offset + len)
    offset += len
    dataBlocks.push(slice)
    ecBlocks.push(rsRemainder(slice, ecCount))
  }
  const out = []
  const maxData = Math.max(...dataBlocks.map(b => b.length))
  for (let i = 0; i < maxData; i++) {
    for (const block of dataBlocks) if (i < block.length) out.push(block[i])
  }
  for (let i = 0; i < ecCount; i++) {
    for (const block of ecBlocks) out.push(block[i])
  }
  return out
}

function buildMatrix(version) {
  const size = version * 4 + 17
  const grid = Array.from({ length: size }, () => new Int8Array(size).fill(-1))
  const reserved = Array.from({ length: size }, () => new Uint8Array(size))
  const setFixed = (r, c, val) => {
    grid[r][c] = val
    reserved[r][c] = 1
  }
  const finder = (row, col) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = row + dr
        const c = col + dc
        if (r < 0 || r >= size || c < 0 || c >= size) continue
        const on = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4))
        setFixed(r, c, on ? 1 : 0)
      }
    }
  }
  finder(0, 0)
  finder(0, size - 7)
  finder(size - 7, 0)
  for (let i = 8; i < size - 8; i++) {
    const bit = (i + 1) % 2
    setFixed(6, i, bit)
    setFixed(i, 6, bit)
  }
  for (const r of ALIGNMENTS[version]) {
    for (const c of ALIGNMENTS[version]) {
      if (reserved[r][c]) continue
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const on = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0)
          setFixed(r + dr, c + dc, on ? 1 : 0)
        }
      }
    }
  }
  setFixed(size - 8, 8, 1)
  for (let i = 0; i < 9; i++) {
    if (i !== 6) reserved[8][i] = reserved[i][8] = 1
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = 1
    reserved[size - 1 - i][8] = 1
  }
  if (version >= 7) {
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 3; j++) {
        reserved[i][size - 11 + j] = 1
        reserved[size - 11 + j][i] = 1
      }
    }
  }
  return { size, grid, reserved }
}

function formatBits(mask) {
  const data = (0b01 << 3) | mask // ECC L = 01
  let rem = data << 10
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) rem ^= 0x537 << (i - 10)
  }
  return ((data << 10) | rem) ^ 0x5412
}

function versionBits(version) {
  let rem = version << 12
  for (let i = 17; i >= 12; i--) {
    if ((rem >> i) & 1) rem ^= 0x1f25 << (i - 12)
  }
  return (version << 12) | rem
}

const MASK_FNS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
]

function applyFormatAndVersion(grid, size, version, mask) {
  const fmt = formatBits(mask)
  for (let i = 0; i < 15; i++) {
    const bit = (fmt >> i) & 1
    if (i < 6) grid[i][8] = bit
    else if (i < 8) grid[i + 1][8] = bit
    else grid[size - 15 + i][8] = bit
    if (i < 8) grid[8][size - 1 - i] = bit
    else if (i < 9) grid[8][15 - i] = bit
    else grid[8][14 - i] = bit
  }
  if (version >= 7) {
    const ver = versionBits(version)
    for (let i = 0; i < 18; i++) {
      const bit = (ver >> i) & 1
      grid[Math.floor(i / 3)][size - 11 + (i % 3)] = bit
      grid[size - 11 + (i % 3)][Math.floor(i / 3)] = bit
    }
  }
}

function penalty(grid, size) {
  let score = 0
  for (let r = 0; r < size; r++) {
    let run = 1
    for (let c = 1; c < size; c++) {
      if (grid[r][c] === grid[r][c - 1]) run++
      else {
        if (run >= 5) score += run - 2
        run = 1
      }
    }
    if (run >= 5) score += run - 2
  }
  for (let c = 0; c < size; c++) {
    let run = 1
    for (let r = 1; r < size; r++) {
      if (grid[r][c] === grid[r - 1][c]) run++
      else {
        if (run >= 5) score += run - 2
        run = 1
      }
    }
    if (run >= 5) score += run - 2
  }
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = grid[r][c]
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3
    }
  }
  return score
}

export function qrSvg(text) {
  const bytes = Buffer.from(String(text), 'utf8')
  const version = CAPACITIES.findIndex((cap, idx) => idx > 0 && bytes.length <= cap)
  if (version < 1) throw new Error('QR payload too large')
  const codewords = interleave(encodeBits(bytes, version), version)
  const bits = []
  for (const cw of codewords) for (let b = 7; b >= 0; b--) bits.push((cw >> b) & 1)
  const { size, grid, reserved } = buildMatrix(version)

  let bestGrid = null
  let bestScore = Infinity
  for (let mask = 0; mask < 8; mask++) {
    const trial = grid.map(row => new Int8Array(row))
    let bitIndex = 0
    let up = true
    for (let col = size - 1; col > 0; col -= 2) {
      if (col === 6) col--
      for (let i = 0; i < size; i++) {
        const row = up ? size - 1 - i : i
        for (const dc of [0, -1]) {
          const c = col + dc
          if (reserved[row][c]) continue
          const raw = bitIndex < bits.length ? bits[bitIndex++] : 0
          trial[row][c] = raw ^ (MASK_FNS[mask](row, c) ? 1 : 0)
        }
      }
      up = !up
    }
    applyFormatAndVersion(trial, size, version, mask)
    const score = penalty(trial, size)
    if (score < bestScore) {
      bestScore = score
      bestGrid = trial
    }
  }

  const quiet = 2
  const dim = size + quiet * 2
  let path = ''
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (bestGrid[r][c] === 1) path += `M${c + quiet},${r + quiet}h1v1h-1z`
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges"><rect width="${dim}" height="${dim}" fill="#ffffff"/><path d="${path}" fill="#000000"/></svg>`
}
