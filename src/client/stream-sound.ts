import type { Payload } from '../shared/stream'
import type { StreamMux } from './stream-channel'

type SoundOptions = {
  opus: boolean
  mux: StreamMux
  attach: (track: MediaStreamTrack) => void
  pcm: () => void
  notice: (message: string) => void
}
export function voicePCM(block: Float32Array) {
  // Mono 16 kHz fallback, downsample with a box filter. Samples on the wire
  // are explicitly little-endian, independent of the endpoint CPU.
  const samples = Math.floor(block.length / 6)
  const bytes = new Uint8Array(samples * 2)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < samples; i++) {
    let sum = 0
    for (let j = 0; j < 6; j++) sum += block[i * 6 + j]
    const avg = Math.max(-1, Math.min(1, sum / 6))
    view.setInt16(i * 2, Math.round(avg * 32767), true)
  }
  return bytes
}
export function readPCM(bytes: Uint8Array) {
  if (bytes.length !== 640) throw Error('语音帧长度异常')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const out = new Float32Array(bytes.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / 32768
  return out
}

export class StreamSound {
  private ctx?: AudioContext
  private sink?: MediaStreamAudioDestinationNode | GainNode
  private level = 0
  volume(level: number) {
    this.level = Math.min(1, Math.max(0, level))
    if (this.sink && 'gain' in this.sink) this.sink.gain.value = this.level
  }
  private source?: MediaStreamAudioSourceNode
  private capture?: AudioWorkletNode | ScriptProcessorNode
  private encoder?: AudioEncoder
  private decoder?: AudioDecoder
  private nextAt = 0
  private incoming = 0
  private outgoing = 0
  private version = 0
  private paused = false
  private closed = false
  private opus: boolean
  private warned = false
  private worklet?: Promise<boolean>
  private playing = new Set<AudioBufferSourceNode>()
  constructor(private opt: SoundOptions) {
    this.opus = opt.opus && typeof AudioDecoder !== 'undefined' && typeof AudioEncoder !== 'undefined'
  }
  private warning() {
    if (!this.warned && !this.closed)
      this.opt.notice('兼容声音暂不可用，请检查浏览器的声音和麦克风权限')
    this.warned = true
  }
  private context() {
    const ctx = (this.ctx ||= new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' }))
    if (ctx.state === 'suspended') void ctx.resume().catch(() => this.warning())
    return ctx
  }
  resume() {
    if (this.ctx && this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {})
  }
  private resetEncoder() {
    if (this.encoder && this.encoder.state !== 'closed') this.encoder.close()
    this.encoder = undefined
  }
  private resetDecoder() {
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close()
    this.decoder = undefined
  }
  pcm(announce = false) {
    if (!this.opus || this.closed) return
    this.opus = false
    this.resetEncoder()
    this.resetDecoder()
    if (announce) this.opt.pcm()
  }
  private stopCapture() {
    this.version++
    this.source?.disconnect()
    this.source = undefined
    if (this.capture) {
      if ('port' in this.capture) {
        this.capture.port.onmessage = null
        this.capture.port.close()
      } else this.capture.onaudioprocess = null
      this.capture.disconnect()
      this.capture = undefined
    }
    this.resetEncoder()
  }
  async setSource(track: MediaStreamTrack | null) {
    this.stopCapture()
    if (!track || track.readyState !== 'live' || this.closed) return
    const version = this.version
    try {
      const ctx = this.context()
      const loaded = ctx.audioWorklet
        ? await (this.worklet ||= ctx.audioWorklet.addModule('./assets/stream-audio.js').then(
            () => true,
            () => false,
          ))
        : false
      if (version !== this.version || this.closed) return
      this.source = ctx.createMediaStreamSource(new MediaStream([track]))
      if (loaded) {
        const node = new AudioWorkletNode(ctx, 'starferry-sound', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
        })
        node.port.onmessage = ({ data }) => {
          if (this.version === version && data instanceof Float32Array && data.length === 1920)
            this.encode(new Float32Array(data))
        }
        this.capture = node
      } else {
        const node = ctx.createScriptProcessor(1024, 2, 1)
        let part = 0
        const samples = new Float32Array(1920)
        node.onaudioprocess = (e) => {
          if (version !== this.version) return
          const left = e.inputBuffer.getChannelData(0),
            right = e.inputBuffer.getChannelData(1)
          for (let i = 0; i < left.length; i++) {
            samples[part++] = left[i]
            samples[part++] = right[i]
            if (part === 1920) {
              part = 0
              this.encode(samples)
            }
          }
        }
        this.capture = node
      }
      this.source.connect(this.capture)
      this.capture.connect(ctx.destination)
    } catch {
      if (version === this.version) this.warning()
    }
  }
  private encode(samples: Float32Array<ArrayBuffer>) {
    if (this.paused || this.closed || this.opt.mux.backlog('sound') > 10 * 1024) return
    if (!this.opus) {
      this.opt.mux.transmit('sound', 'pcm', voicePCM(samples))
      return
    }
    try {
      if (!this.encoder) {
        const enc: AudioEncoder = new AudioEncoder({
          output: (chunk) => {
            if (this.closed || this.paused || enc !== this.encoder) return
            const data = new Uint8Array(chunk.byteLength)
            chunk.copyTo(data)
            this.opt.mux.transmit('sound', 'opus', data)
          },
          error: () => {
            if (enc === this.encoder) this.pcm(true)
          },
        })
        this.encoder = enc
        enc.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2, bitrate: 96000 })
      }
      if (this.encoder.encodeQueueSize >= 5) return
      const data = new AudioData({
        format: 'f32',
        sampleRate: 48000,
        numberOfFrames: 960,
        numberOfChannels: 2,
        timestamp: ++this.outgoing * 20000,
        data: samples,
      })
      try {
        this.encoder.encode(data)
      } finally {
        data.close()
      }
    } catch {
      this.pcm(true)
    }
  }
  private queue(buffer: AudioBuffer) {
    if (this.closed || this.paused) return
    const ctx = this.context()
    if (!this.sink) {
      if (
        typeof MediaStream !== 'undefined' &&
        typeof ctx.createMediaStreamDestination === 'function'
      ) {
        this.sink = ctx.createMediaStreamDestination()
        this.opt.attach(this.sink.stream.getAudioTracks()[0])
      } else {
        this.sink = ctx.createGain()
        this.sink.gain.value = this.level
        this.sink.connect(ctx.destination)
      }
    }
    const now = ctx.currentTime
    if (this.nextAt > now + 0.24 || this.playing.size >= 16) return
    const player = ctx.createBufferSource()
    player.buffer = buffer
    player.connect(this.sink)
    this.playing.add(player)
    player.onended = () => {
      this.playing.delete(player)
      player.disconnect()
    }
    if (this.nextAt < now + 0.004) this.nextAt = now + 0.045
    player.start(this.nextAt)
    this.nextAt += buffer.duration
  }
  read(format: Payload, data: Uint8Array<ArrayBuffer>) {
    if (this.closed || this.paused) return
    try {
      if (format === 'pcm') {
        const samples = readPCM(data)
        const audio = this.context().createBuffer(1, samples.length, 16000)
        audio.copyToChannel(samples, 0)
        this.queue(audio)
        return
      }
      if (format !== 'opus' || !this.opus) return
      if (!this.decoder) {
        const dec: AudioDecoder = new AudioDecoder({
          output: (frame) => {
            try {
              if (
                this.closed ||
                this.paused ||
                this.decoder !== dec ||
                frame.numberOfFrames > 2880 ||
                frame.numberOfChannels > 2
              )
                return
              const audio = this.context().createBuffer(
                frame.numberOfChannels,
                frame.numberOfFrames,
                frame.sampleRate,
              )
              for (let i = 0; i < frame.numberOfChannels; i++)
                frame.copyTo(audio.getChannelData(i), { planeIndex: i, format: 'f32-planar' })
              this.queue(audio)
            } catch {
              this.pcm(true)
            } finally {
              frame.close()
            }
          },
          error: () => {
            if (dec === this.decoder) this.pcm(true)
          },
        })
        this.decoder = dec
        dec.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2 })
      }
      if (this.decoder.decodeQueueSize < 6)
        this.decoder.decode(
          new EncodedAudioChunk({ type: 'key', timestamp: ++this.incoming * 20000, data }),
        )
    } catch {
      if (format === 'opus') this.pcm(true)
      else this.warning()
    }
  }
  silence() {
    this.resetDecoder()
    this.nextAt = 0
    for (const player of this.playing) {
      try {
        player.stop()
      } catch {}
      player.disconnect()
    }
    this.playing.clear()
  }
  pause(on: boolean) {
    this.paused = on
    if (on) {
      this.stopCapture()
      this.silence()
    }
  }
  close() {
    this.closed = true
    this.pause(true)
    if (this.sink && 'stream' in this.sink) this.sink.stream.getTracks().forEach((t) => t.stop())
    this.sink?.disconnect()
    void this.ctx?.close().catch(() => {})
  }
}
