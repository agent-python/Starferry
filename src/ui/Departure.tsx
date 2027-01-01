import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { CircleCheck, CircleAlert, LoaderCircle, RefreshCw, ListChecks } from 'lucide-react'
import {
  canMeasure,
  checkLines,
  controlAvailable,
  waitForPicture,
  type DepartureResult,
} from '../client/departure'
import { observeRoute, pocketRoute, observePrivate, privateState, bundledRoute } from '../client/pocket'
import type { RemotePeer, PeerSnapshot } from '../client/peer'
import './departure.css'

type Result = 'running' | 'expired' | DepartureResult
export function Departure({
  peer,
  snap,
  video,
  now,
}: {
  peer: RemotePeer
  snap: PeerSnapshot
  video: RefObject<HTMLVideoElement | null>
  now: number
}) {
  const { info } = snap
  const [result, setResult] = useState<Result>()
  const state = useSyncExternalStore(observePrivate, privateState)
  const internal = !!info.mobile && bundledRoute(state) !== 'system'
  const route = useSyncExternalStore(
    (cb) => observeRoute(cb, internal),
    () => pocketRoute(internal),
  )
  const current = useRef<AbortController | undefined>(undefined)
  const active = canMeasure(snap)
  const control = controlAvailable(info)
  const invalidate = () => {
    current.current?.abort()
    current.current = undefined
    setResult((old) => (old ? 'expired' : undefined))
  }
  useEffect(() => {
    invalidate()
    const hide = () => {
      if (document.hidden) invalidate()
    }
    window.addEventListener('star-pocket-hidden', invalidate)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.removeEventListener('star-pocket-hidden', invalidate)
      document.removeEventListener('visibilitychange', hide)
      current.current?.abort()
    }
  }, [
    peer,
    active,
    control,
    info.id,
    info.epoch,
    info.selected,
    info.travel?.id,
    info.travel?.expires,
    route,
    internal,
    snap.surface?.canvas,
  ])
  useEffect(() => {
    if (typeof result !== 'object') return
    const timer = setTimeout(invalidate, 30000)
    return () => clearTimeout(timer)
  }, [result])
  const run = async () => {
    if (!active || document.hidden || current.current) return
    const request = (current.current = new AbortController())
    setResult('running')
    const [fresh, saved, input] = await Promise.all([
      waitForPicture(peer, video.current, request.signal).catch(() => false),
      peer.checkSavedReturn().catch(() => false),
      control ? peer.inputCheck.run().catch(() => 'blocked' as const) : undefined,
    ])
    if (request.signal.aborted || current.current !== request) return
    current.current = undefined
    const latest = peer.snapshot()
    if (
      document.hidden ||
      pocketRoute(internal) !== route ||
      !canMeasure(latest) ||
      latest.info.epoch !== info.epoch ||
      latest.info.selected !== info.selected
    ) {
      setResult('expired')
      return
    }
    setResult({ fresh, saved, input, route, at: Date.now(), latency: latest.stats.latency })
  }
  const lines =
    typeof result === 'object' && now < result.at + 30_000 && active && route === result.route
      ? checkLines(info, result, Math.max(now, result.at))
      : undefined
  const checking = result === 'running'
  const label = '出门检查'
  return (
    <section className="departure" aria-label={label}>
      <button
        type="button"
        className="secondary"
        disabled={!active || checking}
        onClick={() => void run()}
      >
        {checking ? (
          <LoaderCircle size={16} className="spin" />
        ) : lines ? (
          <RefreshCw size={16} />
        ) : (
          <ListChecks size={17} />
        )}
        {checking ? '正在等待电脑与新画面…' : lines ? '重新检查' : label}
      </button>
      <div role="status">
        {lines ? (
          <div className="departure-results">
            <strong>
              {lines.filter((row) => row.ok).length} / {lines.length} 项已确认
            </strong>
            {lines.map((row) => (
              <div key={row.label} data-result={row.ok ? 'ok' : 'attention'}>
                {row.ok ? (
                  <CircleCheck size={16} aria-label="已确认" />
                ) : (
                  <CircleAlert size={16} aria-label="请核对" />
                )}
                <div>
                  <b>{row.label}</b>
                  <p>{row.detail}</p>
                </div>
              </div>
            ))}
            <p>电脑锁屏、休眠或退出后需要重新授权。</p>
          </div>
        ) : (
          <p>
            {!active
              ? '请等待共享恢复后再检查。'
              : !checking && result
                ? '上次结果已失效，请重新检查。'
                : checking
                  ? '检查期间请保持星渡在前台。'
                  : '核对流量、画面、操作和重连。不会移动鼠标或按键。'}
          </p>
        )}
      </div>
    </section>
  )
}
