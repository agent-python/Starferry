import { z } from 'zod'

// A strictly typed fallback for the existing *direct* authenticated WSS connection.
// It is never accepted by the shared relay or the one-shot browser host.
const number = z.number().int().positive().max(0x7fffffff)
const caps = { vp8: z.boolean(), opus: z.boolean(), avc: z.literal(true).optional() }
export const streamPacket = z.discriminatedUnion('op', [
  z.object({ op: z.literal('probe') }),
  z.object({ op: z.literal('request'), ...caps }),
  z.object({ op: z.literal('begin'), ...caps }),
  z.object({ op: z.literal('open') }),
  z.object({ op: z.literal('refresh') }),
  z.object({ op: z.literal('vp8') }),
  z.object({ op: z.literal('jpeg') }),
  z.object({ op: z.literal('pcm') }),
  z.object({ op: z.literal('ack'), n: number }),
  z.object({
    op: z.literal('data'),
    n: number,
    part: z.number().int().min(0).max(23),
    last: z.boolean(),
    lane: z.enum(['screen', 'sound', 'control', 'motion', 'files', 'snapshot']),
    format: z.enum(['key', 'delta', 'avc-key', 'avc-delta', 'jpeg', 'pcm', 'opus', 'text', 'binary']),
    data: z
      .string()
      .min(1)
      .max(32768)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  }),
])
export type StreamPacket = z.infer<typeof streamPacket>
export type StreamData = Extract<StreamPacket, { op: 'data' }>
export type Lane = StreamData['lane']
export type Payload = StreamData['format']
export type Capabilities = { vp8: boolean; opus: boolean; avc?: true }

export function permitsPacket(
  packet: StreamPacket,
  fromHost: boolean,
  state: {
    mode: string
    paused: boolean
    grants: { voice: boolean; files: boolean; record: boolean; systemAudio: boolean; control: boolean }
  },
) {
  switch (packet.op) {
    case 'begin':
    case 'probe':
      return fromHost
    case 'open':
    case 'request':
    case 'refresh':
    case 'vp8':
    case 'jpeg':
      return !fromHost
    case 'pcm':
    case 'ack':
      return true
  }
  const { mode, paused, grants } = state
  const { lane, format } = packet
  switch (lane) {
    case 'screen':
      return (
        fromHost &&
        !paused &&
        mode !== 'files' &&
        ['jpeg', 'key', 'delta', 'avc-key', 'avc-delta'].includes(format)
      )
    case 'sound':
      return (
        !paused &&
        mode !== 'files' &&
        (grants.voice || (fromHost && grants.systemAudio)) &&
        ['pcm', 'opus'].includes(format)
      )
    case 'files':
      return !paused && grants.files && format === 'binary'
    case 'snapshot':
      return !paused && grants.record && (format === 'text' || (fromHost && format === 'binary'))
    case 'control':
      return format === 'text'
    case 'motion':
      return !paused && !fromHost && grants.control && format === 'text'
  }
}
