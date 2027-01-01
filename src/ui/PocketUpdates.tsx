import { useSyncExternalStore } from 'react'
import { getReleaseNotice, watchRelease, releaseAction } from '../client/pocket'
export function PocketUpdates({ disabled, banner = false }: { disabled: boolean; banner?: boolean }) {
  const state = useSyncExternalStore(watchRelease, getReleaseNotice)
  if (!state) return null
  const locked = disabled || state.busy
  const download =
    state.version && state.bytes ? (
      <button
        type="button"
        className="primary"
        disabled={locked}
        onClick={() => releaseAction('install')}
      >
        更新至 {state.version} · {(state.bytes / 1e6).toFixed(1)} MB
      </button>
    ) : null
  if (banner)
    return download ? (
      <div className="stack" aria-live="polite">
        {download}
        {state.message && <small>{state.message}</small>}
      </div>
    ) : null
  return (
    <details className="pocket-route">
      <summary>版本更新 · {state.current}</summary>
      <div className="stack">
        <label className="inline">
          <input
            type="checkbox"
            disabled={locked}
            checked={state.automatic}
            onChange={(e) => releaseAction(e.target.checked ? 'auto-on' : 'auto-off')}
          />
          每天自动检查更新
        </label>
        <small>只检查新版本。点击更新后才下载，需在系统中确认安装。后台提醒时间由系统安排。</small>
        {state.automatic && !state.notifications && (
          <button
            type="button"
            className="text-btn"
            disabled={locked}
            onClick={() => releaseAction('notifications')}
          >
            开启系统更新通知
          </button>
        )}
        <button
          type="button"
          className="secondary"
          disabled={locked}
          onClick={() => releaseAction('check')}
        >
          {state.busy ? '正在处理…' : '检查更新'}
        </button>
        {!!state.checked && <small>上次检查 {new Date(state.checked).toLocaleString()}</small>}
        {state.message && <small role="status">{state.message}</small>}
        {download}
      </div>
    </details>
  )
}
