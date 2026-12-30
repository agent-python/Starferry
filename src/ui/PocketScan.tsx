import { useEffect, useRef, useState } from 'react'
import { ScanLine } from 'lucide-react'
import type { Destination } from '../shared/config'
import { invitationText } from '../client/invite-image'
import { pocketView } from '../client/pocket'
import { Modal } from './common'

type Props = { found: (dest: Destination) => void; close: () => void }
export function PocketScan(props: Props) {
  const video = useRef<HTMLVideoElement>(null)
  const callbacks = useRef(props)
  callbacks.current = props
  const [status, set] = useState('请允许本次相机访问')
  const [error, fail] = useState('')
  useEffect(() => {
    const player = video.current!
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d', { willReadFrequently: true })
    let camera: MediaStream | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let closed = false
    const release = () => {
      if (closed) return
      closed = true
      clearTimeout(timer)
      camera?.getTracks().forEach((t) => {
        t.onended = null
        t.stop()
      })
      player.srcObject = null
      canvas.width = 0
      canvas.height = 0
      pocketView('camera', false)
    }
    const stop = (message: string) => {
      if (!closed) {
        release()
        fail(message)
      }
    }
    const hide = () => {
      if (!closed) {
        release()
        callbacks.current.close()
      }
    }
    const visibility = () => {
      if (document.hidden) hide()
    }
    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia || !context) {
        stop('当前系统不支持相机扫码，请选择二维码图片')
        return
      }
      try {
        pocketView('camera', true)
        const decode = (await import('jsqr')).default
        if (closed) return
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        })
        if (closed) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        camera = stream
        const track = stream.getVideoTracks()[0]
        if (!track || track.readyState !== 'live') {
          stop('无法打开相机，请检查相机权限')
          return
        }
        track.onended = () => stop('相机已关闭，请重新扫码')
        player.srcObject = stream
        await player.play()
        if (closed) return
        set('请将星渡邀请二维码放在画面内')
        const scan = () => {
          if (closed) return
          try {
            if (player.videoWidth && player.videoHeight && player.readyState >= 2) {
              const ratio = Math.min(1, 1000 / Math.max(player.videoWidth, player.videoHeight))
              const w = Math.floor(player.videoWidth * ratio),
                h = Math.floor(player.videoHeight * ratio)
              if (w !== canvas.width || h !== canvas.height) {
                canvas.width = w
                canvas.height = h
              }
              context.drawImage(player, 0, 0, w, h)
              const pixels = context.getImageData(0, 0, w, h)
              const code = decode(pixels.data, w, h, { inversionAttempts: 'dontInvert' })
              if (code?.data) {
                let dest: Destination | undefined
                try {
                  dest = invitationText(code.data)
                } catch {
                  set('未识别出星渡邀请，请对准电脑上的邀请二维码')
                }
                if (dest) {
                  release()
                  callbacks.current.found(dest)
                  return
                }
              }
            }
          } catch {
            stop('相机画面读取失败，可改用二维码图片')
            return
          }
          timer = setTimeout(scan, 230)
        }
        scan()
      } catch (e) {
        stop(
          e instanceof DOMException && e.name === 'NotAllowedError'
            ? '相机权限未开启，可选择二维码图片或粘贴链接'
            : '相机不可用，请检查权限或选择二维码图片',
        )
      }
    }
    const timeout = setTimeout(() => stop('本次扫码已超时，请重新打开'), 75000)
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pagehide', hide)
    window.addEventListener('star-pocket-hidden', hide)
    void start()
    return () => {
      clearTimeout(timeout)
      release()
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('star-pocket-hidden', hide)
    }
  }, [])
  return (
    <Modal title="扫一扫" icon={<ScanLine size={20} />} onClose={props.close}>
      <div className="stack">
        <div className="pocket-camera" hidden={!!error}>
          <video ref={video} muted playsInline aria-label="本机扫码预览" />
          <i aria-hidden="true" />
        </div>
        <p role="status" className={error ? 'error' : 'centered'}>
          {error || status}
        </p>
        <p className="note">图像仅在本机识别。识别后先核对设备，再申请连接。</p>
        <button className="secondary" type="button" onClick={props.close}>
          {error ? '返回' : '取消扫码'}
        </button>
      </div>
    </Modal>
  )
}
