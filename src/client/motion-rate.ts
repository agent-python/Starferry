import type { Quality } from '../shared/protocol'

/** A higher capture ceiling still requires several seconds of healthy ACKs
 * and encode times before the transport will actually send at that rate. */
export function streamFrameLimit(q: Quality, codec: string) {
  if (codec === 'JPEG') return Math.min(q.fps, 12)
  if (codec === 'H264' && q.fps >= 60 && q.height <= 720 && q.mbps >= 3) return 60
  return Math.min(q.fps, 30)
}

// A cold codec may spend longer opening than encoding several frames.
// Keep at most one frame waiting for it, but don't block an implementation
// that buffers input. A genuinely slow first output still counts as load.
export class EncoderStart {
  private waiting = true
  constructor(private readonly started: number) {}
  hold(now: number) {
    return this.waiting && now >= this.started && now - this.started < 190
  }
  measure(now: number) {
    if (!this.waiting) return true
    this.waiting = false
    return now - this.started >= 240
  }
}

// 1280 × 720 at 60 fps fits AVC level 4.0 without raising the bandwidth
// ceiling. Probe only on an explicit 60+ FPS request at 720p or below.
export class MotionRate {
  private enabled = false
  private high = false
  private failed = false
  private stable = -1
  private count = 0
  private slow = 0
  private cooldown = -1
  private prior = -1
  private clear() {
    this.high = false
    this.stable = -1
    this.count = this.slow = 0
  }
  reset() {
    this.clear()
    this.enabled = false
    this.prior = -1
  }
  disable() {
    this.failed = true
    this.reset()
  }
  private lower(now: number) {
    if (this.high) this.cooldown = now + 9000
    this.clear()
  }
  allow(eligible: boolean, now: number, queue?: number) {
    if (this.failed || !eligible || !Number.isFinite(now)) {
      this.reset()
      return false
    }
    this.enabled = true
    if (this.prior >= 0 && (now - this.prior > 1800 || now < this.prior)) this.clear()
    if (queue === undefined || !Number.isFinite(queue) || queue < 0 || queue > 115) this.lower(now)
    return this.high
  }
  sample(ms: number, now: number, queue?: number) {
    if (
      !this.enabled ||
      this.failed ||
      !Number.isFinite(ms) ||
      ms < 0 ||
      !Number.isFinite(now) ||
      now < this.prior
    )
      return
    this.prior = now
    if (queue === undefined || queue < 0 || queue > 115 || !Number.isFinite(queue) || ms >= 140) {
      this.lower(now)
      return
    }
    if (now < this.cooldown) return
    if (this.high) {
      if (ms > 36 || queue > 85) {
        if (++this.slow >= 4) this.lower(now)
      } else this.slow = Math.max(0, this.slow - 1)
      return
    }
    if (queue > 60 || ms > 36) {
      if (++this.slow >= 3) this.clear()
      return
    }
    if (ms > 25) return
    if (this.stable < 0) this.stable = now
    if (++this.count >= 26 && now - this.stable >= 1600) {
      this.high = true
      this.slow = 0
    }
  }
}
