/**
 * Schedule from new video frames where possible. Poll at the normal rate
 * when a hidden or detached source cannot supply presentation callbacks.
 * Keep fractional deadlines so a 16/17 ms compositor or a delayed callback
 * doesn't turn a request for 30 fps into alternating 33/66 ms waits.
 */
export class CapturePacing {
  private due = -Infinity
  private last = -Infinity
  private rate = 0
  private timer?: ReturnType<typeof setTimeout>
  private callback?: { source: HTMLVideoElement; id: number }
  private beat = -Infinity
  private run = 0
  eligible(now: number, fps: number) {
    if (!Number.isFinite(now) || !Number.isFinite(fps) || fps < 1 || fps > 60) return false
    if (this.rate !== fps || now < this.last) return true
    const period = 1000 / fps
    return now + Math.min(5, period / 4) >= this.due && now - this.last >= period * 0.56
  }
  mark(now: number, fps: number) {
    const period = 1000 / fps
    if (this.rate !== fps || now < this.last || now - this.due > period / 2) this.due = now
    this.due += period
    this.rate = fps
    this.last = now
  }
  watch(source: HTMLVideoElement, fps: number, task: () => void) {
    clearTimeout(this.timer)
    const run = this.run
    const period = 1000 / fps
    if (
      !this.callback &&
      typeof source.requestVideoFrameCallback === 'function' &&
      typeof source.cancelVideoFrameCallback === 'function'
    ) {
      const entry = { source, id: 0 }
      try {
        entry.id = source.requestVideoFrameCallback(() => {
          if (this.run !== run || this.callback !== entry) return
          this.callback = undefined
          this.beat = performance.now()
          task()
        })
        this.callback = entry
      } catch {
        /* Keep the timer fallback. */
      }
    }
    const active = performance.now() - this.beat < Math.max(100, period * 3)
    const wait = active ? Math.max(38, Math.ceil(period * 1.6)) : Math.max(7, Math.floor(period))
    this.timer = setTimeout(() => {
      if (this.run === run) task()
    }, wait)
  }
  reset() {
    this.run++
    clearTimeout(this.timer)
    const old = this.callback
    this.callback = undefined
    if (old) {
      try {
        old.source.cancelVideoFrameCallback(old.id)
      } catch {
        /* Retired callback checks run. */
      }
    }
    this.due = this.last = this.beat = -Infinity
    this.rate = 0
  }
}
