import { isMeshIp, isBrowserOrigin, isLocalIp } from '../shared/config'
import type { PictureIncident } from './picture-health'

export type TroubleContext = {
  origin?: string
  mobile?: boolean
  android?: boolean
  viewer: boolean
  phase: 'dialing' | 'approval' | 'video' | 'connected' | 'recovering'
  issues?: readonly PictureIncident[]
}
export type ConnectHelp = { title: string; steps: string[] }
function identifyRoute(origin?: string) {
  if (!origin) return
  try {
    const host = new URL(origin).hostname
    if (isBrowserOrigin(origin) || isMeshIp(host)) return 'mobile'
    if (isLocalIp(host)) return 'lan'
  } catch {
    /* Partial invitations do not identify the route. */
  }
}
// The peer may have supplied the error text. Don't store or echo it in a
// retry card. Select local guidance only and forget it at the next dial.
export function connectHelp(message: string, ctx: TroubleContext): ConnectHelp | undefined {
  if (!message) return
  const route = identifyRoute(ctx.origin)
  const mobile = ctx.mobile || route === 'mobile'
  const phone = ctx.android
  const viewer = ctx.viewer
  const result = (title: string, ...steps: string[]) => ({ title, steps })
  if (/证书|指纹|身份不匹配|画面通道与当前邀请不匹配|设备身份/.test(message))
    return result(
      '设备身份未通过核对',
      '先停止连接，在电脑上核对设备码、证书指纹和系统时间。',
      '确认是自己的电脑后，再使用电脑端最新邀请。请勿跳过证书验证。',
    )
  if (/暂时无法读取外出授权/.test(message))
    return result(
      '请检查手机的授权存储',
      '用原来保存授权的应用或浏览器，确认有可用空间并允许本地存储。请保留应用数据。',
      '回到外出访问列表后，点“重新读取授权”或“重新连接”。',
    )
  if (/上次连接|原页面断开/.test(message))
    return result(
      '上次连接尚未结束',
      '先在原手机页面断开。刚切换网络时，等电脑释放旧连接后再从“外出访问”重连。',
    )
  if (/已停止后台验证|专网尚未恢复|外出连接超时/.test(message))
    return result(
      '外出验证暂未完成',
      '确认手机能上网，保持原专网在线。回到原应用或浏览器，从“外出访问”再次连接。',
      '电脑需保持唤醒、解锁和共享。请勿清除手机应用数据。',
    )
  if (/等待确认的连接|等待中的申请|原申请已失效|恢复等待确认/.test(message))
    return result(
      '电脑还没有批准本次请求',
      '这次请求没有恢复。请留在电脑旁，确认手机专网在线并再扫一次最新邀请。',
      '申请后请保持应用在前台。换网时可以等原申请恢复，无需重复提交验证码。',
    )
  if (/未确认保存|未能保存本机密钥|保存外出授权/.test(message))
    return result(
      '外出授权没有保存',
      '检查手机可用空间和浏览器的本地存储权限，保持应用在前台。',
      '在电脑旁重新授权。出门前先断开一次，并从同一个应用选择“重新连接”。',
    )
  if (/外出授权|外出访问已到期|已撤销外出访问|此设备上的授权/.test(message))
    return result(
      '请在电脑旁重新授权',
      '外出授权只对原设备和原应用有效。锁屏、休眠、关闭共享或授权到期后无法沿用。',
      '用原来的专网账号重新扫码，在电脑上核对手机后选择外出访问时长。',
    )
  if (/请求过多/.test(message))
    return result('连接请求过于频繁', '请至少等一分钟，再用电脑端最新邀请连接。')
  if (/验证码无效|邀请已更新|配对已失效|邀请.*过期|邀请码已失效/.test(message))
    return result(
      '需要新的连接凭据',
      '在电脑上刷新邀请，直接扫描新的二维码。使用设备码时请同时填写本次验证码。',
      '旧邀请只能使用一次，收藏的设备不会保存临时验证码。',
    )
  if (
    /拒绝了连接|已关闭共享|本机已结束共享|对方已离开|已在授权手机上重新连接|已断开会话|正常退出/.test(
      message,
    )
  )
    return
  if (/未在 60 秒内确认/.test(message) || (/请求超时/.test(message) && ctx.phase === 'approval'))
    return result(
      '等待电脑确认超时',
      '申请已经发出。请在电脑弹出的窗口中核对来访设备和权限，60 秒内选择允许。',
      '重新连接时使用新邀请，不要连续点击申请。',
    )
  if (/已有会话|处理其他会话|验证其他连接|已为指定手机保留/.test(message))
    return result(
      '电脑正在处理另一条连接',
      '一次只允许一条会话。请在电脑上核对当前连接或正在保留的外出授权。',
    )
  if (/输入通道持续拥堵|未及时响应.*负载|编码器.*停止/.test(message))
    return result(
      '会话因处理拥堵已结束',
      '输入已停止。先关闭占用较多处理器或网络的程序，检查两端的电源与网络状态。',
      '重连后先选择省流画质，暂时停止大文件传输和录制。',
    )
  if (/解析到电脑的专网地址|专网 DNS/.test(message))
    return result(
      '手机没有连通专网域名',
      '确认手机和电脑的专网登录、设备批准和专网 DNS。使用浏览器还需电脑的 HTTPS 域名生效。',
      '安卓可以从电脑的“安卓专网版”或“安卓标准版”入口重新扫码，用专网地址和证书指纹连接。',
    )
  if (
    /内置专网连接|专网中没有这台电脑|专网状态已经改变|专网连接方式已改变|手机连接方式已经改变/.test(
      message,
    )
  )
    return result(
      '检查手机的专网连接',
      '请保持星渡在前台，核对两端是否已登录同一专网账号，检查设备是否仍待批准。',
      '使用内置专网时，等待它显示已连接。回到邀请卡点“测试连接”，通过后再申请控制。',
    )
  if (/屏幕采集|采集端|读取所选屏幕|屏幕.*变化|无法共享|没有可共享的/.test(message))
    return result(
      '检查电脑画面来源',
      '请在电脑上确认屏幕已解锁、显示器仍连接，并检查屏幕录制权限。',
      '重新选择一个屏幕共享。多显示器可先只用主屏。',
    )
  if (
    /采集|画面|视频|播放器|解码|兼容模式连接超时/.test(message) ||
    (ctx.phase === 'video' && /连接超时|没有响应/.test(message))
  ) {
    const last = ctx.issues?.at(-1)?.event
    return result(
      '未能持续显示电脑画面',
      last === 'player' || last === 'rtc-player'
        ? '视频已解码，但播放器未能刷新。请关闭画中画，保持应用在前台。'
        : '先确认电脑处于解锁状态，已允许采集目标屏幕，且共享仍在线。',
      '重连后先选省流画质。如画面再次停住，在“画面与声音”中尝试刷新画面或切换兼容通道。',
    )
  }
  if (
    /恢复连接超时|恢复会话|信令中断|连接已断开|网络波动|对方长时间没有响应|电脑没有响应|连接超时|重连失败/.test(
      message,
    ) &&
    ['connected', 'recovering'].includes(ctx.phase)
  ) {
    return result(
      '原会话未能恢复',
      viewer
        ? '先确认当前网络可以上网，保持应用在前台。电脑应保持唤醒、解锁并开启共享。'
        : '已停止接收操作。请确认本机网络和共享状态，核对当前手机是否仍有外出授权。',
      viewer && mobile
        ? '外出授权仍有效时，从原手机同一应用点“重新连接”。授权失效后需在电脑旁重新确认。'
        : '请用新邀请连接。恢复前的按键和点击不会重复执行。',
    )
  }
  if (
    !/专网|网络|超时|连接失败|连接中断|连接已断开|无法连接|不可达|不能连接|未响应|无法连通|没有响应|未能建立|无法建立|兼容通道/.test(
      message,
    )
  )
    return
  if (mobile)
    return result(
      '还没有连通电脑专网',
      '确认电脑开启“手机流量远控”，两端使用同一专网账号，且设备已经获准接入。',
      phone
        ? '手机关掉 Wi-Fi，保持专网在线，在邀请卡点“测试连接”。已连通后再使用最新邀请或外出授权。'
        : '手机关掉 Wi-Fi，确认 Tailscale 已连接，重新打开电脑的专网邀请。',
    )
  if (route === 'lan' || phone)
    return result(
      '先核对连接地址',
      '局域网邀请需要两端在同一可互访的网络内。检查电脑网卡、共享状态和路由器的访客隔离。',
      '手机用流量时，在电脑打开“手机流量远控”，改扫专网邀请。',
    )
  return result(
    '未能建立连接',
    '确认两端可以上网、电脑共享仍在线。自管服务器还需检查 HTTPS 证书、信令和中继。',
    '请在电脑上刷新邀请后再连接。',
  )
}
