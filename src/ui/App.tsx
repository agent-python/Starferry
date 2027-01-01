import { WebInbox } from './WebInbox'
import { browserDialer } from '../client/browser-dial'
import { avcEncodeSupport, avcDecodeSupport } from '../client/avc'
import { connectHelp, type ConnectHelp } from '../client/connect-help'
import { ConnectionHelp } from './ConnectionHelp'
import { Pocket, pocketFavorite, rememberApproved, changePocketProfile, type Favorite } from './Pocket'
import { inbox } from '../client/inbox'
import {
  bundledRoute,
  pocket,
  pocketDialer,
  pocketListen,
  pocketSoftwareDisplay,
  pocketView,
  pocketTV,
} from '../client/pocket'
import { PocketNearby } from './PocketNearby'
import { invitationText } from '../client/invite-image'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Clock3, LoaderCircle, LockKeyhole, ShieldCheck, Tv } from 'lucide-react'
import {
  PROTOCOL,
  SECRET,
  SHORT_CODE,
  duration,
  emptyShare,
  formatId,
  intentText,
  type ClientMessage,
  type Intent,
  type Join,
  type ServerMessage,
  type StartInfo,
} from '../shared/protocol'
import {
  defaults,
  isBrowserOrigin,
  parseDestination,
  mobileSessionSettings,
  webPrefs,
  type Activity,
  type Destination,
  type Device,
  type LocalInfo,
  type OwnerEvent,
  type Role,
  type Settings,
} from '../shared/config'
import { ViewerLink, canHoldInvitation } from '../shared/link'
import { enrollPhone, answerChallenge, forgetReturn, hasSavedReturn } from '../client/travel'
import { TravelList } from './Travel'
import type { LaunchRequest } from '../shared/launch'
import { bookSchema, findDevice, rememberDevice, type SessionDevice } from '../shared/book'
import { applyProfile } from '../shared/config'
import { RemotePeer } from '../client/peer'
import { desktopSource } from '../client/media'
import { practice, PracticeScreens } from '../client/demo'
import { board } from '../client/board'
import { randomId } from '../client/transfer'
import {
  Brand,
  ClientLock,
  Modal,
  Modes,
  Notice,
  brandName,
  readLocal,
  reason,
  useNow,
  writeLocal,
} from './common'
import { Dashboard, Incoming } from './Dashboard'
import { Session } from './Session'
import { DevicesArt } from './art'
import { InstallShortcut } from './Mobile'
import { WebInvitation } from './WebInvitation'
import { TvJoin } from './Tv'
import { lanDestination, TrustedChoice, RememberToggle } from './PairDevices'

const native = window.star
function readWebInvitation() {
  if (native) return null
  if (pocket) return { origin: '', pin: '', id: '', fingerprint: '' }
  try {
    return parseDestination(location.origin + '/' + location.hash)
  } catch {
    return { origin: location.origin, id: '', pin: '', fingerprint: '' }
  } finally {
    if (location.hash)
      history.replaceState(
        null,
        '',
        location.pathname + (new URLSearchParams(location.search).get('tv') === '1' ? '?tv=1' : ''),
      )
  }
}
const localName = () =>
  /iPhone|iPad/.test(navigator.userAgent)
    ? '我的 iPhone 或 iPad'
    : /Android/.test(navigator.userAgent)
      ? '我的安卓设备'
      : '浏览器'
const browserConfig = (): LocalInfo => ({
  id: '',
  os: 'browser',
  locked: false,
  hasLock: false,
  settings: {
    ...defaults(localName()),
    ...webPrefs(readLocal('web', pocket ? { mobileQuality: 'smooth' } : {})),
  },
  share: emptyShare(),
  interfaces: [],
  version: '1.5.5',
  inputSupported: false,
  audioSupported: true,
  stopKey: '',
})
export type Connect = (dest: Destination, mode: Intent) => void
type Request = {
  dest: Destination
  mode: Intent
  name: string
  returnId?: string
  saveComputer?: boolean
}
type PendingConnection = {
  phase: 'dialing' | 'waiting'
  until: number
  attempt?: number
  recovering?: boolean
  previous?: boolean
}
export type DashboardProps = {
  troubleshooting?: ReactNode
  launch?: LaunchRequest
  info: LocalInfo
  notice: (text: string) => void
  save: (s: Settings) => Promise<boolean>
  update: () => Promise<void>
  connect: Connect
  demo: () => void
  share: (route: 'lan' | 'relay' | 'mobile' | 'mobile-web' | 'off' | 'refresh') => Promise<void>
  devices: Device[]
  onDevices: (list: Device[]) => void
  activity: Activity[]
  onActivity: (list: Activity[]) => void
}
function BrowserJoin({
  troubleshooting,
  info,
  invitation,
  load,
  join: connect,
  notice,
  tv,
}: {
  info: LocalInfo
  invitation: Destination
  load: (dest: Destination) => void
  join: (r: Request) => void
  notice: (msg: string) => void
  tv: () => void
  troubleshooting?: ReactNode
}) {
  const [mode, setMode] = useState<Intent>('control')
  const [name, setName] = useState(info.settings.name)
  const [id, setId] = useState(invitation.id)
  const [code, setCode] = useState(invitation.pin)
  const automatic = !!invitation.pin
  useEffect(() => {
    setId(invitation.id)
    setCode(invitation.pin)
  }, [invitation])
  const submit = () => {
    if (!brandName(name)) return notice('请输入你的设备名称')
    if (id && !/^\d{9}$/.test(id)) return notice('请输入 9 位设备码')
    if (!SHORT_CODE.test(code) && !SECRET.test(code)) return notice('请填写 8 位临时验证码')
    writeLocal('web', webPrefs({ ...info.settings, name: brandName(name) }))
    connect({ dest: { ...invitation, pin: code, id }, mode, name: brandName(name) })
  }
  return (
    <div className="web-join">
      <div className="web-frame">
        <Brand />
        {troubleshooting}
        <WebInbox notice={notice} />
        <TravelList name={info.settings.name} join={connect} notice={notice} />
        <form
          className="join-card card"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <div className="join-hero">
            <div>
              <h1>连接远程设备</h1>
              <p>{id ? '设备码  ' + formatId(id) : '来自 ' + location.host + ' 的邀请'}</p>
            </div>
            <DevicesArt />
          </div>
          <div className="join-content stack">
            <label>
              你的设备名称
              <input
                placeholder="输入用于本机确认的名称"
                maxLength={40}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            {!automatic && (
              <label>
                目标设备码 <small>局域网直连可留空</small>
                <input
                  inputMode="numeric"
                  placeholder="9 位设备码"
                  value={id}
                  onChange={(e) => setId(e.target.value.replace(/\D/g, '').slice(0, 9))}
                />
              </label>
            )}
            <div className="mode-selector">
              连接方式
              <Modes value={mode} onChange={setMode} />
            </div>
            {automatic ? (
              <div className="hint-row">
                <ShieldCheck size={17} />
                已载入一次性邀请
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => load({ ...invitation, pin: '' })}
                >
                  手动填写
                </button>
              </div>
            ) : (
              <>
                <label>
                  临时验证码
                  <input
                    type="password"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    placeholder="8 位临时验证码"
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
                  />
                </label>
                <WebInvitation load={load} />
              </>
            )}
            <button type="submit" className="primary large full">
              申请连接
            </button>
            <p className="note centered">连接需对方确认。只连接你信任的设备。</p>
          </div>
        </form>
        <div className="web-extras">
          <InstallShortcut />
          <button className="text-btn install-link" onClick={tv}>
            <Tv size={16} />
            大屏模式
          </button>
        </div>
      </div>
    </div>
  )
}

function AskPin({
  request,
  onClose,
  join,
}: {
  request: Request
  onClose: () => void
  join: (r: Request) => void
}) {
  const [pin, set] = useState('')
  const [remember, setRemember] = useState(false)
  const local = lanDestination(request.dest)
  return (
    <Modal title="验证远程设备" icon={<LockKeyhole size={21} />} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          if (SHORT_CODE.test(pin))
            join({ ...request, dest: { ...request.dest, pin, remember: local && remember } })
        }}
      >
        <p className="note break">
          {request.dest.id ? formatId(request.dest.id) + ' · ' : ''}
          {request.dest.origin}
        </p>
        {local && <TrustedChoice dest={request.dest} onChoose={(dest) => join({ ...request, dest })} />}
        <label>
          临时验证码
          <input
            type="password"
            className="pin-entry"
            autoFocus
            autoComplete="one-time-code"
            inputMode="numeric"
            value={pin}
            onChange={(e) => set(e.target.value.replace(/\D/g, '').slice(0, 8))}
            placeholder="输入对方的 8 位验证码"
          />
        </label>
        {local && (
          <>
            <p className="note">局域网也可以使用对方设置的 8 位自定义验证码。</p>
            <RememberToggle value={remember} onChange={setRemember} />
          </>
        )}
        <div className="actions">
          <button type="button" className="secondary" onClick={onClose}>
            取消
          </button>
          <button type="submit" disabled={pin.length !== 8} className="primary">
            申请{intentText[request.mode]}
          </button>
        </div>
      </form>
    </Modal>
  )
}
function Waiting({ state, cancel }: { state: PendingConnection; cancel: () => void }) {
  const now = useNow()
  return (
    <Modal title="发起连接" onClose={cancel} plainBackdrop={pocket}>
      <div className="stack center-items">
        <span className="emblem">
          <LoaderCircle size={30} className="spin" />
        </span>
        <h3>
          {state.previous
            ? '等待上次连接结束'
            : state.recovering
              ? '正在恢复原申请'
              : state.phase === 'waiting'
                ? '等待对方确认'
                : '正在连接设备'}
        </h3>
        <p className="note">
          {state.previous ? (
            <>
              <Clock3 size={15} /> 电脑还在检查上次连接，断开后会自动重新验证。剩余{' '}
              {duration((state.until - now) / 1000)}。
            </>
          ) : state.recovering ? (
            <>
              <Clock3 size={15} /> 手机连接暂时中断。正在等待专网恢复，剩余{' '}
              {duration((state.until - now) / 1000)}。不会重新发送验证码。
            </>
          ) : state.phase === 'waiting' ? (
            <>
              <Clock3 size={15} /> 对方有 {duration((state.until - now) / 1000)} 确认本次请求
            </>
          ) : state.attempt ? (
            '正在重新连接手机专网（第 ' + state.attempt + ' 次），将再次核对设备身份。'
          ) : (
            '正在检查网络和设备身份…'
          )}
        </p>
        <button className="secondary full" onClick={cancel}>
          取消连接
        </button>
      </div>
    </Modal>
  )
}
export function App() {
  const [info, setInfo] = useState<LocalInfo | null>(() => (native ? null : browserConfig()))
  const [tv, setTv] = useState(() =>
    pocket ? pocketTV() : !native && new URLSearchParams(location.search).get('tv') === '1',
  )
  useEffect(() => {
    if (!pocket) return
    const start = () => setTv(true)
    if (pocketTV()) start()
    window.addEventListener('star-pocket-television', start)
    return () => window.removeEventListener('star-pocket-television', start)
  }, [])
  const [invitation, setInvitation] = useState(readWebInvitation)
  const [error, setError] = useState('')
  const [toast, notify] = useState('')
  const [problem, setProblem] = useState<ConnectHelp>()
  const troubleshooting = problem ? (
    <ConnectionHelp issue={problem} clear={() => setProblem(undefined)} />
  ) : undefined
  useEffect(() => {
    if (!problem) return
    const dismiss = setTimeout(() => setProblem(undefined), 10 * 60_000)
    return () => clearTimeout(dismiss)
  }, [problem])
  const [devices, setDevices] = useState<Device[]>([])
  const [target, setTarget] = useState<SessionDevice>()
  const [favorite, setFavorite] = useState<Favorite>()
  const [activity, setActivity] = useState<Activity[]>([])
  const loadedBook = useRef(false)
  const lastSavedBook = useRef('')
  const migratingBook = useRef(false)
  const [enterPin, setEnterPin] = useState<Request>()
  const [launch, route] = useState<{ request: LaunchRequest; key: number }>()
  const launchSequence = useRef(0)
  const [pending, setPending] = useState<PendingConnection>()
  const [peer, setPeer] = useState<RemotePeer>()
  const current = useRef<RemotePeer | undefined>(undefined)
  const displayTest = useRef<PracticeScreens | undefined>(undefined)
  const disposePractice = useRef<(() => void) | undefined>(undefined)
  const socket = useRef<ViewerLink | undefined>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const lastDest = useRef<(Destination & { saveComputer?: boolean }) | undefined>(undefined)
  const listener = useRef<(e: OwnerEvent) => void>(() => {})
  const attempt = useRef(0)
  const notice = (text: string) => {
    clearTimeout(timer.current)
    notify(text)
    timer.current = setTimeout(() => notify(''), 4200)
  }
  const log = (entry: Omit<Activity, 'id' | 'time'>) => {
    if (!native || !info?.settings.recordHistory) return
    setActivity((list) => [{ ...entry, id: randomId(), time: Date.now() }, ...list].slice(0, 250))
  }
  const update = async () => {
    if (!native) return
    try {
      const { book, ...local } = await native.boot()
      if (local.locked) {
        loadedBook.current = false
        lastSavedBook.current = ''
        setDevices([])
        setActivity([])
      } else if (!loadedBook.current) {
        const legacy = bookSchema.safeParse({
          devices: readLocal('devices', []),
          activity: readLocal('activity', []),
        })
        const selected = book || (legacy.success ? legacy.data : { devices: [], activity: [] })
        migratingBook.current =
          !book && legacy.success && !!(selected.devices.length || selected.activity.length)
        if (!book && !legacy.success) notice('旧记录格式异常，已保留原数据')
        lastSavedBook.current = book ? JSON.stringify(book) : ''
        setDevices(selected.devices)
        setActivity(selected.activity)
        loadedBook.current = true
      }
      setInfo(local)
      setError('')
    } catch (e) {
      setError(reason(e))
    }
  }
  useEffect(() => {
    if (!native || !info || info.checking || info.locked || !loadedBook.current) return
    const book = { devices, activity }
    const encoded = JSON.stringify(book)
    if (lastSavedBook.current === encoded) return
    lastSavedBook.current = encoded
    void native
      .saveBook(book)
      .then(() => {
        // Remove legacy renderer data only after the native encrypted write succeeded.
        if (migratingBook.current) {
          migratingBook.current = false
          try {
            localStorage.removeItem('star.devices')
            localStorage.removeItem('star.activity')
          } catch {}
        }
      })
      .catch((e) => {
        if (lastSavedBook.current === encoded) lastSavedBook.current = ''
        if (loadedBook.current) notice(reason(e))
      })
  }, [devices, activity, info?.locked])
  const save = async (value: Settings) => {
    try {
      const next = native ? await native.configure(value) : value
      if (!native) writeLocal('web', webPrefs(next))
      setInfo((old) => (old ? { ...old, settings: next } : old))
      return true
    } catch (e) {
      notice(reason(e))
      return false
    }
  }
  const share: DashboardProps['share'] = async (mode) => {
    if (!native) return
    try {
      await native.share(mode === 'refresh' || mode === 'off' ? mode : { route: mode })
      await update()
    } catch (e) {
      notice(reason(e))
    }
  }
  const send = (m: ClientMessage) => {
    if (native) native.send(m)
    else socket.current?.send(m)
  }
  function end(message = '', tell = true) {
    attempt.current++
    const value = current.current
    const snapshot = value?.snapshot()
    if (snapshot?.info.route !== 'demo' && (value || lastDest.current))
      setProblem(
        connectHelp(message, {
          origin: lastDest.current?.origin,
          mobile: snapshot?.info.mobile,
          android: !!pocket,
          viewer: value?.role !== 'host',
          phase: snapshot
            ? snapshot.phase === 'recovering' || snapshot.info.recoveringUntil
              ? 'recovering'
              : snapshot.waitingFrame || snapshot.phase !== 'ready'
                ? 'video'
                : 'connected'
            : pending?.phase === 'waiting'
              ? 'approval'
              : 'dialing',
          issues: value?.pictureEvents,
        }),
      )
    current.current = undefined
    if (value) {
      const session = value.snapshot().info
      const host = value.role === 'host'
      if (session.route !== 'demo') {
        if (tell && host) void native?.host({ type: 'stop', id: value.id }).catch(() => {})
        if (tell && !host) send({ type: 'leave' })
        log({
          kind: host ? 'host' : 'viewer',
          name: session.remoteName,
          text: intentText[session.mode],
          seconds: Math.max(0, Math.round((Date.now() - session.since) / 1000)),
        })
      }
      value.close()
      if (host && session.route !== 'demo') board.clear()
    } else if (tell) send({ type: 'leave' })
    if (socket.current) {
      socket.current.close()
      socket.current = undefined
    }
    disposePractice.current?.()
    disposePractice.current = undefined
    displayTest.current?.close()
    displayTest.current = undefined
    setPeer(undefined)
    setPending(undefined)
    setEnterPin(undefined)
    setTarget(undefined)
    setFavorite(undefined)
    lastDest.current = undefined
    if (message) notice(message)
  }
  const demo = () => {
    if (!info || current.current) return
    setProblem(undefined)
    const session = practice(info.settings, notice, (msg) => end(msg))
    current.current = session.peer
    disposePractice.current = session.dispose
    setPeer(session.peer)
  }
  function start(role: Role, session: StartInfo) {
    if (!info) return
    setProblem(undefined)
    if (current.current) end()
    const host = role === 'host'
    const id = session.id
    const sharingPages = host && session.displays[0]?.kind === 'board'
    if (host && !sharingPages) board.clear()
    const synthetic =
      host && !sharingPages && native?.testOnly && !native.appFrameOnly
        ? new PracticeScreens()
        : undefined
    displayTest.current = synthetic
    let sessionSettings = info.settings
    // Android's embedded node has no device-wide VPN interface. Keep all
    // media on its authenticated socket instead of waiting for OS ICE.
    if (!host && pocket && session.mobile && session.stream && bundledRoute() !== 'system')
      session = { ...session, stream: 'prefer' }
    if (session.mobile && session.mode !== 'files')
      sessionSettings = mobileSessionSettings(
        sessionSettings,
        !host && session.stream === 'prefer' && !pocketSoftwareDisplay(),
      )
    if (!host && native && lastDest.current) {
      const { origin, fingerprint } = lastDest.current
      const identity = { origin, id: session.hostId, fingerprint }
      setTarget(identity)
      sessionSettings = applyProfile(sessionSettings, findDevice(devices, identity)?.profile)
      if (info.settings.recordHistory)
        setDevices((old) =>
          rememberDevice(old, {
            label: session.remoteName,
            ...identity,
            last: Date.now(),
            favorite: false,
          }),
        )
    }
    if (!host && pocket && lastDest.current && session.hostId === lastDest.current.id) {
      const item = lastDest.current.saveComputer
        ? rememberApproved(lastDest.current, session.remoteName)
        : pocketFavorite(lastDest.current)
      if (lastDest.current.saveComputer && !item)
        notice('未能保存电脑，请检查本机空间、收藏上限和设备指纹')
      setFavorite(item)
      sessionSettings = applyProfile(sessionSettings, item?.profile)
    }
    const visit = !host && session.mobile && session.travel ? session.travel.id : undefined
    const destination = visit ? lastDest.current : undefined
    lastDest.current = undefined
    const remote = new RemotePeer({
      checkSavedReturn: visit && destination ? () => hasSavedReturn(visit, destination) : undefined,
      inputCheck:
        host && native && session.mobile ? (epoch) => native.inputCheck(id, epoch) : undefined,
      screenTool: host && native && info.os === 'win32' ? native.screenTool : undefined,
      role,
      info: session,
      settings: sessionSettings,
      notice,
      stop: (msg) => {
        if (current.current === remote) end(msg)
      },
      signal: (m) => {
        if (host)
          void native?.host({ type: 'signal', signal: m, id }).catch((e) => {
            if (current.current === remote) end(reason(e))
          })
        else send({ type: 'signal', signal: m, id })
      },
      input: (event, epoch) => {
        if (synthetic) synthetic.handle(event)
        native?.input(id, event, epoch)
      },
      source: sharingPages
        ? board.source(session.displays)
        : host
          ? synthetic?.source || desktopSource(id)
          : undefined,
      requestScreen: (selected) => {
        void native?.host({ type: 'screen', id, selected }).catch((e) => notice(reason(e)))
      },
      onFile: (row) =>
        log({
          kind: 'file',
          name: session.remoteName,
          text: (row.outgoing ? '已发送 · ' : '已接收 · ') + row.name,
        }),
    })
    setPending(undefined)
    current.current = remote
    setPeer(remote)
    void remote.start()
  }
  const handle = (role: Role, event: ServerMessage) => {
    const active = current.current
    if (event.type === 'start') start(role, { ...event.info, since: Date.now() })
    if (event.type === 'waiting')
      setPending({
        phase: 'waiting',
        until: Math.min(Date.now() + 60_000, event.until),
        recovering: event.recovering,
        previous: event.previous,
      })
    if (event.type === 'end' && (!active || active.role === role)) end(event.message, false)
    if (!active || active.role !== role) return
    if (event.type === 'signal' && event.id === active.id) void active.acceptSignal(event.signal)
    if (event.type === 'state') active.change(event)
  }
  async function openRequest() {
    if (!native || !info || info.checking || info.locked) return
    try {
      const next = await native.takeLaunch()
      if (!next) return
      if (
        current.current ||
        pending ||
        enterPin ||
        info.share.pending ||
        document.querySelector('dialog[open]')
      )
        return notice('请先处理当前窗口')
      if (next.kind === 'invalid') return notice(next.message)
      if (next.kind === 'practice') {
        demo()
        return
      }
      route({ request: next, key: ++launchSequence.current })
    } catch (e) {
      notice(reason(e))
    }
  }
  useEffect(() => {
    if (!info?.locked) void openRequest()
  }, [info?.locked])
  useEffect(() => {
    if (peer) route(undefined)
  }, [peer])
  listener.current = (event: OwnerEvent) => {
    if (event.type === 'share') {
      if (event.state.status === 'off') board.clear()
      const request = event.state.pending
      if (
        request?.stream &&
        request.mode !== 'files' &&
        (info?.settings.codec === 'auto' || info?.settings.codec === 'H264')
      )
        void avcEncodeSupport.check()
      setInfo((old) => (old ? { ...old, share: event.state } : old))
      if (event.state.pending && current.current?.snapshot().info.route === 'demo')
        end('收到远程协助请求，已退出体验')
    } else if (event.type === 'host' || event.type === 'viewer') handle(event.type, event.event)
    else if (event.type === 'lock') {
      if (event.locked) {
        setProblem(undefined)
        board.clear()
        end('', false)
      }
      void update()
    } else if (event.type === 'suspend') {
      board.clear()
      end(
        event.reason === 'unknown-session'
          ? '无法确认 Linux 桌面解锁状态，已停止共享。请检查电脑负载和会话服务。'
          : event.reason === 'unresponsive'
            ? '桌面程序未及时响应，已断开连接。请降低画质并检查电脑负载。'
            : '系统已锁定或休眠，已断开连接',
        false,
      )
      void update()
    } else if (event.type === 'error') notice(event.message)
    else if (event.type === 'launch') void openRequest()
  }
  async function join(request: Request) {
    if (!info || current.current) return
    if (native && info.share.status !== 'off') return notice('请先关闭本机共享，再作为主控连接其他设备')
    if (!request.dest.pin && !((native || pocket) && request.dest.pairId) && !request.returnId) {
      setEnterPin(request)
      return
    }
    if (!globalThis.isSecureContext || !window.WebSocket)
      return notice('请使用支持加密连接的现代浏览器，通过 HTTPS 打开邀请')
    clearTimeout(timer.current)
    notify('')
    setEnterPin(undefined)
    setProblem(undefined)
    const nonce = ++attempt.current
    const until = Date.now() + 25_000
    setPending({ phase: 'dialing', until })
    const { dest, mode, name } = request
    if (
      mode !== 'files' &&
      (info.settings.codec === 'H264' ||
        (info.settings.codec === 'auto' && (pocket || isBrowserOrigin(dest.origin))))
    )
      void avcDecodeSupport.check()
    const packet: Join = {
      type: 'join',
      stream: true,
      target: dest.id,
      ...(!native &&
      dest.id &&
      !request.returnId &&
      !dest.pairId &&
      (pocket || isBrowserOrigin(location.origin)) &&
      canHoldInvitation(dest.origin)
        ? { holdRequest: true as const }
        : {}),
      name,
      mode,
      code: dest.pin,
      version: PROTOCOL,
    }
    lastDest.current = {
      id: dest.id,
      origin: dest.origin,
      fingerprint: dest.fingerprint,
      pin: '',
      saveComputer: !!(pocket && request.saveComputer && !request.returnId),
    }
    try {
      if (native) {
        await native.dial(dest, packet)
        return
      }
      setInfo((old) => (old ? { ...old, settings: { ...old.settings, name } } : old))
      // Consume both pasted invitations and manual codes once. A retry needs a fresh code.
      setInvitation({ ...dest, pin: '' })
      const site = { origin: dest.origin, fingerprint: dest.fingerprint, id: dest.id }
      const initialPair: 'request' | 'paired' | 'none' = dest.pairId
        ? 'paired'
        : dest.remember
          ? 'request'
          : 'none'
      const retrying = (step: number) => {
        if (nonce === attempt.current) setPending({ phase: 'dialing', until, attempt: step })
      }
      const purpose = request.returnId && !packet.code && initialPair === 'none' ? 'return' : 'connect'
      const dial = pocket
        ? pocketDialer(site, initialPair, until, retrying, purpose)
        : browserDialer(site.origin, until, retrying, purpose)
      const enrollment =
        !request.returnId && mode !== 'files' && !tv
          ? await enrollPhone(dest).catch(() => undefined)
          : undefined
      if (nonce !== attempt.current) return
      if (request.returnId) packet.returnTo = request.returnId
      else if (enrollment) {
        packet.travelDevice = enrollment.device
        packet.travelMax = 720
        packet.travelDay = true
      }
      socket.current = new ViewerLink(
        packet,
        dial,
        (event) => {
          if (nonce !== attempt.current) return
          if (event.type === 'end' && event.revoked) void forgetReturn(event.revoked).catch(() => {})
          listener.current({ type: 'viewer', event })
        },
        undefined,
        pocket ? site.origin : location.origin,
        request.returnId
          ? { prove: (question, signal) => answerChallenge(dest, question, signal) }
          : enrollment
            ? { save: enrollment.save }
            : undefined,
      )
    } catch (e) {
      if (nonce === attempt.current) end(reason(e), false)
    }
  }
  useEffect(() => {
    void update()
    const off = native?.events((e) => listener.current(e))
    const close = () => {
      if (native) {
        current.current?.release()
        return
      }
      // A history navigation can preserve the JS heap. Tear down all tracks and
      // pending permission attempts even if the browser keeps this page cached.
      end()
      setProblem(undefined)
      setInvitation((old) => (old ? { ...old, pin: '', fingerprint: '' } : old))
      clearTimeout(timer.current)
      notify('')
    }
    const changeInvite = () => {
      if (native || !location.hash) return
      const next = readWebInvitation()
      if (!current.current && !socket.current) {
        clearTimeout(timer.current)
        notify('')
        setInvitation(next)
      }
    }
    const check = () => {
      if (!document.hidden) socket.current?.networkChanged()
    }
    window.addEventListener('online', check)
    window.addEventListener('pageshow', check)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('hashchange', changeInvite)
    window.addEventListener('pagehide', close)
    return () => {
      off?.()
      window.removeEventListener('pagehide', close)
      window.removeEventListener('online', check)
      window.removeEventListener('pageshow', check)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('hashchange', changeInvite)
    }
  }, [])
  useEffect(() => {
    if (!pocket) return
    const background = () => {
      window.dispatchEvent(new Event('star-pocket-hidden'))
      const session = current.current
      session?.release()
      const status = session?.snapshot()
      if (status?.mic || status?.micPending) void session?.microphone(false)
    }
    const hidden = () => {
      if (document.hidden) background()
    }
    const status = () => pocketView('session', !!peer || !!pending)
    const off = pocketListen((event) => {
      if (event.type === 'route') {
        if (!document.hidden) socket.current?.networkChanged(event.handover)
        return
      }
      if (event.type === 'notice') {
        notice(event.text)
        return
      }
      if (event.type === 'hidden') {
        background()
        return
      }
      if (event.type === 'exit') {
        end()
        return
      }
      const dialog = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).at(-1)
      if (event.type === 'back') {
        if (dialog) {
          dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
          return
        }
        if (pending) {
          end()
          return
        }
        if (peer) {
          if (tv)
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'GoBack', cancelable: true }))
          else window.dispatchEvent(new Event('star-pocket-back'))
          return
        }
        if (tv && !window.dispatchEvent(new Event('star-near-back', { cancelable: true }))) return
        if (invitation?.id) {
          setInvitation({ origin: '', pin: '', id: '', fingerprint: '' })
          return
        }
        pocketView('exit', inbox.snapshot().files.length > 0)
      }
      if (event.type === 'invite') {
        if (current.current || pending || dialog) {
          notice('请先处理当前连接或对话框，再分享邀请')
          return
        }
        try {
          setInvitation(invitationText(event.text.trim()))
        } catch {
          notice('未识别出完整邀请，请从共享端重新复制链接')
        }
      }
    })
    status()
    window.addEventListener('star-pocket-ready', status)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      off()
      window.removeEventListener('star-pocket-ready', status)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [peer, pending, invitation, tv])
  useEffect(() => {
    const theme = info?.settings.theme || 'system'
    document.documentElement.dataset.theme = theme
  }, [info?.settings.theme])
  useEffect(() => {
    if (!pending) return
    const deadline = setTimeout(
      () => end('请求超时，请重新连接'),
      Math.max(1000, pending.until - Date.now() + 2000),
    )
    return () => clearTimeout(deadline)
  }, [pending])
  if (!info)
    return (
      <div className="splash">
        <Brand />
        {error ? <p className="error">{error}</p> : <LoaderCircle className="spin" />}
      </div>
    )
  if (info.locked)
    return (
      <ClientLock
        error={error}
        unlock={async (value) => {
          try {
            if (!(await native!.lock(value))) setError('安全码不正确')
          } catch (e) {
            setError(reason(e))
          }
        }}
      />
    )
  const device = target && findDevice(devices, target)
  return (
    <>
      {peer ? (
        <Session
          peer={peer}
          info={info}
          leave={() => end()}
          notice={notice}
          save={save}
          tv={tv}
          standard={() => setTv(false)}
          devices={peer.role === 'host' ? devices : undefined}
          preferences={
            device
              ? {
                  device,
                  change: (profile) =>
                    setDevices((old) => old.map((d) => (d === device ? { ...d, profile } : d))),
                }
              : favorite
                ? {
                    device: favorite,
                    change: (profile) => {
                      const next = changePocketProfile(favorite, profile)
                      if (!next) {
                        notice('无法更新收藏，请检查本机存储和设备指纹')
                        return false
                      }
                      setFavorite(next)
                      return true
                    },
                  }
                : undefined
          }
        />
      ) : native ? (
        <Dashboard
          troubleshooting={troubleshooting}
          key={launch?.key || 0}
          launch={launch?.request}
          {...{
            info,
            notice,
            save,
            update,
            demo,
            share,
            devices,
            activity,
            onDevices: setDevices,
            onActivity: setActivity,
          }}
          connect={(dest, mode) => void join({ dest, mode, name: info.settings.name })}
        />
      ) : pocket && !tv ? (
        <Pocket
          troubleshooting={troubleshooting}
          invitation={invitation!}
          load={setInvitation}
          info={info}
          join={join}
          notice={notice}
          practice={demo}
          television={() => setTv(true)}
        />
      ) : pocket && !invitation?.origin ? (
        <PocketNearby tv choose={setInvitation} close={() => setTv(false)} />
      ) : tv ? (
        <TvJoin
          invitation={invitation!}
          load={setInvitation}
          join={join}
          blocked={!!pending}
          notice={notice}
          standard={() => setTv(false)}
        />
      ) : (
        <BrowserJoin
          troubleshooting={troubleshooting}
          invitation={invitation!}
          load={setInvitation}
          info={info}
          join={join}
          notice={notice}
          tv={() => setTv(true)}
        />
      )}
      {enterPin && <AskPin request={enterPin} onClose={() => setEnterPin(undefined)} join={join} />}
      {pending && <Waiting state={pending} cancel={() => end()} />}
      {native && info.share.pending && !info.share.pending.returning && (
        <Incoming
          key={info.share.pending.id}
          info={info}
          notice={notice}
          onReject={() =>
            log({ kind: 'denied', name: info.share.pending!.name, text: '拒绝了连接申请' })
          }
        />
      )}
      <Notice message={toast} clear={() => notify('')} />
    </>
  )
}
