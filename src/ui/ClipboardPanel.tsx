import { useEffect, useRef, useState, type ClipboardEvent } from 'react'
import { ImagePlus, Send } from 'lucide-react'
import { clipFile, readClipboardPng } from '../client/clip-image'
import { byteSize } from '../shared/protocol'
import { Modal, readClip, reason } from './common'
import type { SessionToolsProps } from './SessionTools'

type Preview = Awaited<ReturnType<typeof clipFile>> & { url: string }
export function ClipboardPanel({
  peer,
  snap,
  notice,
  close,
}: SessionToolsProps & { close: () => void }) {
  const [text, setText] = useState('')
  const [preview, show] = useState<Preview>()
  const [busy, setBusy] = useState(false)
  const enabled =
    snap.phase === 'ready' &&
    !snap.info.paused &&
    !snap.info.recoveringUntil &&
    snap.info.grants.clipboard
  const images = enabled && snap.info.grants.files
  const revision = useRef(0)
  useEffect(
    () => () => {
      revision.current++
    },
    [],
  )
  useEffect(() => {
    if (!images) {
      revision.current++
      show(undefined)
      setBusy(false)
    }
  }, [images])
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview.url)
    },
    [preview],
  )
  async function pasteImage(fromPaste?: Blob) {
    if (!images) return notice('发送图片还需要文件权限')
    const token = ++revision.current
    setBusy(true)
    try {
      const source = fromPaste || (await readClipboardPng(peer.id))
      if (token !== revision.current) return
      const data = await clipFile(source)
      if (token === revision.current) show({ ...data, url: URL.createObjectURL(data.file) })
    } catch (error) {
      if (token === revision.current)
        notice(error instanceof DOMException ? '请允许图片访问或在输入框手动粘贴 PNG' : reason(error))
    } finally {
      if (token === revision.current) setBusy(false)
    }
  }
  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const item = Array.from(event.clipboardData.files).find((file) => file.type === 'image/png')
    if (item) {
      event.preventDefault()
      void pasteImage(item)
    }
  }
  async function pasteText() {
    const token = ++revision.current
    try {
      const value = await readClip()
      if (token === revision.current) setText(value.slice(0, 65536))
    } catch {
      if (token === revision.current) notice('请手动粘贴内容')
    }
  }
  function sendImage() {
    const state = peer.snapshot()
    if (
      !preview ||
      state.phase !== 'ready' ||
      state.info.paused ||
      state.info.recoveringUntil ||
      !state.info.grants.clipboard ||
      !state.info.grants.files
    )
      return
    void peer.files.offer(preview.file)
    show(undefined)
    notice('图片已加入文件列表，可在文件传输中查看进度')
    close()
  }
  return (
    <>
      <textarea
        aria-label="剪贴板内容"
        rows={4}
        maxLength={65536}
        value={text}
        onPaste={handlePaste}
        onChange={(e) => setText(e.target.value)}
        placeholder={images ? '粘贴文字或 PNG 图片，确认后才发送' : '只发送下方文字，对方手动复制'}
      />
      <div className="inline clip-buttons">
        <button className="secondary" disabled={busy || !enabled} onClick={() => void pasteText()}>
          从本机粘贴
        </button>
        {images && (
          <button
            className="secondary"
            aria-label="粘贴图片"
            title="粘贴图片"
            disabled={busy}
            onClick={() => void pasteImage()}
          >
            <ImagePlus size={16} />
            图片
          </button>
        )}
        <button
          className="primary push"
          disabled={!text || !enabled || busy}
          onClick={() => {
            if (peer.text('clip', text)) close()
            else notice('文字过长或连接中断')
          }}
        >
          发送
        </button>
      </div>
      {images && preview && (
        <Modal title="发送剪贴板图片" onClose={() => show(undefined)}>
          <div className="stack clip-image">
            <img src={preview.url} alt="待发送的剪贴板图片" />
            <div>
              <strong>
                {preview.width} × {preview.height} · {byteSize(preview.file.size)}
              </strong>
              <p className="note">
                将以 PNG 文件发给「{snap.info.remoteName}」。对方确认接收后才会保存。
              </p>
            </div>
            <div className="actions">
              <button className="secondary" onClick={() => show(undefined)}>
                取消
              </button>
              <button className="primary" onClick={sendImage}>
                <Send size={16} />
                确认发送图片
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}
