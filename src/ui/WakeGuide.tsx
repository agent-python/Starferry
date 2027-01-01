import { RouterWake } from './RouterWake'
import { useEffect, useState } from 'react'
import { CheckCircle2, HelpCircle, AlertCircle } from 'lucide-react'
import type { WakeAdapter } from '../shared/companion'
import { reason } from './common'
import './wake-guide.css'
export function WakeGuide({ locked }: { locked: boolean }) {
  const [rows, setRows] = useState<WakeAdapter[]>(),
    [index, select] = useState(0),
    [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [next, show] = useState(false)
  useEffect(() => {
    if (locked) {
      setRows(undefined)
      show(false)
      fail('')
    }
  }, [locked])
  async function scan() {
    if (busy || locked) return
    wait(true)
    show(false)
    fail('')
    select(0)
    setRows(undefined)
    try {
      const result = await window.star!.companion!({ type: 'wake-inspect' })
      setRows(result.adapters ?? [])
    } catch (e) {
      fail(reason(e))
    } finally {
      wait(false)
    }
  }
  const nic = rows?.[index]
  const checks = nic
    ? ([
        ['关机网络唤醒', nic.s5, '在网卡的“高级”里查找关机网络唤醒或 Shutdown Wake-On-Lan。'],
        ['魔术封包唤醒', nic.magic, '在“高级”里启用 Wake on Magic Packet。'],
        ['允许此设备唤醒计算机', nic.armed, '在“电源管理”里允许此设备唤醒电脑。'],
      ] as const)
    : []
  const ok = checks.filter((c) => c[1] === true).length
  return (
    <section className="stack wake-guide" aria-label="远程开机助手">
      <h3>远程开机助手</h3>
      <p className="note">检查这台电脑的网卡，供手机远程唤醒。仅读取本机状态，不改系统设置。</p>
      {!locked && nic && (
        <>
          <label>
            目标网卡{' '}
            <select
              aria-label="目标网卡"
              value={index}
              onChange={(e) => {
                select(Number(e.target.value))
                show(false)
              }}
            >
              {rows?.map((n, i) => (
                <option key={i} value={i}>
                  {n.name} · {n.online ? '已连接' : '未连接'}
                </option>
              ))}
            </select>
          </label>
          <span>
            网卡 MAC　<code>{nic.mac}</code>
          </span>
          {!nic.online && <p className="note">这张网卡未连接，请先接好网线或选择其他网卡。</p>}
          {!next ? (
            <>
              <strong>已确认开启 {ok} / 3 项</strong>
              {checks.map(([label, value, help]) => {
                const Icon = value === true ? CheckCircle2 : value === false ? AlertCircle : HelpCircle
                return (
                  <div className="wake-line" key={label}>
                    <Icon
                      size={18}
                      color={value === true ? '#16a17a' : value === false ? '#df8242' : 'currentColor'}
                    />
                    <span>{label}</span>
                    <b>{value === true ? '已开启' : value === false ? '已关闭' : '需核对'}</b>
                    {value !== true && <small>{help}</small>}
                  </div>
                )
              })}
              <p className="note">
                “需核对”表示驱动没有报告明确状态。请到设备管理器 → 网络适配器 → 网卡属性核对，再检查
                BIOS 中的网络唤醒。三项均开启也需要实际测试。
              </p>
            </>
          ) : (
            <>
              <strong>用手机试一次</strong>
              <ol>
                <li>电脑接通电源和网线，先保存工作。建议先测试睡眠唤醒，再测试关机唤醒。</li>
                <li>
                  安卓手机连接同一局域网，在已收藏电脑的唤醒设置中填入上方 MAC，再点“局域网唤醒”。
                </li>
                <li>
                  直接唤醒限同一局域网。在外可用已授权的家中电脑代发，或通过 VPN
                  登录支持唤醒的路由器。唤醒不会自动登录 Windows。
                </li>
              </ol>
              <RouterWake qr />
            </>
          )}
        </>
      )}
      {busy && (
        <div aria-live="polite">
          <progress aria-label="正在检测网卡" /> 正在检测网卡和电源权限…
        </div>
      )}
      {!locked && error && <div role="alert">{error}</div>}
      {!locked && rows?.length === 0 && (
        <p className="note">没有可识别的物理网卡，请检查网卡驱动和连接。</p>
      )}
      <div className="inline wrap">
        <button className="secondary" disabled={busy || locked} onClick={() => void scan()}>
          {busy ? '检测中…' : rows || error ? '重新检测' : '检测网络唤醒'}
        </button>
        {nic && !locked && (
          <button className="secondary" onClick={() => show(!next)}>
            {next ? '返回检测结果' : '下一步 · 手机设置'}
          </button>
        )}
        {rows && !locked && (
          <button
            className="text-btn"
            onClick={() => {
              setRows(undefined)
              show(false)
            }}
          >
            收起
          </button>
        )}
      </div>
    </section>
  )
}
