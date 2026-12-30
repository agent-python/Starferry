import { FrameTiming, type FrameStats } from './frame-timing'
import { Traffic, type Counters, type TrafficReading } from './traffic'
export type Metrics = FrameStats &
  TrafficReading & {
    latency: number
    jitter: number
    loss: number
    fps: number
    width: number
    height: number
    mbps: number
    codec: string
    network: string
    dropped: number
    decoder: string
    frames: number
    rtpSent?: number
    rtpDecoded?: number
    qualityReason: string
    processing?: number
    buffer?: number
    bufferTarget?: number
    bufferMinimum?: number
    available?: number
    freezeCount?: number
    freezeSeconds?: number
    powerEfficient?: boolean
    packets: number
    missing: number
    retransmissions?: number
    transportRtt?: number
    receivedMB?: number
    sentMB?: number
    queueMs?: number
    flowStep?: number
    hostFlowStep?: number
    hostQueueMs?: number
    hostEncodeHeight?: number
    audioKbps?: number
    audioJitter?: number
  }
export const initialMetrics: Metrics = {
  latency: -1,
  jitter: 0,
  loss: 0,
  fps: 0,
  width: 0,
  height: 0,
  mbps: 0,
  codec: '',
  network: '',
  dropped: 0,
  decoder: '',
  frames: 0,
  qualityReason: '',
  packets: 0,
  missing: 0,
}
type Previous = {
  time: number
  bytes: number
  frames: number
  lost: number
  packets: number
  process?: number
  buffer?: number
  bufferTarget?: number
  bufferMinimum?: number
  emitted?: number
  audio?: number
  id: string
}
export type Reading = Metrics & { at: number; playing: boolean }

function round(value: number, digits = 2) {
  return Number.isFinite(value) ? Number(value.toFixed(digits)) : 0
}
function averageMilliseconds(now: number | undefined, before: number | undefined, count: number) {
  if (
    now == null ||
    before == null ||
    !Number.isFinite(now) ||
    !Number.isFinite(before) ||
    now < before ||
    !Number.isFinite(count) ||
    count <= 0
  )
    return
  return round(((now - before) * 1000) / count, 2)
}
function optional(value: unknown, scale = 1) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return round(value * scale)
}
export function selectedPath(
  a: { candidateType?: string; protocol?: string; relayProtocol?: string } | undefined,
  b: { candidateType?: string } | undefined,
  kind?: 'paired' | 'mobile',
) {
  const relay = a?.candidateType === 'relay' || b?.candidateType === 'relay'
  const proto = relay ? a?.relayProtocol || a?.protocol : a?.protocol
  const transport = proto && /^(udp|tcp|tls)$/i.test(proto) ? ' · ' + proto.toUpperCase() : ''
  if (!relay) return '点对点' + transport
  if (kind) return (kind === 'mobile' ? '手机专网' : '兼容通道') + ' · TCP'
  return 'TURN 中继' + transport
}
export class Meter {
  private prev?: Previous
  private route = ''
  private traffic = new Traffic()
  readonly samples: Reading[] = []
  readonly frameTiming = new FrameTiming()
  async sample(
    peer: RTCPeerConnection,
    host: boolean,
    rtt: number,
    playing = true,
    kind?: 'paired' | 'mobile',
  ): Promise<Metrics> {
    const report = await peer.getStats()
    const all = [...report.values()]
    const direction = host ? 'outbound-rtp' : 'inbound-rtp'
    const video = all.find((v) => v.kind === 'video' && v.type === direction)
    const audio = all.find((v) => v.kind === 'audio' && v.type === direction)
    const remote = host
      ? report.get(video?.remoteId) ||
        all.find((v) => v.type === 'remote-inbound-rtp' && v.kind === 'video')
      : video
    const transport =
      report.get(video?.transportId) ||
      all.find((v) => v.type === 'transport' && v.selectedCandidatePairId)
    const pair =
      report.get(transport?.selectedCandidatePairId) ||
      all.find((v) => v.type === 'candidate-pair' && v.state === 'succeeded' && v.nominated)
    const metric = { ...initialMetrics, latency: Number.isFinite(rtt) ? Math.round(rtt) : -1 }
    if (pair) {
      const a = report.get(pair.localCandidateId),
        b = report.get(pair.remoteCandidateId)
      this.route = selectedPath(a, b, kind)
      metric.transportRtt = optional(pair.currentRoundTripTime, 1000)
      metric.available = optional(pair.availableOutgoingBitrate, 1 / 1e6)
      metric.receivedMB = optional(pair.bytesReceived, 1 / 1048576)
      metric.sentMB = optional(pair.bytesSent, 1 / 1048576)
      if (rtt < 0 && metric.transportRtt != null) metric.latency = Math.round(metric.transportRtt)
    }
    metric.network = this.route
    metric.audioJitter = optional((host ? report.get(audio?.remoteId) : audio)?.jitter, 1000)
    if (video) {
      const time = video.timestamp || performance.now(),
        bytes = video.bytesReceived ?? video.bytesSent ?? 0,
        frames = video.framesDecoded ?? video.framesEncoded ?? 0,
        lost = remote?.packetsLost || 0,
        packets = video.packetsReceived ?? video.packetsSent ?? 0
      const process = host ? video.totalEncodeTime : video.totalDecodeTime,
        buffer = video.jitterBufferDelay,
        emitted = video.jitterBufferEmittedCount
      const bufferTarget = video.jitterBufferTargetDelay,
        bufferMinimum = video.jitterBufferMinimumDelay
      const audioBytes = audio?.bytesSent ?? audio?.bytesReceived
      const last = this.prev
      if (
        last &&
        last.id === video.id &&
        last.time < time &&
        bytes >= last.bytes &&
        frames >= last.frames
      ) {
        const dt = time - last.time
        metric.mbps = round(((bytes - last.bytes) * 8) / dt / 1000, 3)
        metric.fps = Math.round(
          video.framesPerSecond ?? Math.max(0, ((frames - last.frames) * 1000) / dt),
        )
        const packetCount = Math.max(0, packets - last.packets)
        const missing = Math.max(0, lost - last.lost)
        metric.packets = packetCount + (host ? 0 : missing)
        metric.missing = Math.min(missing, metric.packets)
        metric.loss = round((100 * metric.missing) / Math.max(1, metric.packets), 3)
        metric.processing = averageMilliseconds(process, last.process, frames - last.frames)
        if (emitted != null && last.emitted != null) {
          const count = emitted - last.emitted
          metric.buffer = averageMilliseconds(buffer, last.buffer, count)
          metric.bufferTarget = averageMilliseconds(bufferTarget, last.bufferTarget, count)
          metric.bufferMinimum = averageMilliseconds(bufferMinimum, last.bufferMinimum, count)
        }
        if (audioBytes != null && last.audio != null && audioBytes >= last.audio)
          metric.audioKbps = round(((audioBytes - last.audio) * 8) / dt, 1)
      }
      this.prev = {
        time,
        bytes,
        frames,
        lost,
        packets,
        process,
        buffer,
        bufferTarget,
        bufferMinimum,
        emitted,
        audio: audioBytes,
        id: video.id,
      }
      metric.frames = frames
      if (host) metric.rtpSent = optional(video.framesSent)
      else metric.rtpDecoded = optional(video.framesDecoded)
      metric.jitter = Math.round((remote?.jitter || 0) * 1000)
      metric.width = video.frameWidth || 0
      metric.height = video.frameHeight || 0
      metric.dropped = video.framesDropped || 0
      metric.codec = report.get(video.codecId)?.mimeType?.split('/')[1] || ''
      metric.decoder = video.decoderImplementation || video.encoderImplementation || ''
      metric.qualityReason = video.qualityLimitationReason || ''
      metric.powerEfficient = host ? video.powerEfficientEncoder : video.powerEfficientDecoder
      metric.freezeCount = optional(video.freezeCount)
      metric.freezeSeconds = optional(video.totalFreezesDuration)
      metric.retransmissions = optional(
        video.retransmittedPacketsReceived ?? video.retransmittedPacketsSent,
      )
    } else this.prev = undefined
    return this.record(
      metric,
      playing,
      !host && !!video,
      pair
        ? {
            id: 'ice-' + pair.id,
            sent: pair.bytesSent,
            received: pair.bytesReceived,
          }
        : undefined,
    )
  }
  record(metric: Metrics, playing: boolean, displaying: boolean, counters?: Counters) {
    if (!counters && metric.network.includes('WSS')) {
      counters = {
        id: 'socket',
        received: metric.receivedMB == null ? undefined : metric.receivedMB * 1048576,
        sent: metric.sentMB == null ? undefined : metric.sentMB * 1048576,
      }
    }
    Object.assign(metric, this.traffic.read(performance.now(), counters))
    const timing = this.frameTiming.take()
    if (playing && displaying) Object.assign(metric, timing)
    this.samples.push({ ...metric, at: Date.now(), playing })
    if (this.samples.length > 120) this.samples.shift()
    return metric
  }
}
