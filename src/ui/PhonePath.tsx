import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  RadioTower,
  RotateCw,
  XCircle,
} from 'lucide-react'
import {
  bundledRoute,
  privateState,
  privateAction,
  observePrivate,
  checkPhonePath,
  observeRoute,
  pocketRoute,
  pocketView,
} from '../client/pocket'
import { routeText, routeProof } from '../client/network-route'
import { type Destination, isBrowserOrigin, isMeshIp } from '../shared/config'
import { reason } from './common'
import './phone-path.css'

function PrivateActions({ disabled }: { disabled?: boolean }) {
  return (
    <div className="path-actions">
      <button
        type="button"
        className="text-btn"
        disabled={disabled}
        onClick={() => pocketView('open-mesh', true)}
      >
        打开 Tailscale <ExternalLink size={13} />
      </button>
      <button
        type="button"
        className="text-btn"
        disabled={disabled}
        onClick={() => pocketView('get-mesh', true)}
      >
        官网下载 <ExternalLink size={13} />
      </button>
    </div>
  )
}
export function CellGuide({ ready }: { ready: boolean }) {
  return (
    <details className="cell-guide">
      <summary>
        <RadioTower size={17} />用 4G / 5G 连接家中电脑
        <ChevronDown size={16} />
      </summary>
      <ol>
        <li>在电脑首页选择「手机流量远控」，登录 Tailscale，开启手机专网。</li>
        <li>在手机打开 Tailscale，登录同一账号并连接。回到星渡，扫描专网邀请。</li>
        <li>出门前关闭手机 Wi-Fi，点「测试连接」。连通后申请控制，在电脑上批准并选择外出访问时间。</li>
      </ol>
      <p>外出时保持电脑唤醒、解锁和共享。普通局域网邀请通常无法通过手机流量访问。</p>
      <PrivateActions disabled={!ready} />
    </details>
  )
}

type CheckResult = { ok: boolean; text: string }
export function PhonePath({
  dest,
  ready,
  busy,
  working,
}: {
  dest: Destination
  ready: boolean
  busy: boolean
  working: (v: boolean) => void
}) {
  const route = useSyncExternalStore(observeRoute, pocketRoute)
  const check = useRef<AbortController | undefined>(undefined)
  const [result, show] = useState<CheckResult>()
  const trusted = isBrowserOrigin(dest.origin)
  const mesh = trusted || isMeshIp(new URL(dest.origin).hostname)
  const state = useSyncExternalStore(observePrivate, privateState)
  const internal = mesh && bundledRoute(state) === 'internal'
  const waiting = mesh && bundledRoute(state) === 'waiting'
  const title = internal ? '内置专网 · ' + (routeText(route) || '已接入') : routeText(route)
  const canStart = mesh && state && bundledRoute(state) === 'system'
  const start = () => {
    if (!ready || busy || !canStart || check.current) return
    privateAction('start')
    const panel = document.getElementById('private-phone')
    panel?.focus({ preventScroll: true })
    panel?.scrollIntoView({ block: 'start' })
  }
  useEffect(() => {
    const cancel = () => {
      check.current?.abort()
      if (check.current) working(false)
      check.current = undefined
    }
    const invalidate = () => {
      cancel()
      show(undefined)
    }
    window.addEventListener('star-pocket-hidden', invalidate)
    window.addEventListener('star-pocket-route', invalidate)
    window.addEventListener('star-private-state', invalidate)
    return () => {
      window.removeEventListener('star-pocket-hidden', invalidate)
      window.removeEventListener('star-pocket-route', invalidate)
      window.removeEventListener('star-private-state', invalidate)
      cancel()
    }
  }, [working])
  const run = async () => {
    if (check.current) {
      check.current.abort()
      check.current = undefined
      working(false)
      return
    }
    if (busy || !ready || waiting) return
    const task = new AbortController()
    check.current = task
    show(undefined)
    working(true)
    try {
      const ms = await checkPhonePath(dest, task.signal)
      if (!task.signal.aborted)
        show({
          ok: true,
          text:
            (trusted ? '已连通，系统证书验证通过。建连耗时 ' : '已连通，证书指纹一致。建连耗时 ') +
            ms +
            ' ms，尚未申请控制。',
        })
    } catch (e) {
      if (!task.signal.aborted) show({ ok: false, text: reason(e) })
    } finally {
      if (check.current === task) {
        check.current = undefined
        working(false)
      }
    }
  }
  return (
    <div className="phone-path">
      <div className="probe-line">
        <span>
          <Activity size={15} /> {title || '检测地址与证书'}
        </span>
        <button
          type="button"
          className="text-btn"
          onClick={() => void run()}
          disabled={!ready || waiting || (busy && !check.current)}
        >
          {check.current ? (
            '取消测试'
          ) : result ? (
            <>
              <RotateCw size={14} />
              重新测试
            </>
          ) : (
            '测试连接'
          )}
        </button>
      </div>
      {check.current ? (
        <p role="status">正在连接电脑并核对证书，不发送验证码。</p>
      ) : (
        result && (
          <p role="status" className={result.ok ? 'probe-ok' : 'probe-issue'}>
            {result.ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
            {result.text}
          </p>
        )
      )}
      {mesh && result?.ok && <p className="probe-proof">{routeProof(route)}</p>}
      {internal || waiting ? (
        !result?.ok && (
          <p>
            {waiting
              ? '请先完成内置专网连接。'
              : '本次通过内置专网连接，无需打开其他 VPN。请核对两端登录账号。'}
          </p>
        )
      ) : canStart && !result?.ok ? (
        <div className="path-start">
          <p>这是手机专网邀请。在星渡登录与电脑相同的 Tailscale 账号即可使用。</p>
          <button type="button" className="secondary" disabled={!ready || busy} onClick={start}>
            <RadioTower size={16} />
            连接内置专网并保留邀请
          </button>
          <details>
            <summary>已安装 Tailscale</summary>
            <p>也可以保持内置专网关闭，打开手机上的 Tailscale，连接后回到这里测试。</p>
            <PrivateActions disabled={!ready || busy} />
          </details>
        </div>
      ) : mesh ? (
        <>
          {!result?.ok && (
            <p>
              {route && !route.vpn ? '系统未报告 VPN 连接。' : ''}请确认 Tailscale
              已连接，手机与电脑登录同一账号。
            </p>
          )}
          {!result?.ok && <PrivateActions disabled={!ready || busy} />}
        </>
      ) : (
        route?.cell &&
        !route.wifi &&
        !route.vpn &&
        !result?.ok && (
          <p>当前是局域网邀请。使用手机流量时，请扫描电脑上「手机流量远控」生成的专网邀请。</p>
        )
      )}
    </div>
  )
}
