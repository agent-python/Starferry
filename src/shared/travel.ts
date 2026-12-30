import { z } from 'zod'

export const travelId = z.string().regex(/^[a-f0-9]{32}$/)
export const travelMinutes = z.union([
  z.literal(60),
  z.literal(240),
  z.literal(480),
  z.literal(720),
  z.literal(1440),
])
export type TravelMinutes = z.infer<typeof travelMinutes>
export const travelDevice = z
  .object({
    id: travelId,
    // P-256 public key, SPKI DER, unpadded base64url. Private keys never cross this boundary.
    publicKey: z.string().regex(/^[a-zA-Z0-9_-]{122}$/),
  })
  .strict()
export const travelChallenge = z
  .object({
    type: z.literal('travelChallenge'),
    id: travelId,
    hostId: z.string().regex(/^[0-9]{9}$/),
    nonce: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
  })
  .strict()
export const travelProof = z
  .object({
    type: z.literal('travelProof'),
    id: travelId,
    signature: z.string().regex(/^[a-zA-Z0-9_-]{86}$/),
  })
  .strict()
export const travelStatus = z.object({
  id: travelId,
  expires: z.number().int().positive(),
  returning: z.boolean(),
})
export type TravelStatus = z.infer<typeof travelStatus>
export type TravelDevice = z.infer<typeof travelDevice>
export type TravelChallenge = z.infer<typeof travelChallenge>
export type TravelProof = z.infer<typeof travelProof>
export const signedTravelBytes = ({ hostId, id, nonce }: TravelChallenge) =>
  new TextEncoder().encode(['starferry-private-rejoin/v1', hostId, id, nonce].join('\n'))
export type TravelPowerState = 'confirming' | 'battery' | 'requested' | 'unavailable'
export function powerText(state: TravelPowerState) {
  switch (state) {
    case 'confirming':
      return '等手机保存授权后，将请求保持唤醒。'
    case 'battery':
      return '电脑正在使用电池，已暂停保持唤醒。请接通电源。'
    case 'requested':
      return '已请求接电时保持唤醒，屏幕可以熄灭。'
    case 'unavailable':
      return '无法确认电脑是否会保持唤醒，请检查电源或系统设置。'
  }
}
export type TravelSummary = { expires: number; name: string; control: boolean; screen: string }
export function expiryText(expires: number, now: number) {
  const end = new Date(expires)
  const start = new Date(now)
  const part = (v: number) => String(v).padStart(2, '0')
  return (
    (end.toDateString() === start.toDateString() ? '今天' : '明天') +
    ' ' +
    part(end.getHours()) +
    ':' +
    part(end.getMinutes())
  )
}
export function leftText(expires: number, now: number) {
  const m = Math.max(0, Math.ceil((expires - now) / 60000))
  return m > 60 ? Math.floor(m / 60) + ' 小时' + (m % 60 ? ' ' + (m % 60) + ' 分钟' : '') : m + ' 分钟'
}
