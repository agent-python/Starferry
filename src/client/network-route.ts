export type PhoneRoute = {
  active: boolean
  vpn: boolean
  cell: boolean
  wifi: boolean
  metered: boolean
  validated: boolean
}

// Transient capabilities of Android's default network. A VPN can advertise
// more than one transport and the OS may withhold its underlying transport.
export function parsePhoneRoute(raw: unknown): PhoneRoute | undefined {
  if (typeof raw !== 'string' || !/^(?:0|[1-9]\d?)$/.test(raw)) return
  const n = Number(raw)
  if (n > 63 || (n !== 0 && !(n & 1))) return
  return {
    active: !!(n & 1),
    vpn: !!(n & 2),
    cell: !!(n & 4),
    wifi: !!(n & 8),
    metered: !!(n & 16),
    validated: !!(n & 32),
  }
}
/** Android can label a VPN with both transports. Do not claim a cellular
 * test merely because the VPN declares metered data. */
export function routeProof(route?: PhoneRoute) {
  if (!route?.active) return '未能确认手机实际使用的网络。出门前请关闭 Wi-Fi 再测一次。'
  if (route.wifi) return '本次检测到 Wi-Fi。请关闭 Wi-Fi，用手机流量重新测试。'
  if (route.cell) return '本次检测到蜂窝网络。请在电脑旁申请控制，试一次外出重连。'
  return '系统没有提供底层网络类型。请关闭 Wi-Fi，确认使用手机流量后再测试。'
}
export function routeText(route: PhoneRoute | undefined) {
  if (!route) return ''
  if (!route.active) return '暂时没有默认网络'
  const base =
    route.wifi && route.cell ? 'Wi-Fi 与蜂窝' : route.wifi ? 'Wi-Fi' : route.cell ? '蜂窝网络' : ''
  return (
    [base, route.vpn ? 'VPN' : '', route.metered ? '系统标记为按量计费' : '']
      .filter(Boolean)
      .join(' · ') || '已连接网络'
  )
}
