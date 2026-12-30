import { z } from 'zod'
import { isLocalIp, validateOrigin } from './config'
import { DEVICE_ID, FINGERPRINT, title } from './protocol'

const entry = z
  .object({
    id: z.string().regex(DEVICE_ID),
    name: title,
    fingerprint: z.string().regex(FINGERPRINT),
    origin: z
      .string()
      .max(60)
      .refine((value) => {
        try {
          const site = new URL(value)
          return (
            isLocalIp(site.hostname) && Number(site.port) >= 1024 && value === validateOrigin(value)
          )
        } catch {
          return false
        }
      }),
  })
  .strict()
export type NearbyComputer = z.infer<typeof entry>

// A discovery reply describes an untrusted candidate. The user must compare
// its full certificate digest out-of-band before it is handed to the dialer.
export function parseNearby(raw: string) {
  if (raw.length > 40000) throw Error('设备列表过长')
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    throw Error('没有读到附近设备信息')
  }
  if (!Array.isArray(data) || data.length > 40) throw Error('设备列表格式无效')
  const devices = new Map<string, NearbyComputer>()
  const rejected = new Set<string>()
  for (const item of data) {
    const checked = entry.safeParse(item)
    if (!checked.success) continue
    const next = checked.data
    if (rejected.has(next.origin)) continue
    const old = devices.get(next.origin)
    if (old && (old.id !== next.id || old.fingerprint !== next.fingerprint)) {
      rejected.add(next.origin)
      devices.delete(next.origin)
      continue
    }
    devices.set(next.origin, next)
  }
  return [...devices.values()]
}
