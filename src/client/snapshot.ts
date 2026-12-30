import { z } from 'zod'
import type { SessionChannel } from './stream-channel'
import { pagePng } from './board'
import { sourceRegion, regionBounds, type SourceRegion } from './region'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { asJson, FINGERPRINT } from '../shared/protocol'
import { decodeChunk, encodeChunk, randomId } from './transfer'

const id = z.string().regex(/^[a-f0-9]{32}$/)
const maxSize = 40 * 1024 * 1024
const step = 16 * 1024 - 40
const epoch = z.number().int().nonnegative().optional()
const packets = z.discriminatedUnion('t', [
  z.object({ t: z.literal('request'), id, epoch }).strict(),
  z.object({ t: z.literal('region'), id, epoch, region: sourceRegion }).strict(),
  z
    .object({
      t: z.literal('begin'),
      id,
      partial: z.literal(true).optional(),
      size: z.number().int().min(33).max(maxSize),
    })
    .strict(),
  z.object({ t: z.literal('end'), id, hash: z.string().regex(FINGERPRINT) }),
  z.object({ t: z.literal('cancel'), id }),
  z.object({ t: z.literal('failure'), id }),
])
type Packet = z.infer<typeof packets>
type Request = {
  abort: AbortController
  id: string
  region?: SourceRegion
  since: number
  size: number
  position: number
  chunks: Uint8Array<ArrayBuffer>[]
  hash: ReturnType<typeof sha256.create>
}
export type Snapshot =
  | { state: 'waiting' | 'receiving'; progress: number }
  | { state: 'ready'; region?: SourceRegion; width: number; height: number; url: string; size: number }
type Options = {
  host: boolean
  allowed: () => boolean
  epoch: () => number | undefined
  source: () => MediaStream | undefined
  notify: (s: string) => void
  change: (data?: Snapshot) => void
}
export function pngSize(header: Uint8Array) {
  if (header.length < 33) throw Error('图片不完整')
  const d = new DataView(header.buffer, header.byteOffset, header.byteLength)
  if (
    d.getUint32(0) !== 0x89504e47 ||
    d.getUint32(4) !== 0x0d0a1a0a ||
    d.getUint32(8) !== 13 ||
    d.getUint32(12) !== 0x49484452
  )
    throw Error('仅支持 PNG 截图')
  const width = d.getUint32(16),
    height = d.getUint32(20)
  regionBounds(width, height)
  return { width, height }
}

type Capture = new (track: MediaStreamTrack) => { grabFrame(): Promise<ImageBitmap> }

// Reuse the already authorized video track. Starting a second video player can
// stall on 4K streams. Browsers without grabFrame retain the video path.
export async function stillBitmap(track: MediaStreamTrack, timeout = 2300) {
  const factory = (globalThis as unknown as { ImageCapture?: Capture }).ImageCapture
  if (!factory || !track.enabled || track.readyState !== 'live') return
  let expired = false,
    timer: ReturnType<typeof setTimeout> | undefined
  try {
    const pending = new factory(track).grabFrame().then((image) => {
      if (!expired && track.enabled && track.readyState === 'live' && image.width && image.height)
        return image
      image.close()
    })
    return await Promise.race([
      pending,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => {
          expired = true
          resolve(undefined)
        }, timeout)
      }),
    ])
  } catch {
    return
  } finally {
    clearTimeout(timer)
  }
}

async function backgroundPng(
  image: CanvasImageSource,
  region: ReturnType<typeof regionBounds>,
  signal?: AbortSignal,
) {
  if (
    signal?.aborted ||
    typeof Worker === 'undefined' ||
    typeof OffscreenCanvas === 'undefined' ||
    typeof createImageBitmap !== 'function'
  )
    return
  let worker: Worker | undefined
  let bitmap: ImageBitmap | undefined
  try {
    // Crop before transferring, and leave the original frame available if
    // this web view cannot construct a worker or transfer an ImageBitmap.
    bitmap = await createImageBitmap(
      image as ImageBitmapSource,
      region.x,
      region.y,
      region.width,
      region.height,
    )
    if (signal?.aborted) return
    const task = (worker = new Worker(new URL('./still-worker.ts', import.meta.url), {
      type: 'module',
    }))
    return await new Promise<Blob | undefined>((resolve) => {
      const cancel = () => done()
      const done = (value?: Blob) => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        resolve(value)
      }
      const timer = setTimeout(cancel, 5600)
      signal?.addEventListener('abort', cancel, { once: true })
      task.onmessage = ({ data }) =>
        done(data instanceof Blob && data.type === 'image/png' && data.size ? data : undefined)
      task.onerror = (e) => {
        e.preventDefault()
        cancel()
      }
      task.onmessageerror = cancel
      try {
        task.postMessage(bitmap, [bitmap!])
        bitmap = undefined
      } catch {
        cancel()
      }
    })
  } catch {
    return
  } finally {
    bitmap?.close()
    worker?.terminate()
  }
}
async function encodeFrame(
  image: CanvasImageSource,
  width: number,
  height: number,
  selection?: SourceRegion,
  signal?: AbortSignal,
) {
  const rect = regionBounds(width, height, selection)
  const result = await backgroundPng(image, rect, signal)
  if (signal?.aborted) throw Error('已取消截图')
  if (result) {
    if (result.size > maxSize) throw Error('图片过大')
    return result
  }
  const canvas = document.createElement('canvas')
  try {
    canvas.width = rect.width
    canvas.height = rect.height
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true })
    if (!ctx) throw Error('无法采集截图')
    ctx.drawImage(image, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height)
    const blob = await new Promise<Blob>((ok, fail) =>
      canvas.toBlob((b) => (b ? ok(b) : fail(Error('截图编码失败'))), 'image/png'),
    )
    if (blob.size > maxSize) throw Error('图片过大')
    return blob
  } finally {
    canvas.width = canvas.height = 1
  }
}

// Read the already-approved source, never request another display or a new permission.
export async function sourceFrame(stream: MediaStream, selection?: SourceRegion, signal?: AbortSignal) {
  const track = stream.getVideoTracks()[0]
  if (!track || !track.enabled || track.readyState !== 'live') throw Error('当前没有可用画面')
  // For a single immutable board page, preserve the RGB pixels of the
  // sanitized page. Converting it to a video frame first can subsample color.
  const page = await pagePng(stream, selection)
  if (page) {
    if (page.size > maxSize) throw Error('图片过大')
    return page
  }
  const image = await stillBitmap(track)
  const check = () => {
    if (
      signal?.aborted ||
      !track.enabled ||
      track.readyState !== 'live' ||
      stream.getVideoTracks()[0] !== track
    )
      throw Error('共享来源已变化')
  }
  if (image) {
    try {
      check()
      const encoded = await encodeFrame(image, image.width, image.height, selection, signal)
      check()
      return encoded
    } finally {
      image.close()
    }
  }
  check()
  const v = document.createElement('video')
  v.muted = true
  v.playsInline = true
  v.srcObject = new MediaStream([track])
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      v.play(),
      new Promise<never>((_, fail) => {
        timer = setTimeout(() => fail(Error('等待截图超时')), 4000)
      }),
    ])
    check()
    const encoded = await encodeFrame(v, v.videoWidth, v.videoHeight, selection, signal)
    check()
    return encoded
  } finally {
    clearTimeout(timer)
    v.pause()
    v.srcObject = null
  }
}

export class SnapshotPipe {
  private wire?: SessionChannel
  private active?: Request
  private url?: string
  private timer?: ReturnType<typeof setTimeout>
  private last = -10000
  private nextUpdate = 0
  private nextRefresh = 0
  constructor(private opt: Options) {}
  attach(channel: SessionChannel) {
    if (
      this.wire ||
      !channel.ordered ||
      channel.maxRetransmits !== null ||
      channel.maxPacketLifeTime !== null
    ) {
      channel.close()
      return
    }
    this.wire = channel
    channel.binaryType = 'arraybuffer'
    channel.onmessage = (e) => this.receive(e.data)
    channel.onclose = () => {
      if (this.wire !== channel) return
      this.discard(false)
      this.wire = undefined
    }
  }
  private send(packet: Packet) {
    if (this.wire?.readyState !== 'open') return false
    try {
      this.wire.send(JSON.stringify(packet))
      return true
    } catch {
      return false
    }
  }
  private arm(req: Request, initial = false) {
    const now = performance.now()
    if (!initial && now < this.nextRefresh) return
    this.nextRefresh = initial ? now : now + 1000
    clearTimeout(this.timer)
    this.timer = setTimeout(
      () => {
        if (this.active !== req) return
        this.discard()
        this.opt.notify('源画面截图超时，请重试')
      },
      Math.max(0, Math.min(initial ? 16000 : 25000, req.since + 240000 - now)),
    )
  }
  private begin(id: string, region?: SourceRegion) {
    this.discard(false)
    this.active = {
      abort: new AbortController(),
      id,
      region,
      since: performance.now(),
      size: 0,
      position: 0,
      chunks: [],
      hash: sha256.create(),
    }
    this.arm(this.active, true)
    return this.active
  }
  request(region?: SourceRegion) {
    if (this.opt.host || !this.opt.allowed() || this.wire?.readyState !== 'open')
      return this.opt.notify('截图通道暂不可用')
    if (this.active) return
    if (region && !sourceRegion.safeParse(region).success) return this.opt.notify('请重新选择截图范围')
    if (performance.now() - this.last < 1500) return this.opt.notify('请稍等片刻再截图')
    this.last = performance.now()
    const { id } = this.begin(randomId(), region),
      epoch = this.opt.epoch()
    if (!this.send(region ? { t: 'region', id, region, epoch } : { t: 'request', id, epoch })) {
      this.discard(false)
      this.opt.notify('无法请求截图')
      return
    }
    this.opt.change({ state: 'waiting', progress: 0 })
  }
  discard(announce = true) {
    this.active?.abort.abort()
    if (this.active && announce) this.send({ t: 'cancel', id: this.active.id })
    clearTimeout(this.timer)
    if (this.url) URL.revokeObjectURL(this.url)
    if (this.active || this.url) this.opt.change()
    this.url = undefined
    this.active = undefined
  }
  private async provide(id: string, epoch?: number, region?: SourceRegion) {
    const ch = this.wire
    if (
      epoch !== this.opt.epoch() ||
      !this.opt.allowed() ||
      !ch ||
      this.active ||
      performance.now() - this.last < 1500
    ) {
      this.send({ t: 'failure', id })
      return
    }
    const stream = this.opt.source()
    if (!stream) {
      this.send({ t: 'failure', id })
      return
    }
    this.last = performance.now()
    const req = this.begin(id, region)
    const valid = () =>
      this.active === req &&
      epoch === this.opt.epoch() &&
      this.opt.allowed() &&
      this.opt.source() === stream &&
      ch.readyState === 'open'
    this.opt.notify(
      region ? '对方正在获取当前共享画面的局部 PNG 截图' : '对方正在获取当前共享画面的 PNG 截图',
    )
    try {
      const image = await sourceFrame(stream, region, req.abort.signal)
      if (
        !valid() ||
        !this.send({ t: 'begin', id, size: image.size, partial: region ? true : undefined })
      )
        throw Error()
      // A Blob read posts a main thread task. Keep reads bounded without
      // scheduling one task per wire packet during high resolution playback.
      const batch = step * 24
      for (let start = 0; start < image.size; start += batch) {
        if (!valid()) throw Error()
        const data = await image.slice(start, start + batch).arrayBuffer()
        for (let i = 0; i < data.byteLength; i += step) {
          while (valid() && ch.bufferedAmount > 512 * 1024)
            await new Promise((resolve) => setTimeout(resolve, 20))
          if (!valid()) throw Error()
          const payload = data.slice(i, i + step)
          req.hash.update(new Uint8Array(payload))
          ch.send(encodeChunk(id, start + i, payload))
          this.arm(req)
        }
      }
      if (valid()) this.send({ t: 'end', id, hash: bytesToHex(req.hash.digest()) })
    } catch {
      if (this.active === req) this.send({ t: 'failure', id })
    } finally {
      if (this.active === req) this.discard(false)
    }
  }
  private receive(raw: unknown) {
    const req = this.active
    try {
      if (raw instanceof ArrayBuffer) {
        if (this.opt.host || !req || !this.opt.allowed()) return
        const part = decodeChunk(raw)
        if (!part || part.id !== req.id) return
        if (
          !req.size ||
          req.position !== part.offset ||
          part.bytes.length !== Math.min(step, req.size - req.position)
        )
          throw Error()
        if (!req.position) pngSize(part.bytes)
        req.chunks.push(part.bytes)
        req.hash.update(part.bytes)
        req.position += part.bytes.length
        this.arm(req)
        if (performance.now() > this.nextUpdate) {
          this.nextUpdate = performance.now() + 120
          this.opt.change({ state: 'receiving', progress: req.position / req.size })
        }
        return
      }
      if (typeof raw !== 'string' || raw.length > 400) return
      const parsed = packets.safeParse(asJson(raw))
      if (!parsed.success) return
      const p = parsed.data
      if (this.opt.host && (p.t === 'request' || p.t === 'region')) {
        void this.provide(p.id, p.epoch, p.t === 'region' ? p.region : undefined)
        return
      }
      if (!req || p.id !== req.id) return
      if (p.t === 'cancel') {
        this.discard(false)
        return
      }
      if (this.opt.host) return
      if (!this.opt.allowed()) return this.discard()
      if (p.t === 'failure') throw Error()
      if (p.t === 'begin' && !req.size) {
        if (!!p.partial !== !!req.region) throw Error()
        req.size = p.size
        this.arm(req)
        return
      }
      if (
        p.t !== 'end' ||
        !req.size ||
        req.position !== req.size ||
        p.hash !== bytesToHex(req.hash.digest())
      )
        throw Error()
      const size = pngSize(req.chunks[0])
      this.url = URL.createObjectURL(new Blob(req.chunks, { type: 'image/png' }))
      this.active = undefined
      clearTimeout(this.timer)
      this.opt.change({ state: 'ready', ...size, url: this.url, size: req.size, region: req.region })
      this.opt.notify('源画面截图已到达，可在会话工具中保存')
    } catch {
      this.discard()
      this.opt.notify('源画面截图未完成，稍后可重试')
    }
  }
  close() {
    this.discard()
    const old = this.wire
    this.wire = undefined
    old?.close()
  }
}
