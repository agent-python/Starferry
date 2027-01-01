import { useState, useEffect, useRef } from 'react'
import type { Device } from '../shared/config'
import { reason } from './common'
export function SyncFavorites({
  devices,
  apply,
  password,
  clear,
  disabled,
}: {
  devices: Device[]
  apply: (list: Device[]) => void
  password: string
  clear: () => void
  disabled: boolean
}) {
  const api = window.star?.companion
  const [active, set] = useState(false),
    [busy, wait] = useState(false),
    [message, tell] = useState('')
  const serial = useRef(0),
    current = useRef(devices)
  current.current = devices
  function stop() {
    serial.current++
    set(false)
    wait(false)
    tell('同步已停止')
    void api?.({ type: 'sync-stop' }).catch(() => {})
  }
  useEffect(
    () => () => {
      serial.current++
      void api?.({ type: 'sync-stop' }).catch(() => {})
    },
    [api],
  )
  async function run(start: boolean) {
    if (!api || busy || disabled) return
    const id = ++serial.current
    wait(true)
    try {
      const result = await api(start ? { type: 'sync-start', password } : { type: 'sync-poll' })
      if (id !== serial.current) return
      const sync = result.synced
      if (!sync) {
        set(false)
        tell('未开始同步')
        return
      }
      clear()
      set(true)
      if (sync.fresh.length) {
        const known = new Set(current.current.map((v) => v.origin + '#' + v.id))
        const next = sync.fresh.filter((v) => !known.has(v.origin + '#' + v.id))
        if (current.current.length + next.length > 1000) throw Error('收藏数量超限')
        if (next.length) apply([...current.current, ...next])
      }
      tell(
        '本次新增 ' +
          sync.fresh.length +
          ' 台，写入同步盘 ' +
          sync.added +
          ' 台 · ' +
          new Date().toLocaleTimeString(),
      )
    } catch (e) {
      if (id === serial.current) {
        stop()
        tell(reason(e))
      }
    } finally {
      if (id === serial.current) wait(false)
    }
  }
  useEffect(() => {
    if (!active || busy || disabled) return
    const timer = setTimeout(() => {
      if (document.hasFocus()) void run(false)
      else stop()
    }, 120000)
    return () => clearTimeout(timer)
  }, [active, busy, disabled, devices])
  if (!api) return null
  return (
    <div className="stack">
      <strong>同步收藏 · Windows</strong>
      <small>
        两台电脑选择同一同步盘文件夹并输入相同口令。仅合并新增收藏，不覆盖已有设备或同步授权。删除不会传播，旧收藏可能重新出现。保持此页打开，每两分钟同步，关闭后停止。
      </small>
      <div className="inline wrap">
        <button
          type="button"
          className="secondary"
          disabled={busy || disabled || (!active && password.trim().length < 12)}
          onClick={() => void run(!active)}
        >
          {busy ? '同步中…' : active ? '立即同步' : '选择目录并同步'}
        </button>
        {active && (
          <button className="text-btn" onClick={stop}>
            停止同步
          </button>
        )}
      </div>
      {message && <small aria-live="polite">{message}</small>}
    </div>
  )
}
