import { useSyncExternalStore } from 'react'
import {
  ArrowUpRight,
  ChevronDown,
  CircleCheck,
  RadioTower,
  ShieldCheck,
  LoaderCircle,
  TriangleAlert,
} from 'lucide-react'
import {
  privateState,
  observePrivate,
  privateAction,
  type PrivateState,
  type PrivateAction,
} from '../client/pocket'
import './private-phone.css'

const labels: Record<PrivateState, [string, string, string?, PrivateAction?]> = {
  off: [
    '用流量连接家中电脑',
    '在星渡登录电脑使用的 Tailscale 账号，无需另装 VPN。',
    '启用内置专网',
    'start',
  ],
  saved: ['已保留专网设置', '接入内置专网后，用原手机授权重连或扫描新邀请。', '连接内置专网', 'start'],
  starting: ['正在接入专网', '请保持网络在线，首次连接需要准备登录。'],
  login: [
    '请在浏览器登录',
    '选择与电脑相同的账号，完成后回到星渡。请勿分享登录链接。',
    '登录 Tailscale',
    'browser',
  ],
  approval: ['等待设备批准', '请在 Tailscale 管理页核对并批准手机设备 starferry-phone。'],
  online: ['内置专网已连接', '扫描电脑上的手机专网邀请，关掉 Wi-Fi 后点“测试连接”。'],
  stopping: ['正在断开专网', '会保留登录，下次可直接连接。'],
  ending: ['正在清除登录', '请保持应用打开。'],
  cleared: ['本机专网身份已清除', '如需再次外出访问，请重新登录并在电脑旁授权。', '重新登录', 'start'],
  revoked: [
    '该手机不再获准接入',
    '请核对 Tailscale 设备列表。需要重新加入时，先清除本机专网身份。',
    '清除本机身份',
    'forget',
  ],
  failed: [
    '内置专网未能连接',
    '检查网络、时间和手机存储空间。也可以切换到外部 Tailscale。',
    '重试连接',
    'start',
  ],
  timeout: ['等待登录超时', '请保持网络连接，在五分钟内完成登录及设备批准。', '重新连接专网', 'start'],
  'logout-failed': [
    '退出未确认',
    '手机已经断开。可重新连接后再退出，或仅清除本机身份。',
    '恢复连接',
    'start',
  ],
  'clear-failed': ['未能清除本机身份', '请检查手机存储和设备锁状态，然后重试。', '重试清除', 'forget'],
}
export function PrivatePhone({ busy }: { busy: boolean }) {
  const status = useSyncExternalStore(observePrivate, privateState)
  if (status === undefined) return null
  const [title, detail, action, command] = labels[status]
  const progress = ['starting', 'approval', 'ending', 'stopping'].includes(status)
  const warn = ['failed', 'revoked', 'timeout', 'logout-failed', 'clear-failed'].includes(status)
  const active = ['online', 'starting', 'login', 'approval'].includes(status)
  const Symbol =
    status === 'online'
      ? CircleCheck
      : progress
        ? LoaderCircle
        : warn
          ? TriangleAlert
          : status === 'login'
            ? ShieldCheck
            : RadioTower
  return (
    <section
      className="phone-private"
      id="private-phone"
      tabIndex={-1}
      aria-label="星渡内置专网"
      data-status={warn ? 'warn' : status === 'online' ? 'ok' : 'idle'}
    >
      <div className="pn-status" role="status">
        <span>
          <Symbol size={20} className={progress ? 'pn-spin' : ''} />
        </span>
        <div>
          <strong>{title}</strong>
          <p>{detail}</p>
        </div>
      </div>
      <div className="pn-options">
        {action && command && (
          <button
            type="button"
            disabled={busy}
            className="primary"
            onClick={() => privateAction(command)}
          >
            {action}
            {command === 'browser' && <ArrowUpRight size={15} />}
          </button>
        )}
        {active && (
          <button
            type="button"
            disabled={busy}
            className="text-btn"
            onClick={() => privateAction('stop')}
          >
            {status === 'online' ? '断开专网' : '取消连接'}
          </button>
        )}
        {warn && (
          <button
            type="button"
            disabled={busy}
            className="text-btn"
            onClick={() => privateAction('stop')}
          >
            改用外部连接
          </button>
        )}
        <details>
          <summary>
            连接说明
            <ChevronDown size={14} />
          </summary>
          <p>
            电脑首页选“手机流量远控”，开启手机流量共享。手机登录专网后扫码，申请控制。出门前在电脑允许“外出访问”，用原手机试一次重新连接。
          </p>
          <p>
            内置专网仅供星渡使用。离开应用约 30
            秒会断开，浏览器登录期间会保留更久。锁屏或休眠会撤销电脑授权。
          </p>
          <p>
            已经安装 Tailscale
            时，也可以保持内置专网断开，使用手机原来的专网连接。使用外出授权时请保持原来的连接方式。
          </p>
          {status === 'online' && (
            <button
              type="button"
              className="text-btn danger-text"
              disabled={busy}
              onClick={() => privateAction('logout')}
            >
              退出专网账号
            </button>
          )}
          {(['saved', 'failed', 'timeout', 'logout-failed'] as PrivateState[]).includes(status) && (
            <button
              type="button"
              className="text-btn danger-text"
              disabled={busy}
              onClick={() => privateAction('forget')}
            >
              仅清除本机专网身份
            </button>
          )}
        </details>
      </div>
    </section>
  )
}
