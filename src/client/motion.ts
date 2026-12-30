import type { RemoteInput } from '../shared/protocol'

type Motion = Extract<RemoteInput, { t: 'move' | 'wheel' | 'relative' }>
const clamp = (n: number) => Math.min(4096, Math.max(-4096, n))

/** Pass the first sample without delay; then coalesce bursts into 4 ms windows.
 * Absolute positions keep the newest point. Deltas are added, not replaced. */
export class MotionQueue {
  private last = -Infinity
  private pending?: Motion
  private timer?: ReturnType<typeof setTimeout>
  constructor(
    private send: (e: RemoteInput, fast: boolean) => void,
    private clock = () => performance.now(),
  ) {}
  private flush(reliable = false) {
    clearTimeout(this.timer)
    this.timer = undefined
    const event = this.pending
    this.pending = undefined
    if (event) {
      this.last = this.clock()
      this.send(event, !reliable && event.t !== 'wheel')
    }
  }
  push(e: RemoteInput) {
    if (e.t === 'reset') {
      this.clear()
      this.send(e, false)
      return
    }
    if (e.t !== 'move' && e.t !== 'relative' && e.t !== 'wheel') {
      if (e.t !== 'pulse') this.flush(true)
      this.send(e, false)
      return
    }
    if (this.pending && this.pending.t !== e.t) this.flush()
    const last = this.pending
    this.pending =
      e.t === 'move' || !last || last.t === 'move'
        ? e
        : { t: e.t, dx: clamp(last.dx + e.dx), dy: clamp(last.dy + e.dy) }
    const remaining = 4 - (this.clock() - this.last)
    if (remaining <= 0) this.flush()
    else if (!this.timer) this.timer = setTimeout(() => this.flush(), Math.ceil(remaining))
  }
  clear() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.pending = undefined
    this.last = -Infinity
  }
}

/** Pointer positions use an unordered channel. A late update must not move
 * the pointer back across a newer click or a release-all barrier. */
export class MotionOrder {
  private latest = 0
  private resetAt = 0
  accept(event: RemoteInput, seq?: number) {
    if (seq === undefined) return true
    if (event.t === 'reset') {
      this.resetAt = Math.max(this.resetAt, seq)
      this.latest = Math.max(this.latest, seq)
      return true
    }
    if (event.t === 'move' || event.t === 'relative') {
      if (seq <= this.resetAt) return false
      if (event.t === 'move' && seq <= this.latest) return false
      if (event.t === 'move') this.latest = seq
    }
    if (event.t === 'button' && event.x !== undefined) this.latest = Math.max(this.latest, seq)
    return true
  }
}
