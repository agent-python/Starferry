import { useState } from 'react'
import { Copy, Globe2 } from 'lucide-react'
import { duration } from '../shared/protocol'
import { copy, Field, Modal, reason, useNow, type Notify } from './common'

export function WebLink({ ready, notice }: { ready: boolean; notice: Notify }) {
  const [busy, setBusy] = useState(false)
  const [pass, show] = useState<{ url: string; expires: number }>()
  const generate = async () => {
    if (!ready || busy) return
    setBusy(true)
    try {
      show(await window.star!.webLink())
    } catch (e) {
      notice(reason(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Field
        label="临时网页共享端"
        hint="给没有客户端的设备签发一次性链接。需先保存服务地址和注册密钥，关闭本机共享，并由服务端启用此功能。"
      >
        <button className="secondary" disabled={!ready || busy} onClick={() => void generate()}>
          {busy ? '正在签发…' : '生成网页共享链接'}
        </button>
      </Field>
      {pass && <WebLinkDialog {...pass} close={() => show(undefined)} notice={notice} />}
    </>
  )
}
function WebLinkDialog({
  url,
  expires,
  close,
  notice,
}: {
  url: string
  expires: number
  close: () => void
  notice: Notify
}) {
  const seconds = (expires - useNow()) / 1000
  return (
    <Modal title="一次性网页共享链接" icon={<Globe2 size={20} />} onClose={close}>
      <div className="stack">
        <p>让需要分享画面的设备用浏览器打开链接。对方手动开启后，再把访客邀请发给你。</p>
        <p className="note">
          仅授予临时共享资格，不能控制系统键鼠。链接只可使用一次，网页共享最长两小时。请仅交给可信的人。
        </p>
        <p className="hint-row">{seconds > 0 ? '剩余领取时间约 ' + duration(seconds) : '链接已过期'}</p>
        <button
          className="primary"
          disabled={seconds <= 0}
          onClick={() => void copy(url, notice, '链接已复制，请仅交给需要共享的设备')}
        >
          <Copy size={17} />
          复制网页共享链接
        </button>
        <button className="secondary" onClick={close}>
          完成
        </button>
      </div>
    </Modal>
  )
}
