import { z } from 'zod'
import { toolMessage } from './desktop-tools'
import { streamPacket } from './stream'
import {
  travelId,
  travelDevice,
  travelProof,
  travelChallenge,
  travelStatus,
  type TravelSummary,
} from './travel'

export const PORT = 43826
export const PROTOCOL = 1
export const REQUEST_MS = 60_000
export const RECOVER_MS = 25_000
export const ticketSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
export const PIN_MS = 10 * 60_000
export const MAX_SIGNAL = 96 * 1024
export const DEVICE_ID = /^[1-9][0-9]{8}$/
export const FINGERPRINT = /^[a-f\d]{64}$/i
export const SHORT_CODE = /^\d{8}$/
export const SECRET = /^[A-Za-z0-9_-]{32}$/
export const ID = z.string().regex(/^[a-zA-Z0-9_-]{10,48}$/)
export const title = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[^\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+$/)
export const intent = z.enum(['control', 'watch', 'files'])
export type Intent = z.infer<typeof intent>
export const intentText: Record<Intent, string> = {
  control: '控制桌面',
  watch: '仅观看',
  files: '文件传输',
}
export const grant = z.object({
  control: z.boolean(),
  files: z.boolean(),
  clipboard: z.boolean(),
  systemAudio: z.boolean(),
  voice: z.boolean(),
  record: z.boolean(),
})
export type Grant = z.infer<typeof grant>
export const grantText: Record<keyof Grant, string> = {
  control: '键盘和鼠标',
  files: '收发文件',
  clipboard: '交换剪贴板',
  systemAudio: '电脑声音',
  voice: '语音对讲',
  record: '截图与录制',
}
export const grantHint: Record<keyof Grant, string> = {
  control: '对方可操作整个桌面，请只授权给信任的人',
  files: '双方手动选择文件，接收前需确认',
  clipboard: '手动交换文字，发送图片还需文件权限',
  systemAudio: '对方能听到本机播放的全部声音',
  voice: '允许双方手动打开麦克风',
  record: '允许保存采集端 PNG 原图、当前画面与会话录像',
}

export const noGrants = (): Grant => ({
  control: false,
  files: false,
  clipboard: false,
  systemAudio: false,
  voice: false,
  record: false,
})
export function suggestedGrant(mode: Intent): Grant {
  return { ...noGrants(), control: mode === 'control', files: mode === 'files' }
}
export const display = z.object({
  id: z.string().max(128),
  name: z.string().max(120),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  primary: z.boolean(),
  canInput: z.boolean(),
  textInput: z.boolean().optional(),
  pathType: z.enum(['virtual', 'indirect', 'mirror']).optional(),
  refreshHz: z.number().int().min(1).max(1000).optional(),
  kind: z.enum(['screen', 'window', 'board']),
})
export type Display = z.infer<typeof display>
export const GRID = 'starferry:grid'
export function canCombine(displays: Display[]) {
  return (
    displays.length >= 2 &&
    displays.length <= 4 &&
    new Set(displays.map((d) => d.id)).size === displays.length &&
    displays.every(
      (d) =>
        d.kind === displays[0].kind && d.id !== GRID && !!d.id && (d.kind === 'screen' || !d.canInput),
    )
  )
}
export const iceUri = z
  .string()
  .max(400)
  .refine((url) => {
    const match =
      /^(stun|turn|turns):(\[[a-fA-F0-9:.\d]+\]|[a-zA-Z0-9.-]+)(?::([0-9]{1,5}))?(?:\?transport=(udp|tcp))?$/.exec(
        url,
      )
    if (!match) return false
    const [, scheme, host, port, transport] = match
    if (
      (port && (+port === 0 || +port > 65535)) ||
      (scheme === 'stun' && transport) ||
      (scheme === 'turns' && transport === 'udp')
    )
      return false
    if (
      !host.includes(':') &&
      (host.length > 253 ||
        host.split('.').some((label) => !label || label.length > 63 || /^-|-$/.test(label)))
    )
      return false
    try {
      return !!new URL('https://' + host).hostname
    } catch {
      return false
    }
  })
export const iceServer = z.object({
  urls: iceUri,
  username: z.string().max(300).optional(),
  credential: z.string().max(300).optional(),
})
export type IceServer = z.infer<typeof iceServer>
export const rtcSignal = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('stream'), epoch: z.number().int().positive(), packet: streamPacket }),
  z.object({
    kind: z.literal('description'),
    type: z.enum(['offer', 'answer']),
    sdp: z.string().max(72 * 1024),
    revision: z.number().int().min(1).max(1_000_000).optional(),
    paired: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('ice'),
    candidate: z.string().max(2000),
    sdpMid: z.string().max(20).nullable(),
    sdpMLineIndex: z.number().int().min(0).max(64).nullable(),
    usernameFragment: z.string().max(256).nullable().optional(),
  }),
])
export type RtcSignal = z.infer<typeof rtcSignal>
export const PAIR_DURATION = 30 * 24 * 60 * 60_000
export const pairPass = z.object({ key: ticketSchema, expires: z.number().int().positive() })
export type PairPass = z.infer<typeof pairPass>
export const join = z.object({
  type: z.literal('join'),
  version: z.literal(PROTOCOL),
  name: title,
  code: z.string().max(48),
  mode: intent,
  target: z.string().regex(DEVICE_ID).or(z.literal('')),
  remember: z.boolean().optional(),
  stream: z.boolean().optional(),
  holdRequest: z.literal(true).optional(),
  waitKey: ticketSchema.optional(),
  travelDevice: travelDevice.optional(),
  travelMax: z.literal(720).optional(),
  travelDay: z.literal(true).optional(),
  returnTo: travelId.optional(),
  waitForRelease: z.literal(true).optional(),
  paired: ticketSchema.optional(),
})
export type Join = z.infer<typeof join>
const heartbeatId = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)
export const clientMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('heartbeat'), id: ID, seq: heartbeatId }).strict(),
  join,
  z
    .object({
      type: z.literal('recoverRequest'),
      target: z.string().regex(DEVICE_ID),
      token: ticketSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('continueRequest'),
      id: ID,
      target: z.string().regex(DEVICE_ID),
      token: ticketSchema,
      receipt: ticketSchema.optional(),
    })
    .strict(),
  travelProof,
  z.object({ type: z.literal('travelSaved'), id: travelId, ok: z.boolean() }).strict(),
  z.object({ type: z.literal('signal'), id: ID, signal: rtcSignal }),
  z.object({ type: z.literal('leave') }),
  z.object({
    type: z.literal('resume'),
    id: ID,
    target: z.string().regex(DEVICE_ID),
    ticket: ticketSchema,
    receipt: ticketSchema.optional(),
  }),
])
export type ClientMessage = z.infer<typeof clientMessage>
const epoch = z.number().int().nonnegative().optional()
export const mobileRoute = z.enum(['unknown', 'direct', 'derp', 'peer'])
export type MobileRoute = z.infer<typeof mobileRoute>
export const routeNames: Record<MobileRoute, string> = {
  unknown: '确认中',
  direct: '设备直连',
  peer: '专网设备中继',
  derp: 'DERP 中继',
}
export const startInfo = z.object({
  id: ID,
  mode: intent,
  remoteName: title,
  hostId: z.string().regex(DEVICE_ID),
  grants: grant,
  displays: z.array(display).max(32),
  selected: z.string().max(128),
  paused: z.boolean(),
  epoch,
  grid: z.boolean().optional(),
  ice: z.array(iceServer).max(12),
  relayOnly: z.boolean().optional(),
  pair: iceServer.optional(),
  mobile: z.boolean().optional(),
  mobileRoute: mobileRoute.optional(),
  inputCheck: z.literal(true).optional(),
  heartbeat: z.boolean().optional(),
  travel: travelStatus.optional(),
  stream: z.enum(['allowed', 'prefer']).optional(),
  since: z.number(),
  route: z.enum(['lan', 'relay', 'demo']),
  recoveringUntil: z.number().optional(),
})
export type StartInfo = z.infer<typeof startInfo>
export const stateChange = z.object({
  type: z.literal('state'),
  id: ID,
  grants: grant,
  paused: z.boolean(),
  selected: z.string().max(128),
  epoch,
  recoveringUntil: z.number().optional(),
  ticket: ticketSchema.optional(),
  receipt: ticketSchema.optional(),
  mobileRoute: mobileRoute.optional(),
  ice: z.array(iceServer).max(12).optional(),
})
export const serverMessage = z.discriminatedUnion('type', [
  travelChallenge,
  z.object({ type: z.literal('alive'), id: ID, seq: heartbeatId }).strict(),
  z.object({
    type: z.literal('waiting'),
    until: z.number(),
    // Keep this outside hold. Older viewers strictly validate the nested object.
    holdReceipt: ticketSchema.optional(),
    previous: z.literal(true).optional(),
    hold: z
      .object({ id: ID, token: ticketSchema, remainingMs: z.number().int().min(1).max(60000) })
      .strict()
      .optional(),
    recovering: z.literal(true).optional(),
  }),
  z.object({
    type: z.literal('start'),
    info: startInfo,
    ticket: ticketSchema.optional(),
    receipt: ticketSchema.optional(),
    pass: pairPass.optional(),
  }),
  z.object({ type: z.literal('signal'), id: ID, signal: rtcSignal }),
  stateChange,
  z.object({ type: z.literal('end'), message: z.string().max(240), revoked: travelId.optional() }),
])
export type ServerMessage = z.infer<typeof serverMessage>
export type Pending = {
  id: string
  name: string
  mode: Intent
  source: string
  until: number
  route: 'lan' | 'relay'
  remember?: boolean
  pairedName?: string
  pairId?: string
  customCode?: boolean
  stream?: boolean
  canTravel?: boolean
  travelMax?: 720
  travelDay?: boolean
  returning?: boolean
  recoveringUntil?: number
}
export type LayerMode = 'off' | 'blue' | 'dark' | 'ink' | 'sea' | 'violet'
export type ShareState = {
  mobileChecking?: boolean
  mobile?: 'starting' | 'login' | 'approval' | 'review' | 'issuing' | 'online'
  browserName?: string
  layer?: LayerMode
  status: 'off' | 'opening' | 'ready'
  addresses: string[]
  route: 'lan' | 'relay'
  fingerprint: string
  pin: string
  secret: string
  expires: number
  pending?: Pending
  resumeOnLogin?: boolean
  travel?: TravelSummary
  travelPower?: import('./travel').TravelPowerState
  wakeOnce?: import('./away-wake').WakePermit
  active?: StartInfo
  error?: string
}
export const emptyShare = (): ShareState => ({
  status: 'off',
  route: 'lan',
  addresses: [],
  fingerprint: '',
  pin: '',
  secret: '',
  expires: 0,
})
export const coords = z.number().finite().min(0).max(1)
const delta = z.number().finite().min(-4096).max(4096)
const key = z.string().regex(/^[a-zA-Z0-9]{1,24}$/)
export const inputEvent = z.discriminatedUnion('t', [
  z.object({ t: z.literal('move'), x: coords, y: coords }),
  z.object({ t: z.literal('relative'), dx: delta, dy: delta }),
  z.object({
    t: z.literal('button'),
    b: z.number().int().min(0).max(4),
    down: z.boolean(),
    x: coords.optional(),
    y: coords.optional(),
  }),
  z.object({ t: z.literal('wheel'), dx: delta, dy: delta }),
  z.object({ t: z.literal('key'), code: key, down: z.boolean() }),
  z.object({ t: z.literal('text'), value: z.string().min(1).max(1200) }),
  z.object({ t: z.literal('reset') }),
  z.object({ t: z.literal('pulse') }),
])
export type RemoteInput = z.infer<typeof inputEvent>
export const quality = z.object({
  height: z.union([z.literal(540), z.literal(720), z.literal(1080), z.literal(1440), z.literal(2160)]),
  fps: z.number().int().min(10).max(144),
  mbps: z.number().int().min(1).max(150),
  adaptive: z.boolean(),
  detail: z.boolean(),
})
export type Quality = z.infer<typeof quality>
export const profiles = {
  balanced: { height: 1080, fps: 60, mbps: 16, adaptive: true, detail: false },
  office: { height: 1440, fps: 30, mbps: 12, adaptive: true, detail: true },
  game: { height: 1080, fps: 120, mbps: 35, adaptive: true, detail: false },
  economy: { height: 720, fps: 30, mbps: 4, adaptive: true, detail: false },
  ultra: { height: 2160, fps: 144, mbps: 80, adaptive: true, detail: false },
} satisfies Record<string, Quality>
export const presetName = {
  balanced: '均衡',
  office: '办公',
  game: '游戏',
  economy: '省流',
  ultra: '超清',
}
export const codec = z.enum(['auto', 'H264', 'VP9', 'AV1', 'VP8', 'H265'])
export type Codec = z.infer<typeof codec>
export const maxText = 65536
export const fileMeta = z.object({
  id: ID,
  name: z.string().min(1).max(250),
  size: z
    .number()
    .int()
    .nonnegative()
    .max(2 ** 44),
  modified: z.number().int().nonnegative(),
  sample: z.string().regex(FINGERPRINT).optional(),
})
export type FileMeta = z.infer<typeof fileMeta>
export const point = z.tuple([coords, coords])
export type Point = z.infer<typeof point>
export const drawing = z.object({
  t: z.literal('draw'),
  points: z.array(point).min(1).max(2048),
  color: z.enum(['#ff5d61', '#3a89ff', '#10c7a0', '#ffcb42']),
  width: z.number().min(1).max(8),
})
export const CATALOG_LIMIT = 256
export const REQUEST_FILES = 24
export const catalogEntry = z.object({
  path: z
    .string()
    .min(1)
    .max(320)
    .regex(/^[^\\:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+$/)
    .refine((path) => path.split('/').every((part) => !!part && part !== '.' && part !== '..')),
  size: z
    .number()
    .int()
    .nonnegative()
    .max(2 ** 44),
})
export type Entry = z.infer<typeof catalogEntry>
const catalogOrder = z
  .array(
    z
      .number()
      .int()
      .min(0)
      .max(CATALOG_LIMIT - 1),
  )
  .min(1)
  .max(REQUEST_FILES)
  .refine((v) => new Set(v).size === v.length)
export const catalogAction = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('part'),
    id: ID,
    offset: z
      .number()
      .int()
      .min(0)
      .max(CATALOG_LIMIT - 1),
    total: z.number().int().min(1).max(CATALOG_LIMIT),
    items: z.array(catalogEntry).min(1).max(8),
  }),
  z.object({ op: z.literal('clear'), id: ID }),
  z.object({ op: z.literal('ask'), id: ID, req: ID, indexes: catalogOrder }),
  z.object({ op: z.literal('answer'), id: ID, req: ID, accepted: z.boolean() }),
  z.object({ op: z.literal('cancel'), id: ID, req: ID }),
])
export type CatalogAction = z.infer<typeof catalogAction>
export const wakeAction = z.discriminatedUnion('op', [
  z.object({ op: z.literal('offer'), token: ID, label: title }).strict(),
  z
    .object({
      op: z.literal('once'),
      token: ID,
      label: title,
      remainingMs: z.number().int().positive().max(86400000),
    })
    .strict(),
  z.object({ op: z.literal('take'), token: ID }).strict(),
  z.object({ op: z.literal('ask'), token: ID }).strict(),
  z
    .object({
      op: z.literal('close'),
      token: ID,
      result: z.enum(['sent', 'simulated', 'declined', 'withdrawn', 'expired', 'failed']),
    })
    .strict(),
])
export type WakeAction = z.infer<typeof wakeAction>
const probeFields = {
  epoch: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  nonce: z.number().int().positive().max(0x7fffffff),
}
export const dataMessage = z.discriminatedUnion('t', [
  z.object({ t: z.literal('inputProbe'), ...probeFields }).strict(),
  z.object({ t: z.literal('inputStatus'), ...probeFields, ready: z.boolean() }).strict(),
  z.object({
    t: z.literal('input'),
    event: inputEvent,
    epoch,
    seq: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  }),
  z.object({ t: z.literal('quality'), value: quality }),
  z.object({ t: z.literal('qualityResult'), value: quality }),
  z.object({ t: z.literal('screen'), id: z.string().max(128) }),
  z.object({ t: z.literal('chat'), text: z.string().trim().min(1).max(2000) }),
  z.object({ t: z.literal('clip'), text: z.string().min(1).max(maxText) }),
  z.object({
    t: z.literal('clipPart'),
    index: z.number().int().min(0).max(31),
    last: z.boolean(),
    text: z.string().min(1).max(2048),
  }),
  z.object({ t: z.literal('status'), text: z.string().max(160) }),
  z.object({ t: z.literal('mic'), on: z.boolean() }),
  z.object({
    t: z.literal('record'),
    id: ID,
    on: z.boolean(),
    seq: z.number().int().nonnegative(),
    epoch,
  }),
  z.object({
    t: z.literal('recordAck'),
    id: ID,
    seq: z.number().int().nonnegative(),
    allowed: z.boolean(),
  }),
  z.object({ t: z.literal('ping'), when: z.number() }),
  z.object({
    t: z.literal('pong'),
    when: z.number(),
    picture: z
      .object({
        epoch: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
        sent: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      })
      .optional(),
    delivery: z
      .object({
        step: z.number().int().min(0).max(5),
        queue: z.number().int().min(0).max(6000).optional(),
        encodingHeight: z
          .union([z.literal(1080), z.literal(720), z.literal(540), z.literal(360)])
          .optional(),
      })
      .optional(),
  }),
  drawing,
  z.object({ t: z.literal('clear') }),
  z.object({ t: z.literal('catalog'), action: catalogAction }),
  z.object({ t: z.literal('wake'), epoch, action: wakeAction }).strict(),
  z
    .object({
      t: z.literal('desk'),
      epoch: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      action: toolMessage,
    })
    .strict(),
  z.object({ t: z.literal('file'), file: fileMeta }),
  z.object({
    t: z.literal('transfer'),
    id: ID,
    action: z.enum(['accept', 'deny', 'pause', 'resume', 'cancel', 'ack', 'done', 'fail', 'cursor']),
    offset: z
      .number()
      .int()
      .nonnegative()
      .max(2 ** 44)
      .optional(),
    hash: z.string().regex(FINGERPRINT).optional(),
  }),
])
export type DataMessage = z.infer<typeof dataMessage>
export type Drawing = Extract<DataMessage, { t: 'draw' }>
export type ChannelMessage<T extends DataMessage['t']> = Extract<DataMessage, { t: T }>
export function asJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
export function formatId(id: string) {
  return id.replace(/(.{3})(?=.)/g, '$1 ')
}
export function formatPin(pin: string) {
  return pin.replace(/(.{4})(?=.)/g, '$1 ')
}
export function duration(seconds: number) {
  const s = Math.max(0, Math.floor(seconds))
  const parts = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
  return parts
    .slice(s >= 3600 ? 0 : 1)
    .map((v) => String(v).padStart(2, '0'))
    .join(':')
}
export function byteSize(n: number) {
  if (!Number.isFinite(n) || n <= 0) return '0 B'
  const unit = Math.max(0, Math.min(4, Math.floor(Math.log2(n) / 10)))
  return (n / 1024 ** unit).toFixed(unit ? 1 : 0) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit]
}
