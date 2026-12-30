import { useEffect, useRef, useState } from 'react'
import { ImagePlus, Link2 } from 'lucide-react'
import type { Destination } from '../shared/config'
import { invitationText, readInvitation } from '../client/invite-image'
import { Modal, Password, reason } from './common'

/** The web client is origin-bound. A pasted invitation can never redirect the browser. */
export function WebInvitation({ load }: { load: (dest: Destination) => void }) {
  const [open, show] = useState(false)
  const [raw, setRaw] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const image = useRef<HTMLInputElement>(null)
  const version = useRef(0)
  useEffect(
    () => () => {
      version.current++
    },
    [],
  )
  const close = () => {
    version.current++
    show(false)
    setRaw('')
    setError('')
    setBusy(false)
  }
  function preview(dest: Destination) {
    if (dest.origin !== location.origin) {
      setError('邀请属于其他服务。请核对地址，在浏览器中直接打开可信的原始邀请。')
      return
    }
    close()
    load(dest)
  }
  function paste() {
    try {
      preview(invitationText(raw.trim()))
    } catch {
      setError('请粘贴包含设备码和一次性凭证的完整邀请链接。')
    }
  }
  async function scan(file: File) {
    const nonce = ++version.current
    setBusy(true)
    setError('')
    try {
      const result = await readInvitation(file)
      if (version.current === nonce) preview(result.dest)
    } catch (e) {
      if (version.current === nonce) setError(reason(e))
    } finally {
      if (version.current === nonce) setBusy(false)
    }
  }
  return (
    <>
      <button type="button" className="text-btn invite-load" onClick={() => show(true)}>
        <Link2 size={16} />
        使用新邀请
      </button>
      {open && (
        <Modal title="使用新邀请" onClose={close}>
          <div
            className="stack"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
                e.preventDefault()
                if (raw.trim() && !busy) paste()
              }
            }}
          >
            <p>粘贴同一服务的邀请，或选择含二维码的图片。图片只在本机识别。</p>
            <Password
              value={raw}
              onChange={(v) => {
                setRaw(v)
                setError('')
              }}
              placeholder="粘贴完整邀请链接"
              autoFocus
            />
            <button type="button" className="primary" disabled={busy || !raw.trim()} onClick={paste}>
              载入邀请
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => image.current?.click()}
            >
              <ImagePlus size={17} />
              {busy ? '正在识别…' : '选择二维码图片'}
            </button>
            <input
              type="file"
              hidden
              ref={image}
              aria-label="邀请二维码图片"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => {
                const selected = e.target.files?.[0]
                e.target.value = ''
                if (selected) void scan(selected)
              }}
            />
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <p className="note">当前服务 {location.host}。载入后仍需要你点击申请连接。</p>
          </div>
        </Modal>
      )}
    </>
  )
}
