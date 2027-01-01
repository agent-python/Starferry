import { z } from 'zod'
import type { LaunchRequest } from './launch'
import type { ConnectionBook } from './book'
import {
  PORT,
  FINGERPRINT,
  DEVICE_ID,
  SECRET,
  SHORT_CODE,
  quality,
  profiles,
  codec,
  title,
  iceServer,
  intent,
} from './protocol'
import type {
  StartInfo,
  ShareState,
  ServerMessage,
  Grant,
  Display,
  RtcSignal,
  RemoteInput,
  Join,
  ClientMessage,
  LayerMode,
  Drawing,
} from './protocol'

export const networkConfig = z.object({
  address: z.string().max(60),
  port: z.number().int().min(1024).max(65535),
  relay: z.string().trim().max(320),
  token: z.string().max(240),
  signalProxy: z.string().trim().max(320).default(''),
  ice: z.array(iceServer).max(8),
  discoverable: z.boolean().default(false),
  managedTurn: z.boolean().default(false),
  relayOnly: z.boolean().default(false),
  mediaPath: z.enum(['auto', 'direct', 'tcp', 'web']).default('auto'),
})
export const bufferDelay = z
  .union([z.literal(0), z.literal(30), z.literal(75), z.literal(150)])
  .nullable()
export type BufferDelay = z.infer<typeof bufferDelay>
export const dataNotice = z.union([
  z.literal(0),
  z.literal(100),
  z.literal(300),
  z.literal(500),
  z.literal(1000),
  z.literal(2000),
])
export const settings = z.object({
  name: title,
  theme: z.enum(['system', 'light', 'dark']),
  quality,
  codec,
  network: networkConfig,
  playout: bufferDelay.default(null),
  protectVideo: z.boolean().default(true),
  mobileNotice: dataNotice.default(500),
  mobileQuality: z.enum(['economy', 'smooth', 'low', 'custom']).default('economy'),
  swapCommand: z.boolean().optional(),
  timeout: z.number().int().min(0).max(720),
  lockMinutes: z.number().int().min(0).max(240),
  recordHistory: z.boolean(),
  resumeFiles: z.boolean(),
  computerSound: z.boolean(),
  fit: z.enum(['contain', 'cover', 'native']),
  cursorSpeed: z.number().min(0.2).max(3),
  muteLocal: z.boolean(),
  deviceAudioId: z.string().max(300),
})
export type Settings = z.infer<typeof settings>
// Store only an approved screen identifier and geometry. Window titles and document names are excluded.
export const displayChoice = z
  .object({
    id: z
      .string()
      .max(128)
      .regex(/^(?:screen:-?\d+:\d+|test-\d+)$/),
    width: z.number().int().min(2).max(65536),
    height: z.number().int().min(2).max(65536),
    zoom: z.number().min(0.5).max(4),
    touch: z.enum(['safe', 'direct', 'trackpad']).optional(),
  })
  .strict()
export const deviceProfile = settings
  .pick({
    quality: true,
    codec: true,
    playout: true,
    protectVideo: true,
    fit: true,
    cursorSpeed: true,
    computerSound: true,
  })
  .extend({ mode: intent, screen: displayChoice.optional() })
  .strict()
export type DeviceProfile = z.infer<typeof deviceProfile>
export function profileDefaults(value: Settings): DeviceProfile {
  const { quality, codec, playout, protectVideo, fit, cursorSpeed, computerSound } = value
  return {
    quality: { ...quality },
    codec,
    playout,
    protectVideo,
    fit,
    cursorSpeed,
    computerSound,
    mode: 'control',
  }
}
export function applyProfile(value: Settings, profile?: DeviceProfile): Settings {
  if (!profile) return value
  const { mode: _mode, screen: _screen, ...preferences } = deviceProfile.parse(profile)
  return { ...value, ...preferences }
}
const browserSettings = settings
  .pick({
    name: true,
    theme: true,
    quality: true,
    mobileNotice: true,
    mobileQuality: true,
    codec: true,
    playout: true,
    protectVideo: true,
    computerSound: true,
    fit: true,
    cursorSpeed: true,
  })
  .partial()
export function webPrefs(value: unknown) {
  const result = browserSettings.safeParse(value)
  return result.success ? result.data : {}
}
// The sender advertises its normal baseline. Only an accelerated viewer on
// the authenticated stream path may ask MotionRate to probe 60 fps.
export function mobileSessionSettings(value: Settings, probe: boolean): Settings {
  if (value.mobileQuality === 'custom') return value
  const quality =
    value.mobileQuality === 'low'
      ? { ...profiles.economy, height: 540 as const, fps: 15, mbps: 1 }
      : { ...profiles.economy, ...(value.mobileQuality === 'smooth' && probe ? { fps: 60 } : {}) }
  return { ...value, quality }
}
export function defaults(name = '我的电脑'): Settings {
  return {
    name,
    theme: 'system',
    quality: { ...profiles.balanced },
    mobileNotice: 500,
    mobileQuality: 'economy',
    codec: 'auto',
    playout: null,
    protectVideo: true,
    network: {
      address: '',
      port: PORT,
      relay: '',
      token: '',
      signalProxy: '',
      ice: [],
      discoverable: false,
      managedTurn: false,
      relayOnly: false,
      mediaPath: 'auto',
    },
    timeout: 0,
    lockMinutes: 0,
    recordHistory: true,
    resumeFiles: true,
    computerSound: true,
    fit: 'contain',
    cursorSpeed: 1,
    muteLocal: false,
    deviceAudioId: '',
  }
}
export type NetworkDevice = {
  name: string
  address: string
  broadcast: string
  mac: string
  netmask: string
}
export type Nearby = { name: string; id: string; origin: string }
export type LocalInfo = {
  id: string
  settings: Settings
  interfaces: NetworkDevice[]
  locked: boolean
  hasLock: boolean
  customCode?: boolean
  checking?: boolean
  screenAccess?: string
  os: string
  version: string
  mobileAvailable?: boolean
  phoneKits?: ('standard' | 'private')[]
  mobileSaved?: boolean
  inputSupported: boolean
  audioSupported: boolean
  share: ShareState
  stopKey: string
  book?: ConnectionBook
}
export type ScreenSummary = Pick<Display, 'width' | 'height' | 'primary' | 'pathType' | 'refreshHz'>
export type Destination = {
  origin: string
  id: string
  pin: string
  fingerprint: string
  remember?: boolean
  pairId?: string
}
export type PairSummary = {
  id: string
  role: 'host' | 'viewer'
  name: string
  expires: number
  created: number
  origin?: string
  hostId?: string
  fingerprint?: string
}
export type Device = {
  label: string
  origin: string
  id: string
  fingerprint: string
  last: number
  favorite: boolean
  mac?: string
  broadcast?: string
  group?: string
  profile?: DeviceProfile
}
export type Activity = {
  id: string
  time: number
  name: string
  kind: 'host' | 'viewer' | 'denied' | 'file' | 'wake' | 'event'
  text: string
  seconds?: number
}
export type OwnerEvent =
  | { type: 'share'; state: ShareState }
  | { type: 'host'; event: ServerMessage }
  | { type: 'viewer'; event: ServerMessage }
  | { type: 'lock'; locked: boolean }
  | { type: 'suspend'; reason?: 'unresponsive' | 'unknown-session' }
  | { type: 'launch' }
  | { type: 'error'; message: string }
  | { type: 'local'; action: 'stop' | 'pause' | 'mute' | 'focus' }
export const coverOptions = z.strictObject({
  note: z
    .string()
    .trim()
    .max(48)
    .regex(/^[^\x00-\x1f\x7f\u2028-\u202e\u2066-\u2069]*$/),
  minutes: z.union([
    z.literal(0),
    z.literal(1),
    z.literal(5),
    z.literal(10),
    z.literal(30),
    z.literal(60),
  ]),
})
export type CoverOptions = z.infer<typeof coverOptions>
export type StartShare = { route: 'lan' | 'relay' | 'mobile' | 'mobile-web' }
export type Approval = {
  id: string
  grants: Grant
  displays: string[]
  selected: string
  grid?: boolean
  travelMinutes?: import('./travel').TravelMinutes
  keepAwake?: boolean
  remember?: boolean
  board?: import('./board').BoardPage[]
}
export type HostCommand =
  | { type: 'decide'; approval: Approval }
  | { type: 'decline'; id: string }
  | { type: 'stop'; id: string }
  | { type: 'pause'; id: string; paused: boolean }
  | { type: 'screen'; id: string; selected: string }
  | { type: 'grant'; id: string; grants: Grant }
  | { type: 'signal'; id: string; signal: RtcSignal }
export type SaveChoice = { id: string; name: string; size: number; sample?: string }
export type DesktopApi = {
  companion?: (action: import('./companion').Action) => Promise<import('./companion').Status>
  boot: () => Promise<LocalInfo>
  platform: string
  requestMacInput: () => Promise<boolean>
  takeLaunch: () => Promise<LaunchRequest | undefined>
  configure: (settings: Settings) => Promise<Settings>
  showPhoneKit: (edition: 'standard' | 'private') => Promise<void>
  setupServer: (domain: string, web: boolean) => Promise<import('./setup').SetupDraft | null>
  saveBook: (book: ConnectionBook) => Promise<void>
  pairs: (forget?: string) => Promise<PairSummary[]>
  checkRelay: (origin: string, proxy: string) => Promise<{ duration: number; viaProxy: boolean }>
  webLink: () => Promise<{ url: string; expires: number }>
  share: (mode: StartShare | 'off' | 'refresh' | 'arm-login' | 'disarm-login') => Promise<ShareState>
  mobile: (
    action: 'login' | 'download' | 'forget' | 'manage' | 'terms' | 'dns' | 'issue',
  ) => Promise<void>
  displays: (windows: boolean) => Promise<Display[]>
  screenInfo: () => Promise<ScreenSummary[]>
  viewerScreen: () => Promise<string | undefined>
  host: (action: HostCommand) => Promise<void>
  prepareCapture: (sessionId: string, displayId: string, audio: boolean) => Promise<void>
  layer: (sessionId: string, mode: LayerMode, options?: CoverOptions) => Promise<void>
  mark: (sessionId: string, drawing: Drawing | null) => void
  inputCheck: (sessionId: string, epoch: number) => Promise<boolean>
  screenTool: import('./desktop-tools').DeskApi
  input: (sessionId: string, event: RemoteInput, epoch?: number) => void
  dial: (dest: Destination, request: Join) => Promise<void>
  send: (message: ClientMessage) => void
  events: (callback: (event: OwnerEvent) => void) => () => void
  clipboard: (write?: string) => Promise<string>
  clipImage: (session: string) => Promise<Uint8Array>
  split: (session: string, slot: number, key: string, show: boolean) => Promise<void>
  movieOpen: (session: string) => Promise<string | undefined>
  movieAppend: (session: string, key: string, offset: number, data: Uint8Array) => Promise<number>
  movieEnd: (key: string) => Promise<number>
  wake: (mac: string, broadcast: string) => Promise<void>
  travelWake: (
    command: import('./away-wake').TravelWakeCommand,
  ) => Promise<import('./away-wake').TravelWakeResult>
  assistWake: (
    session: string,
    epoch: number | undefined,
    origin: string,
    device: string,
    until: number,
  ) => Promise<'sent' | 'simulated' | 'declined'>
  nearby: () => Promise<Nearby[]>
  changeLock: (oldPin: string, nextPin: string) => Promise<boolean>
  rotateIdentity: (approvedId: string, pin: string) => Promise<void>
  customCode: (pin: string, newCode: string) => Promise<void>
  lock: (unlock?: string) => Promise<boolean>
  compact: (session: string, ratio: number | null) => Promise<void>
  window: (
    action: 'close' | 'maximize' | 'minimize' | 'float' | 'fullscreen' | 'focus' | 'resetView',
  ) => Promise<boolean>
  receive: (choice: SaveChoice) => Promise<{ offset: number } | null>
  receiveGroup: (
    items: import('./protocol').FileMeta[],
    resume: boolean,
  ) => Promise<import('./receive').GroupReservation | null>
  transferCache: (clear?: boolean) => Promise<{ count: number; bytes: number }>
  save: (id: string, offset: number, bytes: Uint8Array) => Promise<void>
  finish: (id: string, done: boolean, hash?: string, interrupted?: boolean) => Promise<void>
  bar: (
    model: { paused: boolean; control: boolean; recording: boolean; name: string; mic: boolean } | null,
  ) => void
  testOnly?: boolean
  appFrameOnly?: boolean
}
declare global {
  interface Window {
    star?: DesktopApi
  }
}
export type Role = 'host' | 'viewer'
export type LinkState = { role: Role; info: StartInfo }
// A browser site is a fully qualified machine name. It never uses the
// IP-only certificate exception or a custom trust store.
const meshLabel = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/
export function isMeshName(host: string) {
  const parts = host.split('.')
  return (
    parts.length === 4 &&
    parts[2] === 'ts' &&
    parts[3] === 'net' &&
    meshLabel.test(parts[0]) &&
    meshLabel.test(parts[1])
  )
}
export function isBrowserOrigin(origin: string) {
  try {
    const site = new URL(origin)
    return (
      site.origin === origin &&
      site.protocol === 'https:' &&
      site.port === '43826' &&
      isMeshName(site.hostname)
    )
  } catch {
    return false
  }
}
export function isMeshIp(host: string) {
  if (!/^100\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return false
  const [, b, c, d] = host.split('.').map(Number)
  return b >= 64 && b < 128 && c <= 255 && d <= 255 && host === [100, b, c, d].join('.')
}
export function isLocalIp(host: string) {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return false
  const [a, b, c, d] = host.split('.').map(Number)
  if ([a, b, c, d].some((v) => v > 255) || (d === 255 && !isMeshIp(host))) return false
  return (
    a === 10 ||
    a === 127 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 100 && b >= 64 && b < 128)
  )
}
export function validateOrigin(input: string) {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw Error('请检查地址格式')
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    !url.hostname
  )
    throw Error('请使用 HTTPS 根地址，不含路径、用户名或参数')
  return url.origin
}
export function parseDestination(raw: string, defaultRelay = ''): Destination {
  const value = raw.trim().replace(/\s/g, '')
  if (!value || value.length > 1024) throw Error('请输入邀请链接、局域网地址或设备码')
  if (DEVICE_ID.test(value)) {
    if (!defaultRelay) throw Error('仅用设备码连接需要先设置中继地址。局域网请粘贴邀请链接或输入 IP。')
    return { origin: validateOrigin(defaultRelay), id: value, pin: '', fingerprint: '' }
  }
  let url: URL
  try {
    url = new URL(value.includes('://') ? value : 'https://' + value)
  } catch {
    throw Error('地址无效，请粘贴完整邀请链接')
  }
  const params = new URLSearchParams(url.hash.slice(1))
  url.hash = ''
  if (!value.includes('://') && !url.port && isLocalIp(url.hostname)) url.port = String(PORT)
  const origin = validateOrigin(url.toString())
  const id = params.get('id') || '',
    pin = params.get('key') || '',
    fingerprint = (params.get('fp') || '').toLowerCase()
  if (id && !DEVICE_ID.test(id)) throw Error('邀请中的设备码无效')
  if (pin && !SECRET.test(pin) && !SHORT_CODE.test(pin)) throw Error('邀请中的凭证无效')
  if (fingerprint && !FINGERPRINT.test(fingerprint)) throw Error('证书指纹格式无效')
  return { origin, id, pin, fingerprint }
}
export function inviteUrl(address: string, id: string, secret: string, fingerprint: string) {
  const params = new URLSearchParams({ id })
  if (secret) params.set('key', secret)
  if (fingerprint) params.set('fp', fingerprint)
  return address + '/#' + params.toString()
}
