import { isBrowserOrigin, isLocalIp, isMeshIp, type Destination } from '../shared/config'
import { wakeAddress, wakeMac } from '../shared/lan-wake'
import { parseScreen, type ScreenPixels } from '../shared/screen-pixels'
import { ReturnIssue } from '../shared/travel'
import { firstDial, type DialPurpose } from './first-dial'
import { HandoverWatch, parsePhoneRoute, type PhoneRoute } from './network-route'
import type { ViewerWire, WireListener } from '../shared/link'
import { safeName } from '../shared/files'
import { parseNearby, type NearbyComputer } from '../shared/nearby'

export const pocket =
  typeof window !== 'undefined' &&
  typeof document !== 'undefined' &&
  location.href === 'https://appassets.androidplatform.net/site/index.html' &&
  !!document.querySelector('meta[name="starferry-native"][content="android"]')
type Packet = { type: string; id?: string; message?: string; raw?: string; offset?: number }
type Event =
  | { type: 'notice' | 'invite'; text: string }
  | { type: 'back' | 'hidden' | 'exit' }
  | { type: 'route'; handover?: boolean }
export const phoneStates = [
  'off',
  'saved',
  'starting',
  'login',
  'approval',
  'online',
  'stopping',
  'ending',
  'cleared',
  'failed',
  'revoked',
  'timeout',
  'logout-failed',
  'clear-failed',
] as const
export type PrivateState = (typeof phoneStates)[number]
export type PrivateAction = 'start' | 'browser' | 'stop' | 'logout' | 'forget'
let localState: PrivateState | undefined
export const privateState = () => localState
// A random, local-only generation marker. Never send it over a connection.
let generation: string | undefined
// Invalidate an outstanding consent even if a logout, renewed login or
// route switch occurs between two retry attempts within the same process.
let identityEpoch = 0
export const privateScope = () => generation
// A scope identifies one native installation of a private node. A real
// replacement is irreversible. A delayed "saved" report must not undo it
// while the visit store is still reading, even if the UI skipped a render.
let visitScope: string | undefined,
  visitRevision = 0
const retiredScopes = new Set<string>()
export const privateVisitRevision = () => (scopeRetired(generation) ? -1 : visitRevision)
export const scopeRetired = (scope?: string) => !!scope && retiredScopes.has(scope)
function noteVisitScope(state: PrivateState, scope?: string) {
  if (state === 'off' || state === 'cleared') scope = undefined
  else if (!scope) return // A transient state may omit the marker.
  if (scope === visitScope || scopeRetired(scope)) return
  if (visitScope) retiredScopes.add(visitScope)
  visitScope = scope
  visitRevision++
}
export function bundledRoute(state = localState) {
  if (state === undefined || state === 'off' || state === 'saved' || state === 'cleared')
    return 'system'
  return state === 'online' ? 'internal' : 'waiting'
}
export const observePrivate = (changed: () => void) => {
  window.addEventListener('star-private-state', changed)
  return () => window.removeEventListener('star-private-state', changed)
}
export function privateAction(command: PrivateAction) {
  if (port && localState && !active) post({ type: 'private-action', command })
}
let route: PhoneRoute | undefined, physical: PhoneRoute | undefined
// Only a loss of a previously usable route can hold a dial. An absent or
// unsupported observer must not prevent the first connection on a device.
const missingUntil = { system: 0, internal: 0 }
const physicalChanges = new HandoverWatch(),
  systemChanges = new HandoverWatch()
const routeEvent = (internal: boolean) => (internal ? 'star-pocket-private-route' : 'star-pocket-route')
export const pocketRoute = (internal = false) => (internal ? physical : route)
export const observeRoute = (changed: () => void, internal = false) => {
  const event = routeEvent(internal)
  window.addEventListener(event, changed)
  return () => window.removeEventListener(event, changed)
}
let port: MessagePort | undefined
let listener: ((event: Event) => void) | undefined
let deferred: Event | undefined
let active: { id: string; link: WireListener; internal: boolean; mobile: boolean } | undefined
const requests = new Map<string, (m: Packet) => void>()
let busy = false
let softwareDisplay = false
export function pocketSoftwareDisplay() {
  return pocket && softwareDisplay
}
let television = false
let appHidden = false
export function pocketTV() {
  return television
}
const notify = (event: Event) => {
  if (listener) listener(event)
  else if (event.type === 'invite') deferred = event
}
function post(packet: object) {
  if (!port) throw Error('应用连接组件未就绪，请稍候再试')
  port.postMessage(JSON.stringify(packet))
}
export type ReleaseNotice = {
  automatic: boolean
  busy: boolean
  notifications: boolean
  checked: number
  message: string
  current: string
  version?: string
  bytes?: number
}
let releaseNotice: ReleaseNotice | undefined
export const getReleaseNotice = () => releaseNotice
export function watchRelease(callback: () => void) {
  window.addEventListener('star-release-state', callback)
  return () => window.removeEventListener('star-release-state', callback)
}
export function releaseAction(action: 'check' | 'install' | 'auto-on' | 'auto-off' | 'notifications') {
  if (port) post({ type: 'release-action', action })
}
export function pocketReady() {
  return !!port
}
export function pocketListen(fn: (event: Event) => void) {
  listener = fn
  if (deferred) {
    const event = deferred
    deferred = undefined
    fn(event)
  }
  return () => {
    if (listener === fn) listener = undefined
  }
}
export function pocketView(
  mode:
    | 'awake'
    | 'landscape'
    | 'fullscreen'
    | 'session'
    | 'exit'
    | 'camera'
    | 'tap'
    | 'open-mesh'
    | 'get-mesh',
  value: boolean,
) {
  if (port) post({ type: mode, value })
}
function receive(e: MessageEvent) {
  if (typeof e.data !== 'string' || e.data.length > 220000) return
  let item: Packet
  try {
    item = JSON.parse(e.data)
  } catch {
    return
  }
  if (!item || typeof item !== 'object') return
  const { type, id, raw, message } = item
  if (type === 'private-state') {
    if (typeof raw !== 'string' || !phoneStates.includes(raw as PrivateState)) return
    const scope = typeof id === 'string' && /^[a-f0-9]{32}$/.test(id) ? id : undefined
    if (raw === 'online' && !scope) return
    if (localState === raw && generation === scope) return
    const sameScope = !!scope && generation === scope
    const transient =
      (localState === 'online' || localState === 'starting') &&
      (raw === 'online' || raw === 'starting') &&
      sameScope
    if (!transient) identityEpoch++
    noteVisitScope(raw as PrivateState, scope)
    generation = scope
    const before = localState
    localState = raw as PrivateState
    window.dispatchEvent(new Event('star-private-state'))
    if (localState === 'online' && before !== undefined) notify({ type: 'route' })
    return
  }
  if (type === 'route' || type === 'private-route') {
    const internal = type === 'private-route'
    const value = parsePhoneRoute(raw)
    if (value) {
      if (!internal || !value.vpn) {
        const key = internal ? 'internal' : 'system'
        const previous = pocketRoute(internal)
        if (value.active && value.validated) missingUntil[key] = 0
        else if (!value.active && previous?.active && previous.validated)
          missingUntil[key] = Date.now() + 9000
      }
      if (internal) physical = value.vpn ? undefined : value
      else route = value
      window.dispatchEvent(new Event(routeEvent(internal)))
      if (internal && value.vpn) return
      const switched = (internal ? physicalChanges : systemChanges).note(value)
      if (
        value.active &&
        (active ? active.internal === internal : !internal || bundledRoute() === 'internal')
      ) {
        const handover = !!(switched && active?.mobile && active.internal === internal && !appHidden)
        notify({ type: 'route', handover })
      }
    }
    return
  }
  if (type === 'visible') {
    appHidden = false
    window.dispatchEvent(new Event('star-pocket-visible'))
    notify({ type: 'route' })
    return
  }
  if (type === 'release-state' && raw && raw.length < 2048) {
    try {
      const data = JSON.parse(raw)
      if (
        typeof data?.current !== 'string' ||
        typeof data?.automatic !== 'boolean' ||
        typeof data?.message !== 'string'
      )
        return
      releaseNotice = data
      window.dispatchEvent(new Event('star-release-state'))
    } catch {}
    return
  }
  if (type === 'software-display') {
    softwareDisplay = true
    return
  }
  if (type === 'television') {
    television = true
    window.dispatchEvent(new Event('star-pocket-television'))
    return
  }
  if (type === 'hidden' || type === 'back' || type === 'exit') {
    if (type === 'hidden') appHidden = true
    notify({ type })
    return
  }
  if (type === 'invite' && typeof raw === 'string' && raw.length <= 1024) {
    notify({ type, text: raw })
    return
  }
  if (type === 'notice' && typeof message === 'string') {
    notify({ type, text: message.slice(0, 200) })
    return
  }
  if (!id || typeof id !== 'string') return
  const response = requests.get(id)
  if (response) {
    response(item)
    return
  }
  if (active?.id !== id) return
  const { link } = active
  if (type === 'open') link.opened()
  if (type === 'data' && typeof raw === 'string') link.message(raw)
  if (type === 'closed' || type === 'fail') {
    active = undefined
    const reason = typeof message === 'string' ? message.slice(0, 200) : '连接已断开'
    if (type === 'fail') link.fail(reason)
    else link.closed(reason)
  }
}
if (pocket) {
  window.addEventListener('message', (event) => {
    // Native delivers one port to the exact, app-owned top-level origin.
    if (
      port ||
      event.data !== 'starferry-pocket-v1' ||
      event.ports.length !== 1 ||
      (event.source && event.source !== window) ||
      window.top !== window
    )
      return
    port = event.ports[0]
    port.onmessage = receive
    post({ type: 'ready' })
    window.dispatchEvent(new Event('star-pocket-ready'))
  })
  window.addEventListener('pagehide', () => {
    active = undefined
    deferred = undefined
    for (const release of requests.values()) release({ type: 'cancelled' })
    if (port) {
      post({ type: 'dispose' })
      port.close()
      port = undefined
    }
  })
}
export async function localPixels() {
  if (document.hidden) return
  if (window.star?.viewerScreen) return parseScreen(await window.star.viewerScreen())
  if (!pocket || !port || appHidden) return
  return new Promise<ScreenPixels | undefined>((resolve) => {
    const id = crypto.randomUUID()
    const close = (result?: ScreenPixels) => {
      clearTimeout(timer)
      requests.delete(id)
      resolve(result)
    }
    const timer = setTimeout(() => close(), 1200)
    requests.set(id, (message) =>
      close(message.type === 'screen-mode' ? parseScreen(message.raw) : undefined),
    )
    try {
      post({ type: 'screen-mode', id })
    } catch {
      close()
    }
  })
}
export function pocketWake(origin: string, value: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const address = wakeAddress(origin),
      mac = wakeMac(value)
    if (!address || !mac || active || appHidden || document.hidden)
      return reject(Error('请在手机前台核对收藏设备的局域网地址和网卡'))
    const id = crypto.randomUUID()
    const timer = setTimeout(() => {
      requests.delete(id)
      reject(Error('唤醒确认已超时，请重试'))
    }, 35000)
    requests.set(id, (response) => {
      clearTimeout(timer)
      requests.delete(id)
      if (response.type === 'wake-sent') resolve(true)
      else if (response.type === 'wake-cancelled' || response.type === 'cancelled') resolve(false)
      else reject(Error(response.message || '请检查手机的 Wi-Fi 和本地网络权限'))
    })
    try {
      post({ type: 'local-wake', id, address, mac })
    } catch (e) {
      clearTimeout(timer)
      requests.delete(id)
      reject(e)
    }
  })
}
export function pocketNearby(): Promise<NearbyComputer[]> {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID()
    const timer = setTimeout(() => {
      requests.delete(id)
      reject(Error('查找超时，请检查本机网络'))
    }, 6000)
    requests.set(id, (m) => {
      clearTimeout(timer)
      requests.delete(id)
      if (m.type !== 'nearby-results' || typeof m.raw !== 'string')
        return reject(Error(m.message || '查找已取消'))
      try {
        resolve(parseNearby(m.raw))
      } catch (e) {
        reject(e)
      }
    })
    try {
      post({ type: 'nearby', id })
    } catch (e) {
      clearTimeout(timer)
      requests.delete(id)
      reject(e)
    }
  })
}
type PairTarget = Pick<Destination, 'origin' | 'fingerprint' | 'id'>
export function pocketPair(
  action: 'pair-check' | 'pair-forget' | 'pair-clear',
  dest?: PairTarget,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID()
    const timeout = setTimeout(() => {
      requests.delete(id)
      reject(Error('查询配对超时，请稍后重试'))
    }, 10000)
    requests.set(id, (item) => {
      clearTimeout(timeout)
      requests.delete(id)
      if (item.type === 'pair-status' && Number.isSafeInteger(item.offset) && item.offset! >= 0)
        resolve(item.offset!)
      else reject(Error(item.message || '配对信息不可用'))
    })
    try {
      post({ id, type: action, origin: dest?.origin, fp: dest?.fingerprint, target: dest?.id })
    } catch (e) {
      clearTimeout(timeout)
      requests.delete(id)
      reject(e)
    }
  })
}
type PairMode = 'request' | 'paired' | 'none'
const isPrivateSite = (origin: string) => isBrowserOrigin(origin) || isMeshIp(new URL(origin).hostname)

// No new network action here: an already authenticated node can briefly
// report STARTING while the proof is being read or signed.
export function waitForPrivateProof(scope: string, signal: AbortSignal, budget: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (error?: Error) => {
      clearTimeout(timer)
      off()
      signal.removeEventListener('abort', cancel)
      window.removeEventListener('star-pocket-hidden', cancel)
      document.removeEventListener('visibilitychange', check)
      if (error) reject(error)
      else resolve()
    }
    const cancel = () => done(new ReturnIssue('hidden'))
    const check = () => {
      if (signal.aborted || document.hidden || appHidden) return cancel()
      if (!scope || scope !== privateScope() || (localState !== 'online' && localState !== 'starting'))
        return done(Error('原手机身份已改变'))
      if (budget <= 0) return done(new ReturnIssue('route'))
      if (localState === 'online') done()
    }
    const off = observePrivate(check)
    const timer = setTimeout(() => done(new ReturnIssue('route')), Math.max(0, budget))
    signal.addEventListener('abort', cancel, { once: true })
    window.addEventListener('star-pocket-hidden', cancel)
    document.addEventListener('visibilitychange', check)
    check()
  })
}

// Called only by the explicit "connect and rejoin" action. Never change
// accounts, open a browser or start a viewer in response to app launch.
export function connectForReturn(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const scope = privateScope()
    if (
      !port ||
      active ||
      !scope ||
      localState !== 'saved' ||
      signal.aborted ||
      appHidden ||
      document.hidden
    )
      return reject(Error('请在星渡前台连接原内置专网'))
    const done = (message?: string) => {
      clearTimeout(timer)
      off()
      signal.removeEventListener('abort', cancel)
      window.removeEventListener('star-pocket-hidden', cancel)
      document.removeEventListener('visibilitychange', check)
      if (message) reject(Error(message))
      else resolve()
    }
    const cancel = () => done('已停止本次重连')
    const check = () => {
      if (signal.aborted || document.hidden || appHidden || active) return cancel()
      if (privateScope() !== scope) return done('手机身份已更改，请重新申请外出访问')
      if (localState === 'online') return done()
      if (localState === 'starting') return
      if (localState === 'login' || localState === 'approval')
        return done('请先完成专网登录或设备批准，再重新连接')
      done('暂时无法接入内置专网，请检查手机网络后重试')
    }
    const off = observePrivate(check)
    const timer = setTimeout(() => done('接入内置专网超时，请检查手机网络后重试'), 20000)
    signal.addEventListener('abort', cancel, { once: true })
    window.addEventListener('star-pocket-hidden', cancel)
    document.addEventListener('visibilitychange', check)
    privateAction('start')
  })
}

// The application can temporarily leave the foreground during a network
// change. Do not start a socket in the background, or misinterpret a
// transient node restart as an identity change. The caller owns the absolute
// deadline and closes this object even when the route never becomes ready.
function gatedPhoneWire(
  dest: PairTarget,
  link: WireListener,
  action: PairMode,
  initial: boolean,
  routeKind: 'internal' | 'system',
  sameIdentity: () => boolean,
  ready: () => boolean,
): ViewerWire {
  let wire: ViewerWire | undefined,
    stopped = false,
    opened = false
  let wake: ReturnType<typeof setTimeout> | undefined
  const close = () => {
    if (stopped) return
    stopped = true
    clearTimeout(wake)
    offRoute()
    window.removeEventListener('star-private-state', check)
    window.removeEventListener('star-pocket-visible', check)
    document.removeEventListener('visibilitychange', check)
    wire?.close()
    wire = undefined
  }
  const end = (permanent: boolean, message: string) => {
    if (stopped) return
    close()
    if (permanent) link.fail(message)
    else link.closed(message)
  }
  const hidden = () => appHidden || document.hidden
  const check = () => {
    if (stopped) return
    if (!sameIdentity()) return end(true, '专网连接方式已改变，请重新确认手机身份')
    const left = missingUntil[routeKind] - Date.now()
    const lost = left > 0 && left <= 9000
    if (wire) {
      // Ignore a late 'open' from a dead route even if native close has
      // not arrived yet. Leave an established link to its heartbeat.
      if (!opened && lost) end(false, '手机网络已中断，正在等待恢复')
      return
    }
    if (hidden()) {
      if (initial) end(true, '请回到应用前台后连接')
      return
    }
    if (!ready()) return
    // Do not spend all three pre-open attempts while Android is switching
    // transports. A missed callback cannot hold the original deadline open.
    clearTimeout(wake)
    if (lost) {
      wake = setTimeout(check, left)
      return
    }
    try {
      wire = pocketWire(
        dest,
        {
          opened() {
            if (stopped || opened) return
            if (!sameIdentity()) return end(true, '手机身份已改变，请重新连接')
            if (hidden() || !ready()) return end(false, '手机专网正在恢复')
            opened = true
            link.opened()
          },
          message: (s) => {
            if (!stopped && opened) link.message(s)
          },
          closed: (s) => end(false, s),
          fail: (s) => end(true, s),
        },
        action,
      )
    } catch {
      end(true, '无法启动手机连接，请重新打开应用')
    }
  }
  const offRoute = observeRoute(check, routeKind === 'internal')
  window.addEventListener('star-private-state', check)
  window.addEventListener('star-pocket-visible', check)
  document.addEventListener('visibilitychange', check)
  queueMicrotask(check)
  return {
    close,
    send: (s) => {
      if (!stopped && opened) wire?.send(s)
    },
  }
}
// One factory per consent action. A resume opens a new authenticated socket
// without asking the vault for a pairing secret a second time.
export function pocketDialer(
  dest: PairTarget,
  pair: PairMode,
  until: number,
  retrying: (attempt: number) => void,
  purpose: DialPurpose = 'connect',
) {
  const mobile = isPrivateSite(dest.origin)
  const path = bundledRoute(),
    scope = privateScope(),
    boundEpoch = identityEpoch
  const sameIdentity = () =>
    boundEpoch === identityEpoch &&
    (path === 'internal'
      ? !!scope &&
        scope === privateScope() &&
        (privateState() === 'online' || privateState() === 'starting')
      : path === 'system' && bundledRoute() === 'system')
  const routeKind = path === 'internal' ? 'internal' : 'system'
  const ready = () => path === bundledRoute() && sameIdentity()
  let first = true
  return (link: WireListener): ViewerWire => {
    const initial = first
    first = false
    const action = initial ? pair : 'none'
    if (!mobile) return pocketWire(dest, link, action)
    if (initial)
      return firstDial(
        link,
        (events) => gatedPhoneWire(dest, events, action, true, routeKind, sameIdentity, ready),
        until,
        () => !appHidden && !document.hidden && sameIdentity(),
        retrying,
        action === 'none' ? purpose : 'connect',
      )
    return gatedPhoneWire(dest, link, 'none', false, routeKind, sameIdentity, ready)
  }
}
export function pocketWire(dest: PairTarget, link: WireListener, pair: PairMode = 'none'): ViewerWire {
  if (!pocket || !port) throw Error('应用连接组件未就绪')
  const id = crypto.randomUUID()
  if (active) post({ type: 'close', id: active.id })
  const privateTarget = isPrivateSite(dest.origin)
  const internal = privateTarget && bundledRoute() !== 'system'
  active = { id, link, internal, mobile: privateTarget }
  post({
    type: 'open',
    id,
    origin: dest.origin,
    fp: dest.fingerprint,
    target: dest.id,
    pair,
    ...(internal ? { internal: true } : {}),
  })
  return {
    send: (raw) => {
      if (active?.id === id) post({ type: 'send', id, raw })
    },
    close: () => {
      if (active?.id === id) {
        active = undefined
        post({ type: 'close', id })
      }
    },
  }
}

// A manual reachability check stops at the authenticated WSS upgrade. It
// never sends an invite, recovery key, device pass, or application data.
export function checkPhonePath(dest: PairTarget, signal: AbortSignal) {
  return new Promise<number>((resolve, reject) => {
    const target = new URL(dest.origin)
    if (
      !pocket ||
      !port ||
      active ||
      signal.aborted ||
      target.protocol !== 'https:' ||
      target.origin !== dest.origin ||
      !(isBrowserOrigin(dest.origin)
        ? !dest.fingerprint
        : isLocalIp(target.hostname) && /^[a-f0-9]{64}$/.test(dest.fingerprint))
    )
      throw Error('请先载入有效邀请，并确认没有其他连接')
    let done = false,
      wire: ViewerWire | undefined
    const at = performance.now()
    const finish = (error?: string) => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      wire?.close()
      if (error) reject(Error(error))
      else resolve(Math.max(1, Math.round(performance.now() - at)))
    }
    const cancel = () => finish('已取消测试')
    const timer = setTimeout(() => finish('测试超时，请检查网络及共享状态'), 13000)
    signal.addEventListener('abort', cancel, { once: true })
    try {
      wire = pocketWire(
        { origin: dest.origin, id: dest.id, fingerprint: dest.fingerprint },
        {
          opened: () => finish(),
          message: () => finish('未收到连接确认'),
          closed: finish,
          fail: finish,
        },
      )
    } catch {
      finish('无法开始连接测试')
    }
  })
}
const CHUNK = 48 * 1024
function documentStep(
  id: string,
  packet: object,
  expected: number,
  timeout: number,
  progress?: (n: number) => void,
) {
  return new Promise<void>((resolve, reject) => {
    const expire = () => complete(Error('保存超时，请检查所选存储位置'))
    let timer = setTimeout(expire, timeout),
      last = -1
    function complete(problem?: Error) {
      clearTimeout(timer)
      requests.delete(id)
      if (problem) reject(problem)
      else resolve()
    }
    requests.set(id, (m) => {
      if (
        m.type === 'progress' &&
        progress &&
        m.offset != null &&
        Number.isSafeInteger(m.offset) &&
        m.offset > last &&
        m.offset <= expected
      ) {
        clearTimeout(timer)
        timer = setTimeout(expire, 60000)
        last = m.offset
        progress(last)
        return
      }
      if (m.type === 'saved' && m.offset === expected) complete()
      else if (m.type === 'cancelled') complete(new DOMException('已取消保存', 'AbortError'))
      else complete(Error(m.message || '文件保存失败，请检查剩余空间'))
    })
    try {
      post({ ...packet, id })
    } catch {
      complete(Error('安卓文件通道已关闭'))
    }
  })
}
export function cacheStep(packet: object, expected: number) {
  return documentStep(crypto.randomUUID(), packet, expected, 30000)
}
export function dropCache(key: string) {
  try {
    if (port) post({ id: crypto.randomUUID(), type: 'drop', key })
  } catch {
    /* Activity cleanup also discards the cache. */
  }
}
export function toBase64(data: ArrayBuffer | Uint8Array) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  let encoded = ''
  for (let n = 0; n < bytes.length; n += 8192)
    encoded += String.fromCharCode(...bytes.subarray(n, n + 8192))
  return btoa(encoded)
}
/** Each save uses an explicit system create-document prompt. There are no remote paths. */
export async function savePocket(data: string | Blob, name: string) {
  if (busy) {
    notify({ type: 'notice', text: '请先完成上一项保存' })
    return false
  }
  busy = true
  const id = crypto.randomUUID()
  try {
    if (typeof data === 'string' && !data.startsWith('blob:' + location.origin + '/'))
      throw Error('本页文件已移除')
    const blob = typeof data === 'string' ? await (await fetch(data)).blob() : data
    if (blob.size > 300 * 1024 * 1024) throw Error('文件超过安卓端单次导出上限')
    await documentStep(id, { type: 'create', name: safeName(name), size: blob.size }, 0, 180000)
    for (let offset = 0; offset < blob.size; offset += CHUNK) {
      const bytes = await blob.slice(offset, offset + CHUNK).arrayBuffer()
      await documentStep(
        id,
        { type: 'write', offset, raw: toBase64(bytes) },
        offset + bytes.byteLength,
        20000,
      )
    }
    await documentStep(id, { type: 'finish', offset: blob.size }, blob.size, 30000)
    notify({ type: 'notice', text: '已保存到所选位置' })
    return true
  } catch (e) {
    try {
      if (port) post({ type: 'abort', id })
    } catch {
      /* closing */
    }
    if (!(e instanceof DOMException && e.name === 'AbortError'))
      notify({ type: 'notice', text: e instanceof Error ? e.message : '文件保存失败' })
    return false
  } finally {
    busy = false
  }
}

type ExportState = { key: string; position: number; size: number }
const listeners = new Set<() => void>()
let transfer: ExportState | undefined
let exportId = ''
function exporting(state?: ExportState) {
  transfer = state
  listeners.forEach((fn) => fn())
}
export const pocketExport = {
  snapshot: () => transfer,
  subscribe: (fn: () => void) => {
    listeners.add(fn)
    return () => {
      listeners.delete(fn)
    }
  },
  cancel: () => {
    if (exportId) requests.get(exportId)?.({ type: 'cancelled' })
  },
}
export async function exportPocket(key: string, name: string, size: number) {
  if (busy) {
    notify({ type: 'notice', text: '请先完成上一项保存' })
    return false
  }
  const id = crypto.randomUUID()
  busy = true
  exportId = id
  exporting({ key, position: 0, size })
  try {
    await documentStep(
      id,
      { type: 'export', key, name: safeName(name), size },
      size,
      180000,
      (position) => exporting({ key, position, size }),
    )
    notify({ type: 'notice', text: '已保存到所选位置' })
    return true
  } catch (e) {
    try {
      if (port) post({ type: 'abort', id })
    } catch {
      /* closing */
    }
    if (!(e instanceof DOMException && e.name === 'AbortError'))
      notify({ type: 'notice', text: e instanceof Error ? e.message : '文件保存失败' })
    else if (transfer && transfer.position)
      notify({ type: 'notice', text: '已取消，请清理所选位置中未保存完整的文件' })
    return false
  } finally {
    exportId = ''
    busy = false
    exporting()
  }
}
