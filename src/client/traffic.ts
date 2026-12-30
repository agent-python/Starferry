export type TrafficReading = {
  sessionBytes?: number
  hourBytes?: number
}
export type Counters = {
  /** Local identifier only. Never written to a report or storage. */
  id: string
  received?: number
  sent?: number
}
const directions = ['sent', 'received'] as const
const MAX_SOURCES = 24
const WINDOW_MS = 15000

// ICE candidate pairs have independent cumulative counters. An ICE restart can
// create a fresh pair or bring back a previous one. WebSocket fallback has its
// own counters and can share the same meter for this session.
export class Traffic {
  private sources = new Map<string, Counters>()
  private total = 0
  private seen = false
  private history: { time: number; bytes: number }[] = []
  private lastTime = -1
  private atCapacity = false

  read(at: number, counters?: Counters): TrafficReading {
    const prior = this.seen ? { sessionBytes: this.total } : {}
    if (!Number.isFinite(at) || at < 0 || at < this.lastTime || !counters) return prior
    const { id } = counters
    const prev = this.sources.get(id)
    const entry: Counters = prev || { id }
    let valid = false
    for (const k of directions) {
      const n = counters[k]
      if (n == null || !Number.isSafeInteger(n) || n < 0) continue
      valid = true
      const last = entry[k]
      // At capacity, take a fresh baseline for unknown paths to avoid
      // counting historical bytes twice if an evicted pair reappears.
      const delta = last == null ? (this.atCapacity && !prev ? 0 : n) : n >= last ? n - last : n
      this.total = Math.min(Number.MAX_SAFE_INTEGER, this.total + delta)
      entry[k] = n
    }
    if (!valid) return prior
    this.seen = true
    if (prev) this.sources.delete(id)
    if (this.sources.size >= MAX_SOURCES) {
      this.atCapacity = true
      this.sources.delete(this.sources.keys().next().value!)
    }
    this.sources.set(id, entry)
    if (this.lastTime >= 0 && at - this.lastTime > 5000) this.history.length = 0
    this.lastTime = at
    const result: TrafficReading = { sessionBytes: this.total }
    const points = this.history
    // Keep a short, bounded time window, irrespective of sampling frequency.
    if (!points.length || at - points[points.length - 1].time >= 250)
      points.push({ time: at, bytes: this.total })
    while (points.length > 1 && points[1].time <= at - WINDOW_MS) points.shift()
    const dt = at - points[0].time
    if (dt >= 5000) {
      const estimate = Math.round(((this.total - points[0].bytes) * 3600000) / dt)
      if (Number.isSafeInteger(estimate)) result.hourBytes = estimate
    }
    return result
  }
}

export function trafficText(bytes: number | undefined) {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes === 0) return '0 MB'
  if (bytes < 100000) return '< 0.1 MB'
  if (bytes >= 1e9) return (bytes / 1e9).toFixed(2) + ' GB'
  return (bytes / 1e6).toFixed(bytes < 1e8 ? 1 : 0) + ' MB'
}

export function reachedNotice(total: number | undefined, thresholdMB: number) {
  return thresholdMB > 0 && total != null && Number.isFinite(total) && total >= thresholdMB * 1000000
}
