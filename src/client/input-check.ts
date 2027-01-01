import type { DataMessage } from '../shared/protocol'

type Message = Extract<DataMessage, { t: 'inputProbe' | 'inputStatus' }>
type Options = {
  host: boolean
  epoch: () => number | undefined
  check?: (epoch: number) => Promise<boolean>
  send: (m: Message) => boolean
  now?: () => number
}
export type CheckResult = 'ready' | 'busy' | 'blocked' | 'cancelled' | 'timeout'
const WAIT_MS = 5500
const MIN_INTERVAL_MS = 1800

// Session-local challenge on the reliable control channel. The sender supplies
// no operation, screen coordinate, helper command, or content to run.
export class InputCheck {
  private serial = 0
  private generation = 0
  private inflight = false
  private next = 0
  private pending?: {
    epoch: number
    nonce: number
    until: number
    done: (r: CheckResult) => void
    timer: ReturnType<typeof setTimeout>
  }
  private now: () => number
  constructor(private options: Options) {
    this.now = options.now ?? (() => performance.now())
  }
  private finish(result: CheckResult) {
    const p = this.pending
    if (!p) return
    this.pending = undefined
    clearTimeout(p.timer)
    p.done(result)
  }
  async run(): Promise<CheckResult> {
    const epoch = this.options.epoch()
    if (!epoch || this.options.host) return 'cancelled'
    const now = this.now()
    if (this.pending || now < this.next) return 'busy'
    const nonce = (this.serial = (this.serial % 0x7fffffff) + 1)
    this.next = now + MIN_INTERVAL_MS
    return new Promise<CheckResult>((done) => {
      this.pending = {
        epoch,
        nonce,
        until: now + WAIT_MS,
        done,
        timer: setTimeout(() => this.finish('timeout'), WAIT_MS),
      }
      try {
        if (!this.options.send({ t: 'inputProbe', epoch, nonce })) this.finish('blocked')
      } catch {
        this.finish('blocked')
      }
    })
  }
  async receive(m: Message) {
    if (m.t === 'inputStatus') {
      const p = this.pending
      if (this.options.host || !p || p.epoch !== m.epoch || p.nonce !== m.nonce) return
      if (this.options.epoch() !== p.epoch) return this.finish('cancelled')
      if (this.now() >= p.until) return this.finish('timeout')
      this.finish(m.ready ? 'ready' : 'blocked')
      return
    }
    if (!this.options.host || this.inflight || this.options.epoch() !== m.epoch) return
    const now = this.now()
    if (now < this.next) return
    this.next = now + MIN_INTERVAL_MS
    const generation = this.generation
    this.inflight = true
    let ready = false
    try {
      ready = (await this.options.check?.(m.epoch)) === true
    } catch {
      // Keep local errors and paths local.
    } finally {
      this.inflight = false
    }
    if (
      generation !== this.generation ||
      this.options.epoch() !== m.epoch ||
      this.now() - now >= WAIT_MS
    )
      return
    try {
      this.options.send({ t: 'inputStatus', epoch: m.epoch, nonce: m.nonce, ready })
    } catch {
      /* Closed between verification and delivery. */
    }
  }
  reset() {
    this.generation++
    this.finish('cancelled')
  }
}
