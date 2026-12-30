import { z } from 'zod'
export const game = z
  .object({
    host: z
      .string()
      .max(253)
      .regex(/^[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/),
    title: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[^\s\x00-\x1f-][^\x00-\x1f]*$/),
    preset: z.enum(['balanced', 'fast', 'detail']),
  })
  .strict()
export const action = z.discriminatedUnion('type', [
  z.object({ type: z.literal('status') }).strict(),
  z.object({ type: z.literal('source'), origin: z.string().max(256), auto: z.boolean() }).strict(),
  z.object({ type: z.literal('check') }).strict(),
  z.object({ type: z.literal('download') }).strict(),
  z.object({ type: z.literal('pair'), host: game.shape.host }).strict(),
  z.object({ type: z.literal('play'), game }).strict(),
  z.object({ type: z.literal('sunshine') }).strict(),
  z.object({ type: z.literal('autostart'), enabled: z.boolean() }).strict(),
])
export type Action = z.infer<typeof action>
export type Game = z.infer<typeof game>
export type Status = {
  origin: string
  auto: boolean
  moon: boolean
  sun: boolean
  startup: boolean
  running: boolean
  latest?: string
  newer: boolean
  checked?: number
  message?: string
}
export function moonArgs(g: Game) {
  const { host, title, preset } = game.parse(g)
  const [resolution, fps, rate] = {
    balanced: ['1920x1080', '60', '15000'],
    fast: ['1920x1080', '120', '30000'],
    detail: ['3840x2160', '60', '55000'],
  }[preset]
  return ['stream', host, title, '--resolution', resolution, '--fps', fps, '--bitrate', rate]
}
export const version = z.string().regex(/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/)
export function newer(current: string, next: string) {
  const a = version.parse(current).split('.').map(Number),
    b = version.parse(next).split('.').map(Number)
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return b[i] > a[i]
  return false
}
export const release = z
  .object({
    version,
    sha: z.string().regex(/^[a-f0-9]{64}$/),
    size: z
      .number()
      .int()
      .positive()
      .max(1024 ** 3),
    file: z.string(),
  })
  .strict()
  .refine((v) => v.file === 'Starferry-Windows-x64-' + v.version + '.zip')
export function updateURL(raw: string) {
  if (!/^https:\/\/[a-zA-Z0-9.-]+(:\d{1,5})?\/?$/.test(raw))
    throw Error('请填写可信下载站的 HTTPS 根地址')
  const url = new URL(raw)
  if (!url.hostname.includes('.') || /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname))
    throw Error('请填写下载站域名')
  return url.origin
}
