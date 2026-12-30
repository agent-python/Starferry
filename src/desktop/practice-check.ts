// Runs inside the packaged app's own hidden renderer when explicitly requested.
// Only the built-in canvas demo is used. No desktop capture or OS input is needed.
export async function checkPractice() {
  const boot = await window.star!.boot()
  if (!boot.checking || boot.locked || boot.share.status !== 'off') return 'not-idle'
  const tile = document.querySelector<HTMLButtonElement>('.demo-tile')
  if (!tile) return 'missing-demo'
  const until = async (test: () => boolean, ms: number) => {
    const deadline = performance.now() + ms
    while (performance.now() < deadline) {
      if (test()) return true
      await new Promise((r) => setTimeout(r, 100))
    }
    return false
  }
  tile.click()
  const ready = await until(() => {
    const v = document.querySelector<HTMLVideoElement>('.stage.interactive video')
    return !!v && v.videoWidth > 0 && v.getVideoPlaybackQuality().totalVideoFrames >= 3
  }, 30000)
  if (!ready) {
    const player = document.querySelector<HTMLVideoElement>('.stage video')
    const track = player?.srcObject instanceof MediaStream ? player.srcObject.getVideoTracks()[0] : null
    const channel = !!document.querySelector('.stage.interactive')
    return (
      'no-video ' +
      JSON.stringify({
        channel,
        player: !!player,
        track: track?.readyState || 'absent',
        muted: track?.muted,
        paused: player?.paused,
        width: player?.videoWidth,
        frames: player?.getVideoPlaybackQuality().totalVideoFrames,
      })
    )
  }
  const frame = document.querySelector<HTMLElement>('.stage.interactive .video-frame')!
  const video = frame.querySelector('video')!
  const stream = video.srcObject
  if (!(stream instanceof MediaStream) || !stream.active) return 'no-track'
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  const noteOpen = () => {
    // Compare a blank white region on the practice note with the blue sky
    // exposed behind it. Scale the sample with the negotiated resolution.
    ctx.drawImage(
      video,
      (video.videoWidth * 750) / 1280,
      (video.videoHeight * 235) / 720,
      3,
      3,
      0,
      0,
      1,
      1,
    )
    return ctx.getImageData(0, 0, 1, 1).data[0] > 205
  }
  if (!(await until(noteOpen, 6000))) return 'initial-frame'
  const press = (x: number, y: number) => {
    const b = frame.getBoundingClientRect()
    for (const type of ['pointerdown', 'pointerup']) {
      frame.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerType: 'mouse',
          pointerId: 1,
          button: 0,
          buttons: type === 'pointerdown' ? 1 : 0,
          isPrimary: true,
          clientX: b.left + (x * b.width) / 1280,
          clientY: b.top + (y * b.height) / 720,
        }),
      )
    }
  }
  press(286, 190)
  if (!(await until(() => !noteOpen(), 10000))) return 'no-click'
  press(63, 120)
  if (!(await until(noteOpen, 10000))) return 'no-reopen'
  document.querySelector<HTMLButtonElement>('.hang-up')?.click()
  const finished = await until(
    () =>
      !stream.active &&
      !!document.querySelector('.connect-card') &&
      !document.querySelector('.session'),
    7000,
  )
  if (!finished || (await window.star!.boot()).share.status !== 'off') return 'cleanup'
  return 'passed'
}
