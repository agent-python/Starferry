import { useEffect, useState, useSyncExternalStore } from 'react'
import { ArrowRight, Clock3, KeyRound, ShieldCheck, Smartphone, Trash2 } from 'lucide-react'
import { forgetReturn, returnDevices, type ReturnDevice } from '../client/travel'
import {
  expiryText,
  leftText,
  powerText,
  type TravelPowerState,
  type TravelSummary,
} from '../shared/travel'
import { formatId, type Intent } from '../shared/protocol'
import { isBrowserOrigin, isMeshIp, type Destination } from '../shared/config'
import { pocket, bundledRoute, observePrivate, privateState } from '../client/pocket'
import { IconButton, useNow, type Notify } from './common'
import './travel.css'

type Props = {
  name: string
  join: (request: { dest: Destination; mode: Intent; name: string; returnId?: string }) => void
  notice: Notify
}
export function TravelList(props: Props) {
  return pocket || isMeshIp(location.hostname) || isBrowserOrigin(location.origin) ? (
    <SavedList {...props} />
  ) : null
}
function SavedList({ name, join, notice }: Props) {
  const [items, set] = useState<ReturnDevice[]>([])
  const network = useSyncExternalStore(observePrivate, privateState)
  const path = bundledRoute(network)
  const blocked = (item: ReturnDevice) =>
    !!item.retired || path !== (item.internal ? 'internal' : 'system')
  const [removing, show] = useState('')
  const now = useNow()
  useEffect(() => {
    let stale = false
    const load = () =>
      void returnDevices()
        .then((rows) => {
          if (!stale) set(rows)
        })
        .catch(() => {})
    load()
    window.addEventListener('pageshow', load)
    window.addEventListener('focus', load)
    const timer = setInterval(load, 60000)
    return () => {
      stale = true
      window.removeEventListener('pageshow', load)
      window.removeEventListener('focus', load)
      clearInterval(timer)
    }
  }, [network])
  const open = items.filter((row) => row.expires > now)
  if (!open.length) return null
  return (
    <section className="card travel-list stack" aria-label="外出访问">
      <div className="travel-title">
        <KeyRound size={18} />
        <strong>外出访问</strong>
      </div>
      {open.map((item) => (
        <div key={item.id} className="travel-entry">
          <div>
            <strong>{item.name}</strong>
            <small>{formatId(item.dest.id)} · 上次授权的电脑</small>
            <small>
              <Clock3 size={13} />
              剩余 {leftText(item.expires, now)}
            </small>
            {blocked(item) && (
              <small>
                {item.retired
                  ? '原身份已清除，请移除旧授权'
                  : item.internal
                    ? '先连接星渡内置专网'
                    : '先断开内置专网，再打开原手机上的 Tailscale'}
              </small>
            )}
          </div>
          <IconButton title="移除此机授权" onClick={() => show(item.id)}>
            <Trash2 size={15} />
          </IconButton>
          <button
            className="primary"
            disabled={blocked(item)}
            onClick={() =>
              join({ name, dest: { ...item.dest, pin: '' }, returnId: item.id, mode: item.mode })
            }
          >
            重新连接
            <ArrowRight size={16} />
          </button>
          {removing === item.id && (
            <div className="travel-forget">
              <p className="note">移除后本机将无法再使用这次授权，电脑上的计时会继续。</p>
              <button className="text-btn" onClick={() => show('')}>
                取消
              </button>
              <button
                className="text-btn danger-text"
                onClick={() =>
                  void forgetReturn(item.id)
                    .then(() => {
                      set((old) => old.filter((entry) => entry.id !== item.id))
                      show('')
                    })
                    .catch(() => notice('无法清除本机密钥'))
                }
              >
                确认移除
              </button>
            </div>
          )}
        </div>
      ))}
      <p className="note">
        {path === 'internal' ? '请将星渡保持在前台。' : '保持 Tailscale 已连接。'}
        电脑锁屏、休眠、退出或撤销授权后将无法连接。
      </p>
    </section>
  )
}
export function TravelStandby({
  travel,
  power,
  stop,
  now,
  connecting,
  checking,
}: {
  checking?: boolean
  travel: TravelSummary
  power?: TravelPowerState
  stop: () => void
  now: number
  connecting: boolean
}) {
  return (
    <section className="card share-card travel-standby">
      <div className="share-head">
        <h2>外出访问</h2>
        <span role="status" className={checking ? 'status' : 'status ok'}>
          <i className="status-dot" />
          {checking ? '正在恢复专网' : connecting ? '正在核对手机' : '专网待命'}
        </span>
      </div>
      <div className="travel-owner">
        <span>
          <Smartphone size={23} />
        </span>
        <div>
          <strong>{travel.name}</strong>
          <small>
            {travel.screen} · {travel.control ? '允许控制' : '仅观看'}
          </small>
        </div>
      </div>
      <div className="travel-time">
        <Clock3 size={17} />
        剩余 {leftText(travel.expires, now)} · {expiryText(travel.expires, now)} 到期
      </div>
      {power && (
        <p role="status" className="note travel-power-status">
          {powerText(power)}
        </p>
      )}
      <p className="note">
        {checking
          ? '暂时不接收连接。电脑会在 15 秒内重新核对专网身份。外出访问继续计时。'
          : '当前没有共享画面。仅已授权的手机可重连。请保持电脑、应用和专网运行，锁屏或休眠将撤销授权。'}
      </p>
      <button className="secondary danger-text" onClick={stop}>
        <ShieldCheck size={16} />
        撤销授权并关闭共享
      </button>
    </section>
  )
}
