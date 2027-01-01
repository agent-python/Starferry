import { useEffect, useState } from 'react'
import { Monitor, MonitorUp, RefreshCw } from 'lucide-react'
import type { Display } from '../shared/protocol'
import type { ScreenSummary } from '../shared/config'
import { Modal } from './common'
import './virtual-screen.css'

function pathName(kind: Display['pathType']) {
  if (kind === 'virtual') return '虚拟屏'
  if (kind === 'mirror') return '镜像输出'
  if (kind === 'indirect') return '间接显示器'
  return '显示器'
}

export function VirtualScreenSetup({ close }: { close: () => void }) {
  const [items, show] = useState<ScreenSummary[]>()
  const [revision, refresh] = useState(0)
  useEffect(() => {
    let active = true
    show(undefined)
    void window
      .star!.screenInfo()
      .then((v) => {
        if (active) show(v)
      })
      .catch(() => {
        if (active) show([])
      })
    return () => {
      active = false
    }
  }, [revision])
  return (
    <Modal title="虚拟屏与本机显示器" onClose={close} icon={<MonitorUp size={20} />}>
      <div className="stack virtual-guide">
        <div className="inline">
          <h4>当前可用输出</h4>
          <button
            type="button"
            className="text-btn push"
            disabled={!items}
            onClick={() => refresh((n) => n + 1)}
          >
            <RefreshCw size={14} />
            重新检测
          </button>
        </div>
        {!items ? (
          <p className="note">正在读取显示配置…</p>
        ) : items.length === 0 ? (
          <p className="notice">当前无法读取显示配置。请在 Windows 中核对后再试。</p>
        ) : (
          <ul>
            {items.map((d, i) => (
              <li key={i}>
                <Monitor size={17} />
                <strong>
                  {pathName(d.pathType)}
                  {d.primary ? ' · 主屏' : ''}
                </strong>
                <span>
                  {d.width} × {d.height}
                  {d.refreshHz ? ' · ' + d.refreshHz + ' Hz' : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
        {items?.length && !items.some((d) => d.pathType === 'virtual') ? (
          <p className="hint-row">
            系统未报告独立虚拟输出。部分驱动会显示为间接显示器，请在 Windows 中核对。
          </p>
        ) : null}
        <h4>只把副屏给远端</h4>
        <ol>
          <li>先用已有显示器，或通过可信的已签名显示驱动创建虚拟屏。星渡不内置驱动。</li>
          <li>
            在 Windows 设置的「系统 →
            屏幕」中选择「扩展这些显示器」。请先核对编号并把需要的窗口移到副屏。
          </li>
          <li>收到申请时，选择对应屏幕，保持「允许切屏」关闭。重新插拔或停用显示器后需重新授权。</li>
        </ol>
        <p className="note">
          只限制画面来源和指针位置。键盘快捷键和系统音频仍可能影响其他屏幕。需要隔离内容时可选「应用窗口
          · 仅观看」。
        </p>
        <button className="primary" onClick={close}>
          完成
        </button>
      </div>
    </Modal>
  )
}

export function ScreenChoice({
  items,
  value,
  multi,
  choose,
}: {
  items: Display[]
  value?: Display
  multi: boolean
  choose: (id: string) => void
}) {
  const virtual = items.filter((d) => d.pathType === 'virtual')
  if (!items.length) return null
  return (
    <div className="virtual-choice">
      {virtual.length > 0 && (
        <div className="inline wrap">
          {virtual.map((d, i) => (
            <button
              key={d.id}
              type="button"
              className="text-btn"
              aria-pressed={!multi && value?.id === d.id}
              onClick={() => choose(d.id)}
            >
              <MonitorUp size={14} />
              仅共享虚拟屏{virtual.length > 1 ? ' ' + (i + 1) : ''}
            </button>
          ))}
        </div>
      )}
      {value?.pathType === 'virtual' && (
        <p className="note">
          {multi
            ? '已允许切换所有屏幕，其他显示器也会共享。'
            : '当前仅传输虚拟屏的画面。键盘快捷键和系统音频仍可能影响其他屏幕。'}
        </p>
      )}
      {value?.pathType === 'mirror' && (
        <p className="note">该画面也会显示在镜像输出上。需要独立屏幕时，请先改为扩展模式。</p>
      )}
      {value?.pathType === 'indirect' && (
        <p className="note">可能是虚拟屏或 USB 屏幕，请先核对系统中的显示器编号。</p>
      )}
    </div>
  )
}
