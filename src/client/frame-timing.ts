type ClockSample = { captureTime?: number; receiveTime?: number; expectedDisplayTime: number }
export type FrameStats = { captureToDisplay?: number; receiveToDisplay?: number; timedFrames?: number }
function interval(start: number | undefined, end: number) {
  if (
    start == null ||
    !Number.isFinite(start) ||
    start <= 0 ||
    !Number.isFinite(end) ||
    start > end ||
    end - start > 5000
  )
    return
  return end - start
}
function median(values: number[]) {
  if (values.length < 2) return
  const sorted = values.slice().sort((x, y) => x - y)
  const mid = sorted.length >> 1
  return Math.round(10 * (sorted.length % 2 ? sorted[mid] : (sorted[mid] + sorted[mid - 1]) / 2)) / 10
}

// estimate capture -> expected presentation in the local clock domain. No
// media bytes, raw timestamps, RTP counters or identifiers leave this sampler.
export class FrameTiming {
  private remote: number[] = []
  private local: number[] = []
  private remove?: () => void
  add(m: ClockSample) {
    const display = m.expectedDisplayTime
    const after = interval(m.receiveTime, display),
      all = interval(m.captureTime, display)
    if (after != null && this.local.length < 32) this.local.push(after)
    if (all != null && (after == null || all >= after) && this.remote.length < 32) this.remote.push(all)
  }
  take(): FrameStats {
    const captureToDisplay = median(this.remote),
      receiveToDisplay = median(this.local)
    const timedFrames = this.remote.length
    this.clear()
    return {
      captureToDisplay,
      receiveToDisplay,
      timedFrames: captureToDisplay == null ? undefined : timedFrames,
    }
  }
  clear() {
    this.remote = []
    this.local = []
  }
  stop() {
    this.remove?.()
    this.remove = undefined
    this.clear()
  }
  observe(video: HTMLVideoElement, presented?: () => void) {
    this.stop()
    if (
      typeof video.requestVideoFrameCallback !== 'function' ||
      typeof video.cancelVideoFrameCallback !== 'function'
    )
      return
    let timer: ReturnType<typeof setTimeout> | undefined,
      callback: number | undefined,
      stopped = false
    const cancel = () => {
      clearTimeout(timer)
      if (callback !== undefined) video.cancelVideoFrameCallback(callback)
      callback = undefined
    }
    const queue = () => {
      if (stopped || document.hidden) return
      callback = video.requestVideoFrameCallback((now, meta) => {
        callback = undefined
        if (stopped || document.hidden) return
        if (!video.paused && !video.ended && Math.abs(meta.expectedDisplayTime - now) < 250) {
          this.add(meta)
          presented?.()
        }
        timer = setTimeout(queue, 98)
      })
    }
    const changed = () => {
      cancel()
      this.clear()
      queue()
    }
    document.addEventListener('visibilitychange', changed)
    this.remove = () => {
      stopped = true
      document.removeEventListener('visibilitychange', changed)
      cancel()
    }
    queue()
    const dispose = this.remove
    return () => {
      if (this.remove === dispose) this.stop()
    }
  }
}

// Start a new subpath at each gap. Missing frames or suspended sessions must
// not appear as zero latency in a graph.
export function timeline(values: (number | undefined)[]) {
  const rows = values.slice(-40)
  const visible = rows.map((v) => (v == null || v < 0 || !Number.isFinite(v) ? undefined : v))
  const ceiling = Math.max(50, Math.ceil(Math.max(...visible.map((v) => v ?? 0)) / 10) * 10)
  const line = visible
    .map((v, i) =>
      v == null
        ? ''
        : (visible[i - 1] == null ? 'M' : 'L') +
          (1 + (278 * i) / Math.max(1, visible.length - 1)).toFixed(1) +
          ' ' +
          (65 - (v / ceiling) * 60).toFixed(1),
    )
    .join(' ')
  return { line, ceiling, points: visible.filter((v) => v != null).length }
}
