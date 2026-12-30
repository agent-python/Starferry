import type { Device } from '../shared/config'
import type { WakeAction } from '../shared/protocol'
import { randomId } from './transfer'

type Result = Extract<WakeAction, { op: 'close' }>['result']
type Local = Pick<Device, 'origin' | 'id' | 'label'>
export type WakeState = { label: string; phase: 'offered' | 'requested' | 'sending'; until: number }
type Options = {
  host: boolean
  allowed: () => boolean
  send: (action: WakeAction) => boolean
  change: (state?: WakeState) => void
  notify: (text: string) => void
  confirm?: (device: Local, until: number) => Promise<'sent' | 'simulated' | 'declined'>
  now?: () => number
}
const message: Record<Result, string> = {
  sent: '唤醒包已发送，目标电脑是否开机取决于设备设置',
  simulated: '模拟校验完成，未发送唤醒包',
  expired: '唤醒申请已过期',
  declined: '未同意本次唤醒申请',
  withdrawn: '已撤回协助唤醒',
  failed: '未能发送唤醒包，请检查本机网络和设备设置',
}
/** Only the peer who owns the LAN can select a destination. An incoming request
 * never calls an OS API. The owner must use the local confirm button each time. */
export class WakeExchange {
  private token = ''
  private device?: Local
  private state?: WakeState
  private timer?: ReturnType<typeof setTimeout>
  private now: () => number
  private lastOffer = -Infinity
  constructor(private options: Options) {
    this.now = options.now || Date.now
  }
  private display(next: WakeState) {
    clearTimeout(this.timer)
    this.state = next
    this.timer = setTimeout(() => this.expire(), Math.max(1, next.until - this.now() + 5))
    this.options.change(next)
  }
  private expire() {
    if (!this.state) return
    if (this.state.until <= this.now()) this.finish('expired')
    else this.display(this.state)
  }
  private valid() {
    if (!this.state || !this.options.allowed()) return false
    if (this.state.until <= this.now()) {
      this.expire()
      return false
    }
    return true
  }
  private finish(result: Result) {
    if (!this.state) return
    if (this.options.host && this.options.allowed())
      this.options.send({ op: 'close', token: this.token, result })
    this.options.notify(message[result])
    this.reset()
  }
  reset() {
    clearTimeout(this.timer)
    this.device = undefined
    this.token = ''
    if (this.state) {
      this.state = undefined
      this.options.change()
    }
  }
  offer(value: Local) {
    const label = value.label.trim().slice(0, 40)
    if (!this.options.host || !this.options.confirm || !this.options.allowed() || !label || this.state)
      return false
    const token = randomId()
    if (!this.options.send({ op: 'offer', token, label })) return false
    this.token = token
    this.device = { id: value.id, origin: value.origin, label }
    this.display({ label, phase: 'offered', until: this.now() + 120000 })
    return true
  }
  request() {
    if (this.options.host || !this.valid() || this.state?.phase !== 'offered') return
    if (!this.options.send({ op: 'ask', token: this.token })) {
      this.options.notify('请求没有发出，请稍后再试')
      return
    }
    this.display({
      ...this.state,
      phase: 'requested',
      until: Math.min(this.state.until, this.now() + 45000),
    })
  }
  dismiss() {
    if (!this.options.host || !this.valid() || this.state?.phase === 'sending') return
    this.finish(this.state?.phase === 'requested' ? 'declined' : 'withdrawn')
  }
  async confirm() {
    if (
      !this.options.host ||
      !this.options.confirm ||
      !this.device ||
      !this.valid() ||
      this.state?.phase !== 'requested'
    )
      return
    const token = this.token
    this.display({ ...this.state, phase: 'sending' })
    try {
      const result = await this.options.confirm(this.device, this.state.until)
      if (this.token === token && this.valid()) this.finish(result)
    } catch {
      if (this.token === token && this.valid()) this.finish('failed')
    }
  }
  receive(packet: WakeAction) {
    if (!this.options.allowed()) return
    if (!this.options.host && packet.op === 'offer') {
      if (this.state) return
      const announce = this.now() - this.lastOffer > 3000
      this.lastOffer = this.now()
      this.token = packet.token
      this.display({ phase: 'offered', label: packet.label, until: this.now() + 120000 })
      if (announce) this.options.notify('对方提供了协助唤醒，请在会话工具查看')
      return
    }
    if (!this.token || packet.token !== this.token || !this.valid()) return
    if (this.options.host && packet.op === 'ask' && this.state?.phase === 'offered' && this.device) {
      this.display({
        ...this.state,
        phase: 'requested',
        until: Math.min(this.state.until, this.now() + 45000),
      })
      this.options.notify('对方申请唤醒本机选定的设备，请在会话工具中处理')
    } else if (!this.options.host && packet.op === 'close') {
      if (this.state?.phase === 'offered' && !['expired', 'withdrawn'].includes(packet.result)) return
      this.finish(packet.result)
    }
  }
}
