/** Check presentation independently of the decoder. A canvas capture
 * track may still be "live" long after it stopped producing frames.
 * Require repeated decoder progress across several local timer samples. */
export class PlaybackWatch {
  private previous?: { at: number; decoded: number; displayed: number }
  private lastDecode = 0
  private stagnantSince = 0
  private advances = 0
  reset() {
    this.previous = undefined
    this.advances = 0
  }
  stalled(at: number, decoded: number, displayed: number) {
    if (![at, decoded, displayed].every((v) => Number.isFinite(v) && v >= 0)) {
      this.reset()
      return false
    }
    const prev = this.previous
    this.previous = { at, decoded, displayed }
    if (
      !prev ||
      at <= prev.at ||
      at - prev.at > 2100 ||
      displayed !== prev.displayed ||
      decoded < prev.decoded ||
      at - this.lastDecode > 2200
    ) {
      this.stagnantSince = this.lastDecode = at
      this.advances = 0
      return false
    }
    if (decoded === prev.decoded) return false
    this.lastDecode = at
    return ++this.advances >= 3 && at - this.stagnantSince >= 3200
  }
}
