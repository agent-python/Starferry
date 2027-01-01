import { isLocalIp, isMeshIp } from './config'

// Restrict the shortcut to a private LAN address present in the favorite.
// Android checks it against the actual link prefix before opening a dialog,
// then checks the same link again before sending one fixed magic packet.
export function wakeAddress(origin: string) {
  try {
    const url = new URL(origin)
    const ip = url.hostname
    if (
      url.protocol === 'https:' &&
      url.origin === origin &&
      isLocalIp(ip) &&
      !isMeshIp(ip) &&
      !ip.startsWith('127.')
    )
      return ip
  } catch {}
}

export function wakeMac(value: unknown) {
  if (typeof value !== 'string' || value.length > 30) return
  const v = value.trim()
  if (!/^(?:[\da-f]{12}|[\da-f]{2}([:-])(?:[\da-f]{2}\1){4}[\da-f]{2})$/i.test(v)) return
  const digits = v.replaceAll(/[:-]/g, '')
  if (digits === '000000000000' || parseInt(digits.slice(0, 2), 16) & 1) return
  return digits.toUpperCase().match(/../g)!.join(':')
}
