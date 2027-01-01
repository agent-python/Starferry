import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { AwayCheck } from './AwayCheck'
import { ArrowRight, Clock3, KeyRound, ShieldCheck, Smartphone, Trash2 } from 'lucide-react'
import { forgetReturn, hasSavedReturn, returnDevices, type ReturnDevice } from '../client/travel'
import {
  expiryText,
  leftText,
  powerText,
  type TravelPowerState,
  type TravelSummary,
} from '../shared/travel'
import { formatId, type Intent } from '../shared/protocol'
import {
  isBrowserOrigin,
  isMeshIp,
  type LocalInfo,
  type Device,
  type Destination,
} from '../shared/config'
import {
  pocket,
  bundledRoute,
  connectForReturn,
  observePrivate,
  privateScope,
  privateVisitRevision,
  privateState,
} from '../client/pocket'
import { IconButton, Modal, useNow, type Notify } from './common'
import './travel.css'
import './wake.css'

type Props = {
  busy?: boolean
  name: string
  join: (request: { dest: Destination; mode: Intent; name: string; returnId?: string }) => void
  notice: Notify
}
export function TravelList(props: Props) {
  return pocket || isMeshIp(location.hostname) || isBrowserOrigin(location.origin) ? (
    <SavedList {...props} />
  ) : null
}
function SavedList({ name, join, notice, busy }: Props) {
  const [items, set] = useState<ReturnDevice[]>([])
  const [unreadable, warn] = useState(false)
  const [reload, retry] = useState(0)
  const [connecting, showConnecting] = useState<ReturnDevice>()
  const action = useRef<AbortController | undefined>(undefined)
  const network = useSyncExternalStore(observePrivate, privateState)
  const revision = useSyncExternalStore(observePrivate, privateVisitRevision)
  const [loadedRevision, markLoaded] = useState(-1)
  const path = bundledRoute(network)
  const saved = (item: ReturnDevice) =>
    item.internal && !item.retired && network === 'saved' && !!privateScope()
  const blocked = (item: ReturnDevice) =>
    !!item.retired ||
    (item.internal && loadedRevision !== privateVisitRevision()) ||
    (!saved(item) && path !== (item.internal ? 'internal' : 'system'))
  const cancel = () => {
    action.current?.abort()
    action.current = undefined
    showConnecting(undefined)
  }
  useEffect(() => () => action.current?.abort(), [])
  const reconnect = async (item: ReturnDevice) => {
    if (busy || action.current || blocked(item) || item.expires <= Date.now()) return
    if (saved(item)) {
      const request = (action.current = new AbortController())
      const stop = () => request.abort()
      const hide = () => {
        if (document.hidden) stop()
      }
      window.addEventListener('star-pocket-hidden', stop)
      document.addEventListener('visibilitychange', hide)
      showConnecting(item)
      try {
        await connectForReturn(request.signal)
        if (!(await hasSavedReturn(item.id, item.dest)))
          throw Error('未能核对原手机授权，请检查登录身份和剩余时间')
        if (request.signal.aborted || document.hidden || item.expires <= Date.now()) return
      } catch (error) {
        if (!request.signal.aborted)
          notice(error instanceof Error ? error.message : '无法重连，请检查专网连接')
        return
      } finally {
        window.removeEventListener('star-pocket-hidden', stop)
        document.removeEventListener('visibilitychange', hide)
        if (action.current === request) cancel()
      }
    }
    join({ name, dest: { ...item.dest, pin: '' }, returnId: item.id, mode: item.mode })
  }
  const [removing, show] = useState('')
  const now = useNow()
  useEffect(() => {
    let stale = false,
      seq = 0
    const load = () => {
      const n = ++seq
      void returnDevices()
        .then((rows) => {
          if (!stale && seq === n && revision === privateVisitRevision()) {
            markLoaded(revision)
            set(rows)
            warn(false)
          }
        })
        .catch(() => {
          if (!stale && seq === n) warn(true)
        })
    }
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
  }, [network, reload, revision])
  if (unreadable)
    return (
      <section className="card travel-list stack" aria-label="外出访问">
        <strong>暂时无法读取外出授权</strong>
        <p className="note">请用保存授权的原应用或浏览器，允许本地存储后重试。</p>
        <button type="button" className="secondary" onClick={() => retry((n) => n + 1)}>
          重新读取授权
        </button>
      </section>
    )
  const open = items.filter(
    (row) => row.expires > now && (!row.internal || revision === loadedRevision),
  )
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
            <small>
              {formatId(item.dest.id)} · {item.mode === 'control' ? '远程控制' : '仅观看'}
            </small>
            <small>
              <Clock3 size={13} />
              剩余 {leftText(item.expires, now)} · {expiryText(item.expires, now)} 到期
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
            disabled={busy || blocked(item) || !!connecting}
            onClick={() => void reconnect(item)}
          >
            {saved(item) ? '连接专网并重连' : '重新连接'}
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
        {open.some((r) => r.internal) ? '请将星渡保持在前台。' : '保持 Tailscale 已连接。'}
        电脑锁屏、休眠、退出或撤销授权后将无法连接。
      </p>
      {connecting && (
        <Modal title="正在接入内置专网" onClose={cancel}>
          <div className="stack">
            <p>专网就绪后，将用这台手机的原授权连接「{connecting.name}」。请保持星渡在前台。</p>
            <p className="note">取消只会停止本次重连。可在首页断开专网。</p>
            <button type="button" className="secondary full" onClick={cancel}>
              取消重连
            </button>
          </div>
        </Modal>
      )}
    </section>
  )
}
function StandbyWake({
  info,
  devices,
  blocked,
  notice,
}: {
  info: LocalInfo
  devices: Device[]
  blocked: boolean
  notice: Notify
}) {
  const [selected, choose] = useState(0)
  const [busy, pending] = useState(false)
  const choices = devices.filter(
    (d) => d.mac && d.broadcast && info.interfaces.some((n) => n.broadcast === d.broadcast),
  )
  const item = choices[selected]
  const permit = info.share.wakeOnce
  const change = async () => {
    if (busy || !window.star) return
    pending(true)
    try {
      if (!permit && !item) return notice('请先选择已经保存的电脑')
      const value = await window.star.travelWake(
        permit ? { op: 'revoke' } : { op: 'allow', id: item.id, origin: item.origin },
      )
      notice(
        value === 'allowed'
          ? '已允许本次外出唤醒一次'
          : value === 'revoked'
            ? '已撤销单次唤醒'
            : value === 'changed'
              ? '请核对设备的网卡 MAC 地址和当前广播网段'
              : value === 'cancelled'
                ? '未允许唤醒'
                : '请确认专网待命，且没有正在处理的连接',
      )
    } catch {
      notice('无法更新唤醒授权，请重试')
    } finally {
      pending(false)
    }
  }
  return (
    <details className="wake-panel" open={!!permit}>
      <summary>{permit ? '已允许外出唤醒一次' : '外出时唤醒另一台电脑'}</summary>
      <div className="stack">
        {permit ? (
          <>
            <strong className="wake-name">{permit.label}</strong>
            <small>仅限已授权手机。外出授权结束、目标变化或发送一次后失效。</small>
            <button className="secondary" type="button" disabled={busy} onClick={() => void change()}>
              撤销单次唤醒
            </button>
          </>
        ) : choices.length ? (
          <>
            <p className="note">
              让这台辅助电脑保持开机。已授权的手机重连后，在「更多」里可让本机代发一个唤醒包。目标电脑仍需单独授权连接。
            </p>
            <select
              aria-label="选择外出唤醒的电脑"
              value={selected}
              onChange={(e) => choose(Number(e.target.value))}
              disabled={busy || blocked}
            >
              {choices.map((d, i) => (
                <option key={d.id + d.origin} value={i}>
                  {d.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="secondary"
              disabled={busy || !item || blocked}
              onClick={() => void change()}
            >
              允许手机唤醒一次
            </button>
          </>
        ) : (
          <p className="note">
            本机需要保持开机。先到「我的设备」编辑同一局域网内的另一台电脑，填写网卡 MAC 和广播网络。
          </p>
        )}
      </div>
    </details>
  )
}

export function TravelStandby({
  loginMode,
  toggleLogin,
  helper,
  travel,
  power,
  stop,
  now,
  connecting,
  checking,
}: {
  helper?: { info: LocalInfo; devices: Device[]; notice: Notify }
  checking?: boolean
  loginMode?: boolean
  toggleLogin?: () => void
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
      {helper && helper.info.os === 'win32' && <AwayCheck info={helper.info} />}
      {loginMode !== undefined && (
        <div className="stack">
          <strong>{loginMode ? '已预约一次登录后待命' : '本人设备 · 无人值守'}</strong>
          <small>
            {loginMode
              ? '退出后下次启动可恢复，仍按原时间到期。提前重连会取消预约。'
              : '需先开启登录后启动。电脑可在下次启动星渡时恢复一次待命，不会自动解锁电脑。'}
          </small>
          <button
            className="secondary"
            disabled={!loginMode && (checking || connecting)}
            onClick={toggleLogin}
          >
            {loginMode ? '取消登录恢复' : '设置登录后恢复'}
          </button>
        </div>
      )}
      {travel.control && helper && helper.info.os === 'win32' && (
        <StandbyWake {...helper} blocked={!!checking || connecting} />
      )}
      <button className="secondary danger-text" onClick={stop}>
        <ShieldCheck size={16} />
        撤销授权并关闭共享
      </button>
    </section>
  )
}
