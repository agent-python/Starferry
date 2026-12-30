import { bindVideo } from './video-binding'
import { practice } from '../src/client/demo'
import { defaults } from '../src/shared/config'
import { profiles } from '../src/shared/protocol'
import { RemotePeer } from '../src/client/peer'
import { PracticeDesktop } from '../src/client/demo'

const errors: string[] = [],
  notices: string[] = []
const video = document.createElement('video')
video.autoplay = true
video.muted = true
video.playsInline = true
video.style.width = '960px'
document.body.append(video)
let p: ReturnType<typeof practice> | undefined
let unbind: (() => void) | undefined
const mount = () => {
  errors.length = notices.length = 0
  const demo = practice(
    defaults(),
    (m) => notices.push(m),
    (m) => errors.push(m),
  )
  p = demo
  unbind = bindVideo(demo.peer, video)
}
function unmount() {
  unbind?.()
  p?.dispose()
  p = undefined
  video.srcObject = null
}
function state() {
  const s = p!.peer.snapshot()
  return {
    phase: s.phase,
    display: s.info.selected,
    stats: s.stats,
    errors,
    notices,
    transfers: s.transfers.map((r) => [r.phase, r.size, r.progress, r.hash, r.error]),
    chat: s.messages.length,
    draw: s.drawings.length,
    w: video.videoWidth,
    h: video.videoHeight,
    frames: video.getVideoPlaybackQuality().totalVideoFrames,
    ice: p!.peer.pc.iceConnectionState,
    pc: p!.peer.pc.connectionState,
    heap: (performance as any).memory?.usedJSHeapSize || 0,
  }
}
function exercise(counter = 1, bytes = 1024 * 1024) {
  const peer = p!.peer
  peer.requestScreen('demo-' + ((counter % 2) + 1))
  peer.text('chat', '测试回环 ' + counter)
  peer.input({ t: 'text', value: '星渡 ' + counter })
  peer.input({ t: 'move', x: (counter * 0.31) % 1, y: (counter * 0.27) % 1 })
  peer.input({ t: 'button', down: true, b: 0 })
  peer.input({ t: 'button', down: false, b: 0 })
  peer.clearDrawing()
  peer.draw({
    t: 'draw',
    points: [
      [0.1, 0.1],
      [0.8, 0.8],
    ],
    color: '#ff5d61',
    width: 3,
  })
  if (bytes) peer.files.offer(new File([new Uint8Array(bytes)], '测试' + counter + '.bin'))
  peer.setQuality(counter % 2 ? profiles.office : profiles.balanced)
}
Object.assign(window, { testMedia: { mount, unmount, state, exercise }, RemotePeer, PracticeDesktop })
mount()
