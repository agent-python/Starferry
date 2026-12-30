import type { RemotePeer } from '../src/client/peer'

// Match the real Stage's first-frame gate, including pauses and reconnects.
// A test that only assigns srcObject must not bypass the input guard.
export function bindVideo(peer: RemotePeer, video: HTMLVideoElement) {
  let release: (() => void) | undefined
  let target: MediaStream | undefined
  let selected = ''
  const sync = () => {
    const { phase, info, inbound, surface } = peer.snapshot()
    if (video.srcObject !== (inbound ?? null)) video.srcObject = inbound ?? null
    const next =
      phase === 'ready' && !info.paused && !info.recoveringUntil && !surface ? inbound : undefined
    if (target === next && selected === info.selected) return
    release?.()
    selected = info.selected
    target = next
    release = target ? peer.followDisplay(video) : undefined
  }
  const end = peer.subscribe(sync)
  sync()
  return () => {
    release?.()
    end()
  }
}
