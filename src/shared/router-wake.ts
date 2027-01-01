export function routerWakePage(ip: string) {
  if (!/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(ip)) return ''
  const octets = ip.split('.').map(Number)
  const [a, b] = octets
  if (octets.some((n) => n > 255)) return ''
  if (!(
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  ))
    return ''
  return 'https://' + ip + '/cgi-bin/luci/admin/services/wol'
}
