import { canCombine, type Quality, type Codec, type Display } from '../shared/protocol'

export function preferCodec(t: RTCRtpTransceiver, codec: Codec) {
  if (codec === 'auto' || !t.setCodecPreferences) return true
  const available = RTCRtpSender.getCapabilities('video')?.codecs ?? []
  const want = (c: RTCRtpCodec) => c.mimeType.toLowerCase() === 'video/' + codec.toLowerCase()
  if (!available.some(want)) return false
  try {
    t.setCodecPreferences([...available.filter(want), ...available.filter((c) => !want(c))])
    return true
  } catch {
    return false
  }
}
export async function tune(sender: RTCRtpSender, quality: Quality, warming = false) {
  const current = sender.track
  if (!current) return
  // During initial bandwidth estimation, Chromium may latch onto a 180p layer.
  // Start at the requested size, then let congestion control balance it.
  current.contentHint = quality.detail || warming ? 'detail' : 'motion'
  const fullHeight = current.getSettings().height || quality.height
  const p = sender.getParameters()
  if (!p.encodings?.length) return
  const enc = p.encodings[0]
  enc.maxBitrate = quality.mbps * 1_000_000
  enc.maxFramerate = quality.fps
  enc.scaleResolutionDownBy = Math.max(1, fullHeight / quality.height)
  p.degradationPreference =
    quality.detail || warming
      ? 'maintain-resolution'
      : quality.adaptive
        ? 'balanced'
        : 'maintain-framerate'
  try {
    await sender.setParameters(p)
  } catch {
    const simple = sender.getParameters()
    if (simple.encodings.length) {
      simple.encodings[0].maxBitrate = quality.mbps * 1_000_000
      await sender.setParameters(simple)
    }
  }
}
export type CaptureProvider = (
  selected: string,
  systemAudio: boolean,
  quality: Quality,
) => Promise<MediaStream>
export function desktopSource(id: string): CaptureProvider {
  return async (selected, systemAudio, quality) => {
    if (!window.star || (window.star.testOnly && !window.star.appFrameOnly))
      throw Error('此环境没有桌面捕获权限')
    await window.star.prepareCapture(id, selected, systemAudio)
    const source = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: quality.fps, max: 144 } },
      audio: systemAudio,
    })
    return source
  }
}
const disposers = new WeakMap<MediaStream, () => void>()
export function onHalt(stream: MediaStream, cleanup: () => void) {
  disposers.set(stream, cleanup)
}
export function halt(stream?: MediaStream | null) {
  if (!stream) return
  const dispose = disposers.get(stream)
  disposers.delete(stream)
  dispose?.()
  stream.getTracks().forEach((t) => t.stop())
}

/** Compose only the approved screens, with a bounded preview pixel budget.
 * Each source consumes a separate one-shot ticket from the main process. */
export async function overview(
  source: CaptureProvider,
  displays: Display[],
  sound: boolean,
  q: Quality,
  stale: () => boolean,
) {
  if (!canCombine(displays)) throw Error('合并预览需要 2 至 4 个已授权的同类画面')
  sound = sound && displays[0].kind === 'screen'
  const feeds: MediaStream[] = [],
    players: HTMLVideoElement[] = []
  const canvas = document.createElement('canvas')
  const width = 960,
    height = 540,
    rate = Math.min(q.fps, 24)
  canvas.width = width * 2
  canvas.height = height * Math.ceil(displays.length / 2)
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx || !canvas.captureStream) throw Error('当前设备不支持合并预览')
  let ticker: ReturnType<typeof setInterval> | undefined, output: MediaStream | undefined
  const close = () => {
    clearInterval(ticker)
    for (const p of players) {
      p.pause()
      p.srcObject = null
    }
    for (const feed of feeds) halt(feed)
    canvas.width = canvas.height = 1
  }
  try {
    for (const [i, d] of displays.entries()) {
      if (stale()) throw Error('已停止合并预览')
      const feed = await source(d.id, i === 0 && sound, { ...q, fps: rate, height: 720 })
      feeds.push(feed)
      const [track] = feed.getVideoTracks()
      if (!track || track.readyState === 'ended' || stale()) throw Error('无法读取已选画面')
      if (track.getSettings().displaySurface)
        await track
          .applyConstraints({ width: { max: 1280 }, height: { max: 720 }, frameRate: { max: rate } })
          .catch(() => {})
      const player = document.createElement('video')
      players.push(player)
      player.muted = true
      player.playsInline = true
      player.srcObject = new MediaStream([track])
      let timeout: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          player.play(),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(Error('预览超时，请检查共享来源')), 5000)
          }),
        ])
      } finally {
        clearTimeout(timeout)
      }
    }
    if (stale() || feeds.some((feed) => feed.getVideoTracks()[0].readyState === 'ended'))
      throw Error('共享来源发生变化')
    const paint = () => {
      ctx.fillStyle = '#0a101c'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      for (const [i, p] of players.entries()) {
        if (!p.videoWidth || !p.videoHeight || p.readyState < 2) continue
        const ratio = Math.min((width - 4) / p.videoWidth, (height - 4) / p.videoHeight)
        const w = Math.floor(p.videoWidth * ratio),
          h = Math.floor(p.videoHeight * ratio)
        ctx.drawImage(
          p,
          (i % 2) * width + Math.floor((width - w) / 2),
          Math.floor(i / 2) * height + Math.floor((height - h) / 2),
          w,
          h,
        )
      }
    }
    paint()
    ticker = setInterval(paint, 1000 / rate)
    output = canvas.captureStream(rate)
    const video = output.getVideoTracks()[0]
    if (sound && feeds[0].getAudioTracks()[0]) output.addTrack(feeds[0].getAudioTracks()[0])
    for (const feed of feeds)
      feed.getVideoTracks()[0].onended = () => {
        if (!stale()) video.dispatchEvent(new Event('ended'))
      }
    onHalt(output, close)
    return output
  } catch (e) {
    close()
    output?.getTracks().forEach((t) => t.stop())
    throw e
  }
}
export class Mixer {
  private context?: AudioContext
  private output?: MediaStreamAudioDestinationNode
  private inputs: MediaStreamAudioSourceNode[] = []
  private version = 0
  async combine(tracks: MediaStreamTrack[]) {
    const version = ++this.version
    this.inputs.forEach((n) => n.disconnect())
    this.inputs = []
    if (tracks.length < 2) return tracks[0] || null
    const ctx = (this.context ||= new AudioContext())
    const output = (this.output ||= ctx.createMediaStreamDestination())
    await ctx.resume()
    if (version !== this.version) return null
    for (const track of tracks) {
      const node = ctx.createMediaStreamSource(new MediaStream([track]))
      node.connect(output)
      this.inputs.push(node)
    }
    return output.stream.getAudioTracks()[0]
  }
  dispose() {
    this.version++
    halt(this.output?.stream)
    this.inputs.forEach((n) => n.disconnect())
    void this.context?.close().catch(() => {})
  }
}
