import type { Quality } from '../shared/protocol'
import { AVC, avcEncoder, isAvcFrame, canPreferHardware } from './avc'
import { EncoderStart, MotionRate, streamFrameLimit } from './motion-rate'
import { CapturePacing } from './capture-pacing'
import { PhotoEncoder } from './photo-encoder'
import { pocketSoftwareDisplay } from './pocket'
import type { Payload } from '../shared/stream'
import { SLICE, type StreamMux } from './stream-channel'

// Bound dimensions before decoding even when receiving a malformed frame.
// Accept VP8, baseline AVC Annex B or a canvas-encoded JPEG.
export function validDimensions(w: number, h: number) {
  return w > 0 && h > 0 && w <= 2048 && h <= 2048 && w * h <= 1920 * 1080
}
export function isScreenFrame(bytes: Uint8Array, format: Payload) {
  if (format === 'avc-key' || format === 'avc-delta') return isAvcFrame(bytes, format === 'avc-key')
  if (format === 'delta') return bytes.length > 3 && (bytes[0] & 1) === 1
  if (format === 'key') {
    if (
      bytes.length < 11 ||
      (bytes[0] & 1) !== 0 ||
      bytes[3] !== 0x9d ||
      bytes[4] !== 1 ||
      bytes[5] !== 0x2a
    )
      return false
    return validDimensions((bytes[6] | (bytes[7] << 8)) & 0x3fff, (bytes[8] | (bytes[9] << 8)) & 0x3fff)
  }
  if (format !== 'jpeg' || bytes[0] !== 255 || bytes[1] !== 216) return false
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let i = 2
  while (i + 9 < bytes.length && bytes[i] === 255) {
    const marker = bytes[i + 1],
      len = view.getUint16(i + 2)
    if (len < 2 || i + 2 + len > bytes.length) return false
    if (marker === 192 || marker === 193 || marker === 194)
      return len >= 8 && validDimensions(view.getUint16(i + 7), view.getUint16(i + 5))
    if (marker === 218 || marker === 217) return false
    i += 2 + len
  }
  return false
}

// Keep input responsive even if a CPU encoder cannot meet the selected
// frame interval. A slow first key frame alone is not evidence of congestion.
export class EncodeBudget {
  private step = 0
  private slow = 0
  private stable = -1
  private fast = 0
  private moderate = 0
  private changed = -Infinity
  private lastDrop = [-Infinity, -Infinity, -Infinity]
  private retryAt = [-Infinity, -Infinity, -Infinity]
  private resetWindow() {
    this.stable = -1
    this.fast = this.moderate = this.slow = 0
  }
  get caps() {
    return (
      [
        { height: 1080, fps: 30 },
        { height: 720, fps: 22 },
        { height: 540, fps: 15 },
        { height: 360, fps: 10 },
      ] as const
    )[this.step]
  }
  sample(ms: number, now: number) {
    // A previously queued output belongs to the previous profile. A burst of
    // such frames must not make us walk down multiple steps.
    if (!Number.isFinite(now) || !Number.isFinite(ms) || ms < 0 || now - ms < this.changed) return
    const limit = Math.max(75, 1800 / this.caps.fps)
    if (ms > limit) {
      this.stable = -1
      this.fast = this.moderate = 0
      if (++this.slow >= 3 || (ms > 350 && this.slow >= 2)) {
        if (this.step < 3) {
          if (now - this.lastDrop[this.step] < 36000) this.retryAt[this.step] = now + 20000
          this.lastDrop[this.step] = now
          this.step = Math.min(3, this.step + (ms > 350 ? 2 : 1))
          this.changed = now
        }
        this.resetWindow()
      }
      return
    }
    this.slow = 0
    if (this.step === 0) return
    // Allow an isolated heavier frame among many cheap frames. Require
    // both a minimum time and enough samples to probe the next profile.
    if (ms > limit / 2) {
      if (this.fast < 6 || ++this.moderate > 2) this.resetWindow()
      return
    }
    if (this.stable < 0) this.stable = now
    this.fast++
    const duration = now - this.stable
    const ready =
      (duration > 18000 && this.fast >= 3) ||
      (duration >= [0, 9000, 5400, 3600][this.step] &&
        this.fast >= [0, 48, 30, 20][this.step] &&
        this.moderate * 8 <= this.fast)
    if (ready && now >= this.retryAt[this.step - 1]) {
      this.step--
      this.changed = now
      this.resetWindow()
    }
  }
}

type VideoOptions = {
  host: boolean
  vp8: boolean
  avc?: true
  mux: StreamMux
  quality: () => Quality
  send: (op: 'jpeg' | 'vp8' | 'refresh') => void
  attach: (track: MediaStreamTrack) => void
  painted: () => void
  keyframe: () => void
  display: (canvas: HTMLCanvasElement) => void
  stop: (reason: string) => void
}
export class StreamVideo {
  private source?: HTMLVideoElement
  private canvas = document.createElement('canvas')
  private ctx: CanvasRenderingContext2D
  private output?: CanvasCaptureMediaStreamTrack
  private paintDirect = false
  private pacing = new CapturePacing()
  private encoder?: VideoEncoder
  private startup?: EncoderStart
  private photo = new PhotoEncoder()
  private decoder?: VideoDecoder
  private profile = ''
  private key = true
  private lastKey = 0
  private lastRefresh = 0
  private lastFrame = 0
  private sourceFrames = 0
  private budget = new EncodeBudget()
  private motion = new MotionRate()
  private version = 0
  private paused = false
  private closed = false
  private mode: 'avc' | 'vp8' | 'jpeg'
  private get compressed() {
    return this.mode !== 'jpeg'
  }
  private busy = false
  private waitingForKey = true
  private failures = 0
  private bytesUntil = 0
  private timestamp = 0
  frames = 0
  dropped = 0
  width = 0
  height = 0
  get encodingHeight() {
    return this.budget.caps.height
  }
  get captureRate() {
    return streamFrameLimit(this.opt.quality(), this.codec)
  }
  get codec() {
    return this.mode === 'avc' ? 'H264' : this.mode === 'vp8' ? 'VP8' : 'JPEG'
  }
  constructor(private opt: VideoOptions) {
    // A software-only WebView cannot present a captured video track or
    // an accelerated desynchronized canvas. Keep the normal path elsewhere.
    this.preferHardware = !!opt.avc && canPreferHardware(opt.host)
    this.paintDirect = !opt.host && pocketSoftwareDisplay()
    this.ctx = this.canvas.getContext(
      '2d',
      this.paintDirect
        ? { alpha: false, desynchronized: false, willReadFrequently: true }
        : { alpha: false, desynchronized: true },
    )!
    const available =
      opt.vp8 && (opt.host ? typeof VideoEncoder !== 'undefined' : typeof VideoDecoder !== 'undefined')
    this.mode = available ? (opt.avc ? 'avc' : 'vp8') : 'jpeg'
  }
  private send(format: Payload, data: Uint8Array) {
    if (this.closed || this.paused || !this.source) return
    if (!this.opt.mux.transmit('screen', format, data)) {
      this.dropped++
      this.key = true
      return
    }
    this.frames++
    const path = this.opt.mux.delivery
    const rate = Math.min(
      this.compressed ? path.caps.mbps : path.jpegMbps,
      this.compressed ? 8 : 5,
      this.opt.quality().mbps,
    )
    const now = performance.now()
    this.bytesUntil = Math.min(
      now + 460,
      Math.max(now - 80, this.bytesUntil) + (data.byteLength * 8) / Math.max(0.15, rate) / 1000,
    )
  }
  private deleteEncoder() {
    if (this.encoder && this.encoder.state !== 'closed') this.encoder.close()
    this.encoder = undefined
    this.startup = undefined
    this.profile = ''
  }
  private deleteDecoder() {
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close()
    this.decoder = undefined
    this.waitingForKey = true
  }
  // Fallback is one-way for the current connection. Never deliver leftover
  // chunks from the previous codec to a decoder for the new codec.
  downgradeAvc(notify = true) {
    if (this.closed || this.mode !== 'avc') return
    this.mode = 'vp8'
    this.deleteEncoder()
    this.deleteDecoder()
    this.key = true
    this.bytesUntil = 0
    if (notify && !this.opt.host) this.opt.send('vp8')
  }
  private preferHardware = false
  private encoderError(fast: boolean) {
    if (this.mode === 'avc' && this.preferHardware) {
      this.preferHardware = false
      this.deleteEncoder()
      this.key = true
      this.bytesUntil = 0
      return
    }
    if (fast) {
      this.motion.disable()
      this.deleteEncoder()
      this.key = true
      this.bytesUntil = 0
    } else this.codecFailure()
  }
  private decoderError() {
    if (this.mode === 'avc' && this.preferHardware) {
      this.preferHardware = false
      this.deleteDecoder()
      this.refresh()
      return
    }
    this.codecFailure()
  }
  private codecFailure() {
    if (this.mode === 'avc') this.downgradeAvc()
    else this.jpeg()
  }
  jpeg() {
    if (!this.compressed || this.closed) return
    this.mode = 'jpeg'
    this.deleteEncoder()
    this.deleteDecoder()
    if (!this.opt.host) this.opt.send('jpeg')
  }
  refresh() {
    this.key = true
    if (!this.opt.host && !this.paused && performance.now() - this.lastRefresh > 450) {
      this.lastRefresh = performance.now()
      this.opt.send('refresh')
    }
  }
  pause(on: boolean) {
    this.paused = on
    this.pacing.reset()
    this.motion.reset()
    this.key = true
    // A newly selected screen or reconnected socket can advance the epoch
    // without first passing through a paused state. Retire old callbacks too.
    this.version++
    this.photo.reset()
    this.busy = false
    this.bytesUntil = 0
    this.lastFrame = 0
    this.sourceFrames = 0
    this.deleteEncoder()
    this.deleteDecoder()
    if (!this.opt.host) this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
    // Defer the next read. A screen change retires the prior source in
    // this same turn, before an old frame can be sent in a new epoch.
    else if (!on && this.source) this.pacing.watch(this.source, this.captureRate, () => this.pump())
  }
  setSource(track?: MediaStreamTrack) {
    this.pacing.reset()
    this.motion.reset()
    this.version++
    this.photo.reset()
    this.busy = false
    this.bytesUntil = 0
    this.key = true
    this.deleteEncoder()
    if (this.source) {
      this.source.pause()
      this.source.srcObject = null
      this.source = undefined
    }
    if (!track || this.closed || !this.opt.host) return
    this.sourceFrames = 0
    const video = (this.source = document.createElement('video'))
    video.muted = true
    video.playsInline = true
    video.srcObject = new MediaStream([track])
    void video.play().catch(() => {
      if (this.source === video && !this.closed) this.opt.stop('无法读取兼容画面，请重新共享')
    })
    this.pump()
  }
  private pump() {
    if (this.closed || !this.source) return
    const q = this.opt.quality()
    const caps = this.budget.caps
    const path = this.opt.mux.delivery.caps
    const now = performance.now()
    const eligible = this.captureRate === 60 && caps.fps >= 30 && path.fps >= 30
    const fast = this.motion.allow(eligible && !this.paused, now, this.opt.mux.delivery.delay)
    const fps = fast ? 60 : Math.max(2, Math.min(this.compressed ? 30 : 12, q.fps, caps.fps, path.fps))
    if (this.paused) return
    this.pacing.watch(this.source, fps, () => this.pump())
    if (
      this.busy ||
      this.startup?.hold(now) ||
      !this.pacing.eligible(now, fps) ||
      now < this.bytesUntil ||
      this.source.readyState < 2 ||
      !this.source.videoWidth
    )
      return
    if (
      this.opt.mux.backlog('screen') > path.screen * 1024 ||
      (this.encoder?.encodeQueueSize || 0) >= 2
    ) {
      this.dropped++
      return
    }
    const seen = this.source.getVideoPlaybackQuality?.().totalVideoFrames
    if (seen && seen === this.sourceFrames && !this.key && now - this.lastFrame < 850) return
    this.pacing.mark(now, fps)
    this.sourceFrames = seen || 0
    this.lastFrame = now
    const version = this.version
    const src = this.source
    const height = Math.min(q.height, this.compressed ? 1080 : 810, caps.height, path.height)
    const factor = Math.min(
      1,
      height / src.videoHeight,
      (eligible ? 1280 : this.compressed ? 1920 : 1440) / src.videoWidth,
    )
    const w = Math.max(2, Math.floor((src.videoWidth * factor) / 2) * 2)
    const h = Math.max(2, Math.floor((src.videoHeight * factor) / 2) * 2)
    this.width = w
    this.height = h
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w
      this.canvas.height = h
    }
    try {
      this.ctx.drawImage(src, 0, 0, w, h)
      if (this.compressed) {
        const rate = Math.max(180_000, Math.min(q.mbps * 1e6, path.mbps * 1e6))
        const avc = this.mode === 'avc'
        const profile = [this.mode, w, h, rate, fps].join('/')
        if (!this.encoder || profile !== this.profile) {
          this.deleteEncoder()
          const enc: VideoEncoder = new VideoEncoder({
            output: (chunk) => {
              if (this.closed || this.paused || version !== this.version || enc !== this.encoder) return
              const at = performance.now()
              if (this.startup?.measure(at)) {
                const cost = at - chunk.timestamp / 1000
                // The high-rate trial has its own pressure detector. Let it
                // return to 30 before changing the baseline resolution.
                if (!fast) this.budget.sample(cost, at)
                this.motion.sample(cost, at, this.opt.mux.delivery.delay)
              }
              if (chunk.byteLength > SLICE * 24) {
                this.encoderError(fast)
                return
              }
              const bytes = new Uint8Array(chunk.byteLength)
              chunk.copyTo(bytes)
              if (avc) {
                if (!isAvcFrame(bytes, chunk.type === 'key')) {
                  this.downgradeAvc()
                  return
                }
                this.send(chunk.type === 'key' ? 'avc-key' : 'avc-delta', bytes)
              } else this.send(chunk.type, bytes)
            },
            error: () => {
              if (enc === this.encoder) this.encoderError(fast)
            },
          })
          this.encoder = enc
          this.startup = new EncoderStart(now)
          this.profile = profile
          enc.configure(
            avc
              ? {
                  ...avcEncoder(w, h, rate, fps),
                  hardwareAcceleration: this.preferHardware ? 'prefer-hardware' : 'no-preference',
                }
              : {
                  codec: 'vp8',
                  width: w,
                  height: h,
                  bitrate: rate,
                  framerate: fps,
                  latencyMode: 'realtime',
                },
          )
          this.key = true
        }
        const frame = new VideoFrame(this.canvas, { timestamp: Math.round(now * 1000) })
        try {
          const keyFrame = this.key || now - this.lastKey > 2800
          this.encoder.encode(frame, { keyFrame })
          if (keyFrame) {
            this.key = false
            this.lastKey = now
          }
        } finally {
          frame.close()
        }
        return
      }
      this.busy = true
      const quality = Math.max(0.48, (q.detail ? 0.84 : 0.72) - this.opt.mux.delivery.step * 0.045)
      const maxBytes = Math.min(SLICE * 24, Math.max(24000, Math.min(q.mbps, path.mbps) * 52500))
      void this.photo
        .encode(this.canvas, quality, maxBytes)
        .then((data) => {
          if (this.closed || this.paused || version !== this.version || !data) return
          const at = performance.now()
          this.budget.sample(at - now, at)
          if (data.byteLength > SLICE * 24) {
            this.dropped++
            return
          }
          this.failures = 0
          this.key = false
          this.send('jpeg', new Uint8Array(data))
        })
        .catch(() => {
          if (!this.closed && !this.paused && version === this.version && ++this.failures >= 4)
            this.opt.stop('兼容画面编码失败，请检查共享来源')
        })
        .finally(() => {
          if (version === this.version) this.busy = false
        })
    } catch {
      this.busy = false
      if (this.compressed) this.encoderError(fast)
      else if (++this.failures >= 4) this.opt.stop('兼容画面编码失败，请检查共享来源')
    }
  }
  showCanvas() {
    if (this.opt.host || this.closed) return
    this.output?.stop()
    this.output = undefined
    this.paintDirect = true
  }
  private paint(frame: CanvasImageSource, w: number, h: number) {
    if (this.paused || this.closed || !validDimensions(w, h)) return
    if (w !== this.width || h !== this.height) {
      this.canvas.width = this.width = w
      this.canvas.height = this.height = h
    }
    this.ctx.drawImage(frame, 0, 0, w, h)
    if (!this.output && !this.paintDirect) {
      try {
        this.output = this.canvas
          .captureStream(this.mode === 'avc' ? 60 : 30)
          .getVideoTracks()[0] as CanvasCaptureMediaStreamTrack
        if (!this.output) throw Error('没有可播放的视频轨道')
        this.opt.attach(this.output)
      } catch {
        this.showCanvas()
      }
    }
    if (!this.paintDirect) {
      try {
        this.output?.requestFrame?.()
      } catch {
        this.showCanvas()
      }
    }
    if (this.paintDirect) this.opt.display(this.canvas)
    this.frames++
    this.failures = 0
    this.opt.painted()
  }
  private async loadImage(blob: Blob, version: number) {
    if (typeof createImageBitmap === 'function') {
      const image = await createImageBitmap(blob)
      try {
        if (version === this.version) this.paint(image, image.width, image.height)
      } finally {
        image.close()
      }
      return
    }
    const image = new Image()
    const url = URL.createObjectURL(blob)
    try {
      image.src = url
      await image.decode()
      if (version === this.version) this.paint(image, image.naturalWidth, image.naturalHeight)
    } finally {
      URL.revokeObjectURL(url)
    }
  }
  read(format: Payload, data: Uint8Array<ArrayBuffer>) {
    if (this.opt.host || this.closed || this.paused) return
    const avc = format === 'avc-key' || format === 'avc-delta'
    if (avc && this.mode !== 'avc') return
    if (!avc && this.mode === 'avc' && format === 'delta') return
    if (!isScreenFrame(data, format)) {
      this.dropped++
      if (avc) this.downgradeAvc()
      else this.refresh()
      return
    }
    const version = this.version
    if (format === 'jpeg') {
      if (this.compressed) {
        this.mode = 'jpeg'
        this.deleteDecoder()
      }
      if (this.busy) {
        this.dropped++
        return
      }
      this.busy = true
      const image = new Blob([data], { type: 'image/jpeg' })
      void this.loadImage(image, version)
        .catch(() => {
          if (version === this.version && !this.closed && ++this.failures >= 4)
            this.opt.stop('当前浏览器无法解码兼容画面')
        })
        .finally(() => {
          if (version === this.version) this.busy = false
        })
      return
    }
    if (!this.compressed || (!avc && format !== 'key' && format !== 'delta')) return
    if (format === 'key' && this.mode === 'avc') this.downgradeAvc(false)
    const keyFrame = format === 'key' || format === 'avc-key'
    if (keyFrame) this.opt.keyframe()
    if (this.waitingForKey && !keyFrame) {
      this.refresh()
      return
    }
    try {
      if (!this.decoder) {
        const dec: VideoDecoder = new VideoDecoder({
          output: (frame) => {
            try {
              if (dec === this.decoder && version === this.version)
                this.paint(frame, frame.displayWidth, frame.displayHeight)
            } finally {
              frame.close()
            }
          },
          error: () => {
            if (dec === this.decoder) this.decoderError()
          },
        })
        this.decoder = dec
        dec.configure({
          codec: avc ? AVC : 'vp8',
          optimizeForLatency: true,
          hardwareAcceleration: avc && this.preferHardware ? 'prefer-hardware' : 'no-preference',
        })
      }
      if (this.decoder.decodeQueueSize >= 5) {
        this.dropped++
        this.deleteDecoder()
        this.refresh()
        return
      }
      this.waitingForKey = false
      this.decoder.decode(
        new EncodedVideoChunk({
          type: keyFrame ? 'key' : 'delta',
          timestamp: ++this.timestamp * 33000,
          data,
        }),
      )
    } catch {
      this.decoderError()
    }
  }
  close() {
    this.closed = true
    this.setSource()
    this.deleteDecoder()
    this.output?.stop()
    this.canvas.width = this.canvas.height = 1
  }
}
