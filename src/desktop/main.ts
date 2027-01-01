import { companion } from './companion'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  net,
  powerMonitor,
  powerSaveBlocker,
  protocol,
  screen,
  session,
  shell,
  systemPreferences,
} from 'electron'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { MAX_CLIP_BYTES, checkPng } from '../shared/png'
import { pathToFileURL } from 'node:url'
import { Store } from './store'
import { ownerLogin } from './owner-login'
import type { TravelLease } from '../service/travel'
import { phoneKit, verifiedApk, type Edition } from './phone-kit'
import { saveBundle } from './setup'
import { TravelPower } from './travel-power'
import { TravelWake } from './travel-wake'
import { CompactWindow } from './compact'
import { LinuxSession } from './linux-session'
import { boardDisplays } from '../shared/board'
import { setupDomain } from '../shared/setup'
import { parseLaunch } from '../shared/launch'
import { checkRelay, proxyFor, proxyOrigin } from './relay-network'
import { acceptPass, issuePass, publicPairs, verifyPass, resolvePair } from './pairing'
import { Controls } from './input'
import { Capture } from './capture'
import { checkPractice } from './practice-check'
import { LocalLayer } from './layer'
import { ScreenTools } from './screen-tools'
import { readPaths, detectPath } from './display-paths'
import { Receivers } from './receiver'
import { reserveGroup, validateGroup } from './group-receive'
import { MovieWriter } from './movie'
import { SplitWindows } from './split-windows'
import { dial, verifyEndpoint } from './dial'
import { interfaces, magicPacket, wake } from '../service/network'
import { announce, nearby } from '../service/discovery'
import { fingerprint, identity } from '../service/certificate'
import { connectHost, listen } from '../service/gateway'
import { issueWebLink } from '../service/web-link'
import { PairingRoom } from '../service/room'
import { newMobileNode, loginURL, termsURL, type MobileNode } from '../service/mobile'
import { startMediaPair, type LivePair } from '../service/paired-media'
import { safeName } from '../shared/files'
import { emptyShare, ID, maxText, byteSize, FINGERPRINT, GRID } from '../shared/protocol'
import type { ClientMessage, Display, Join, StartInfo, LayerMode } from '../shared/protocol'
import { settings, defaults, validateOrigin, isMeshIp } from '../shared/config'
import type {
  DesktopApi,
  Destination,
  HostCommand,
  LocalInfo,
  OwnerEvent,
  SaveChoice,
  Settings,
  StartShare,
} from '../shared/config'

declare const __TEST_ENABLED__: boolean
const verifyPackage = app.isPackaged && process.argv.includes('--verify-package')
const simulation = __TEST_ENABLED__ && !app.isPackaged && process.env.STARFERRY_SIMULATE === '1'
const testCa = __TEST_ENABLED__ && simulation ? process.env.STARFERRY_TEST_CA : undefined
const appFrameOnly = __TEST_ENABLED__ && simulation && process.env.STARFERRY_CAPTURE_TEST === '1'
const turnTestPort =
  __TEST_ENABLED__ && simulation && /^\d{1,5}$/.test(process.env.STARFERRY_TURN_TEST || '')
    ? process.env.STARFERRY_TURN_TEST
    : undefined
const devRoot = join(__dirname, '..')
const nativeRoot = app.isPackaged ? process.resourcesPath : devRoot
const androidClients =
  app.isPackaged && process.platform === 'win32' ? phoneKit(devRoot, app.getVersion()) : {}
const phoneEditions = Object.keys(androidClients) as Edition[]
const apple = process.platform === 'darwin'
const webRoot = join(devRoot, 'web')
const linux = process.platform === 'linux'
const linuxSession = new LinuxSession()
const inputExe = apple
  ? app.isPackaged
    ? join(nativeRoot, '..', 'Helpers', 'StarInput')
    : join(nativeRoot, 'native', 'mac-' + process.arch, 'StarInput')
  : linux
    ? app.isPackaged
      ? join(nativeRoot, 'native', 'StarInput')
      : join(nativeRoot, 'native', 'linux-' + process.arch, 'StarInput')
    : join(nativeRoot, 'native', 'StarInput.exe')
const pairExe = join(inputExe, '..', process.platform === 'win32' ? 'StarPair.exe' : 'StarPair')
const mobileExe = join(inputExe, '..', process.platform === 'win32' ? 'StarMobile.exe' : 'StarMobile')
const mobileAvailable = existsSync(mobileExe) && existsSync(pairExe)
const helperAvailable =
  (process.platform === 'win32' || ((apple || linux) && !simulation)) && existsSync(inputExe)
function supportsInput() {
  if (!helperAvailable) return false
  if (apple) return systemPreferences.isTrustedAccessibilityClient(false)
  if (linux) {
    if (!linuxSession.ready || !shortcut) return false
    const all = screen.getAllDisplays(),
      first = all[0]
    return (
      all.length === 1 &&
      first.scaleFactor === 1 &&
      first.bounds.x === 0 &&
      first.bounds.y === 0 &&
      first.rotation === 0
    )
  }
  return true
}
function localContext() {
  const own = BrowserWindow.getAllWindows().filter(
    (win) => !win.isDestroyed() && win.isVisible() && !win.isMinimized(),
  )
  return {
    focused: own.some((win) => win.isFocused()),
    protected: own.map((win) => win.getBounds()),
    swapCommand: apple && store.prefs.swapCommand,
  }
}
const stopKey = 'CommandOrControl+Shift+F12'
const scheme = 'starapp'
const local = 'starapp://client/'
app.setName('星渡远程')
if (__TEST_ENABLED__ && simulation && process.env.STARFERRY_DATA)
  app.setPath('userData', process.env.STARFERRY_DATA)
app.setAppUserModelId('com.starferry.desktop')
const primaryInstance = simulation || verifyPackage || app.requestSingleInstanceLock()
protocol.registerSchemesAsPrivileged([
  { scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
])
let main: BrowserWindow,
  bar: BrowserWindow | undefined,
  store: Store,
  capture: Capture,
  controls: Controls,
  layer: LocalLayer,
  travelWake: TravelWake,
  screenTools: ScreenTools
let compact: CompactWindow | undefined
let share = emptyShare(),
  room: PairingRoom | undefined,
  server: { close: () => Promise<void> } | undefined
let activePair: LivePair | undefined
let mobileNode: MobileNode | undefined
let mobileDrain = Promise.resolve()
const travelPower = new TravelPower({
  onBattery: () => powerMonitor.isOnBatteryPower(),
  start: (type) => powerSaveBlocker.start(type),
  stop: (id) => {
    powerSaveBlocker.stop(id)
  },
  isStarted: (id) => powerSaveBlocker.isStarted(id),
})
function syncTravelPower() {
  const request = !simulation && !linux && !store.locked ? room?.awakeRequest : undefined
  return travelPower.sync(request)
}
function checkTravelPower() {
  if (!room?.awakeRequest && !travelPower.holding) return
  const state = syncTravelPower()
  if (room && state !== share.travelPower) {
    share = { ...share, travelPower: state }
    publish({ type: 'share', state: share })
  }
}
let viewer: ReturnType<typeof dial> | undefined, viewerActive: StartInfo | undefined
let shareAttempt = 0,
  dialAttempt = 0,
  quit = false,
  rotating = false
let launch = verifyPackage ? undefined : parseLaunch(process.argv.slice(1))
let advertisement: { close: () => void } | undefined,
  discovering = false
let cachedDisplays: Display[] = [],
  knownPending = '',
  shortcut = false
let prevControl = '',
  prevFiles = false
let wakePrompt: { abort: AbortController; session: string; epoch?: number } | undefined
let filePrompt = false
const readers = new Receivers(join(app.getPath('userData'), 'partial-files'))
const movie = new MovieWriter()
const splits = new SplitWindows({
  local,
  icon: join(devRoot, 'star.png'),
  hidden: simulation || verifyPackage,
  current: () => viewerActive,
  idle: () => !viewer && share.status === 'off',
})
function endMovie() {
  void movie.finish().catch(() => error('录制文件写入中断，请检查存储空间'))
}
function canRecord(id: string) {
  return (
    !store.locked &&
    !!viewerActive &&
    viewerActive.id === id &&
    viewerActive.mode !== 'files' &&
    !viewerActive.paused &&
    !viewerActive.recoveringUntil &&
    viewerActive.grants.record
  )
}
const originalWindow = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) =>
  !!main &&
  !main.isDestroyed() &&
  event.sender === main.webContents &&
  event.senderFrame === main.webContents.mainFrame &&
  event.senderFrame.url === local + 'index.html'
function publish(event: OwnerEvent) {
  if (main && !main.isDestroyed() && !main.webContents.isDestroyed())
    main.webContents.send('ui-event', event)
}
function error(text: string) {
  publish({ type: 'error', message: text })
}
function focus() {
  if (main && !main.isDestroyed()) {
    if (main.isMinimized()) main.restore()
    main.show()
    main.focus()
  }
}
function stopBar() {
  if (bar && !bar.isDestroyed()) bar.destroy()
  bar = undefined
}
type BarState = NonNullable<Parameters<DesktopApi['bar']>[0]> & { layer?: LayerMode }
let model: BarState | undefined
function updateBar(data?: BarState | null) {
  const active = room?.active
  if (!active) {
    stopBar()
    model = undefined
    return
  }
  model = {
    name: active.remoteName,
    paused: active.paused,
    control: active.grants.control && active.selected !== GRID,
    recording: Boolean(data?.recording),
    mic: Boolean(data?.mic),
    layer: layer?.mode,
  }
  if (simulation) return
  if (!bar || bar.isDestroyed()) {
    const { x, y, width } = screen.getPrimaryDisplay().workArea
    const popup = new BrowserWindow({
      width: 464,
      height: 48,
      x: x + Math.max(0, Math.round((width - 464) / 2)),
      y: y + 8,
      show: false,
      frame: false,
      alwaysOnTop: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      title: '星渡共享',
      backgroundColor: '#141e36',
      webPreferences: {
        preload: join(__dirname, 'bar-preload.cjs'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        devTools: false,
      },
    })
    bar = popup
    popup.setAlwaysOnTop(true, 'screen-saver')
    popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    popup.webContents.on('will-navigate', (event) => event.preventDefault())
    popup.webContents.on('render-process-gone', () => {
      if (bar === popup) room?.end('安全提示条异常，已结束共享')
    })
    popup.on('close', (event) => {
      if (!quit && bar === popup && room?.active) {
        event.preventDefault()
        room.end('已关闭安全提示条')
      }
    })
    popup.webContents.once('did-finish-load', () => {
      if (popup.isDestroyed()) return
      popup.webContents.send('update', model)
      popup.showInactive()
    })
    void popup.loadURL(local + 'bar.html').catch(() => {
      if (bar === popup) room?.end('安全提示条加载失败，已停止共享')
    })
  } else {
    bar.webContents.send('update', model)
    if (model.layer && model.layer !== 'off') bar.moveTop()
  }
}
function clearLogin() {
  if (!ownerLogin.enabled) return
  try {
    ownerLogin.clear()
  } catch {
    error('登录恢复未完全移除，请检查本机文件和启动项')
  }
}
function shareChanged() {
  const current = room
  if (current) {
    const pending = current.pending,
      active = current.active
    if (
      wakePrompt &&
      (!active ||
        active.id !== wakePrompt.session ||
        active.epoch !== wakePrompt.epoch ||
        active.paused)
    )
      wakePrompt.abort.abort()
    if (ownerLogin.enabled && (!current.travel || active || pending)) clearLogin()
    screenTools?.sync()
    layer?.sync()
    share = {
      ...share,
      ...current.credentials,
      pending,
      active,
      travel: current.travel,
      resumeOnLogin: ownerLogin.enabled,
      wakeOnce: travelWake?.sync(),
      travelPower: syncTravelPower(),
      layer: layer?.mode,
    }
    if (pending && pending.id !== knownPending) {
      compact?.restore()
      knownPending = pending.id
      if (!simulation) {
        focus()
        main.flashFrame(true)
      }
    }
    const control =
      active && !active.paused && active.selected !== GRID && active.grants.control
        ? active.id + '/' + active.selected
        : ''
    if (prevControl !== control) {
      prevControl = control
      controls.stop()
      if (control && supportsInput()) controls.start()
      else if (control && active)
        queueMicrotask(() => {
          if (current === room && current.active?.id === active.id && current.active.grants.control) {
            current.command({
              type: 'grant',
              id: active.id,
              grants: { ...current.active.grants, control: false },
            })
            error('本机输入权限不可用，已切换为仅观看')
          }
        })
    }
    if (prevFiles && !active?.grants.files) void readers.cancelAll()
    prevFiles = !!active?.grants.files
    updateBar(model)
  }
  publish({ type: 'share', state: share })
}
function stopSharing(reason?: string) {
  if (!quit || room?.active || room?.pending) clearLogin()
  travelPower.sync(undefined)
  travelWake?.reset()
  linuxSession.stop()
  wakePrompt?.abort.abort()
  screenTools?.reset()
  shareAttempt++
  const previous = room,
    old = server
  room = undefined
  server = undefined
  previous?.dispose()
  const node = mobileNode
  mobileNode = undefined
  advertisement?.close()
  advertisement = undefined
  // Local capture, input and the room stop without waiting. Keep only the
  // already closing private transport alive to deliver the revocation.
  if (old && node)
    mobileDrain = old
      .close()
      .catch(() => {})
      .then(() => node.close())
  else {
    node?.close()
    if (old) void old.close()
  }
  prevControl = ''
  prevFiles = false
  knownPending = ''
  layer?.close(false)
  stopBar()
  controls?.stop()
  capture?.clear()
  cachedDisplays = []
  share = { ...emptyShare(), error: reason }
  shareChanged()
  if (shortcut) {
    globalShortcut.unregister(stopKey)
    shortcut = false
  }
}
function stopViewer(announce = false) {
  compact?.restore()
  dialAttempt++
  if (announce) viewer?.send({ type: 'leave' })
  viewer?.close()
  viewer = undefined
  viewerActive = undefined
  splits.clear()
  endMovie()
  void readers.cancelAll(true)
}
function stopAll() {
  stopSharing()
  stopViewer(true)
  void readers.cancelAll(true)
}
async function startSharing(mode: StartShare, restored?: TravelLease) {
  if (share.status !== 'off') return share
  if (viewer) throw Error('请先结束正在进行的远程连接')
  const attempt = ++shareAttempt,
    browser = mode.route === 'mobile-web',
    mobile = browser || mode.route === 'mobile',
    route = mode.route === 'relay' ? 'relay' : 'lan'
  const { network, name } = store.prefs
  share = {
    ...emptyShare(),
    status: 'opening',
    route,
    ...(mobile ? { mobile: 'starting' as const } : {}),
  }
  splits.clear()
  shareChanged()
  let created: { close: () => Promise<void> } | undefined
  try {
    if (linux && helperAvailable) {
      await linuxSession.begin(inputExe, (unverified) => {
        if (shareAttempt === attempt) lockNow(unverified ? 'unknown-session' : undefined)
      })
      if (shareAttempt !== attempt) return share
    }
    const current = new PairingRoom({
      deviceId: store.id,
      name,
      route,
      mobile,
      inputCheck: mobile && helperAvailable,
      browserSite: browser,
      stream:
        route === 'lan' && (mobile || network.mediaPath !== 'direct')
          ? browser || network.mediaPath === 'web'
            ? 'prefer'
            : 'allowed'
          : undefined,
      ice: route === 'relay' && !simulation ? network.ice : [],
      managedTurn: (!simulation || !!turnTestPort) && network.managedTurn,
      relayOnly: (!simulation || !!turnTestPort) && network.relayOnly,
      paired: (token) => verifyPass(store.pairs, token),
      verifyCode:
        route === 'lan' && !mobile && store.hasCustomCode
          ? (code) => store.acceptsCode(code)
          : undefined,
      onReturn: mobile
        ? async (approval) => {
            if (room !== current || !shortcut || store.locked || share.mobile !== 'online')
              throw Error('外出访问已关闭')
            await handleHostCommand({ type: 'decide', approval }, true)
          }
        : undefined,
      onChange: () => {
        if (room === current) shareChanged()
      },
      onEvent: (event) => publish({ type: 'host', event }),
      onEnded: (info) => {
        if (activePair?.id === info.id) {
          activePair.close()
          activePair = undefined
        }
        layer.close(false)
        controls.stop()
        capture.clear()
        void readers.cancelAll(true)
        stopBar()
      },
    })
    if (restored) current.restoreStandby(restored)
    room = current
    let address = '',
      fp = ''
    if (route === 'lan') {
      const adapters = interfaces()
      let ip = simulation ? '127.0.0.1' : network.address || adapters[0]?.address
      if (mobile) {
        if (!mobileAvailable) throw Error('当前桌面包缺少手机专网组件，请重新解压完整版本')
        if (simulation) throw Error('测试模式不会访问外部专网')
        await mobileDrain
        if (shareAttempt !== attempt) return share
        mobileNode = newMobileNode({
          executable: mobileExe,
          browser,
          snapshot: store.mobileState,
          checking: (checking) => {
            if (current !== room || store.locked) return
            share = { ...share, mobileChecking: checking }
            current.checkMobileHost(checking)
            shareChanged()
          },
          path: (source, route) => {
            if (current === room && !store.locked) current.notePath(source, route)
          },
          progress: (state, browserName) => {
            if (room !== current) return
            share = { ...share, mobile: state, browserName }
            shareChanged()
          },
          save: async (value) => {
            if (current === room && !store.locked) await store.saveMobile(value)
          },
          offline: (reason) => {
            if (current === room) stopSharing(reason)
          },
        })
        ip = await mobileNode.address
        if (shareAttempt !== attempt) return share
      }
      if (!mobile && !simulation && !adapters.some((n) => n.address === ip))
        throw Error('未找到有效局域网地址，请检查网络或重新选择网卡')
      const site = mobile && browser ? mobileNode?.site() : undefined
      if (browser && !site) throw Error('未取得浏览器证书，已停止共享。请检查完整桌面版本是否匹配。')
      const previous = mobile ? store.mobileCert : store.cert
      const tls = site ? { cert: site.cert, key: site.key } : await identity(ip, previous)
      if (shareAttempt !== attempt) return share
      if (!site && previous !== tls) await (mobile ? store.saveMobileCert(tls) : store.saveCert(tls))
      if (shareAttempt !== attempt) return share
      if (
        restored &&
        (!previous ||
          fingerprint(tls.cert) !== fingerprint(previous.cert) ||
          !restored.valid(Date.now()))
      )
        throw Error('授权已到期或证书变化')
      const localServer = await listen({
        root: webRoot,
        bind: mobile ? '127.0.0.1' : ip,
        port: mobile ? 43826 : simulation ? 0 : network.port,
        ...(mobile
          ? { privateEntry: true, publicOrigin: 'https://' + (site?.domain || ip) + ':43826' }
          : {}),
        tls,
        room: current,
        media: (socket, source) => {
          if (current === room && activePair && activePair.id === current.active?.id)
            activePair.accept(socket, source)
          else socket.destroy()
        },
      })
      address = localServer.origin
      fp = site ? '' : fingerprint(tls.cert)
      created = localServer
      if (mobile && shareAttempt === attempt) mobileNode?.attach(localServer.acceptPrivate)
      if (!mobile && network.discoverable && !simulation && shareAttempt === attempt) {
        try {
          const ad = await announce(
            adapters.find((a) => a.address === ip)!,
            { id: store.id, name, port: network.port },
            false,
            fp,
          )
          if (shareAttempt === attempt) advertisement = ad
          else ad.close()
        } catch {
          error('局域网发现不可用，仍可通过邀请链接连接')
        }
      }
    } else {
      if (network.token.length < 32 || !network.relay)
        throw Error('请先在网络设置中填写信令地址和注册密钥')
      address = validateOrigin(network.relay)
      if (simulation && new URL(address).hostname !== '127.0.0.1') throw Error('模拟模式只允许回环网络')
      const ca = testCa
      const expectedTurn = turnTestPort
        ? 'turn:127.0.0.1:' + turnTestPort + '?transport=udp'
        : undefined
      const agent = proxyFor(address, network.relay, network.signalProxy, simulation)
      created = await connectHost({
        origin: address,
        deviceId: store.id,
        token: network.token,
        room: current,
        ca,
        expectedTurn,
        agent,
        onClose: () => {
          if (current === room) stopSharing('信令服务断开，已停止共享')
        },
      })
    }
    if (shareAttempt !== attempt) {
      await created.close()
      return share
    }
    server = created
    if (!simulation) shortcut = globalShortcut.register(stopKey, () => stopSharing())
    share = {
      ...emptyShare(),
      route,
      status: 'ready',
      addresses: [address],
      fingerprint: fp,
      ...(mobile
        ? {
            mobile: 'online' as const,
            mobileChecking: share.mobileChecking,
            ...(browser ? { browserName: new URL(address).hostname } : {}),
          }
        : {}),
    }
    shareChanged()
    if (restored && !shortcut) throw Error('无法启用紧急停止快捷键')
    if (!shortcut && !simulation) error('紧急快捷键被占用，请用悬浮条结束共享')
  } catch (e) {
    if (shareAttempt === attempt) {
      const code = (e as NodeJS.ErrnoException).code
      const msg =
        code === 'EADDRINUSE'
          ? '此端口已被占用，请更换端口'
          : code === 'EACCES'
            ? '系统未允许监听此端口，请更换端口'
            : (e as Error).message
      stopSharing(msg)
      throw Error(msg)
    }
  }
  return share
}
function initial(): LocalInfo {
  const locked = store.locked
  return {
    id: locked ? '' : store.id,
    settings: locked ? defaults() : store.prefs,
    interfaces: locked
      ? []
      : simulation
        ? [
            {
              name: '模拟网络',
              address: '127.0.0.1',
              mac: '02:00:00:00:00:01',
              broadcast: '127.0.0.255',
              netmask: '255.255.255.0',
            },
          ]
        : interfaces(),
    locked,
    hasLock: store.hasLock,
    customCode: !locked && store.hasCustomCode,
    os: process.platform,
    version: app.getVersion(),
    book: locked ? undefined : store.book,
    checking: verifyPackage,
    mobileAvailable: !locked && mobileAvailable,
    phoneKits: locked ? [] : phoneEditions,
    mobileSaved: !locked && !!store.mobileState,
    inputSupported: supportsInput(),
    audioSupported: process.platform === 'win32',
    share,
    stopKey: shortcut ? (apple ? '⌘ + Shift + F12' : 'Ctrl + Shift + F12') : '',
    screenAccess: apple ? systemPreferences.getMediaAccessStatus('screen') : undefined,
  }
}
function lockNow(reason?: 'unknown-session') {
  stopAll()
  if (store.hasLock) {
    store.locked = true
    publish({ type: 'lock', locked: true })
  } else publish({ type: 'suspend', reason })
}
function requireFiles() {
  if (!room?.authorized?.grants.files && !viewerActive?.grants.files) throw Error('文件权限未开启')
}
async function handleHostCommand(command: HostCommand, returning = false) {
  if ((command.type === 'signal' || command.type === 'stop') && room?.active?.id !== command.id) return
  if (!room) throw Error('共享服务未开启')
  if (command.type === 'decide' || command.type === 'decline') main.flashFrame(false)
  if (process.platform !== 'win32') {
    if (command.type === 'grant') command.grants.systemAudio = false
    if (command.type === 'decide') command.approval.grants.systemAudio = false
  }
  if (linux && !supportsInput()) {
    if (returning && command.type === 'decide' && command.approval.grants.control)
      throw Error('电脑已无法接收输入，请回到本机重新确认')
    if (command.type === 'grant') command.grants.control = false
    if (command.type === 'decide') command.approval.grants.control = false
  }
  let available = cachedDisplays
  if (command.type === 'decide') {
    const active = room,
      pending = room.pending
    if (!pending || pending.id !== command.approval.id) throw Error('此申请已失效')
    if (share.mobileChecking) throw Error('正在重新核对电脑专网，请等待连接恢复')
    if (pending.recoveringUntil) throw Error('手机暂时断开，请等待原申请恢复并重新确认')
    if (!!pending.returning !== returning) throw Error('连接申请类型不匹配')
    if (command.approval.travelMinutes !== undefined || returning) {
      if (!shortcut || share.mobile !== 'online' || !active || store.locked || command.approval.board)
        throw Error('本机不满足外出访问的授权条件')
      if (returning) {
        available = await capture.list(false)
        if (
          room !== active ||
          active.pending !== pending ||
          !shortcut ||
          store.locked ||
          !active.travel ||
          (command.approval.grants.control && !supportsInput())
        )
          throw Error('电脑状态已变化，请重新授权')
        cachedDisplays = available
      }
    }
    if (command.approval.board !== undefined) {
      if (pending.mode === 'files') throw Error('当前连接不支持资料副屏')
      available = boardDisplays(command.approval.board)
      cachedDisplays = []
      capture.clear()
    }
    if (
      pending.pairId &&
      !publicPairs(store.pairs).some((p) => p.id === pending.pairId && p.role === 'host')
    ) {
      room.end('配对已失效，请使用验证码')
      return
    }
    const mediaPath = share.browserName ? 'web' : store.prefs.network.mediaPath
    const force =
      mediaPath !== 'web' &&
      (mediaPath === 'tcp' ||
        share.mobile === 'online' ||
        (mediaPath === 'auto' &&
          pending.route === 'lan' &&
          isMeshIp(new URL(share.addresses[0]).hostname)))
    const media =
      pending.route === 'lan' && mediaPath !== 'web' && (force || mediaPath !== 'direct')
        ? await startMediaPair(
            pairExe,
            pending.id,
            share.addresses[0],
            force,
            () => active.approvedSource(pending.id),
            () => {
              if (active === room && room.active?.id === pending.id) {
                if (pending.stream) return
                if (force) room.end('兼容通道已关闭，请重新发起连接')
                else error('兼容通道已关闭，当前仅可直连')
              }
            },
          )
        : undefined
    let saved: string | undefined
    try {
      if (store.locked || active !== room || active.pending !== pending) throw Error('此申请已取消')
      if (pending.route === 'lan' && force && !media && !pending.stream)
        throw Error('无法启动 TCP 兼容通道。请重新解压完整桌面包，或在网络设置中切回自动。')
      const pairing =
        command.approval.remember === true && pending.remember && pending.route === 'lan'
          ? issuePass(pending.name)
          : undefined
      if (pairing) {
        await store.changePair(pairing.record)
        saved = pairing.record.id
      }
      if (store.locked || active !== room || active.pending !== pending) throw Error('此申请已取消')
      if (
        pending.pairId &&
        !publicPairs(store.pairs).some((p) => p.id === pending.pairId && p.role === 'host')
      ) {
        active.end('配对已失效，请使用验证码')
        throw Error('配对已失效')
      }
      activePair = media
      active.command(
        command,
        available,
        pairing?.pass,
        media?.plan ?? (force && pending.stream ? 'stream' : undefined),
      )
    } catch (e) {
      if (activePair === media) activePair = undefined
      media?.close()
      if (saved) await store.changePair(saved)
      throw e
    }
    return
  }
  room.command(command, available)
}
function installIpc() {
  function handle(method: string, fn: (...args: any[]) => unknown) {
    ipcMain.handle('local:' + method, (e, ...args) => {
      if (!originalWindow(e) || (store.locked && !['boot', 'lock', 'window'].includes(method)))
        throw Error('客户端已锁定或请求来源不受信任')
      if (
        rotating &&
        (method === 'share'
          ? args[0] !== 'off'
          : ['dial', 'changeLock', 'rotateIdentity', 'customCode'].includes(method))
      )
        throw Error('正在更新安全设置，请稍后重试')
      return fn(...args)
    })
  }
  handle('boot', initial)
  const tools = companion(
    () =>
      !simulation &&
      !verifyPackage &&
      !store.locked &&
      !rotating &&
      !room &&
      !viewer &&
      share.status === 'off' &&
      !main.isDestroyed() &&
      main.isFocused(),
    () => store.book?.devices || [],
  )
  powerMonitor.on('lock-screen', tools.endSync)
  powerMonitor.on('suspend', tools.endSync)
  handle('companion', tools.request)
  if (!simulation && !verifyPackage) tools.start()
  handle('requestMacInput', () => {
    if (
      !apple ||
      !helperAvailable ||
      verifyPackage ||
      !main.isFocused() ||
      share.status !== 'off' ||
      room ||
      viewer
    )
      throw Error('请在本机断开会话并关闭共享后设置辅助功能权限')
    return systemPreferences.isTrustedAccessibilityClient(true)
  })
  handle('takeLaunch', () => {
    const next = launch
    launch = undefined
    return room?.active || room?.pending || viewer ? undefined : next
  })
  handle('saveBook', async (book) => {
    await store.saveBook(book)
    if (share.wakeOnce && !travelWake.sync(true)) shareChanged()
  })
  handle('pairs', async (forget?: string) => {
    if (forget !== undefined) {
      if (typeof forget !== 'string' || !/^[a-f0-9]{32}$/.test(forget)) throw Error('配对标识无效')
      if (room?.pending?.pairId === forget) room.end('配对已撤销')
      await store.changePair(forget)
      if (room?.pending?.pairId === forget) room.end('配对已撤销')
    }
    return store.locked ? [] : publicPairs(store.pairs)
  })
  let exporting = false
  let locating = false
  handle('showPhoneKit', async (edition: unknown) => {
    const safe = () =>
      !quit &&
      !store.locked &&
      !verifyPackage &&
      !simulation &&
      !viewer &&
      !room?.active &&
      !room?.pending &&
      main.isFocused()
    if (locating || !safe()) throw Error('请在本机结束连接后再查看安卓安装包')
    locating = true
    try {
      const path = await verifiedApk(join(nativeRoot, '..'), androidClients, edition)
      if (!safe()) throw Error('请回到星渡窗口后重试')
      shell.showItemInFolder(path)
    } finally {
      locating = false
    }
  })
  handle('setupServer', async (name: unknown, web: unknown) => {
    const domain = setupDomain(name)
    if (!domain || typeof web !== 'boolean') throw Error('域名格式无效')
    const idle = () => !quit && !store.locked && !rotating && !viewer && !room && share.status === 'off'
    if (exporting || !idle()) throw Error('请先关闭共享和连接，等待其他导出结束')
    exporting = true
    try {
      const path = simulation
        ? join(app.getPath('userData'), 'Starferry-Private.zip')
        : (
            await dialog.showSaveDialog(main, {
              title: '保存含密钥的私人部署包 · 请选择私有目录和新文件名',
              defaultPath: 'Starferry-Private-' + domain.slice(0, 64) + '.zip',
              filters: [{ name: '私人部署包', extensions: ['zip'] }],
              properties: ['createDirectory', 'showOverwriteConfirmation', 'dontAddToRecent'],
            })
          ).filePath
      if (!path) return null
      const template = await readFile(join(devRoot, 'setup.zip')).catch(() => {
        throw Error('找不到部署模板，请检查安装文件')
      })
      if (!idle()) throw Error('本机状态已更新，请重新导出')
      const draft = await saveBundle(path, template, domain, web)
      if (!idle()) throw Error('文件已保存，本机状态已变化，未回填设置')
      return draft
    } finally {
      exporting = false
    }
  })
  let probing = false
  handle('checkRelay', async (address: string, proxy: string) => {
    if (probing || typeof address !== 'string' || address.length > 320)
      throw Error('请检查地址或等待上一次检查完成')
    probing = true
    try {
      return await checkRelay(address, proxy, simulation, testCa)
    } finally {
      probing = false
    }
  })
  let issuing = false
  handle('webLink', async () => {
    const { relay, token, signalProxy } = store.prefs.network
    if (!relay || !token || issuing) throw Error('请先保存服务地址和注册密钥，或等待上次申请完成')
    if (simulation && new URL(relay).hostname !== '127.0.0.1') throw Error('模拟模式只允许回环网络')
    if (viewer || share.status !== 'off') throw Error('请先关闭当前共享和连接')
    issuing = true
    try {
      const result = await issueWebLink(
        relay,
        token,
        proxyFor(relay, relay, signalProxy, simulation),
        testCa,
      )
      if (store.locked || share.status !== 'off' || store.prefs.network.relay !== relay)
        throw Error('本机状态已更新，请重新申请')
      return result
    } finally {
      issuing = false
    }
  })
  handle('configure', async (raw: Settings) => {
    const config = settings.parse(raw)
    if (config.network.relay) config.network.relay = validateOrigin(config.network.relay)
    config.network.signalProxy = proxyOrigin(config.network.signalProxy)
    if (config.network.signalProxy && config.network.signalProxy === config.network.relay)
      throw Error('信令地址和代理地址不能相同')
    if (config.network.token && !/^[\x21-\x7e]{32,240}$/.test(config.network.token))
      throw Error('信令密钥需要 32 至 240 个可打印的 ASCII 字符，不含空格')
    if (config.network.ice.some((s) => s.urls.startsWith('turn') && (!s.username || !s.credential)))
      throw Error('请填写 TURN 用户名和密码')
    if (
      config.network.relayOnly &&
      !config.network.managedTurn &&
      !config.network.ice.some((s) => s.urls.startsWith('turn'))
    )
      throw Error('仅中继模式需要至少一个 TURN 服务')
    if (
      share.status !== 'off' &&
      (JSON.stringify(config.network) !== JSON.stringify(store.prefs.network) ||
        config.name !== store.prefs.name)
    )
      throw Error('更改设备名或网络设置前，请先关闭共享')
    if (apple && share.status !== 'off' && !!config.swapCommand !== !!store.prefs.swapCommand)
      throw Error('请关闭共享后再切换 Mac 键盘映射')
    await store.saveSettings(config)
    return store.prefs
  })
  handle('mobile', async (action: Parameters<import('../shared/config').DesktopApi['mobile']>[0]) => {
    if (action === 'forget') {
      if (share.status !== 'off' || viewer || rotating) throw Error('请先结束当前连接和共享')
      await store.forgetMobile()
      return
    }
    if (simulation) throw Error('模拟模式不会打开外部网页')
    if (action === 'dns') return shell.openExternal('https://login.tailscale.com/admin/dns')
    if (share.mobile === 'review' && share.status === 'opening' && mobileNode) {
      if (action === 'terms') {
        const allowed = termsURL.safeParse(mobileNode.terms())
        if (allowed.success) return shell.openExternal(allowed.data)
      }
      if (action === 'issue') return mobileNode.agree()
    }
    if (action === 'download') return shell.openExternal('https://tailscale.com/download')
    if (action === 'manage') return shell.openExternal('https://login.tailscale.com/admin/machines')
    if (action === 'login' && share.mobile === 'login' && share.status === 'opening') {
      const checked = loginURL.safeParse(mobileNode?.login())
      if (checked.success) return shell.openExternal(checked.data)
    }
    throw Error('登录已结束，请重新开启手机流量共享')
  })
  handle('share', async (mode: StartShare | 'off' | 'refresh' | 'arm-login' | 'disarm-login') => {
    if (mode === 'arm-login' || mode === 'disarm-login') {
      if (process.platform !== 'win32' || simulation || verifyPackage || !app.isPackaged)
        throw Error('请使用 Windows 完整发行版')
      if (mode === 'disarm-login') {
        ownerLogin.clear()
        shareChanged()
        return share
      }
      const current = room,
        fp = share.fingerprint
      if (
        !current ||
        !fp ||
        store.hasLock ||
        !shortcut ||
        share.mobile !== 'online' ||
        !store.mobileState ||
        !main.isFocused()
      )
        throw Error('需要已登录的专网、可用紧急停止键且未设置应用锁')
      if (!app.getLoginItemSettings().openAtLogin)
        throw Error('请先在个人设备设置中启用「登录 Windows 后打开星渡」')
      const record = current.standbyCheckpoint(),
        originalExpiry = current.travel?.expires
      const valid = () =>
        current === room &&
        !quit &&
        !store.locked &&
        !store.hasLock &&
        !!shortcut &&
        share.fingerprint === fp &&
        current.travel?.expires === originalExpiry &&
        current.standbyCheckpoint().device.id === record.device.id
      const choice = await dialog.showMessageBox(main, {
        type: 'question',
        buttons: ['取消', '允许一次'],
        defaultId: 0,
        cancelId: 0,
        message: '仅为本人手机启用一次登录后待命？',
        detail:
          record.name +
          ' · ' +
          record.screen.name +
          ' · ' +
          (record.control ? '允许键鼠' : '仅观看') +
          '。在原授权期限内，退出后下次登录 Windows 将启动星渡并显示共享提示，仅该专网手机可重连。不传文件、剪贴板、声音或录制。锁屏、休眠、撤销或提前重连即取消预约。',
      })
      if (choice.response !== 1) return share
      if (!valid()) throw Error('授权已变化')
      const packet = await ownerLogin.prepare(current, fp)
      if (!valid() || !app.getLoginItemSettings().openAtLogin) throw Error('授权已变化')
      ownerLogin.arm(packet)
      shareChanged()
      return share
    }
    if (mode === 'off') {
      stopSharing()
      return share
    }
    if (mode === 'refresh') {
      room?.rotate()
      return share
    }
    if (!mode || !['lan', 'relay', 'mobile', 'mobile-web'].includes(mode.route))
      throw Error('请选择有效的共享方式')
    return startSharing(mode)
  })
  handle('viewer-screen', () => {
    if (main.isDestroyed() || store.locked || quit || process.platform !== 'win32') return
    if (simulation) return '1920 1080 60'
    const target = screen.getDisplayMatching(
      main.isMinimized() ? main.getNormalBounds() : main.getBounds(),
    )
    const { width, height } = screen.dipToScreenRect(null, target.bounds)
    const hz = Math.round(target.displayFrequency || 0)
    return width + ' ' + height + ' ' + (hz > 0 && hz <= 1000 ? hz : 0)
  })
  handle('screen-info', async () => {
    if (room || viewer || share.status !== 'off' || process.platform !== 'win32') return []
    if (simulation)
      return [
        { width: 1280, height: 720, primary: true, refreshHz: 60 },
        { width: 1440, height: 900, primary: false, refreshHz: 60, pathType: 'virtual' },
      ]
    const paths = await readPaths(inputExe)
    if (room || viewer || store.locked || share.status !== 'off') return []
    const primary = screen.getPrimaryDisplay()
    return screen.getAllDisplays().map((d) => {
      const bounds = screen.dipToScreenRect(null, d.bounds)
      return {
        width: bounds.width,
        height: bounds.height,
        primary: primary.id === d.id,
        pathType: detectPath(paths, bounds),
        refreshHz: Math.round(d.displayFrequency || 0) || undefined,
      }
    })
  })
  handle('displays', async (windows: boolean) => {
    if (!room?.pending) throw Error('连接申请已结束')
    const pending = room.pending
    if (apple && ['denied', 'restricted'].includes(systemPreferences.getMediaAccessStatus('screen')))
      throw Error('请在系统设置的隐私与安全性中允许屏幕录制，然后重新打开星渡')
    const list = await capture.list(!!windows)
    if (room?.pending !== pending) throw Error('连接申请已结束')
    cachedDisplays = list
    return list
  })
  handle('host', (command: HostCommand) => handleHostCommand(command))
  handle('capture', (id: string, selected: string, audio: boolean) => capture.arm(id, selected, audio))
  handle('screen-tool', (command: unknown) => screenTools.run(command))
  handle('layer', (id: string, mode: LayerMode, options?: unknown) => {
    if (screenTools.busy && mode !== 'off') throw Error('请先完成或取消正在确认的设备操作')
    return layer.set(id, mode, options)
  })
  ipcMain.on('desktop-mark', (e, id, value) => {
    if (originalWindow(e) && !store.locked) layer.mark(id, value)
  })
  // Read-only status of the worker already started by the local approval.
  // No input, coordinates or helper command come from the viewer.
  handle('input-check', (id: string, epoch: number) => {
    const active = room?.authorized
    return !!(
      active?.mobile &&
      active.inputCheck &&
      active.id === id &&
      Number.isSafeInteger(epoch) &&
      epoch > 0 &&
      active.epoch === epoch &&
      active.mode === 'control' &&
      active.grants.control &&
      active.selected !== GRID &&
      !active.paused &&
      !active.recoveringUntil &&
      !store.locked &&
      !wakePrompt &&
      !screenTools.busy &&
      !filePrompt &&
      active.displays.some((d) => d.id === active.selected && d.canInput && d.kind === 'screen') &&
      supportsInput() &&
      controls.ready &&
      capture.bounds(active.selected)
    )
  })
  ipcMain.on('desktop-input', (e, id, evt, epoch) => {
    const active = room?.authorized
    if (
      !originalWindow(e) ||
      store.locked ||
      wakePrompt ||
      screenTools.busy ||
      filePrompt ||
      !active ||
      active.id !== id ||
      active.epoch !== epoch ||
      active.paused ||
      active.selected === GRID ||
      !active.grants.control ||
      !helperAvailable
    )
      return
    if (linux && !linuxSession.ready) return controls.stop()
    const rect = capture.bounds(active.selected)
    if (rect) controls.send(evt, rect)
    else controls.reset()
  })
  handle('dial', async (dest: Destination, request: Join) => {
    if (share.status !== 'off' || viewer) throw Error('请先关闭共享或断开其他连接')
    splits.clear()
    const nonce = ++dialAttempt
    if (simulation && new URL(dest.origin).hostname !== '127.0.0.1')
      throw Error('模拟模式只允许回环网络')
    const ca = await verifyEndpoint(dest, async (fp, origin) => {
      if (simulation) return false
      const answer = await dialog.showMessageBox(main, {
        type: 'question',
        title: '核对本机证书',
        message: '请与对方核对设备证书指纹',
        detail:
          origin +
          '\nSHA-256\n' +
          fp.match(/.{1,8}/g)?.join(' ') +
          '\n\n仅在指纹一致时继续，或直接使用对方的完整邀请链接。',
        buttons: ['取消', '指纹一致，继续'],
        defaultId: 0,
        cancelId: 0,
      })
      return answer.response === 1
    })
    if (nonce !== dialAttempt || store.locked || share.status !== 'off') return
    const paired = dest.pairId ? resolvePair(store.pairs, dest) : undefined
    const remember = !!ca && !paired && dest.remember === true
    const packet: Join = {
      ...request,
      target: dest.id,
      code: paired ? '' : dest.pin,
      paired,
      remember: remember || undefined,
    }
    const network = store.prefs.network
    const agent = !ca
      ? proxyFor(dest.origin, network.relay, network.signalProxy, simulation)
      : undefined
    viewer = dial(
      dest,
      packet,
      ca,
      (event) => {
        if (nonce !== dialAttempt) return
        if (event.type === 'start') viewerActive = event.info
        if (event.type === 'state' && viewerActive?.id === event.id) {
          viewerActive = { ...viewerActive, ...event }
          splits.sync()
          if (!canRecord(viewerActive.id)) endMovie()
          if (!event.grants.files) void readers.cancelAll()
        }
        if (event.type === 'end') stopViewer()
        publish({ type: 'viewer', event })
      },
      (pass, info) => {
        if (!remember || !ca || nonce !== dialAttempt || store.locked) return
        try {
          const record = acceptPass(pass, dest.origin, info.hostId, fingerprint(ca), info.remoteName)
          void store
            .changePair(record)
            .then(() => {
              if (!store.locked) error('已保存局域网配对，可在安全设置中移除')
            })
            .catch(() => error('配对未保存，请检查系统安全存储或清理旧配对'))
        } catch {
          error('配对信息无效，已跳过保存')
        }
      },
      agent,
    )
  })
  ipcMain.on('viewer-message', (e, value: ClientMessage) => {
    if (!originalWindow(e) || store.locked) return
    viewer?.send(value)
    if (value?.type === 'leave') stopViewer()
  })
  let simulatedClipboard = ''
  handle('clipboard', async (value?: string) => {
    if (typeof value === 'string' && value.length <= maxText) {
      if (simulation) simulatedClipboard = value
      else await clipboard.writeText(value)
      return ''
    }
    if (value !== undefined) throw Error('剪贴板内容过长')
    return simulation ? simulatedClipboard : (await clipboard.readText()).slice(0, maxText)
  })
  handle('clipImage', async (id: string) => {
    const verify = () => {
      const current = room?.authorized || viewerActive
      if (
        !current ||
        current.id !== id ||
        current.paused ||
        current.recoveringUntil ||
        store.locked ||
        !current.grants.files ||
        !current.grants.clipboard ||
        (!simulation && !main.isFocused())
      )
        throw Error('请在前台已授权的会话中粘贴图片')
    }
    verify()
    if (simulation) return new Uint8Array(await readFile(join(devRoot, 'star.png')))
    const item = (await clipboard.read()).find((item) => item.types.includes('image/png'))
    if (!item) throw Error('剪贴板里没有可用的 PNG 图片')
    const blob = await item.getType('image/png')
    if (blob.size > MAX_CLIP_BYTES) throw Error('图片超过 24 MiB')
    const bytes = new Uint8Array(await blob.arrayBuffer())
    checkPng(bytes, bytes.length)
    verify()
    return bytes
  })
  handle('nearby', async () => {
    if (simulation || discovering) return []
    const list = interfaces(),
      adapter = list.find((n) => n.address === store.prefs.network.address) || list[0]
    if (!adapter) throw Error('当前没有可用的局域网网卡')
    discovering = true
    try {
      return (await nearby(adapter)).filter((n) => n.id !== store.id)
    } finally {
      discovering = false
    }
  })
  handle('travel-wake', (command) => travelWake.run(command))
  handle('wake', (mac: string, broadcast: string) => {
    if (simulation) throw Error('模拟模式未发送唤醒包')
    return wake(mac, broadcast)
  })
  handle(
    'assistWake',
    async (
      session: string,
      epoch: number | undefined,
      origin: string,
      device: string,
      until: number,
    ) => {
      const allowed = () => {
        const active = room?.authorized
        return (
          !store.locked &&
          active?.id === session &&
          active &&
          active.epoch === epoch &&
          !active.paused &&
          !active.recoveringUntil &&
          active.mode !== 'files' &&
          Number.isSafeInteger(until) &&
          until > Date.now() &&
          until <= Date.now() + 45000
        )
      }
      if (
        wakePrompt ||
        screenTools.busy ||
        filePrompt ||
        !allowed() ||
        typeof device !== 'string' ||
        typeof origin !== 'string'
      )
        throw Error('本次唤醒申请已过期')
      const target = store.book?.devices.find((d) => d.id === device && d.origin === origin)
      if (!target?.mac || !target.broadcast) throw Error('未在本机地址簿找到可唤醒设备')
      const { mac, broadcast } = target
      magicPacket(mac)
      if (simulation) {
        if (broadcast !== '127.0.0.255') throw Error('测试仅限回环地址')
        return 'simulated'
      }
      const adapter = interfaces().find((entry) => entry.broadcast === broadcast)
      if (!adapter) throw Error('当前网卡不匹配')
      const abort = new AbortController()
      wakePrompt = { abort, session, epoch }
      controls.reset()
      const timeout = setTimeout(() => abort.abort(), Math.max(0, until - Date.now()))
      try {
        const decision = await dialog.showMessageBox(main, {
          type: 'question',
          title: '确认协助唤醒',
          message: '向“' + target.label + '”发送一个唤醒包',
          detail:
            '仅本次有效。请确认这是你计划唤醒的设备。\n本机网卡　' +
            adapter.name +
            '\n目标 MAC　' +
            mac +
            '\n本地广播　' +
            broadcast,
          buttons: ['取消', '发送唤醒包'],
          defaultId: 0,
          cancelId: 0,
          signal: abort.signal,
        })
        if (decision.response !== 1 || !allowed() || abort.signal.aborted) return 'declined'
        if (
          !store.book?.devices.some(
            (d) =>
              d.id === device &&
              d.origin === origin &&
              d.mac === mac &&
              d.broadcast === broadcast &&
              d.label === target.label,
          )
        )
          throw Error('设备已更改')
        await wake(mac, broadcast)
        return 'sent'
      } finally {
        clearTimeout(timeout)
        wakePrompt = undefined
      }
    },
  )
  handle('changeLock', async (before: string, after: string) => {
    rotating = true
    try {
      return await store.change(before, after)
    } finally {
      rotating = false
    }
  })
  handle('customCode', async (pin: string, next: string) => {
    if (share.status !== 'off' || viewer) throw Error('请先关闭共享并断开连接')
    rotating = true
    try {
      await store.customize(pin, next)
    } finally {
      rotating = false
    }
  })
  handle('rotateIdentity', async (id: string, pin: string) => {
    if (id !== store.id || share.status !== 'off' || viewer)
      throw Error('请先关闭共享并断开连接，再更换设备码')
    rotating = true
    dialAttempt++
    try {
      if (!(await store.verify(pin))) throw Error('本机安全码不正确')
      if (store.locked || store.id !== id || share.status !== 'off' || viewer)
        throw Error('状态已变更，请重新确认')
      await store.rotateIdentity()
    } finally {
      rotating = false
    }
  })
  handle('lock', async (pin?: string) => {
    if (pin === undefined) {
      if (!store.hasLock) return false
      lockNow()
      return true
    }
    if (await store.verify(pin)) {
      store.locked = false
      publish({ type: 'lock', locked: false })
      return true
    }
    return false
  })
  handle('compact', (id: string, ratio: number | null) => {
    if (typeof id !== 'string' || !id || !compact) throw Error('小窗请求无效')
    if (ratio === null) return compact.restore(id)
    const practice = id === 'practice' && !viewer && share.status === 'off'
    if (
      !practice &&
      (!viewerActive ||
        viewerActive.id !== id ||
        viewerActive.mode === 'files' ||
        viewerActive.paused ||
        viewerActive.recoveringUntil)
    )
      throw Error('只能将正在观看的画面切换到小窗')
    compact.enter(id, ratio)
  })
  handle('window', (action: string) => {
    if (action === 'resetView') {
      compact?.restore()
      if (main.isFullScreen()) main.setFullScreen(false)
      if (main.isAlwaysOnTop()) main.setAlwaysOnTop(false)
      return true
    }
    if (compact?.active && ['maximize', 'float', 'fullscreen'].includes(action))
      throw Error('请先退出小窗')
    if (action === 'close') main.close()
    if (action === 'focus') focus()
    if (action === 'minimize') main.minimize()
    if (action === 'maximize') {
      if (main.isMaximized()) main.unmaximize()
      else main.maximize()
      return main.isMaximized()
    }
    if (action === 'float') {
      main.setAlwaysOnTop(!main.isAlwaysOnTop())
      return main.isAlwaysOnTop()
    }
    if (action === 'fullscreen') {
      const next = !main.isFullScreen()
      main.setFullScreen(next)
      return next
    }
    return true
  })
  handle('split', (session: string, slot: number, key: string, show: boolean) =>
    splits.configure(session, slot, key, show),
  )
  let movieDialog = false
  handle('movieOpen', async (id: string) => {
    if (!canRecord(id) || (!simulation && !main.isFocused()))
      throw Error('请在已授权的前台会话中开始录制')
    if (movie.busy || movieDialog) throw Error('请先结束上一段录制')
    movieDialog = true
    try {
      const name = '星渡长录制-' + Date.now() + '.webm'
      const path = simulation
        ? join(app.getPath('userData'), name)
        : (
            await dialog.showSaveDialog(main, {
              title: '录制到新文件',
              defaultPath: join(app.getPath('videos'), name),
              filters: [{ name: 'WebM 视频', extensions: ['webm'] }],
              properties: ['createDirectory', 'showOverwriteConfirmation'],
            })
          ).filePath
      if (!path || !canRecord(id)) return
      const key = await movie.prepare(id, path)
      if (!canRecord(id)) {
        await movie.finish(key)
        return
      }
      return key
    } finally {
      movieDialog = false
    }
  })
  handle('movieAppend', async (id: string, key: string, offset: number, bytes: Uint8Array) => {
    if (!canRecord(id)) return -1
    return movie.append(id, key, offset, bytes)
  })
  handle('movieEnd', (key: string) => (typeof key === 'string' ? movie.finish(key) : 0))
  handle('transferCache', (clear?: boolean) => readers.cacheSummary(clear ? 'clear' : 'count'))
  async function withFilePrompt<T>(fn: () => Promise<T>) {
    if (filePrompt || wakePrompt || screenTools.busy) throw Error('请先完成当前本机对话框')
    filePrompt = true
    controls.reset()
    try {
      return await fn()
    } finally {
      filePrompt = false
    }
  }
  handle('receiveGroup', async (raw: unknown, resume: unknown) =>
    withFilePrompt(async () => {
      requireFiles()
      if (typeof resume !== 'boolean') throw Error('接收选项无效')
      const { files } = validateGroup(raw)
      const session = room?.authorized || viewerActive
      const id = session?.id,
        epoch = session?.epoch
      const valid = () => {
        const current = room?.authorized || viewerActive
        return (
          !!current &&
          !store.locked &&
          current.id === id &&
          current.epoch === epoch &&
          current.grants.files &&
          !current.paused &&
          !current.recoveringUntil
        )
      }
      if (!valid()) return null
      const parent = simulation
        ? app.getPath('userData')
        : (
            await dialog.showOpenDialog(main, {
              title: '接收 ' + files.length + ' 个文件 · 将在所选位置新建独立文件夹',
              buttonLabel: '选择位置并接收',
              defaultPath: app.getPath('downloads'),
              properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
            })
          ).filePaths[0]
      if (!parent || !valid()) return null
      return reserveGroup(readers, parent, files, resume && store.prefs.resumeFiles, valid)
    }),
  )
  handle('receive', async ({ id, name, size, sample }: SaveChoice) =>
    withFilePrompt(async () => {
      requireFiles()
      ID.parse(id)
      if (typeof name !== 'string' || name.length > 250 || (sample && !FINGERPRINT.test(sample)))
        throw Error('文件信息无效')
      const file =
        store.prefs.resumeFiles && sample ? { id, name: safeName(name), size, sample } : undefined
      const active = room?.authorized?.id || viewerActive?.id
      const partial = file ? await readers.inspect(file) : 0
      let resume = partial > 0
      if (partial && !simulation) {
        const { response } = await dialog.showMessageBox(main, {
          type: 'question',
          title: '发现中断的传输',
          message: '继续接收“' + safeName(name) + '”',
          detail:
            '本机有 ' +
            byteSize(partial) +
            ' 数据可继续使用。续传完成后会校验整个文件，仍需选择保存位置。',
          buttons: ['继续传输', '重新接收', '取消'],
          cancelId: 2,
          defaultId: 0,
        })
        if (response === 2) return null
        resume = response === 0
      }
      const dest = simulation
        ? join(app.getPath('userData'), safeName(name))
        : (
            await dialog.showSaveDialog(main, {
              title: '保存接收文件 · 请使用新文件名',
              defaultPath: join(app.getPath('downloads'), safeName(name)),
              properties: ['createDirectory', 'showOverwriteConfirmation'],
            })
          ).filePath
      if (!dest || store.locked || active !== (room?.authorized?.id || viewerActive?.id)) return null
      requireFiles()
      const offset = await readers.create(id, dest, size, file, resume)
      if (
        store.locked ||
        active !== (room?.authorized?.id || viewerActive?.id) ||
        !(room?.authorized?.grants.files || viewerActive?.grants.files)
      ) {
        await readers.finish(id, false, undefined, true)
        return null
      }
      return { offset }
    }),
  )
  handle('save', (id: string, offset: number, bytes: Uint8Array) => {
    requireFiles()
    return readers.append(id, offset, bytes)
  })
  handle('finish', (id: string, done: boolean, hash?: string, interrupted?: boolean) => {
    if (done) requireFiles()
    return readers.finish(id, done, hash, interrupted)
  })
  ipcMain.on('bar-model', (e, m) => {
    if (originalWindow(e)) updateBar(m)
  })
  ipcMain.on('bar-action', (e, action) => {
    if (e.sender !== bar?.webContents || !room?.active) return
    if (action === 'focus') {
      layer.close()
      focus()
    }
    if (action === 'restore') layer.close()
    if (action === 'stop') stopSharing()
    if (action === 'pause' && !room.active.recoveringUntil)
      room.command({ type: 'pause', id: room.active.id, paused: !room.active.paused })
  })
}

function permissions() {
  const ses = session.defaultSession
  capture.install(ses, main, () => store.prefs.muteLocal)
  const allowed = (wc: Electron.WebContents | null, p: string) => {
    if (wc && p === 'fullscreen' && !store.locked && splits.has(wc)) return true
    if (!wc || wc !== main.webContents || store.locked || wc.getURL() !== local + 'index.html')
      return false
    if (p === 'display-capture')
      return (
        (!simulation || appFrameOnly) &&
        !!room?.authorized &&
        !room.authorized.paused &&
        room.authorized.mode !== 'files'
      )
    if (p === 'media') {
      const current = room?.authorized || viewerActive
      return (
        !simulation &&
        !!current?.grants.voice &&
        current.mode !== 'files' &&
        !current.paused &&
        !current.recoveringUntil
      )
    }
    return [
      'pointerLock',
      'fullscreen',
      'speaker-selection',
      'keyboardLock',
      'local-network',
      'local-network-access',
      'loopback-network',
    ].includes(p)
  }
  ses.setPermissionCheckHandler(
    (wc, p, _origin, details) => allowed(wc, p) && (p !== 'media' || details.mediaType !== 'video'),
  )
  ses.setPermissionRequestHandler((wc, p, cb, details) =>
    cb(
      allowed(wc, p) &&
        (p !== 'media' || !('mediaTypes' in details) || !details.mediaTypes?.includes('video')),
    ),
  )
  ses.on('will-download', (event, item) => {
    if (!item.getURL().startsWith('blob:' + local.slice(0, -1) + '/')) event.preventDefault()
  })
}
async function run() {
  Menu.setApplicationMenu(
    apple
      ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
      : null,
  )
  store = await Store.open(app.getPath('userData'), simulation ? '书房工作站' : undefined)
  if (!verifyPackage) void readers.cacheSummary('expire').catch(() => {})
  capture = new Capture(simulation, supportsInput, () => room?.authorized, appFrameOnly, inputExe)
  controls = new Controls(
    inputExe,
    (msg) => {
      if (room?.active && msg.includes('已停止'))
        room.command({
          type: 'grant',
          id: room.active.id,
          grants: { ...room.active.grants, control: false },
        })
      error(msg)
    },
    simulation,
    apple || linux ? localContext : undefined,
  )
  protocol.handle(scheme, (request) => {
    const url = new URL(request.url)
    if (
      url.host !== 'client' ||
      !/^\/(?:assets\/)?[\w-]+\.[a-z0-9]+$/.test(url.pathname) ||
      request.method !== 'GET'
    )
      return new Response('Not found', { status: 404 })
    return net.fetch(pathToFileURL(join(webRoot, url.pathname.slice(1))).href)
  })
  main = new BrowserWindow({
    title: '星渡远程',
    width: 1160,
    height: 790,
    minWidth: 880,
    minHeight: 610,
    backgroundColor: '#f5f7fc',
    show: false,
    frame: false,
    icon: join(devRoot, 'star.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      devTools: !app.isPackaged,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
      additionalArguments: simulation
        ? ['--star-simulation', ...(appFrameOnly ? ['--star-app-frame'] : [])]
        : [],
    },
  })
  layer = new LocalLayer({
    main,
    local,
    source: capture,
    simulate: simulation,
    active: () => room?.authorized,
    canStop: () => shortcut,
    change: shareChanged,
    notice: error,
  })
  screenTools = new ScreenTools({
    main,
    capture,
    layer,
    simulate: simulation,
    active: () => room?.authorized,
    blocked: () =>
      store.locked ||
      rotating ||
      quit ||
      !!wakePrompt ||
      filePrompt ||
      !!compact?.active ||
      !supportsInput() ||
      (!simulation && !shortcut),
    canMinimize: () => !!bar && !bar.isDestroyed() && bar.isVisible(),
    release: () => controls.reset(),
  })
  travelWake = new TravelWake({
    grant: () => room?.wakeGrant,
    current: () => room?.authorized,
    available: () =>
      !simulation &&
      process.platform === 'win32' &&
      !store.locked &&
      !quit &&
      !rotating &&
      !!shortcut &&
      !screenTools.busy &&
      !wakePrompt &&
      !filePrompt &&
      share.mobile === 'online' &&
      !share.mobileChecking &&
      layer.mode === 'off',
    idle: () => !!room && !room.active && !room.pending && !viewer && !store.locked && !quit,
    devices: () => store.book?.devices || [],
    adapters: interfaces,
    release: () => controls.reset(),
    notify: shareChanged,
    confirm: async (label, mac, adapter, expires, signal) => {
      if (!main.isFocused() || main.isMinimized() || !main.isVisible() || !room?.travel) return false
      const choice = await dialog.showMessageBox(main, {
        title: '外出时允许唤醒一次',
        type: 'warning',
        message: '允许已授权的手机通过本机唤醒「' + label + '」一次？',
        detail:
          '手机　' +
          room.travel.name +
          '\n目标网卡　' +
          mac +
          '\n本地广播　' +
          adapter.name +
          ' · ' +
          adapter.broadcast +
          '\n有效期至　' +
          new Date(expires).toLocaleString() +
          '\n\n这台辅助电脑须保持开机。手机通过外出访问验证并再次确认后，可发送一次唤醒包，届时不再询问本机。不会授权访问目标电脑。可随时撤销。',
        buttons: ['取消', '仅允许唤醒一次'],
        defaultId: 0,
        cancelId: 0,
        signal,
      })
      return choice.response === 1
    },
    deliver: async (mac, adapter) => {
      if (simulation) throw Error('模拟模式未发送唤醒包')
      await wake(mac, adapter.broadcast, [adapter])
      return 'sent'
    },
  })
  installIpc()
  permissions()
  main.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  compact = new CompactWindow(main)
  if (linux || apple)
    app.on('browser-window-focus', () => {
      if (room?.active?.grants.control) controls.reset()
    })
  main.webContents.on('will-navigate', (event) => event.preventDefault())
  main.webContents.on('render-process-gone', () => {
    stopAll()
    app.quit()
  })
  main.on('unresponsive', () => {
    if (room?.authorized || viewerActive) {
      stopAll()
      publish({ type: 'suspend', reason: 'unresponsive' })
    }
  })
  main.webContents.on('did-start-navigation', (_, __, sameDocument, isMainFrame) => {
    if (isMainFrame && !sameDocument) stopAll()
  })
  main.on('close', () => {
    quit = true
    stopAll()
  })
  main.on('closed', () => app.quit())
  main.once('ready-to-show', () => {
    if (!simulation && !verifyPackage) main.show()
  })
  app.on('second-instance', (_event, argv) => {
    if (!simulation) focus()
    if (room?.active || room?.pending || viewer) return
    const next = parseLaunch(argv.slice(1))
    if (next) {
      launch = next
      if (!store.locked) publish({ type: 'launch' })
    }
  })
  powerMonitor.on('on-battery', checkTravelPower)
  powerMonitor.on('on-ac', checkTravelPower)
  powerMonitor.on('lock-screen', () => lockNow())
  powerMonitor.on('suspend', () => lockNow())
  // A removed monitor may cause Chromium to reuse its capture identifier.
  // A fresh selection and approval are required after topology changes.
  const topologyChanged = () => {
    compact?.checkPosition()
    if (
      room?.travel ||
      room?.active?.displays.some((d) => d.kind === 'screen') ||
      (room?.pending && room.pending.mode !== 'files')
    ) {
      cachedDisplays = []
      room.end('显示设备已变更，请重新申请并确认共享范围')
      error('显示设备已变更，请重新确认共享范围')
    }
  }
  screen.on('display-removed', topologyChanged)
  screen.on('display-added', topologyChanged)
  screen.on('display-metrics-changed', (_event, monitor, changed) => {
    if (!changed.some((key) => ['bounds', 'scaleFactor', 'rotation'].includes(key))) return
    if (room?.travel) return topologyChanged()
    if (
      room?.active &&
      room.active.mode !== 'files' &&
      !room.active.paused &&
      (room.active.selected === GRID || capture.monitor(room.active.selected)?.id === monitor.id)
    ) {
      room.command({ type: 'pause', id: room.active.id, paused: true })
      error('显示配置变化，已暂停共享，请核对后继续')
    }
  })
  setInterval(() => {
    checkTravelPower()
    if (store.locked || simulation) return
    const { lockMinutes, timeout } = store.prefs
    if (
      lockMinutes &&
      store.hasLock &&
      !room?.active &&
      !viewerActive &&
      powerMonitor.getSystemIdleTime() >= lockMinutes * 60
    )
      lockNow()
    if (timeout && room?.active && Date.now() - room.active.since >= timeout * 60000)
      room.end('会话达到设定时长')
  }, 3000).unref()
  await main.loadURL(local + 'index.html')
  if (process.platform === 'win32' && app.isPackaged && !verifyPackage && !simulation) {
    const attempt = shareAttempt
    try {
      const lease = await ownerLogin.take(
        store.id,
        store.mobileCert ? fingerprint(store.mobileCert.cert) : '',
        !!store.mobileState &&
          !store.hasLock &&
          !store.locked &&
          app.getLoginItemSettings().openAtLogin,
      )
      if (
        lease &&
        ['active', 'idle'].includes(powerMonitor.getSystemIdleState(60)) &&
        attempt === shareAttempt &&
        !quit &&
        !store.locked &&
        !store.hasLock &&
        share.status === 'off' &&
        !viewer
      ) {
        const monitors = await capture.list(false)
        if (attempt !== shareAttempt || quit || store.locked || store.hasLock || viewer) return
        const expected = lease.approval('check').selected
        lease.check(
          monitors.find((d) => d.id === expected),
          Date.now(),
        )
        await startSharing({ route: 'mobile' }, lease)
      }
    } catch {
      error('未能恢复本人手机待命，已取消本次登录恢复，请在电脑上重新授权')
    }
  }
  if (verifyPackage) {
    // Read-only start-up check for the packaged application. Never start sharing.
    for (const edition of phoneEditions)
      await verifiedApk(join(nativeRoot, '..'), androidClients, edition)
    const healthy = await main.webContents.executeJavaScript(`(async()=>{
      const boot=await window.star.boot()
      if(window.star.testOnly||boot.os==='win32'&&!boot.inputSupported||boot.share.status!=='off'||!window.isSecureContext)return false
      for(let i=0;i<50;i++){
        if(document.querySelector('.connect-card,.lock-card'))return true
        await new Promise(r=>setTimeout(r,60))
      }
      return false
    })()`)
    if (healthy && process.argv.includes('--verify-practice')) {
      const phase = await main.webContents.executeJavaScript('(' + checkPractice.toString() + ')()')
      console.log('Built-in practice check', phase)
      if (phase !== 'passed') return app.exit(23)
    }
    app.exit(healthy ? 0 : 21)
  }
}
app.on('before-quit', () => {
  quit = true
  stopAll()
})
app.on('will-quit', () => globalShortcut.unregisterAll())
if (!primaryInstance) app.quit()
else
  app
    .whenReady()
    .then(run)
    .catch((err) => {
      console.error(err)
      if (verifyPackage) return app.exit(22)
      if (!simulation) {
        const hint =
          process.platform === 'linux'
            ? '请检查系统密钥环是否已安装并解锁。星渡不会用明文保存本机配置。'
            : '请检查程序文件和本机配置是否完整。'
        dialog.showErrorBox('星渡远程启动失败', hint + '\n' + String(err.message).slice(0, 260))
      }
      app.quit()
    })
