import {
  approvalLimit,
  canUseTools,
  commitLimit,
  restartDelay,
  sensitive,
  toolNames,
  toolResults,
  type DeskApi,
  type DeskCommand,
  type ScreenTool,
  type ToolMessage,
  type ToolOutcome,
} from '../shared/desktop-tools'
import type { StartInfo } from '../shared/protocol'

type Pending = {
  request: DeskCommand
  phase: 'requested' | 'prompt' | 'countdown' | 'executing'
  until: number
  ready?: number
}
export type DeskState = { available?: boolean; pending?: Pending; last?: string }
type Options = {
  host: boolean
  current: () => StartInfo | undefined
  send: (message: ToolMessage, epoch: number) => boolean
  change: (state: DeskState) => void
  notice: (message: string) => void
  native?: DeskApi
}

// Role, session, grant and epoch are checked on both sides, then independently
// again in Electron. Only a local UI action can enter approve().
export class DeskExchange {
  private state: DeskState = {}
  private last = 0
  private requested = 0
  private lastPrompt = -Infinity
  private lastCheck = -Infinity
  private checking?: ReturnType<typeof setTimeout>
  private timer?: ReturnType<typeof setTimeout>
  constructor(private opt: Options) {}
  private update(patch: DeskState) {
    this.state = { ...this.state, ...patch }
    this.opt.change(this.state)
  }
  private active(p: Pending) {
    const info = this.opt.current()
    return (
      this.state.pending?.request === p.request &&
      canUseTools(info) &&
      info.id === p.request.id &&
      info.epoch === p.request.epoch &&
      Date.now() < this.state.pending.until
    )
  }
  private schedule(p: Pending) {
    clearTimeout(this.timer)
    this.timer = setTimeout(
      () => {
        if (this.state.pending !== p) return
        if (p.phase === 'executing') this.done(p, 'failed')
        else this.cancel('expired')
      },
      Math.max(0, p.until - Date.now()),
    )
    this.update({ pending: p, last: undefined })
  }
  check() {
    const info = this.opt.current()
    if (this.opt.host || !canUseTools(info) || this.checking || this.state.available === true) return
    if (!this.opt.send({ op: 'check' }, info.epoch)) {
      this.update({ available: false })
      return
    }
    this.checking = setTimeout(() => {
      this.checking = undefined
      if (!this.state.available) this.update({ available: false })
    }, 3000)
  }
  request(tool: ScreenTool) {
    const info = this.opt.current()
    if (this.opt.host || !canUseTools(info) || this.state.pending || !this.state.available) return false
    const n = ++this.requested
    const request: DeskCommand = { tool, n, epoch: info.epoch, id: info.id, stage: 'apply' }
    if (!this.opt.send({ op: 'request', n, tool }, info.epoch)) return false
    this.schedule({
      request,
      phase: 'requested',
      until: Date.now() + (sensitive(tool) ? approvalLimit + 4000 : 7000),
    })
    return true
  }
  private done(p: Pending, result: ToolOutcome) {
    if (this.state.pending?.request !== p.request) return
    clearTimeout(this.timer)
    const { n, epoch, tool } = p.request
    if (this.opt.host) this.opt.send({ op: 'result', n, result }, epoch)
    const last = toolNames[tool] + ' · ' + toolResults[result]
    this.update({ pending: undefined, last })
    if (!this.opt.host || sensitive(tool)) this.opt.notice(last)
  }
  private clearNative(p: Pending) {
    if (this.opt.host && this.opt.native && sensitive(p.request.tool))
      void this.opt.native({ ...p.request, stage: 'cancel' }).catch(() => {})
  }
  cancel(result: 'cancelled' | 'expired' = 'cancelled') {
    const p = this.state.pending
    if (!p || p.phase === 'executing') return
    if (!this.opt.host) this.opt.send({ op: 'cancel', n: p.request.n }, p.request.epoch)
    this.clearNative(p)
    this.done(p, result)
  }
  reset() {
    clearTimeout(this.timer)
    clearTimeout(this.checking)
    this.checking = undefined
    if (this.state.pending) this.clearNative(this.state.pending)
    this.state = {}
    this.opt.change(this.state)
  }
  approve() {
    const p = this.state.pending
    if (!this.opt.host || !p || p.phase !== 'requested' || !sensitive(p.request.tool)) return
    if (!this.active(p)) return this.cancel('expired')
    const next = { ...p, phase: 'prompt' as const, until: Date.now() + approvalLimit }
    if (!this.opt.send({ op: 'prompt', n: p.request.n }, p.request.epoch)) return this.cancel()
    this.schedule(next)
    void this.apply(next, false)
  }
  commit() {
    const p = this.state.pending
    if (
      this.opt.host ||
      p?.phase !== 'countdown' ||
      p.request.tool !== 'restart' ||
      !p.ready ||
      Date.now() < p.ready ||
      !this.active(p)
    )
      return false
    if (!this.opt.send({ op: 'commit', n: p.request.n }, p.request.epoch)) return false
    this.schedule({ ...p, phase: 'executing', until: Date.now() + 9000 })
    return true
  }
  private async apply(p: Pending, commit: boolean) {
    if (!this.opt.host || !this.opt.native || !this.active(p)) return this.cancel('expired')
    const { n, epoch, tool } = p.request
    if (commit) {
      const next: Pending = { ...p, phase: 'executing', until: Date.now() + 5000 }
      this.schedule(next)
      p = next
    }
    try {
      const result = await this.opt.native({ ...p.request, stage: commit ? 'commit' : 'apply' })
      if (this.state.pending !== p) return
      if (result === 'countdown') {
        if (
          !this.active(p) ||
          tool !== 'restart' ||
          commit ||
          !this.opt.send({ op: 'countdown', n }, epoch)
        )
          return this.cancel()
        const ready = Date.now() + restartDelay
        this.schedule({ ...p, phase: 'countdown', ready, until: ready + commitLimit })
      } else this.done(p, result)
    } catch {
      this.done(p, 'failed')
    }
  }
  receive(message: ToolMessage, epoch: number) {
    const info = this.opt.current()
    if (!canUseTools(info) || info.epoch !== epoch) return
    const now = Date.now()
    const current = this.state.pending
    if (this.opt.host) {
      if (!this.opt.native) return
      if (message.op === 'check') {
        if (now - this.lastCheck < 500) return
        this.lastCheck = now
        this.opt.send({ op: 'supported' }, epoch)
        return
      }
      if (message.op === 'cancel' && current && current.request.n === message.n) return this.cancel()
      if (
        message.op === 'commit' &&
        current?.phase === 'countdown' &&
        current.request.tool === 'restart' &&
        current.request.n === message.n &&
        current.ready &&
        now >= current.ready &&
        this.active(current)
      ) {
        void this.apply(current, true)
        return
      }
      if (message.op !== 'request' || message.n <= this.last) return
      const { tool, n } = message
      this.last = n
      if (current || (sensitive(tool) && now - this.lastPrompt < 10000)) {
        this.opt.send({ op: 'result', n, result: 'busy' }, epoch)
        return
      }
      const request: DeskCommand = { id: info.id, epoch, n, tool, stage: 'apply' }
      const p: Pending = {
        request,
        phase: 'requested',
        until: now + (sensitive(tool) ? approvalLimit : 5500),
      }
      this.schedule(p)
      if (sensitive(tool)) {
        this.lastPrompt = now
        this.opt.notice('对方申请' + toolNames[tool] + '，请在本机处理')
      } else void this.apply(p, false)
      return
    }
    if (message.op === 'supported') {
      clearTimeout(this.checking)
      this.checking = undefined
      this.update({ available: true })
      return
    }
    if (!current || !('n' in message) || current.request.n !== message.n || !this.active(current))
      return
    if (message.op === 'result') return this.done(current, message.result)
    if (!sensitive(current.request.tool)) return
    if (message.op === 'prompt' && current.phase === 'requested')
      this.schedule({ ...current, phase: 'prompt', until: now + approvalLimit + 4000 })
    if (message.op === 'countdown' && current.request.tool === 'restart' && current.phase === 'prompt')
      this.schedule({
        ...current,
        phase: 'countdown',
        ready: now + restartDelay,
        until: now + restartDelay + commitLimit,
      })
  }
}
