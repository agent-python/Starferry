import { DeliveryBudget } from './delivery'
import type { Lane, Payload, StreamData, StreamPacket } from '../shared/stream'

type DataLane = Exclude<Lane, 'screen' | 'sound'>
export interface SessionChannel {
  readonly label: string
  readonly readyState: RTCDataChannelState
  readonly ordered: boolean
  readonly maxPacketLifeTime: number | null
  readonly maxRetransmits: number | null
  readonly bufferedAmount: number
  bufferedAmountLowThreshold: number
  binaryType: BinaryType
  onopen: ((e: Event) => void) | null
  onclose: ((e: Event) => void) | null
  onmessage: ((e: MessageEvent) => void) | null
  onbufferedamountlow: ((e: Event) => void) | null
  send(text: string): void
  send(chunk: ArrayBuffer): void
  close(): void
}
export const SLICE = 24 * 1024
const limits: Record<Lane, number> = {
  screen: SLICE * 24,
  sound: 8192,
  files: 32 * 1024,
  control: 144 * 1024,
  motion: 1536,
  snapshot: 32 * 1024,
}
const encoder = new TextEncoder(),
  decoder = new TextDecoder('utf-8', { fatal: true })
function toText(bytes: Uint8Array) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 6144) s += String.fromCharCode(...bytes.subarray(i, i + 6144))
  return btoa(s)
}
function toBytes(s: string) {
  const input = atob(s)
  const view = new Uint8Array(input.length)
  for (let i = 0; i < input.length; i++) view[i] = input.charCodeAt(i)
  return view
}

type Part = { n: number; lane: Lane; format: Payload; index: number; size: number; parts: Uint8Array[] }
// Reliable WSS delivers frames in order. No interleaved fragment streams,
// unbounded preallocation, or resending input after a reconnect.
export class PacketReader {
  private pending?: Part
  private previous = 0
  clear() {
    this.pending = undefined
    this.previous = 0
  }
  read(p: StreamData) {
    if (p.n <= this.previous) return
    if (p.part === 0) {
      if (this.pending) throw Error('上一条分片消息未结束')
      this.pending = { n: p.n, lane: p.lane, format: p.format, index: 0, size: 0, parts: [] }
    }
    const chain = this.pending
    if (
      !chain ||
      chain.index !== p.part ||
      chain.n !== p.n ||
      chain.format !== p.format ||
      chain.lane !== p.lane
    )
      throw Error('加密连接中的分片顺序异常')
    const bytes = toBytes(p.data)
    if (
      !bytes.length ||
      (!p.last && bytes.length !== SLICE) ||
      bytes.length > SLICE ||
      chain.size + bytes.length > limits[p.lane]
    )
      throw Error('传输分片无效')
    chain.parts.push(bytes)
    chain.index++
    chain.size += bytes.length
    if (!p.last) return
    this.pending = undefined
    this.previous = p.n
    if (chain.parts.length === 1) return bytes
    const combined = new Uint8Array(chain.size)
    let index = 0
    for (const part of chain.parts) {
      combined.set(part, index)
      index += part.length
    }
    return combined
  }
}
export class StreamChannel implements SessionChannel {
  readyState: RTCDataChannelState = 'connecting'
  ordered = true
  maxRetransmits = null
  maxPacketLifeTime = null
  bufferedAmountLowThreshold = 0
  binaryType: BinaryType = 'arraybuffer'
  onopen: SessionChannel['onopen'] = null
  onclose: SessionChannel['onclose'] = null
  onmessage: SessionChannel['onmessage'] = null
  onbufferedamountlow: SessionChannel['onbufferedamountlow'] = null
  constructor(
    readonly label: DataLane,
    private transport: StreamMux,
  ) {}
  get bufferedAmount() {
    // Limit unacknowledged file data so pointer input can get through on a
    // narrow uplink. The existing file and snapshot pumps use different windows.
    const weight = this.label === 'files' ? 12 : this.label === 'snapshot' ? 8 : 1
    if ((this.label === 'files' || this.label === 'snapshot') && this.transport.pacing())
      return 2 * 1024 * 1024
    return this.transport.backlog(this.label) * weight
  }
  open() {
    if (this.readyState !== 'connecting') return
    this.readyState = 'open'
    this.onopen?.(new Event('open'))
  }
  send(value: string | ArrayBuffer) {
    if (this.readyState !== 'open') throw Error('加密数据通道未就绪')
    const ok =
      typeof value === 'string'
        ? this.transport.transmit(this.label, 'text', encoder.encode(value))
        : this.transport.transmit(this.label, 'binary', new Uint8Array(value))
    if (!ok) throw Error('加密数据通道拥堵')
  }
  incoming(format: Payload, bytes: Uint8Array<ArrayBuffer>) {
    if (this.readyState !== 'open') return
    const data = format === 'text' ? decoder.decode(bytes) : bytes.buffer
    this.onmessage?.(new MessageEvent('message', { data }))
  }
  writable() {
    if (this.readyState === 'open' && this.bufferedAmount <= this.bufferedAmountLowThreshold)
      this.onbufferedamountlow?.(new Event('bufferedamountlow'))
  }
  close() {
    if (this.readyState === 'closed') return
    this.readyState = 'closed'
    this.onclose?.(new Event('close'))
    this.onopen = this.onclose = this.onmessage = this.onbufferedamountlow = null
  }
}

export class StreamMux {
  private sequence = 0
  private nextBulk = 0
  private wake?: ReturnType<typeof setTimeout>
  // Bound the combined bulk payload to ~2 MiB/s before base64. Keep enough
  // WSS message and byte budget for audio, input, video and acknowledgements.
  pacing() {
    if (this.closed) return false
    if (this.counts.files + this.counts.snapshot >= this.delivery.caps.bulk * 1024) return true
    const wait = this.nextBulk - performance.now()
    if (wait <= 18) return false
    if (!this.wake)
      this.wake = setTimeout(() => {
        this.wake = undefined
        this.channels.get('files')?.writable()
      }, Math.ceil(wait))
    return true
  }
  readonly delivery = new DeliveryBudget()
  private pending = new Map<number, { lane: Lane; bytes: number; sent: number; jpeg: boolean }>()
  private reader = new PacketReader()
  private budget = 0
  private closed = false
  private counts: Record<Lane, number> = {
    control: 0,
    files: 0,
    snapshot: 0,
    motion: 0,
    screen: 0,
    sound: 0,
  }
  private channels = new Map<DataLane, StreamChannel>()
  readonly volume = { sent: 0, received: 0, video: 0, audio: 0, packets: 0 }
  constructor(
    private send: (p: StreamPacket) => void,
    private media: (lane: 'screen' | 'sound', format: Payload, bytes: Uint8Array<ArrayBuffer>) => void,
  ) {}
  create(name: DataLane) {
    const channel = new StreamChannel(name, this)
    this.channels.set(name, channel)
    return channel
  }
  backlog(lane?: Lane) {
    return lane ? this.counts[lane] : this.budget
  }
  reset() {
    clearTimeout(this.wake)
    this.wake = undefined
    this.nextBulk = 0
    this.delivery.reset()
    this.reader.clear()
    this.pending.clear()
    this.budget = 0
    for (const lane of Object.keys(this.counts) as Lane[]) this.counts[lane] = 0
  }
  transmit(lane: Lane, format: Payload, bytes: Uint8Array) {
    if (
      this.closed ||
      !bytes.length ||
      bytes.length > limits[lane] ||
      this.pending.size >= 768 ||
      this.budget + bytes.length > 1_048_576
    )
      return false
    if (lane === 'files' || lane === 'snapshot')
      this.nextBulk = Math.max(this.nextBulk, performance.now()) + bytes.byteLength / 2048
    const n = ++this.sequence
    this.pending.set(n, {
      lane,
      bytes: bytes.byteLength,
      sent: performance.now(),
      jpeg: lane === 'screen' && format === 'jpeg',
    })
    this.budget += bytes.length
    this.counts[lane] += bytes.length
    if (lane === 'screen') this.volume.video += bytes.byteLength
    if (lane === 'sound') this.volume.audio += bytes.byteLength
    for (let i = 0, part = 0; i < bytes.length; i += SLICE, part++) {
      const data = toText(bytes.subarray(i, i + SLICE))
      this.volume.sent += data.length
      this.volume.packets++
      this.send({ op: 'data', n, format, lane, part, last: i + SLICE >= bytes.length, data })
    }
    return true
  }
  receive(p: Extract<StreamPacket, { op: 'data' | 'ack' }>) {
    if (this.closed) return
    if (p.op === 'ack') {
      const item = this.pending.get(p.n)
      if (!item) return
      this.pending.delete(p.n)
      this.counts[item.lane] -= item.bytes
      this.budget -= item.bytes
      this.delivery.feedback(item.sent, performance.now(), item.bytes, this.budget, item.jpeg)
      if (item.lane !== 'screen' && item.lane !== 'sound') this.channels.get(item.lane)?.writable()
      if (item.lane === 'snapshot') this.channels.get('files')?.writable()
      return
    }
    const bytes = this.reader.read(p)
    this.volume.received += p.data.length
    this.volume.packets++
    if (!bytes) return
    if (p.lane === 'screen' || p.lane === 'sound') {
      if (p.lane === 'screen') this.volume.video += bytes.byteLength
      else this.volume.audio += bytes.byteLength
      this.media(p.lane, p.format, bytes)
    } else this.channels.get(p.lane)?.incoming(p.format, bytes)
    this.send({ op: 'ack', n: p.n })
  }
  open() {
    for (const channel of this.channels.values()) channel.open()
  }
  close() {
    this.closed = true
    this.reset()
    for (const ch of this.channels.values()) ch.close()
    this.channels.clear()
  }
}
