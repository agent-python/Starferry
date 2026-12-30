import type { DataMessage, Quality } from '../shared/protocol'
import type { Capabilities, StreamPacket } from '../shared/stream'
import { StreamMux, type SessionChannel } from './stream-channel'
import { StreamSound } from './stream-sound'
import { StreamVideo } from './stream-video'
import { initialMetrics, type Metrics } from './stats'

export function features(host: boolean): Capabilities {
  return {
    vp8: host ? typeof VideoEncoder !== 'undefined' : typeof VideoDecoder !== 'undefined',
    opus: typeof AudioEncoder !== 'undefined' && typeof AudioDecoder !== 'undefined',
  }
}

type Options = {
  host: boolean
  filesOnly: boolean
  mobile: boolean
  caps: Capabilities
  quality: () => Quality
  signal: (p: StreamPacket) => void
  channel: (ch: SessionChannel) => void
  track: (track: MediaStreamTrack) => void
  painted: () => void
  keyframe: () => void
  display: (canvas: HTMLCanvasElement) => void
  stop: (message: string) => void
  notice: (message: string) => void
}

// Uses only the same already approved, end-to-end HTTPS socket. The public
// signaling relay never handles these frames, control messages or clipboard.
export class DirectStream {
  private mux: StreamMux
  private remote?: Extract<DataMessage, { t: 'pong' }>['delivery']
  get outgoing() {
    return {
      step: this.mux.delivery.step,
      queue: this.mux.delivery.delay,
      encodingHeight: this.video?.encodingHeight,
    }
  }
  // Remote measurements are informative only. All rate decisions use
  // independently observed local ACKs and local encoder timing.
  note(value: Extract<DataMessage, { t: 'pong' }>['delivery']) {
    if (!this.opt.host && !this.stopped) this.remote = value
  }
  private sound?: StreamSound
  private video?: StreamVideo
  private stopped = false
  private started = false
  private source?: MediaStreamTrack
  private microphone: MediaStreamTrack | null = null
  private last = { at: performance.now(), video: 0, audio: 0, frames: 0 }
  private unlock = () => this.sound?.resume()
  constructor(private opt: Options) {
    this.mux = new StreamMux(opt.signal, (lane, format, bytes) => {
      if (lane === 'screen') this.video?.read(format, bytes)
      else this.sound?.read(format, bytes)
    })
    if (!opt.filesOnly) {
      this.video = new StreamVideo({
        host: opt.host,
        vp8: opt.caps.vp8,
        avc: opt.caps.avc,
        mux: this.mux,
        quality: opt.quality,
        send: (op) => opt.signal({ op }),
        attach: opt.track,
        painted: opt.painted,
        keyframe: opt.keyframe,
        display: opt.display,
        stop: opt.stop,
      })
      this.sound = new StreamSound({
        opus: opt.caps.opus,
        mux: this.mux,
        attach: opt.track,
        pcm: () => opt.signal({ op: 'pcm' }),
        notice: opt.notice,
      })
      opt.channel(this.mux.create('snapshot'))
      window.addEventListener('pointerdown', this.unlock, { passive: true })
      window.addEventListener('keydown', this.unlock)
    }
    opt.channel(this.mux.create('motion'))
    opt.channel(this.mux.create('files'))
    opt.channel(this.mux.create('control'))
  }
  open() {
    if (this.stopped || this.started) return
    this.started = true
    this.mux.open()
    this.video?.setSource(this.source)
    void this.sound?.setSource(this.microphone)
  }
  get ready() {
    return this.started && !this.stopped
  }
  get captureRate() {
    return this.video?.captureRate ?? 30
  }
  camera(value?: MediaStreamTrack) {
    this.source = value
    if (this.ready) this.video?.setSource(value)
  }
  async audio(value: MediaStreamTrack | null) {
    this.microphone = value
    if (this.ready) await this.sound?.setSource(value)
  }
  reset(paused: boolean) {
    this.mux.reset()
    this.remote = undefined
    this.video?.pause(paused)
    this.sound?.pause(paused)
    if (!paused) this.video?.refresh()
  }
  // Refresh only video. Resetting the mux would discard file, control,
  // snapshot and clipboard fragments that still belong to this session.
  get pictures() {
    return this.video?.frames ?? 0
  }
  waitForVideo(fallback: boolean, skipPlayer = false) {
    if (!this.ready || this.opt.host) return
    this.video?.pause(true)
    if (skipPlayer) this.video?.showCanvas()
    if (fallback) {
      if (this.video?.codec === 'H264') this.video.downgradeAvc()
      else this.video?.jpeg()
      return this.video?.codec
    }
  }
  resumeVideo() {
    if (!this.ready || this.opt.host) return
    this.video?.pause(false)
    this.video?.refresh()
    this.sound?.resume()
  }
  volume(value: number) {
    this.sound?.volume(value)
  }
  silence() {
    this.sound?.silence()
  }
  accept(p: StreamPacket) {
    if (this.stopped) return
    if (p.op === 'open') this.open()
    if (p.op === 'refresh') this.video?.refresh()
    if (p.op === 'vp8') this.video?.downgradeAvc()
    if (p.op === 'jpeg') this.video?.jpeg()
    if (p.op === 'pcm') this.sound?.pcm()
    if (this.ready && (p.op === 'data' || p.op === 'ack')) this.mux.receive(p)
  }
  sample(latency: number): Metrics {
    const { sent, received, video, audio, packets } = this.mux.volume
    const { frames = 0, width = 0, height = 0, dropped = 0, codec = '' } = this.video || {}
    const at = performance.now()
    const elapsed = Math.max(100, at - this.last.at)
    const fps = Math.round(((frames - this.last.frames) * 1000) / elapsed)
    const mbps = +(((video - this.last.video) * 8) / elapsed / 1000).toFixed(2)
    const audioKbps = Math.round(((audio - this.last.audio) * 8) / elapsed)
    this.last = { at, frames, video, audio }
    return {
      ...initialMetrics,
      latency,
      frames,
      width,
      height,
      dropped,
      codec,
      packets,
      queueMs: this.mux.delivery.delay,
      flowStep: this.mux.delivery.step,
      hostFlowStep: this.opt.host ? this.mux.delivery.step : this.remote?.step,
      hostQueueMs: this.opt.host ? this.mux.delivery.delay : this.remote?.queue,
      hostEncodeHeight: this.opt.host ? this.video?.encodingHeight : this.remote?.encodingHeight,
      mbps,
      fps,
      audioKbps,
      network: (this.opt.mobile ? '手机专网' : '加密连接') + ' · WSS',
      sentMB: sent / 1048576,
      receivedMB: received / 1048576,
      decoder: codec === 'VP8' || codec === 'H264' ? 'WebCodecs' : codec === 'JPEG' ? 'JPEG' : '',
    }
  }
  close() {
    if (this.stopped) return
    this.stopped = true
    window.removeEventListener('pointerdown', this.unlock)
    window.removeEventListener('keydown', this.unlock)
    this.sound?.close()
    this.video?.close()
    this.mux.close()
  }
}
