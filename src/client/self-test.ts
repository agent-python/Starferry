import { practice } from './demo'
import type { Settings } from '../shared/config'
import { profiles } from '../shared/protocol'
export type CheckState = {
  state: 'running' | 'passed' | 'failed'
  elapsed: number
  connected: boolean
  video: boolean
  echo: boolean
  transfer: boolean
  width: number
  height: number
  frames: number
  fps: number
  codec: string
  bytes: number
  message: string
}
export const blankCheck = (): CheckState => ({
  state: 'running',
  elapsed: 0,
  connected: false,
  video: false,
  echo: false,
  transfer: false,
  width: 0,
  height: 0,
  frames: 0,
  fps: 0,
  codec: '',
  bytes: 0,
  message: '',
})

/** Use the real application paths with a generated scene and in-memory file.
 * The test is bounded, uses no signaling server and never enables native input. */
export function verifyLocal(
  settings: Settings,
  player: HTMLVideoElement,
  update: (s: CheckState) => void,
) {
  const value = blankCheck()
  const start = performance.now()
  const bytes = Uint8Array.from({ length: 65541 }, (_, i) => (i * 17 + 13) % 251)
  const echoText = '星渡本机自检'
  let closed = false,
    submitted = false,
    session: ReturnType<typeof practice> | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  const dispose = () => {
    if (closed) return
    closed = true
    clearInterval(timer)
    session?.dispose()
    session = undefined
    player.pause()
    player.srcObject = null
  }
  const fail = (message: string) => {
    if (closed) return
    dispose()
    update({ ...value, state: 'failed', message })
  }
  const failConnection = () => fail('本机回环连接失败，请检查系统是否允许使用 WebRTC，重启后再试。')
  try {
    if (!window.isSecureContext || !window.RTCPeerConnection) throw Error()
    session = practice(
      { ...settings, quality: profiles.economy, protectVideo: false },
      () => {},
      failConnection,
    )
    if (closed) {
      session.dispose()
      return dispose
    }
    const peer = session.peer
    const tick = () => {
      if (closed) return
      const snap = peer.snapshot()
      const stats = snap.stats
      value.elapsed = Math.round(performance.now() - start)
      value.connected = snap.phase === 'ready'
      if (
        value.connected &&
        snap.inbound &&
        snap.inbound.getVideoTracks().length &&
        player.srcObject !== snap.inbound
      ) {
        player.srcObject = snap.inbound
        player.muted = true
        void player.play().catch(() => fail('无法播放模拟画面，请重新启动客户端再试。'))
      }
      if (value.connected && !submitted && peer.text('chat', echoText)) {
        submitted = true
        void peer.files
          .offerAll([new File([bytes], '星渡自检.bin', { type: 'application/octet-stream' })])
          .catch(() => fail('无法创建测试文件。'))
      }
      value.echo = snap.messages.some(
        (m) => !m.outgoing && m.kind === 'chat' && m.text.includes(echoText),
      )
      const row = snap.transfers.find((r) => r.outgoing)
      value.transfer = !!row && row.phase === 'completed' && !!row.hash && row.size === bytes.byteLength
      value.bytes = value.transfer ? row!.size : 0
      value.frames = stats.frames
      value.width = stats.width || player.videoWidth
      value.height = stats.height || player.videoHeight
      value.codec = stats.codec
      value.fps = stats.fps
      value.video = player.readyState >= 2 && player.videoWidth > 0 && stats.frames > 5
      if (value.connected && value.video && value.echo && value.transfer && value.elapsed >= 4300) {
        dispose()
        update({ ...value, state: 'passed' })
        return
      }
      if (value.elapsed > 16000) {
        if (!value.connected && snap.connectionHint) return fail(snap.connectionHint)
        const issue = !value.connected
          ? '本机连接'
          : !value.video
            ? '视频解码'
            : !value.echo
              ? '消息通道'
              : '文件校验'
        return fail(issue + ' 未能在 16 秒内完成，请切回前台后重试。也可将偏好编码改为自动。')
      }
      update({ ...value })
    }
    timer = setInterval(tick, 160)
    tick()
  } catch {
    failConnection()
  }
  return dispose
}
