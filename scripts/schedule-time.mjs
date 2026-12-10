import { Fault } from './fault.mjs'

export function serverTimezone() {
  const candidates = [process.env.TZ, Intl.DateTimeFormat().resolvedOptions().timeZone, 'UTC']
  for (const raw of candidates) {
    const tz = typeof raw === 'string' ? raw.trim() : ''
    if (!tz) continue
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(0)
      return tz
    } catch { /* Try next fallback timezone. */ }
  }
  return 'UTC'
}

function zonedParts(ms, timeZone) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
  const parts = Object.fromEntries(formatter.formatToParts(new Date(ms)).map(part => [part.type, part.value]))
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour === '24' ? '0' : parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  }
}

export function zonedWallTimeToUtcMs(year, month, day, hour, minute, timeZone = serverTimezone()) {
  const desired = Date.UTC(year, month - 1, day, hour, minute, 0, 0)
  let guess = desired
  for (let i = 0; i < 3; i++) {
    const actual = zonedParts(guess, timeZone)
    const actualAsUtc = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, actual.second, 0)
    const diff = desired - actualAsUtc
    if (diff === 0) break
    guess += diff
  }
  return guess
}

export function computeNextTimeMs(hour, minute, nowMs = Date.now(), timeZone = serverTimezone()) {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw new Fault('UTR-255', 'Enter a valid 24-hour time or timer duration.')
  }
  const today = zonedParts(nowMs, timeZone)
  let runAt = zonedWallTimeToUtcMs(today.year, today.month, today.day, hour, minute, timeZone)
  if (runAt <= nowMs) {
    const tomorrow = new Date(Date.UTC(today.year, today.month - 1, today.day + 1))
    runAt = zonedWallTimeToUtcMs(
      tomorrow.getUTCFullYear(),
      tomorrow.getUTCMonth() + 1,
      tomorrow.getUTCDate(),
      hour,
      minute,
      timeZone,
    )
  }
  return runAt
}

export function computeTimerMs(hours, minutes, nowMs = Date.now()) {
  if (!Number.isInteger(hours) || hours < 0 || hours > 168 || !Number.isInteger(minutes) || minutes < 0 || minutes > 59) {
    throw new Fault('UTR-255', 'Enter a valid 24-hour time or timer duration.')
  }
  const totalMinutes = hours * 60 + minutes
  if (totalMinutes <= 0) {
    throw new Fault('UTR-255', 'Enter a valid 24-hour time or timer duration.')
  }
  return nowMs + totalMinutes * 60_000
}

export function resolveScheduledRunAt(payload, nowMs = Date.now(), timeZone = serverTimezone()) {
  const kind = payload?.kind
  if (kind === 'time') {
    return computeNextTimeMs(Number(payload.hour), Number(payload.minute), nowMs, timeZone)
  }
  if (kind === 'timer') {
    return computeTimerMs(Number(payload.hours ?? 0), Number(payload.minutes ?? 0), nowMs)
  }
  throw new Fault('UTR-255', 'Enter a valid 24-hour time or timer duration.')
}

export function formatWallTime(ms, timeZone = serverTimezone()) {
  const parts = zonedParts(ms, timeZone)
  const pad = value => String(value).padStart(2, '0')
  return {
    time: `${pad(parts.hour)}:${pad(parts.minute)}`,
    date: `${pad(parts.day)}.${pad(parts.month)}`,
    isoDate: `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`,
    hour: parts.hour,
    minute: parts.minute,
  }
}
