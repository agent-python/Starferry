import { z } from 'zod'
import { DEVICE_ID, FINGERPRINT, ID, asJson } from './protocol'
import { deviceProfile, isLocalIp, validateOrigin, type Device, type Activity } from './config'

export const deviceLimit = 1000
const time = z.number().int().min(0).max(8640000000000000)
const line = z.string().regex(/^[^\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]*$/)
const address = z
  .string()
  .max(360)
  .refine((raw) => {
    try {
      return validateOrigin(raw) === raw
    } catch {
      return false
    }
  })
const exportedDevice = z
  .object({
    id: z.string().regex(DEVICE_ID).or(z.literal('')),
    origin: address,
    label: line.min(1).max(253),
    group: line.max(16).optional(),
    favorite: z.boolean(),
  })
  .strict()
const savedDevice = exportedDevice
  .extend({
    fingerprint: z.string().regex(FINGERPRINT).or(z.literal('')),
    last: time,
    mac: z.string().max(40).optional(),
    broadcast: z.string().max(60).optional(),
    profile: deviceProfile.optional(),
  })
  .refine((d) => !d.fingerprint || isLocalIp(new URL(d.origin).hostname))
const historyEntry = z.object({
  id: ID,
  time,
  name: line.max(253),
  kind: z.enum(['host', 'viewer', 'denied', 'file', 'wake', 'event']),
  text: z.string().max(300),
  seconds: z.number().int().nonnegative().optional(),
})
export const bookSchema = z.object({
  devices: z.array(savedDevice).max(deviceLimit),
  activity: z.array(historyEntry).max(250),
})
export type ConnectionBook = { devices: Device[]; activity: Activity[] }
const archive = z
  .object({
    type: z.literal('starferry.devices'),
    version: z.literal(1),
    devices: z.array(exportedDevice).max(deviceLimit),
  })
  .strict()
const key = (d: { id: string; origin: string }) => d.origin + '#' + d.id

export function exportBook(devices: Device[]) {
  const list = devices.map(({ id, origin, label, group, favorite }) => ({
    id,
    origin,
    label,
    group,
    favorite,
  }))
  return JSON.stringify(
    archive.parse({ type: 'starferry.devices', version: 1, devices: list }),
    null,
    2,
  )
}
export function importBook(raw: string, current: Device[]) {
  if (raw.length > 1024 * 1024) throw Error('地址簿超过 1 MiB')
  const backup = archive.safeParse(asJson(raw.replace(/^\uFEFF/, '')))
  if (!backup.success) throw Error('地址簿格式错误，请选择由星渡导出的 JSON 文件')
  const known = new Set(current.map(key))
  const fresh: Device[] = []
  for (const device of backup.data.devices) {
    if (known.has(key(device))) continue
    known.add(key(device))
    fresh.push({ ...device, fingerprint: '', last: 0 })
  }
  if (fresh.length + current.length > deviceLimit) throw Error('设备总数超过 1,000 台，请先整理地址簿')
  return { fresh, skipped: backup.data.devices.length - fresh.length }
}
export type SessionDevice = Pick<Device, 'origin' | 'id' | 'fingerprint'>
function sameCertificate(a: SessionDevice, b: SessionDevice) {
  return !a.fingerprint || !b.fingerprint || a.fingerprint.toLowerCase() === b.fingerprint.toLowerCase()
}
export function findDevice(devices: Device[], target: SessionDevice) {
  const found =
    devices.find((d) => d.origin === target.origin && d.id === target.id) ||
    devices.find((d) => d.origin === target.origin && !d.id)
  return found && sameCertificate(found, target) ? found : undefined
}
export function rememberDevice(devices: Device[], d: Device) {
  const previous =
    devices.find((p) => key(p) === key(d)) || devices.find((p) => p.origin === d.origin && !p.id)
  const item = {
    ...d,
    ...previous,
    id: d.id,
    last: d.last,
    fingerprint: d.fingerprint || previous?.fingerprint || '',
  }
  if (previous && !sameCertificate(previous, d)) delete item.profile
  const list = [item, ...devices.filter((v) => v !== previous)]
  if (list.length > deviceLimit) {
    // User-managed entries and favorites should survive recent-history churn.
    const i = list.findLastIndex((v) => v.last > 0 && !v.favorite && !v.group && !v.mac)
    if (i >= 0) list.splice(i, 1)
    else return devices
  }
  return list
}
