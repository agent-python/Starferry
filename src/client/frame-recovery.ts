// WSS hosts periodically resend even a stationary screen. A control ping can
// still succeed while the browser decoder or its output video has stalled.
// RTC can legitimately send nothing while idle and is excluded from this test.
export type RefreshKind = 'manual' | 'foreground' | 'stalled' | 'player'
export class FrameRecovery {
  private lastFrame?: number
  private lastRequest?: number
  private barrier?: number
  private retries = 0
  private keyframes = 0
  reset() {
    this.lastFrame = this.lastRequest = this.barrier = undefined
    this.retries = this.keyframes = 0
  }
  painted(now: number) {
    if (this.barrier !== undefined) return
    this.lastFrame = now
    this.retries = this.keyframes = 0
  }
  key() {
    if (this.barrier === undefined) this.keyframes = Math.min(3, this.keyframes + 1)
  }
  overdue(now: number) {
    if (this.lastFrame === undefined || this.lastFrame > now) this.lastFrame = now
    const delay = this.retries < 2 ? 3150 : this.retries < 4 ? 5500 : 12000
    return this.barrier === undefined && now - this.lastFrame >= delay
  }
  request(now: number, kind: RefreshKind) {
    if (
      this.barrier !== undefined ||
      (kind !== 'foreground' &&
        this.lastRequest !== undefined &&
        now >= this.lastRequest &&
        now - this.lastRequest < 850)
    )
      return
    // Silence alone does not prove that the decoder failed. Only change format when
    // multiple complete keyframes have arrived but the decoder produced none.
    const fallback = kind === 'stalled' && this.retries > 0 && this.keyframes >= 2
    if (kind === 'foreground') this.retries = this.keyframes = 0
    if (fallback) this.keyframes = 0
    this.lastRequest = this.barrier = this.lastFrame = now
    this.retries++
    return { fallback }
  }
  // Older, queued pongs must not unlock video. A subsequent ping can also
  // release this barrier if an individual send was throttled.
  acknowledged(when: number, now: number) {
    if (this.barrier === undefined || when < this.barrier || !Number.isFinite(when)) return false
    this.barrier = undefined
    this.lastFrame = now
    return true
  }
}
