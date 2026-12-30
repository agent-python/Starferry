import { bindVideo } from './video-binding'
import { RemotePeer } from '../src/client/peer'
import { defaults } from '../src/shared/config'
import {
  profiles,
  suggestedGrant,
  type StartInfo,
  type Codec,
  type Quality,
} from '../src/shared/protocol'
import { onHalt } from '../src/client/media'
import { summarize } from '../src/client/diagnostics'

const video = document.createElement('video')
video.autoplay = true
video.muted = true
video.playsInline = true
video.style.maxWidth = '90vw'
document.body.append(video)
let pair: { host: RemotePeer; viewer: RemotePeer; unbind: () => void } | undefined
const errors: string[] = [],
  notes: string[] = []
let drawn = 0,
  skipped = 0
function stop() {
  pair?.unbind()
  pair?.host.close()
  pair?.viewer.close()
  pair = undefined
  video.srcObject = null
}
async function begin(
  codec: Codec,
  q: Quality,
  width: number,
  height: number,
  rate: number,
  pace = false,
) {
  stop()
  errors.length = notes.length = drawn = skipped = 0
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const c = canvas.getContext('2d', { alpha: false, willReadFrequently: pace })!
  const gradient = c.createLinearGradient(0, 0, width, height)
  gradient.addColorStop(0, '#102046')
  gradient.addColorStop(1, '#2663c5')
  c.fillStyle = gradient
  c.fillRect(0, 0, width, height)
  c.font = 'bold ' + Math.round(height * 0.07) + 'px sans-serif'
  c.fillStyle = '#fff'
  c.fillText('STARFERRY    ' + width + ' × ' + height, 80, height * 0.22)
  c.font = Math.round(height * 0.035) + 'px sans-serif'
  c.fillText('画面传输校验   /   分辨率与帧率', 80, height * 0.31)
  for (let i = 0; i < width / 8; i++) {
    c.fillStyle = i % 2 === 0 ? '#80d8ff' : '#effaff'
    c.fillRect(i * 8, height * 0.4, (i % 7) + 1, height * 0.22)
  }
  const draw = () => {
    drawn++
    const x = (drawn * 23) % (width - 130)
    c.fillStyle = '#14213f'
    c.fillRect(0, height * 0.7, width, height * 0.16)
    c.fillStyle = '#4ee8ba'
    c.fillRect(x, height * 0.724, 120, height * 0.11)
    c.fillStyle = gradient
    c.fillRect(12, height * 0.89, width * 0.3, height * 0.1)
    c.fillStyle = '#d2e7ff'
    c.fillText(String(drawn), 80, height * 0.954)
  }
  draw()
  const info: StartInfo = {
    id: 'fixture-resolution',
    mode: 'watch',
    hostId: '111222333',
    remoteName: '合成画面',
    paused: false,
    epoch: 1,
    route: 'lan',
    since: Date.now(),
    ice: [],
    selected: 'test-video',
    displays: [
      { id: 'test-video', kind: 'screen', name: '测试', width, height, primary: true, canInput: false },
    ],
    grants: { ...suggestedGrant('watch'), record: true },
  }
  const settings = { ...defaults(), codec, quality: q }
  const base = {
    settings,
    info,
    notice: (text: string) => notes.push(text),
    stop: (message: string) => errors.push(message),
  }
  const source = async () => {
    const stream = canvas.captureStream(pace ? 0 : rate)
    const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack
    // For the high-resolution test, don't accumulate full 4K virtual
    // displays when the software loopback renderer is slower than the source.
    let lastPaint = -1,
      updated = 0
    const timer = setInterval(
      () => {
        if (pace) {
          const visible = video.getVideoPlaybackQuality?.().totalVideoFrames
          const now = performance.now()
          if (visible === lastPaint && now - updated < 700) {
            skipped++
            return
          }
          lastPaint = visible
          updated = now
        }
        draw()
        if (pace) track.requestFrame()
      },
      Math.round(1000 / rate),
    )
    onHalt(stream, () => {
      clearInterval(timer)
      canvas.width = canvas.height = 0
    })
    return stream
  }
  const host: RemotePeer = new RemotePeer({
    ...base,
    role: 'host',
    source,
    signal: (m) => void viewer.acceptSignal(m),
  })
  const viewer: RemotePeer = new RemotePeer({
    ...base,
    role: 'viewer',
    signal: (m) => void host.acceptSignal(m),
  })
  pair = { host, viewer, unbind: bindVideo(viewer, video) }
  await viewer.start()
  await host.start()
}
const state = async () => {
  const { viewer, host } = pair!
  const v = viewer.snapshot(),
    sender = host.pc.getSenders().find((s) => s.track?.kind === 'video')
  const params = sender?.getParameters(),
    enc = params?.encodings[0]
  const report = await viewer.pc.getStats()
  const inbound = Array.from(report.values()).find(
    (s) => s.type === 'inbound-rtp' && s.kind === 'video',
  )
  const mime = report.get(inbound?.codecId)?.mimeType
  const snapshot =
    v.snapshot?.state === 'ready' ? [v.snapshot.width, v.snapshot.height, v.snapshot.size] : undefined
  return {
    phase: v.phase,
    errors,
    notes,
    drawn,
    skipped,
    guard: v.protection,
    received: [video.videoWidth, video.videoHeight],
    codec: mime,
    decoded: inbound?.framesDecoded || 0,
    params: {
      fps: enc?.maxFramerate,
      bitrate: enc?.maxBitrate,
      scale: enc?.scaleResolutionDownBy,
      hint: sender?.track?.contentHint,
    },
    measurement: summarize(viewer.readings),
    sender: host.snapshot().stats,
    receiver: v.stats,
    snapshot,
  }
}
Object.assign(window, {
  bench: {
    begin,
    state,
    stop,
    profiles,
    set: (q: Quality) => pair!.viewer.setQuality(q),
    shot: () => pair!.viewer.shots.request(),
    protect: (on: boolean) => pair!.viewer.protect(on),
    supported: () =>
      Array.from(
        new Set(
          RTCRtpSender.getCapabilities('video')?.codecs.map((c) =>
            c.mimeType.split('/')[1].toUpperCase(),
          ) || [],
        ),
      ),
  },
})
