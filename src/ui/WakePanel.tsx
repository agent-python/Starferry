import { useEffect, useState } from 'react'
import { Power } from 'lucide-react'
import type { Device, LocalInfo } from '../shared/config'
import type { SessionToolsProps } from './SessionTools'
import { duration } from '../shared/protocol'
import { useNow } from './common'
import './wake.css'

type Props = SessionToolsProps & { local: LocalInfo; devices: Device[] }
export function WakePanel({ peer, snap, local, devices, notice }: Props) {
  const [index, select] = useState(0)
  const [confirmOnce, setConfirmOnce] = useState(false)
  const [working, work] = useState(false)
  const now = useNow()
  const host = peer.role === 'host'
  const state = snap.wake
  useEffect(() => {
    setConfirmOnce(false)
    const cancel = () => setConfirmOnce(false)
    document.addEventListener('visibilitychange', cancel)
    window.addEventListener('star-pocket-hidden', cancel)
    return () => {
      document.removeEventListener('visibilitychange', cancel)
      window.removeEventListener('star-pocket-hidden', cancel)
    }
  }, [snap.info.epoch, state?.until, peer])
  if (
    snap.info.mode === 'files' ||
    snap.info.route === 'demo' ||
    snap.info.paused ||
    snap.phase !== 'ready'
  )
    return null
  if (host ? !window.star : !state) return null
  const choices = host
    ? devices.filter(
        (d) => d.mac && d.broadcast && local.interfaces.some((n) => n.broadcast === d.broadcast),
      )
    : []
  const item = choices[index]
  if (!state)
    return (
      <details className="wake-panel">
        <summary>协助唤醒其他电脑</summary>
        <div className="stack">
          {choices.length ? (
            <>
              <p className="note">
                选择本机地址簿里的设备。对方将收到设备名称，申请后还要你在本机确认。每次仅限一台。
              </p>
              <select
                aria-label="选择可唤醒设备"
                value={index}
                onChange={(e) => select(Number(e.target.value))}
              >
                {choices.map((d, i) => (
                  <option key={i} value={i}>
                    {d.group ? d.group + ' · ' : ''}
                    {d.label}
                  </option>
                ))}
              </select>
              <button
                className="secondary"
                disabled={!item}
                onClick={() => {
                  if (!item || !peer.wake.offer(item)) notice('无法提供协助唤醒，请先确认连接状态')
                }}
              >
                <Power size={15} />
                允许对方申请唤醒
              </button>
            </>
          ) : (
            <p className="note">
              当前网络没有可唤醒的已存设备。结束会话后，在“我的设备 → 编辑设备 →
              局域网唤醒设置”里填写目标 MAC 和正确的广播网络。
            </p>
          )}
        </div>
      </details>
    )
  const remaining = duration(Math.ceil(Math.max(0, state.until - Math.max(now, Date.now())) / 1000))
  if (state.once)
    return (
      <div className="wake-panel stack" role="region" aria-label="外出唤醒一次">
        <div className="inline">
          <Power size={16} />
          <h4>外出唤醒一次</h4>
          <small className="push">{remaining}</small>
        </div>
        <strong className="wake-name">{state.label}</strong>
        {state.phase !== 'offered' ? (
          <small>正在确认唤醒结果…</small>
        ) : host ? (
          <>
            <p className="note">已允许这台手机在本次外出授权内唤醒指定电脑一次。</p>
            <button
              className="secondary"
              type="button"
              disabled={working}
              onClick={async () => {
                work(true)
                try {
                  const status = await window.star?.travelWake({ op: 'revoke' })
                  if (status !== 'revoked') notice('未能撤销，请关闭共享')
                } catch {
                  notice('未能撤销，请关闭共享')
                } finally {
                  work(false)
                }
              }}
            >
              撤销单次唤醒
            </button>
          </>
        ) : confirmOnce ? (
          <>
            <p className="note">
              确定让家里的辅助电脑发送一次唤醒包？只有一次机会，发送后不会自动连接目标电脑。
            </p>
            <div className="inline wrap">
              <button type="button" className="secondary" onClick={() => setConfirmOnce(false)}>
                取消
              </button>
              <button
                type="button"
                className="primary push"
                onClick={() => {
                  setConfirmOnce(false)
                  if (document.hidden || !peer.wake.take()) notice('请检查授权和当前连接后再试')
                }}
              >
                确认发送一次
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="note">已由辅助电脑提前授权。请确认设备名称，能否开机取决于网卡和电源设置。</p>
            <button type="button" className="primary" onClick={() => setConfirmOnce(true)}>
              唤醒家里的电脑
            </button>
          </>
        )}
      </div>
    )
  return (
    <div className="wake-panel stack" role="region" aria-label="协助唤醒">
      <div className="inline">
        <Power size={17} />
        <h4>协助唤醒</h4>
        <small className="push">{remaining}</small>
      </div>
      <strong className="wake-name">{state.label}</strong>
      {host ? (
        state.phase === 'offered' ? (
          <>
            <p className="note">等待对方申请。本次仅提供设备名称，对方不能自行开机。</p>
            <button className="secondary" onClick={() => peer.wake.dismiss()}>
              撤回唤醒邀请
            </button>
          </>
        ) : (
          <>
            <p className="note">
              对方申请唤醒这台电脑。请在本机核对设备并确认。只发送一个本地唤醒包，成功后仍需目标电脑单独批准连接。
            </p>
            {state.phase === 'sending' ? (
              <small>请在系统对话框中确认…</small>
            ) : (
              <div className="inline wrap">
                <button className="secondary" onClick={() => peer.wake.dismiss()}>
                  拒绝申请
                </button>
                <button className="primary push" onClick={() => void peer.wake.confirm()}>
                  在本机确认
                </button>
              </div>
            )}
          </>
        )
      ) : state.phase === 'offered' ? (
        <>
          <p className="note">
            由共享端确认后代发局域网唤醒包。能否开机取决于网卡和系统设置。不会自动连接。
          </p>
          <button className="primary" onClick={() => peer.wake.request()}>
            申请唤醒设备
          </button>
        </>
      ) : (
        <p className="note">申请已发送，等待对方在现场确认。</p>
      )}
    </div>
  )
}
