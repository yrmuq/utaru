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
  const desired = Date.UTC(year, month - 1, day, hour, minute)
  const wall = ms => {
    const p = zonedParts(ms, timeZone)
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  }
  // Check both offsets around a transition, including half-hour clock changes.
  const offsets = new Set([-1, 0, 1].map(day => {
    const sample = desired + day * 86_400_000
    return wall(sample) - sample
  }))
  const matches = [...offsets].map(offset => desired - offset).filter(t => wall(t) === desired)
  if (!matches.length) throw new Fault('UTR-685', 'This time does not exist on the selected date. Use a timer.')
  if (matches.length > 1) throw new Fault('UTR-686', 'This time occurs twice on the selected date. Use a timer.')
  return matches[0]
}

export function computeNextTimeMs(hour, minute, nowMs = Date.now(), timeZone = serverTimezone()) {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw new Fault('UTR-255', 'Enter a valid 24-hour time or timer duration.')
  }
  const today = zonedParts(nowMs, timeZone)
  const passed = hour * 60 + minute <= today.hour * 60 + today.minute
  const date = new Date(Date.UTC(today.year, today.month - 1, today.day + (passed ? 1 : 0)))
  return zonedWallTimeToUtcMs(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), hour, minute, timeZone)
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
