import { GRID, type StartInfo } from '../shared/protocol'
import { leftText } from '../shared/travel'
import type { PhoneRoute } from './network-route'
import type { CheckResult } from './input-check'
import type { RemotePeer, PeerSnapshot } from './peer'

export type CheckLine = { label: string; ok: boolean; detail: string }
export type DepartureResult = {
  fresh: boolean
  saved: boolean
  input?: CheckResult
  route?: PhoneRoute
  at: number
  latency: number
}

export function controlAvailable(info: StartInfo) {
  return info.grants.control && info.mode === 'control' && info.selected !== GRID && !!info.inputCheck
}
export function canMeasure(s: PeerSnapshot) {
  return (
    s.phase === 'ready' &&
    !s.info.paused &&
    !s.info.recoveringUntil &&
    !s.waitingFrame &&
    !s.switchingPath
  )
}
export function checkLines(info: StartInfo, result: DepartureResult, now: number): CheckLine[] {
  const lines: CheckLine[] = []
  const { route, fresh, input, latency, saved } = result
  if (info.mobile) {
    const cell = !!route?.active && route.validated && route.cell && !route.wifi
    lines.push({
      label: '手机流量',
      ok: cell,
      detail: cell
        ? '系统显示蜂窝网络，未报告 Wi-Fi。'
        : route?.wifi
          ? '还在使用 Wi-Fi。关闭后用手机流量再检查。'
          : '系统未说明网络类型。请手动关闭 Wi-Fi，确认手机流量可用。',
    })
  }
  lines.push({
    label: '实时画面',
    ok: fresh,
    detail: fresh
      ? '检查时已确认画面通道正在更新' +
        (Number.isFinite(latency) && latency >= 0 ? '，往返约 ' + Math.round(latency) + ' ms' : '') +
        '。'
      : '未确认新画面。试试刷新画面或降低画质后再测。',
  })
  const control = info.mode === 'control' && info.grants.control
  lines.push({
    label: '电脑操作',
    ok: control && controlAvailable(info) && input === 'ready',
    detail: !control
      ? '当前只能观看。要操作电脑，请先获得控制权限。'
      : info.selected === GRID
        ? '请切到单个屏幕，再检查操作。'
        : !info.inputCheck
          ? '这台电脑不支持自动检查。请在普通窗口手动试用触控板。'
          : input === 'ready'
            ? '电脑已确认控制通道可用。请再用触控板试着移动鼠标。'
            : input === 'timeout'
              ? '电脑未及时回复。等画面稳定后再查。'
              : input === 'busy' || input === 'cancelled'
                ? '会话状态有变化，稍后再查。'
                : '电脑暂时无法接收操作。请确认电脑已解锁且屏幕仍在共享。',
  })
  if (info.mobile) {
    const lease = info.travel
    const valid = !!lease && lease.expires > now
    const near = valid && lease.expires - now <= 5 * 60_000
    lines.push({
      label: '外出重连',
      ok: valid && saved && !near && lease.returning,
      detail: !lease
        ? '未开外出授权。请在电脑旁重新申请，选择外出访问时长。'
        : !valid
          ? '外出授权已过期，请在电脑旁重新申请。'
          : !saved
            ? '未能读取本机的重连凭据。请在电脑旁重新配对并允许本地存储。'
            : near
              ? '授权剩余 ' + leftText(lease.expires, now) + '，出门前请重新授权。'
              : lease.returning
                ? '已用本机凭据重新连接，剩余 ' + leftText(lease.expires, now) + '。'
                : '本机已保存授权。请在电脑旁断开一次，再从原应用或浏览器点「重新连接」。',
    })
  }
  return lines
}

// Compare against a live baseline. A frozen last frame or a responsive data
// channel alone cannot confirm that the viewer is seeing a new picture.
export function waitForPicture(
  peer: Pick<RemotePeer, 'snapshot' | 'subscribe' | 'displaySamples'>,
  video: HTMLVideoElement | null,
  signal: AbortSignal,
  timeout = 7000,
) {
  const first = peer.snapshot()
  if (signal.aborted || !canMeasure(first) || (!first.surface && !video)) return Promise.resolve(false)
  return new Promise<boolean>((resolve) => {
    const start = video?.currentTime ?? 0
    const samples = peer.displaySamples
    const canObserve =
      !first.surface &&
      video &&
      typeof video.requestVideoFrameCallback === 'function' &&
      typeof video.cancelVideoFrameCallback === 'function'
    let shown = false,
      callback: number | undefined,
      settled = false
    const done = (ok = false) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      off()
      signal.removeEventListener('abort', cancel)
      if (callback !== undefined) video?.cancelVideoFrameCallback(callback)
      resolve(ok)
    }
    const cancel = () => done()
    const read = () => {
      const s = peer.snapshot()
      if (
        signal.aborted ||
        !canMeasure(s) ||
        s.info.id !== first.info.id ||
        s.info.epoch !== first.info.epoch ||
        s.info.selected !== first.info.selected ||
        s.surface?.canvas !== first.surface?.canvas
      )
        return cancel()
      // A canvas can stay allocated while the picture has frozen.
      if (s.surface) {
        if (peer.displaySamples > samples && s.surface.width > 0 && s.surface.height > 0) done(true)
        return
      }
      if (!(s.stats.frames > first.stats.frames && s.stats.width > 0 && s.stats.height > 0)) return
      if (
        video &&
        !video.paused &&
        !video.ended &&
        video.readyState >= 2 &&
        (canObserve ? shown : video.currentTime > start)
      )
        done(true)
    }
    const off = peer.subscribe(read)
    const timer = setTimeout(cancel, timeout)
    signal.addEventListener('abort', cancel, { once: true })
    if (canObserve && video) {
      try {
        callback = video.requestVideoFrameCallback(() => {
          callback = undefined
          shown = true
          read()
        })
      } catch {
        cancel()
      }
    }
  })
}
