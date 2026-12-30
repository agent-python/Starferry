import { useEffect, useState } from 'react'
import { Laptop, ShieldCheck, Trash2 } from 'lucide-react'
import { isLocalIp, type Destination, type PairSummary } from '../shared/config'
import { formatId } from '../shared/protocol'
import { Field, IconButton, Modal, Password, Switch, reason, type Notify } from './common'
import type { DashboardProps } from './App'

export function lanDestination(dest: Destination) {
  try {
    return !!window.star && isLocalIp(new URL(dest.origin).hostname)
  } catch {
    return false
  }
}
export function TrustedChoice({
  dest,
  onChoose,
}: {
  dest: Destination
  onChoose: (d: Destination) => void
}) {
  const [match, setMatch] = useState<PairSummary>()
  useEffect(() => {
    let live = true
    void window.star
      ?.pairs()
      .then((list) => {
        const saved = list.filter(
          (p) =>
            p.role === 'viewer' &&
            p.origin === dest.origin &&
            (!dest.id || dest.id === p.hostId) &&
            (!dest.fingerprint || dest.fingerprint === p.fingerprint),
        )
        if (live) setMatch(saved.length === 1 ? saved[0] : undefined)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [dest])
  if (!match || !match.hostId || !match.fingerprint) return null
  return (
    <div className="stack paired-choice">
      <Field
        label={'已配对 · ' + match.name}
        hint={'设备码 ' + formatId(match.hostId) + '，仍需对方确认'}
      >
        <ShieldCheck size={20} />
      </Field>
      <button
        type="button"
        className="secondary"
        onClick={() =>
          onChoose({
            ...dest,
            id: match.hostId!,
            fingerprint: match.fingerprint!,
            pairId: match.id,
            pin: '',
          })
        }
      >
        使用配对申请连接
      </button>
      <small>也可以在下方输入本次验证码</small>
    </div>
  )
}
export function RememberToggle({
  value,
  onChange,
}: {
  value: boolean
  onChange: (on: boolean) => void
}) {
  return (
    <Field label="申请局域网配对" hint="对方同意后 30 天内可免输码申请，每次仍需确认">
      <Switch label="申请局域网配对" checked={value} onChange={onChange} />
    </Field>
  )
}
export function RotateIdentity({
  info,
  notice,
  update,
}: Pick<DashboardProps, 'info' | 'notice' | 'update'>) {
  const [open, setOpen] = useState(false)
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [approved, setApproved] = useState(false)
  const [error, setError] = useState('')
  const blocked = info.share.status !== 'off'
  const close = () => {
    setOpen(false)
    setPin('')
    setApproved(false)
    setError('')
  }
  const rotate = async () => {
    if (busy || blocked || !approved) return
    setBusy(true)
    setError('')
    try {
      await window.star!.rotateIdentity(info.id, pin)
      close()
      await update()
      notice('设备码已更换，下次共享时会生成新证书')
    } catch (e) {
      setError(reason(e))
      setPin('')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Field
        label={'本机设备码 · ' + formatId(info.id)}
        hint={
          blocked
            ? '关闭共享后才可以更换设备码。'
            : '更换时会清除本机的全部配对、自定义码和局域网证书。'
        }
      >
        <button className="secondary" disabled={blocked} onClick={() => setOpen(true)}>
          更换设备码
        </button>
      </Field>
      {open && (
        <Modal
          title="更换本机设备码"
          onClose={() => {
            if (!busy) close()
          }}
          dismiss={false}
        >
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              void rotate()
            }}
          >
            <p>
              原设备码 <strong>{formatId(info.id)}</strong>
              、局域网证书、自定义码及全部本机配对将失效。请将新的邀请发给需要连接的设备。
            </p>
            <p className="note">
              保留通讯录、活动记录、个人设置和信令注册密钥。其他电脑上保存的记录需由对方自行清理。
            </p>
            {info.hasLock && (
              <Password value={pin} onChange={setPin} digits autoFocus placeholder="本机安全码" />
            )}
            <label className="inline">
              <input
                type="checkbox"
                checked={approved}
                onChange={(e) => setApproved(e.target.checked)}
              />
              我已了解，更换后无法撤销
            </label>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <div className="actions">
              <button type="button" className="secondary" disabled={busy} onClick={close}>
                取消
              </button>
              <button
                type="submit"
                className="danger"
                disabled={busy || blocked || !approved || (info.hasLock && pin.length < 6)}
              >
                确认更换
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  )
}
export function PairDevices({ notice }: { notice: Notify }) {
  const [list, update] = useState<PairSummary[]>([])
  const [remove, setRemove] = useState<PairSummary>()
  const [open, setOpen] = useState(false)
  const load = async (id?: string) => {
    try {
      update(await window.star!.pairs(id))
      if (id) {
        setRemove(undefined)
        notice('已移除本机配对记录')
      }
    } catch (e) {
      notice(reason(e))
    }
  }
  useEffect(() => {
    void load()
  }, [])
  const expire = (n: number) => new Date(n).toLocaleDateString('zh-CN')
  return (
    <>
      <Field label="局域网配对" hint="配对仅免输临时验证码，每次访问都需要被控端确认。">
        <button
          className="secondary"
          onClick={() => {
            setOpen(true)
            void load()
          }}
        >
          管理配对 · {list.length}
        </button>
      </Field>
      {open && (
        <Modal title="管理局域网配对" onClose={() => setOpen(false)} icon={<ShieldCheck size={20} />}>
          <div className="stack">
            <p className="note">
              两台电脑通过局域网连接时，主控可申请配对。双方同意后保留 30
              天。更换地址或证书后请重新核对。
            </p>
            {!list.length ? (
              <p className="hint-row">暂无配对设备</p>
            ) : (
              list.map((row) => (
                <div className="paired-row" key={row.id}>
                  <Laptop size={20} />
                  <div>
                    <strong>{row.name}</strong>
                    <small>
                      {row.role === 'host'
                        ? '可以申请连接本机'
                        : '本机可申请访问 · ' + formatId(row.hostId!)}
                      <br />
                      {expire(row.created)} 配对 · {expire(row.expires)} 到期
                    </small>
                  </div>
                  <IconButton title={'移除配对 ' + row.name} onClick={() => setRemove(row)}>
                    <Trash2 size={17} />
                  </IconButton>
                </div>
              ))
            )}
            <button className="secondary" onClick={() => setOpen(false)}>
              完成
            </button>
          </div>
        </Modal>
      )}
      {remove && (
        <Modal title="移除配对" onClose={() => setRemove(undefined)}>
          <div className="stack">
            <p>
              {remove.role === 'host'
                ? '移除后，“' + remove.name + '”再次申请连接本机时必须提供新验证码或邀请。'
                : '移除后，本机需使用新的验证码或邀请连接“' + remove.name + '”。'}
            </p>
            <div className="actions">
              <button className="secondary" onClick={() => setRemove(undefined)}>
                取消
              </button>
              <button className="danger" onClick={() => void load(remove.id)}>
                确认移除
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}
