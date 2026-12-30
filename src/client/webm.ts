// A MediaRecorder timeslice can occur while the encoder is still writing
// the four-byte EBML identifier. Keep at most three bytes between callbacks.
// The main process continues to reject anything without a full WebM header.
export class WebMStart {
  private prefix?: Blob
  private joined = false

  add(blob: Blob): Blob | undefined {
    if (!blob.size) return
    if (this.joined) return blob
    const next = this.prefix ? new Blob([this.prefix, blob], { type: blob.type }) : blob
    if (next.size < 4) {
      this.prefix = next
      return
    }
    this.prefix = undefined
    this.joined = true
    return next
  }
}
