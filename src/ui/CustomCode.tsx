import { useState } from 'react'
import { Field, Modal, Password, reason } from './common'
import type { DashboardProps } from './App'

export function CustomCode({
  info,
  notice,
  update,
}: Pick<DashboardProps, 'info' | 'notice' | 'update'>) {
  const enabled = info.customCode
  const blocked = info.share.status !== 'off'
  const [dialog, show] = useState<'set' | 'clear'>()
  const [pin, setPin] = useState('')
  const [next, setNext] = useState(''),
    [again, setAgain] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const close = () => {
    setError('')
    show(undefined)
    setPin('')
    setNext('')
    setAgain('')
  }
  const clear = dialog === 'clear'
  const confirm = async () => {
    if (blocked || busy) return
    if (!clear && (!/^\d{8}$/.test(next) || next !== again))
      return setError('请两次填写相同的 8 位数字')
    setBusy(true)
    setError('')
    try {
      await window.star!.customCode(pin, clear ? '' : next)
      close()
      await update()
      notice(clear ? '已移除自定义验证码' : '已更新局域网自定义验证码')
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
        label={'局域网自定义验证码 · ' + (enabled ? '已启用' : '关闭')}
        hint={
          blocked
            ? '请先关闭共享再更改。'
            : enabled
              ? '在本机开启局域网共享时可用，刷新临时码不会使它失效。'
              : '可选，适合常用的可信设备。每次连接仍需本机确认。'
        }
      >
        <div className="inline">
          {enabled && (
            <button className="text-btn danger-text" disabled={blocked} onClick={() => show('clear')}>
              移除自定义码
            </button>
          )}
          <button className="secondary" disabled={blocked} onClick={() => show('set')}>
            {enabled ? '更改自定义码' : '设置自定义码'}
          </button>
        </div>
      </Field>
      {dialog && (
        <Modal
          title={clear ? '移除局域网自定义验证码' : '设置局域网自定义验证码'}
          onClose={() => {
            if (!busy) close()
          }}
        >
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              void confirm()
            }}
          >
            <p className="note">
              {clear
                ? '移除后，其他设备仍可用临时码、一次性邀请或已保存的配对申请连接。'
                : '仅在本机开启局域网共享时有效。自定义码会保留到你更改、移除它或更换本机设备码。每次连接仍需确认。'}
            </p>
            {info.hasLock && (
              <Password digits autoFocus placeholder="本机安全码" value={pin} onChange={setPin} />
            )}
            {!clear && (
              <>
                <Password
                  digits
                  autoFocus={!info.hasLock}
                  placeholder="8 位自定义验证码"
                  value={next}
                  onChange={(v) => setNext(v.slice(0, 8))}
                />
                <Password
                  digits
                  placeholder="再次输入自定义验证码"
                  value={again}
                  onChange={(v) => setAgain(v.slice(0, 8))}
                />
                <p className="note">
                  请使用随机数字，不要复用本机安全码、银行卡密码或其他账号密码。仅向你信任的人提供。
                </p>
              </>
            )}
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <div className="actions">
              <button className="secondary" type="button" disabled={busy} onClick={close}>
                取消
              </button>
              <button
                className={clear ? 'danger' : 'primary'}
                disabled={
                  busy ||
                  blocked ||
                  (info.hasLock && pin.length < 6) ||
                  (!clear && (next.length !== 8 || again.length !== 8))
                }
                type="submit"
              >
                {clear ? '确认移除' : '保存自定义码'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  )
}
