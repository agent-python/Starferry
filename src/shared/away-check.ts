import type { LocalInfo } from './config'
import { powerText, expiryText } from './travel'
export function awayCheck(info: LocalInfo, now: number, startup?: boolean) {
  const { share: s } = info,
    t = s.travel
  const online = s.status === 'ready' && s.mobile === 'online' && !s.browserName && !s.mobileChecking
  const pending = !!s.pending || !!s.active
  const remaining = (t?.expires ?? 0) - now
  const authorized = online && !!t && !pending && remaining > 0 && !info.locked
  const rows = [
    {
      label: '手机专网',
      ok: online,
      text: online
        ? '已上线'
        : s.mobileChecking
          ? '正在重新核验'
          : info.mobileSaved
            ? '请开启手机流量远控'
            : '先设置外出访问并登录专网',
    },
    {
      label: '手机授权',
      ok: authorized && remaining >= 1800000,
      text: !t
        ? '请在电脑旁完成授权'
        : remaining <= 0
          ? '已到期，请重新授权'
          : pending
            ? '连接结束后请复查待命状态'
            : (remaining < 1800000 ? '不足 30 分钟 · ' : '') + expiryText(t.expires, now) + '到期',
    },
    {
      label: '休眠风险',
      ok: s.travelPower === 'requested',
      text: s.travelPower ? powerText(s.travelPower) : '未申请保持唤醒，检查系统休眠策略',
    },
    {
      label: '登录后恢复',
      ok: !!s.resumeOnLogin && startup !== false && !info.hasLock,
      text: info.hasLock
        ? '应用锁已启用，不允许预约'
        : startup === false
          ? '尚未启用登录启动'
          : s.resumeOnLogin
            ? '已预约一次，仍需原手机验证'
            : '未预约，退出程序后需重新授权',
    },
  ]
  return { authorized, rows }
}
