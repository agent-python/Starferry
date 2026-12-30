import type { ChannelMessage } from '../shared/protocol'

type RecordMessage = ChannelMessage<'record' | 'recordAck'>
type Callbacks = {
  host: boolean
  allowed: () => boolean
  epoch: () => number | undefined
  send: (message: RecordMessage) => boolean
  indicator: (on: boolean) => void
  now?: () => number
}
type Request = {
  id: string
  seq: number
  ackSeq: number
  last: number
  ackAt: number
  pending?: (ok: boolean) => void
  interrupted: () => void
}

/** A recording starts only after the host has turned its indicator on.
 * Receipts are tied to this attempt, so an old reply cannot start a later recording. */
export class RecordSignal {
  private current?: Request
  private ending?: string
  private shown?: string
  private clock: () => number
  constructor(private io: Callbacks) {
    this.clock = io.now || (() => performance.now())
  }
  get active() {
    return !!this.current && !this.current.pending && this.io.allowed()
  }
  open(interrupted: () => void): Promise<boolean> {
    if (this.io.host || !this.io.allowed() || this.current || !this.sendEnd())
      return Promise.resolve(false)
    return new Promise((resolve) => {
      const now = this.clock()
      const req: Request = {
        id: crypto.randomUUID(),
        seq: 1,
        ackSeq: 0,
        last: now,
        ackAt: now,
        pending: resolve,
        interrupted,
      }
      this.current = req
      if (!this.announce(req)) {
        this.current = undefined
        resolve(false)
      }
    })
  }
  private announce(req: Request) {
    return this.io.send({ t: 'record', id: req.id, seq: req.seq, on: true, epoch: this.io.epoch() })
  }
  private sendEnd() {
    if (!this.ending) return true
    if (!this.io.send({ t: 'record', id: this.ending, seq: 0, on: false })) return false
    this.ending = undefined
    return true
  }
  end(interrupted = false) {
    if (this.io.host) {
      if (this.shown) {
        this.shown = undefined
        this.io.indicator(false)
      }
      return
    }
    const req = this.current
    if (!req) return
    this.current = undefined
    this.ending = req.id
    this.sendEnd()
    if (req.pending) req.pending(false)
    else if (interrupted) req.interrupted()
  }
  tick() {
    if (this.io.host) return
    this.sendEnd()
    const req = this.current
    if (!req) return
    const now = this.clock()
    if (!this.io.allowed() || now - req.ackAt > (req.pending ? 5000 : 9000)) {
      this.end(true)
      return
    }
    if (!req.pending && now - req.last >= 2500) {
      req.seq++
      req.last = now
      this.announce(req)
    }
  }
  receive(msg: RecordMessage) {
    if (this.io.host && msg.t === 'record') {
      if (!msg.on) {
        if (this.shown === msg.id) this.end()
        return
      }
      const allowed =
        this.io.allowed() && this.io.epoch() === msg.epoch && (!this.shown || this.shown === msg.id)
      if (allowed && !this.shown) {
        this.shown = msg.id
        this.io.indicator(true)
      }
      this.io.send({ t: 'recordAck', id: msg.id, seq: msg.seq, allowed })
    } else if (!this.io.host && msg.t === 'recordAck') {
      const req = this.current
      if (!req || req.id !== msg.id || msg.seq !== req.seq || msg.seq <= req.ackSeq) return
      if (
        !msg.allowed ||
        !this.io.allowed() ||
        this.clock() - req.ackAt > (req.pending ? 5000 : 9000)
      ) {
        this.end(true)
        return
      }
      req.ackSeq = msg.seq
      req.ackAt = this.clock()
      const opened = req.pending
      req.pending = undefined
      opened?.(true)
    }
  }
}
