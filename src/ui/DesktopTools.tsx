import { useEffect, useState } from 'react'
import { Minus, Square, Copy, Monitor, Shield, Power, X } from 'lucide-react'
import { canUseTools, toolNames, sensitive, type ScreenTool } from '../shared/desktop-tools'
import type { SessionToolsProps } from './SessionTools'
import { useNow } from './common'
import './desk-tools.css'

export function DesktopTools({
  peer,
  snap,
  notice,
  blocked,
}: SessionToolsProps & { blocked: boolean }) {
  const [requested, ask] = useState(false)
  const { info, desk } = snap
  const allowed =
    !blocked &&
    peer.role === 'viewer' &&
    snap.phase === 'ready' &&
    !snap.waitingFrame &&
    !snap.switchingPath &&
    canUseTools(info)
  useEffect(() => {
    ask(false)
    if (allowed) peer.desk.check()
  }, [peer, allowed, info.epoch])
  if (peer.role === 'host' || info.mode === 'files' || info.route === 'demo') return null
  if (!allowed)
    return (
      <p className="note">只在共享完整显示器并允许键鼠控制后，才能申请电脑操作。画面缩放只影响本机。</p>
    )
  if (!desk?.available)
    return (
      <div className="desk-tools">
        <p className="note">
          {desk?.available === false
            ? '未检测到电脑操作功能。请确认对方使用新版 Windows 完整版。'
            : '正在检查对方支持的电脑操作…'}
        </p>
        {desk?.available === false && (
          <button className="text-btn" type="button" onClick={() => peer.desk.check()}>
            重新检查电脑操作
          </button>
        )}
      </div>
    )
  const send = (tool: ScreenTool) => {
    ask(false)
    if (!peer.desk.request(tool)) notice('请求未发送，请确认连接正常且没有其他待处理申请')
  }
  const busy = !!desk.pending
  return (
    <section className="desk-tools" aria-label="远端电脑操作">
      <h4>
        <Monitor size={16} />
        对方的星渡窗口
      </h4>
      <div className="window-buttons">
        {(['minimize', 'restore', 'maximize'] as const).map((tool) => (
          <button
            key={tool}
            className="secondary"
            type="button"
            aria-label={toolNames[tool]}
            disabled={busy}
            onClick={() => send(tool)}
          >
            {tool === 'minimize' ? (
              <Minus size={14} />
            ) : tool === 'restore' ? (
              <Copy size={14} />
            ) : (
              <Square size={13} />
            )}
            {tool === 'minimize' ? '最小化' : tool === 'restore' ? '还原' : '最大化'}
          </button>
        ))}
      </div>
      <p className="note">只调整共享屏幕上的星渡主窗口。权限和安全提示仍由电脑旁的人操作。</p>
      <button className="secondary" type="button" disabled={busy} onClick={() => send('privacy')}>
        <Shield size={16} />
        申请隐私屏 · 5 分钟
      </button>
      {!requested ? (
        <button type="button" className="secondary" disabled={busy} onClick={() => ask(true)}>
          <Power size={16} />
          申请重启电脑
        </button>
      ) : (
        <div className="desk-warning">
          <p>先保存工作。重启会中断远控并撤销外出授权。电脑需要有人重新登录并授权，才能再次连接。</p>
          <div className="inline wrap">
            <button className="text-btn" type="button" onClick={() => ask(false)}>
              取消
            </button>
            <button
              className="danger push"
              type="button"
              disabled={busy}
              onClick={() => send('restart')}
            >
              发送重启申请
            </button>
          </div>
        </div>
      )}
      {desk.last && <small role="status">{desk.last}</small>}
    </section>
  )
}

export function DeskReview({ peer, snap, notice }: SessionToolsProps) {
  const now = useNow()
  const host = peer.role === 'host'
  const pending = snap.desk?.pending
  useEffect(() => {
    if (host || !pending || !sensitive(pending.request.tool)) return
    const cancel = () => {
      if (document.hidden) peer.desk.cancel()
    }
    const leaving = () => peer.desk.cancel()
    document.addEventListener('visibilitychange', cancel)
    window.addEventListener('star-pocket-hidden', leaving)
    return () => {
      document.removeEventListener('visibilitychange', cancel)
      window.removeEventListener('star-pocket-hidden', leaving)
    }
  }, [peer, host, pending])
  if (!pending || !sensitive(pending.request.tool)) return null
  const { request, phase, ready, until } = pending
  const action = toolNames[request.tool]
  const left = Math.max(0, Math.ceil((until - now) / 1000))
  const wait = ready ? Math.max(0, Math.ceil((ready - now) / 1000)) : 0
  const executing = phase === 'executing'
  const countdown = phase === 'countdown'
  return (
    <section className="desk-review" role="region" aria-label="电脑操作确认">
      <div>
        <strong>
          {host ? '对方申请' : '已申请'}
          {action}
          {request.tool === 'privacy' ? ' · 5 分钟' : ''}
        </strong>
        <small>
          {executing
            ? '正在提交给 Windows…'
            : countdown
              ? wait > 0
                ? '请保存工作，' + wait + ' 秒后可最终确认。退出会话将取消。'
                : (host ? '等待对方最终确认' : '重启后须重新登录并授权') + ' · ' + left + ' 秒后失效'
              : phase === 'prompt'
                ? '等待电脑端系统确认…'
                : host
                  ? request.tool === 'privacy'
                    ? '仅遮挡当前共享屏幕。按 Ctrl + Shift + F11 恢复。'
                    : '重启会断开连接并撤销外出授权。请先保存工作。'
                  : '等待电脑旁的人同意 · ' + left + ' 秒'}
        </small>
      </div>
      {!executing && (
        <div className="inline">
          <button type="button" className="glass" onClick={() => peer.desk.cancel()}>
            <X size={14} /> {host && phase === 'requested' ? '拒绝申请' : '取消操作'}
          </button>
          {host && phase === 'requested' && (
            <button type="button" className="primary" onClick={() => peer.desk.approve()}>
              在本机审核
            </button>
          )}
          {!host && countdown && (
            <button
              type="button"
              className="danger"
              disabled={wait > 0 || left === 0}
              onClick={() => {
                if (!peer.desk.commit()) notice('未能确认重启，请检查连接或重新申请')
              }}
            >
              确认重启
            </button>
          )}
        </div>
      )}
    </section>
  )
}
