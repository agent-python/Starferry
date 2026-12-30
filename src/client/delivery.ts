// Back-pressure for the reliable compatibility stream. Packets for input
// and video share an ordered socket, so restrict new work before encoding.
// Only locally measured, ordered ACKs inform the controller.
const limits = [
  { height: 1080, fps: 30, mbps: 6, screen: 136, bulk: 88 },
  { height: 720, fps: 25, mbps: 3.2, screen: 82, bulk: 58 },
  { height: 540, fps: 19, mbps: 1.65, screen: 46, bulk: 42 },
  { height: 432, fps: 15, mbps: 0.85, screen: 24, bulk: 23 },
  { height: 360, fps: 12, mbps: 0.48, screen: 15, bulk: 14 },
  { height: 270, fps: 8, mbps: 0.21, screen: 9, bulk: 9 },
] as const

export class DeliveryBudget {
  private level = 0
  private baseline = Infinity
  private lastAck = -1
  private lastChange = -Infinity
  private congested = -1
  private clear = -1
  private excess = 0
  private photoRate = 0
  private high = 0
  private low = 0
  get caps() {
    return limits[this.level]
  }
  get jpegMbps() {
    return Math.max(this.caps.mbps, this.photoRate)
  }
  get delay() {
    return this.lastAck < 0 ? undefined : Math.round(this.excess)
  }
  get step() {
    return this.level
  }
  reset() {
    this.level = 0
    this.photoRate = 0
    this.baseline = Infinity
    this.lastAck = -1
    this.lastChange = -Infinity
    this.congested = -1
    this.clear = -1
    this.excess = 0
    this.high = this.low = 0
  }
  feedback(sent: number, at: number, bytes: number, outstanding: number, jpeg = false) {
    if (
      !Number.isFinite(at) ||
      !Number.isFinite(sent) ||
      sent < 0 ||
      at < sent ||
      at < this.lastAck ||
      !Number.isFinite(bytes) ||
      bytes < 1 ||
      !Number.isFinite(outstanding) ||
      outstanding < 0
    )
      return
    const elapsed = at - sent
    if (elapsed > 6000 || (this.lastAck >= 0 && at - this.lastAck > 4500)) {
      this.high = this.low = 0
      this.congested = this.clear = -1
      this.lastAck = at
      this.photoRate = 0
      return
    }
    this.lastAck = at
    // After reconfiguration queued packets from the old profile may still
    // arrive. Do not change multiple profiles based on that single burst.
    if (sent < this.lastChange) return
    this.baseline = Math.min(this.baseline, elapsed)
    const excess = Math.max(0, elapsed - this.baseline)
    this.excess = this.excess * 0.7 + excess * 0.3
    // Each JPEG is a complete image. At the smallest sizes, a video codec
    // bitrate alone can limit it to a single update per second. Use a
    // fraction of measured image throughput while the ACK queue is short,
    // with a hard cap and the normal in-flight window still in force.
    if (jpeg && bytes >= 4096) {
      const observed = (bytes * 8) / Math.max(60, excess) / 1000
      const target = Math.min(1.05, observed * 0.68)
      this.photoRate =
        excess > 240 || outstanding > 64 * 1024 || elapsed >= 1300
          ? 0
          : target < this.photoRate
            ? target
            : this.photoRate * 0.55 + target * 0.45
    }
    // Sparse input, audio or ACKs alone cannot indicate a video backlog.
    if (bytes < 1024 && outstanding < 8192) return
    const high = excess > 125 && this.excess > 95
    const normal = excess < 95 && this.excess < 72
    if (high) {
      this.clear = -1
      this.low = 0
      if (this.congested < 0) this.congested = at
      this.high++
      if (this.high >= 3 && at - this.congested >= 190 && at - this.lastChange >= 1150) {
        this.change(at, this.level + (this.excess > 340 ? 2 : 1))
      }
    } else if (normal) {
      this.congested = -1
      this.high = 0
      if (this.clear < 0) this.clear = at
      this.low++
      // A slow JPEG stream can deliver very few samples per second. Wait for
      // both time and multiple independent ACKs, probing the lowest levels
      // sooner. Larger quality jumps require a longer stable period.
      const stableFor = this.level >= 3 ? 3100 : this.level === 2 ? 4500 : 5900
      if (this.level && this.low >= (this.level >= 3 ? 6 : 10) && at - this.clear >= stableFor)
        this.change(at, this.level - 1)
    } else {
      this.congested = this.clear = -1
      this.high = this.low = 0
    }
  }
  private change(at: number, level: number) {
    const target = Math.max(0, Math.min(limits.length - 1, level))
    if (target === this.level) return
    this.level = target
    this.lastChange = at
    this.high = this.low = 0
    this.clear = this.congested = -1
    this.excess = 0
  }
}
