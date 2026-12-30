import type { Quality } from '../shared/protocol'
import type { Reading } from './stats'

export type Protection = { ceiling: Quality; step: number; cause: 'network' | 'decode' | 'stable' }
export function sameQuality(a: Quality, b: Quality) {
  return (
    a.fps === b.fps &&
    a.height === b.height &&
    a.mbps === b.mbps &&
    a.adaptive === b.adaptive &&
    a.detail === b.detail
  )
}
export function qualitySteps(target: Quality) {
  const steps = [{ ...target }]
  const lower = (fps: number, height: Quality['height'], ratio: number, mbps: number) => {
    const previous = steps.at(-1)!
    const value: Quality = {
      ...target,
      fps: Math.min(fps, previous.fps),
      height: Math.min(previous.height, height) as Quality['height'],
      mbps: Math.min(previous.mbps, mbps, Math.max(1, Math.round(target.mbps * ratio))),
    }
    if (!sameQuality(value, previous)) steps.push(value)
  }
  lower(
    target.fps > 90 ? 90 : target.fps > 60 ? 60 : target.fps > 45 ? 45 : target.fps > 30 ? 30 : 24,
    2160,
    0.68,
    65,
  )
  lower(target.fps > 90 ? 60 : 30, target.detail ? 1440 : 1080, 0.46, 26)
  lower(30, target.detail ? 1080 : 720, 0.3, 8)
  lower(15, target.detail ? 720 : 540, 0.18, 3)
  return steps
}

/** Conservative viewer-side cap changes above the browser's built-in congestion controller.
 * Never infer congestion from a static desktop, hidden tab or a long but stable route. */
export class AutoQuality {
  private steps: Quality[]
  private level = 0
  private history: Reading[] = []
  private stableSince?: number
  private stumbles = 0
  private smoothCount = 0
  private nextDown = 0
  private cause: Protection['cause'] = 'stable'
  constructor(ceiling: Quality) {
    this.steps = qualitySteps(ceiling)
  }
  get target() {
    return this.steps[this.level]
  }
  get info(): Protection {
    return { ceiling: this.steps[0], step: this.level, cause: this.cause }
  }
  resetWindow() {
    this.history = []
    this.clearRecovery()
  }
  private clearRecovery() {
    this.stableSince = undefined
    this.stumbles = 0
    this.smoothCount = 0
  }
  sample(m: Reading, visible = true, playout: number | null = null) {
    const at = m.at,
      last = this.history.at(-1)?.at
    if (!visible || !m.playing || !m.width || !m.height) {
      this.resetWindow()
      return
    }
    if (last !== undefined && (at - last > 3200 || at <= last)) this.resetWindow()
    const q = this.target
    this.history.push(m)
    if (this.history.length > 6) this.history.shift()
    const usable = m.packets >= 5 && m.fps >= 3
    const cpu = (r: Reading) =>
      r.fps >= 3 && r.fps < q.fps * 0.72 && (r.processing || 0) > (1000 / q.fps) * 0.92
    // Deliberately selected playout delay is not congestion. In a 25-second
    // recovery period allow up to two isolated measurements to miss the
    // smooth target. A burst, major stall, or loss still resets the window.
    const bufferLimit = Math.max(100, (playout || 0) + 45)
    const smooth = usable && m.loss < 1 && m.jitter < 26 && (m.buffer ?? 0) < bufferLimit && !cpu(m)
    if (smooth) {
      this.stableSince ??= at
      this.smoothCount++
    } else if (this.level > 0 && this.stableSince != null) {
      const severe =
        (m.packets >= 10 && m.loss >= 4) || m.jitter >= 90 || (m.buffer ?? 0) >= bufferLimit + 130
      if (severe || this.smoothCount < 4 || this.stumbles >= 2) this.clearRecovery()
      else {
        this.stumbles++
        this.smoothCount = 0
      }
    }
    if (
      this.level > 0 &&
      this.stableSince != null &&
      at - this.stableSince >= 25_000 &&
      this.smoothCount >= 4
    ) {
      this.level--
      this.cause = 'stable'
      this.nextDown = at + 9000
      this.resetWindow()
      return this.target
    }
    const rows = this.history
    if (
      this.level === this.steps.length - 1 ||
      rows.length < 6 ||
      at - this.history[0].at < 4200 ||
      at < this.nextDown
    )
      return
    const packets = rows.reduce((sum, r) => sum + r.packets, 0)
    const lost = rows.reduce((sum, r) => sum + r.missing, 0)
    const loss =
      packets >= 120 &&
      lost / packets >= 0.03 &&
      rows.filter((r) => r.packets >= 10 && r.loss >= 2).length >= 4
    const jitter =
      rows.filter((r) => r.packets >= 10 && r.jitter >= 45 && (r.buffer ?? 0) >= bufferLimit).length >=
      4
    if (!loss && !jitter && rows.filter(cpu).length < 5) return
    this.level++
    this.cause = loss || jitter ? 'network' : 'decode'
    this.nextDown = at + 12_000
    this.resetWindow()
    return this.target
  }
}
