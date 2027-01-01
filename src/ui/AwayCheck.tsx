import type { LocalInfo } from '../shared/config'
import { awayCheck } from '../shared/away-check'
import { useNow } from './common'
export function AwayCheck({ info, startup }: { info: LocalInfo; startup?: boolean }) {
  const { rows, authorized } = awayCheck(info, useNow(), startup)
  return (
    <details className="away-check">
      <summary>
        离家前检查 · {authorized ? '专网待命中' : '尚未待命'} · {rows.filter((r) => !r.ok).length}{' '}
        项待核对
      </summary>
      <div className="stack">
        {rows.map((r) => (
          <div key={r.label}>
            <strong>
              {r.ok ? '✓' : '·'} {r.label}
            </strong>
            <small>{r.text}</small>
          </div>
        ))}
        <small>
          本机检查不能验证手机流量。出门前请在电脑旁关闭手机
          Wi-Fi，实际重连一次，测试完再预约登录恢复。锁屏和休眠会撤销授权。
        </small>
      </div>
    </details>
  )
}
