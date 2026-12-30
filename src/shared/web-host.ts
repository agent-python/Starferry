import { z } from 'zod'
import {
  FINGERPRINT,
  DEVICE_ID,
  ID,
  SECRET,
  SHORT_CODE,
  grant,
  intent,
  noGrants,
  rtcSignal,
  serverMessage,
  title,
  type Grant,
} from './protocol'

export const WEB_SOURCE = 'web:selection'
export const WEB_TICKET_MS = 10 * 60_000
export const WEB_ROOM_MS = 2 * 60 * 60_000
export const webTicket = z.string().regex(/^[a-zA-Z0-9_-]{43}$/)
export const webPass = z.object({ ticket: webTicket, expires: z.number().int().positive() })
export const webHostCommand = z.discriminatedUnion('op', [
  z.object({ op: z.literal('open'), ticket: webTicket, name: title, relayOnly: z.boolean() }),
  z.object({ op: z.literal('rotate') }),
  z.object({ op: z.literal('decline'), id: ID }),
  z.object({
    op: z.literal('decide'),
    id: ID,
    grants: grant,
    source: z
      .object({
        width: z.number().int().positive().max(32768),
        height: z.number().int().positive().max(32768),
      })
      .optional(),
  }),
  z.object({ op: z.literal('pause'), id: ID, paused: z.boolean() }),
  z.object({ op: z.literal('grant'), id: ID, grants: grant }),
  z.object({ op: z.literal('signal'), id: ID, signal: rtcSignal }),
  z.object({ op: z.literal('stop'), id: ID }),
])
export type WebHostCommand = z.infer<typeof webHostCommand>
const listing = z.object({
  op: z.literal('listing'),
  id: z.string().regex(DEVICE_ID),
  pin: z.string().regex(SHORT_CODE),
  secret: z.string().regex(SECRET),
  expires: z.number().int().positive(),
  until: z.number().int().positive(),
  lan: z.object({ origin: z.string().max(90), fingerprint: z.string().regex(FINGERPRINT) }).optional(),
  pending: z
    .object({ id: ID, mode: intent, name: title, until: z.number().int().positive() })
    .optional(),
})
export type WebListing = z.infer<typeof listing>
export const webHostEvent = z.discriminatedUnion('op', [
  listing,
  z.object({ op: z.literal('event'), message: serverMessage }),
  z.object({ op: z.literal('closed'), reason: z.string().max(200) }),
])
export type WebHostEvent = z.infer<typeof webHostEvent>

// Web hosts never expose OS input or loopback audio. Only the explicit browser picker can supply a track.
export function webGrants(request: Grant, filesOnly = false): Grant {
  if (filesOnly) return { ...noGrants(), files: true }
  return { ...request, systemAudio: false, control: false }
}
export function limitWebGrants(request: Grant, approved: Grant): Grant {
  const out = webGrants(request)
  for (const key of Object.keys(out) as (keyof Grant)[]) out[key] = out[key] && approved[key]
  return out
}
