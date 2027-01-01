import { Departure } from './Departure'
import { routeNames } from '../shared/protocol'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  Activity,
  RefreshCw,
  Camera,
  Check,
  Link2,
  PanelTopOpen,
  PanelTopClose,
  MonitorPlay,
  ChevronLeft,
  ChevronRight,
  LayoutGrid,
  ChevronDown,
  ChevronUp,
  CircleStop,
  FileUp,
  FolderSync,
  Gamepad2,
  Keyboard,
  Lock,
  Maximize,
  MessageCircle,
  Mic,
  MicOff,
  Minimize,
  Minus,
  MoreHorizontal,
  Pause,
  PenLine,
  PhoneOff,
  PictureInPicture2,
  Pin,
  Play,
  Plus,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Signal,
  Trash2,
  Unlock,
  Video,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import type { RemotePeer } from '../client/peer'
import type { BrowserHost } from '../client/browser-host'
import { clamped, KeyController } from '../client/control'
import { byteSize, duration, intentText, GRID, type Drawing } from '../shared/protocol'
import {
  applyProfile,
  profileDefaults,
  displayChoice,
  type Settings,
  type Device,
  type DeviceProfile,
} from '../shared/config'
import { still } from '../client/record'
import { useRecording } from './useRecording'
import { finished } from '../client/transfer'
import {
  Field,
  IconButton,
  Modal,
  Segments,
  Switch,
  WinControls,
  copy as copyValue,
  reason,
  useNow,
  writeLocal,
  readLocal,
  type WithInfo,
} from './common'
import { Stage, type Pen, type PointerMode, type ViewOptions } from './Stage'
import {
  ChatTools,
  FileTools,
  GrantTools,
  MetricsTools,
  LayerTools,
  OriginalShot,
} from './SessionTools'
import { pocket, pocketView } from '../client/pocket'
import { ViewBar, ScreenFacts } from './ViewTools'
import type { Position } from '../client/viewport'
import { DesktopTools, DeskReview } from './DesktopTools'
import { WakePanel } from './WakePanel'
import { PhoneDock } from './PhoneDock'
import { GameTools, KeyboardTools, startLayout, TouchKeys } from './Keypad'
import { QualityPanel } from './Preferences'
import { leftText, powerText } from '../shared/travel'
import { Playout } from './Playout'
import { useMobileTraffic } from './MobileTraffic'
import { useBatch } from './Batch'
import { useMobileView } from './Mobile'
import { TvBar } from './Tv'
import { VoicePanel } from './Voice'
import { SplitPanel, useDetached } from './SplitPanel'
import './compact.css'
import type { Layout } from '../client/layouts'

type Props = WithInfo & {
  peer: RemotePeer
  leave: () => void
  save: (s: Settings) => Promise<boolean>
  tv: boolean
  standard: () => void
  webHost?: BrowserHost
  devices?: Device[]
  preferences?: {
    device: Pick<Device, 'label' | 'profile'>
    change: (profile: DeviceProfile | undefined) => boolean | void
  }
}
const panels = {
  view: '画面与声音',
  input: '键盘和鼠标',
  game: '按键映射',
  files: '文件传输',
  chat: '聊天与剪贴板',
  access: '会话权限',
  stats: '网络统计',
  more: '会话工具',
}
type Panel = keyof typeof panels
export function Session({
  peer,
  info: local,
  notice,
  leave,
  save,
  tv,
  standard,
  webHost,
  preferences,
  devices = [],
}: Props) {
  const snap = useSyncExternalStore(peer.subscribe, peer.snapshot)
  const { info, stats, phase } = snap,
    { grants } = info
  const host = peer.role === 'host',
    fileOnly = info.mode === 'files',
    demo = info.route === 'demo'
  const permit = local.share.wakeOnce
  useEffect(() => {
    if (!host || phase !== 'ready' || info.paused || snap.switchingPath || info.recoveringUntil) return
    peer.wake.standby(permit, info.travel?.expires)
  }, [
    peer,
    host,
    phase,
    info.epoch,
    info.paused,
    info.travel?.expires,
    info.recoveringUntil,
    grants.control,
    snap.switchingPath,
    permit?.receipt,
  ])
  const profile = preferences?.device.profile
  const settings = useMemo(() => applyProfile(local.settings, profile), [local.settings, profile])
  const now = useNow()
  const shell = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const audio = useRef<HTMLAudioElement>(null)
  const movie = useRecording(peer, snap, notice)
  const split = useDetached(peer, video, notice)
  const { recording } = movie
  const micAction = snap.micPending ? '取消麦克风申请' : snap.mic ? '关闭麦克风' : '打开麦克风'
  const keys = useMemo(() => new KeyController(peer), [peer])
  const sequence = useSyncExternalStore(keys.watchSequence, keys.sequenceState)
  const [panel, open] = useState<Panel | undefined>(() =>
    fileOnly ? 'files' : host ? 'access' : undefined,
  )
  const [mini, setMini] = useState(false)
  const miniPending = useRef(false)
  const compactId = demo ? 'practice' : info.id
  const [immersive, setImmersive] = useState(false)
  const [full, setFull] = useState(false)
  const [top, setTop] = useState(false)
  const mobile = useMobileView(
    shell,
    !host && !fileOnly && !info.paused && !info.recoveringUntil && phase === 'ready',
    notice,
  )
  const handHeld = mobile.touch
  const [pointing, setPointing] = useState<PointerMode>(() => {
    if (!handHeld) return 'direct'
    const preference = readLocal<unknown>('touchMode', 'safe')
    return preference === 'direct' || preference === 'trackpad' ? preference : 'safe'
  })
  const [localPointer, highlight] = useState(() => readLocal<unknown>('localPointer', true) !== false)
  const aim = useRef<Position | undefined>(undefined)
  const choosePointer = (v: PointerMode) => {
    keys.release()
    if (v === 'precision' || v === 'safe') {
      setTouch(false)
      setPhysical(false)
      setEditing(false)
    }
    if (handHeld && (v === 'safe' || v === 'direct' || v === 'trackpad')) writeLocal('touchMode', v)
    setPointing(v)
  }
  const [speed, setSpeed] = useState(settings.cursorSpeed)
  const [view, setView] = useState<ViewOptions>({ fit: settings.fit, zoom: 1, dx: 0, dy: 0 })
  const initialScreen = useRef(profile?.screen)
  const requestedScreen = useRef(false)
  const [pen, setPen] = useState<Pen>()
  const [volume, setVolume] = useState(settings.computerSound ? 85 : 0)
  const [locked, setLock] = useState(false)
  const [drag, setDrag] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [touch, setTouch] = useState(false)
  const [physical, setPhysical] = useState(false)
  const [pad, setPad] = useState('')
  const [layout, setLayout] = useState(startLayout)
  const [editing, setEditing] = useState(false)
  const [selected, select] = useState('')
  const [overlayStats, setOverlayStats] = useState(false)
  const [unread, setUnread] = useState(false)

  const requested = snap.protection?.ceiling || snap.quality
  const motionAvailable = peer.usingStream && stats.codec === 'H264' && !fileOnly
  const motionSwitch =
    motionAvailable &&
    requested.height <= 720 &&
    requested.mbps >= 3 &&
    (requested.fps === 30 || requested.fps === 60)
  const traffic = useMobileTraffic({
    active: !host && !fileOnly && !tv && !demo && !!(info.mobile || handHeld),
    privateLink: !!info.mobile,
    settings: local.settings,
    save,
    stats,
    notice,
    quality: snap.protection?.ceiling || snap.quality,
    change: (quality) => peer.setQuality(quality),
  })
  const merged = info.selected === GRID
  const control =
    !mini &&
    grants.control &&
    !merged &&
    !host &&
    !snap.waitingFrame &&
    !snap.switchingPath &&
    !info.recoveringUntil &&
    !info.paused &&
    !locked &&
    phase === 'ready'
  const tasks = snap.transfers.filter((r) => !finished(r.phase))
  const offered = tasks.filter((r) => !r.outgoing && r.phase === 'offered')
  const listNotice = snap.catalog?.incoming?.req || snap.catalog?.remote?.id
  const message = snap.messages.at(-1)
  const display = info.displays.find((d) => d.id === info.selected)
  const viewName = display?.name
  const choice =
    display?.kind === 'screen'
      ? displayChoice.safeParse({
          id: display.id,
          width: display.width,
          height: display.height,
          zoom: view.zoom,
          touch:
            handHeld && (pointing === 'safe' || pointing === 'direct' || pointing === 'trackpad')
              ? pointing
              : undefined,
        })
      : undefined
  const boardSet = info.displays[0]?.kind === 'board'
  const pageAt = boardSet ? info.displays.findIndex((d) => d.id === info.selected) : -1
  const [hiddenPage, hidePage] = useState('')
  const canRead =
    boardSet &&
    !host &&
    !merged &&
    grants.record &&
    phase === 'ready' &&
    !info.paused &&
    !info.recoveringUntil
  const copy =
    canRead &&
    snap.snapshot?.state === 'ready' &&
    !snap.snapshot.region &&
    snap.snapshot.width === info.displays[pageAt]?.width &&
    snap.snapshot.height === info.displays[pageAt]?.height
      ? snap.snapshot.url
      : ''
  const pageUrl = copy && hiddenPage !== copy ? copy : undefined
  const fetching = !!snap.snapshot && snap.snapshot.state !== 'ready'
  const windowSet = info.displays.length > 1 && info.displays.every((d) => d.kind === 'window')
  const sessionProps = { peer, snap, notice }
  const batch = useBatch(peer, grants.files && !info.paused && phase === 'ready', notice)
  const resetView = () => setView((v) => ({ ...v, zoom: 1, dx: 0, dy: 0 }))
  const togglePanel = (p: Panel) => {
    if (document.pointerLockElement) document.exitPointerLock()
    const next = p === panel ? undefined : p
    open(next)
    if (next !== 'game') setEditing(false)
    if (next === 'chat') setUnread(false)
    setImmersive(false)
  }
  const close = () => {
    if (tasks.length || recording) setConfirm(true)
    else leave()
  }
  const toggleFull = async () => {
    try {
      if (pocket) {
        pocketView('fullscreen', !full)
        setFull(!full)
      } else if (window.star) setFull(await window.star.window('fullscreen'))
      else if (document.fullscreenElement) await document.exitFullscreen()
      else if (shell.current?.requestFullscreen) await shell.current.requestFullscreen()
      else if (!snap.surface && video.current && 'webkitEnterFullscreen' in video.current)
        (video.current.webkitEnterFullscreen as () => void)()
      else throw Error('浏览器不支持全屏')
    } catch (e) {
      notice(reason(e))
    }
  }
  const picture = async () => {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture()
      else if (video.current?.requestPictureInPicture) await video.current.requestPictureInPicture()
      else throw Error('此浏览器不支持画中画')
    } catch (e) {
      notice(reason(e))
    }
  }
  const hostPause = () => {
    if (webHost) return void webHost.pause()
    void window.star
      ?.host({ type: 'pause', id: info.id, paused: !info.paused })
      .catch((e) => notice(reason(e)))
  }
  const switchMini = async (next: boolean, destination?: Panel) => {
    if (!window.star || miniPending.current || mini === next) return
    miniPending.current = true
    try {
      keys.release()
      if (document.pointerLockElement) document.exitPointerLock()
      if (document.pictureInPictureElement) await document.exitPictureInPicture()
      const v = video.current
      const aspect = snap.surface
        ? snap.surface.width / snap.surface.height
        : v?.videoHeight
          ? v.videoWidth / v.videoHeight
          : 16 / 9
      if (next) {
        setImmersive(false)
        setPen(undefined)
        setDrag(false)
        setEditing(false)
        setTouch(false)
        setPhysical(false)
        if (snap.mic || snap.micPending) void peer.microphone(false)
        peer.suspendInput(true)
        setMini(true)
      }
      await window.star.compact(compactId, next ? aspect : null)
      if (!next) peer.suspendInput(false)
      setMini(next)
      open(destination)
      if (destination === 'chat') setUnread(false)
    } catch (e) {
      if (next) {
        peer.suspendInput(false)
        setMini(false)
      }
      notice(reason(e))
    } finally {
      miniPending.current = false
    }
  }
  useEffect(() => {
    if (!mini) return
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !confirm && !document.querySelector('dialog[open]')) {
        e.preventDefault()
        void switchMini(false)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [mini, confirm])
  useEffect(() => {
    if ((info.paused || info.recoveringUntil || phase !== 'ready') && document.pictureInPictureElement)
      void document.exitPictureInPicture().catch(() => {})
  }, [info.paused, info.recoveringUntil, phase])
  const layer = local.share.layer || 'off'
  const lastStroke = useRef(snap.drawings.at(-1))
  useEffect(() => {
    const next = snap.drawings.at(-1)
    if (host && layer === 'ink' && next !== lastStroke.current) window.star?.mark(info.id, next || null)
    lastStroke.current = next
  }, [host, info.id, layer, snap.drawings])
  useEffect(() => {
    if (!pocket) return
    const back = () => {
      if (panel && (!fileOnly || panel !== 'files')) {
        togglePanel(panel)
        return
      }
      if (immersive) {
        setImmersive(false)
        return
      }
      if (full) {
        pocketView('fullscreen', false)
        setFull(false)
        return
      }
      setConfirm(true)
    }
    window.addEventListener('star-pocket-back', back)
    return () => window.removeEventListener('star-pocket-back', back)
  }, [panel, immersive, full])
  useEffect(() => {
    const change = () => setFull(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', change)
    return () => {
      document.removeEventListener('fullscreenchange', change)
      if (pocket) pocketView('fullscreen', false)
      if (window.star) void window.star.window('resetView').catch(() => {})
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
      if (document.pictureInPictureElement) void document.exitPictureInPicture().catch(() => {})
      if (document.pointerLockElement) document.exitPointerLock()
      keys.release()
    }
  }, [peer])
  useEffect(() => {
    peer.setOutputVolume(info.paused ? 0 : volume / 100)
    const player = host || snap.surface ? audio.current : video.current
    if (!player) return
    if (host || snap.surface) player.srcObject = snap.inbound ?? null
    player.volume = volume / 100
    player.muted = volume === 0 || info.paused
    if (player.srcObject && !player.muted) void player.play().catch(() => {})
  }, [volume, snap.inbound, snap.surface, host, info.paused, peer])
  useEffect(() => {
    if (host)
      window.star?.bar({
        paused: info.paused,
        control: grants.control,
        recording: snap.remoteRecording,
        name: info.remoteName,
        mic: snap.mic,
      })
  }, [snap.remoteRecording, info.paused, grants.control, snap.mic, host])
  useEffect(() => {
    if (!control) {
      setEditing(false)
      if (panel === 'input' || panel === 'game') open(undefined)
    }
    if (info.paused) setPen(undefined)
    keys.release()
  }, [info.paused, grants.record, control, info.selected])
  useEffect(() => {
    const loop = (time: number) => {
      const editingText = document.activeElement?.matches(
        'input:not([type="range"]):not([type="checkbox"]),textarea,select,[contenteditable="true"]',
      )
      if (
        !document.hidden &&
        document.hasFocus() &&
        !editingText &&
        !editing &&
        !pen &&
        !confirm &&
        !document.querySelector('dialog[open],[aria-modal="true"]')
      )
        keys.poll(layout, time, setPad)
      else keys.waitForPad()
      frame = requestAnimationFrame(loop)
    }
    let frame = 0
    if (physical && control) frame = requestAnimationFrame(loop)
    if (!physical) setPad('')
    return () => {
      cancelAnimationFrame(frame)
      keys.stopPad()
    }
  }, [keys, layout, physical, control, confirm, editing, pen])
  useEffect(() => {
    if (message && !message.outgoing && panel !== 'chat') setUnread(true)
  }, [message])
  useEffect(() => {
    if (!tv && !mini && offered.length && panel !== 'files' && !editing) {
      open('files')
      setImmersive(false)
    }
  }, [offered.length, tv])
  useEffect(() => {
    if (
      !tv &&
      !mini &&
      listNotice &&
      panel !== 'files' &&
      !editing &&
      !document.querySelector('dialog[open]')
    ) {
      open('files')
      setImmersive(false)
    }
  }, [listNotice, tv])
  useEffect(() => {
    resetView()
  }, [info.selected])
  useEffect(() => {
    const preferred = initialScreen.current
    if (
      !preferred ||
      host ||
      fileOnly ||
      demo ||
      tv ||
      phase !== 'ready' ||
      snap.waitingFrame ||
      info.paused ||
      info.recoveringUntil ||
      snap.switchingPath
    )
      return
    const matching = info.displays.find(
      (item) =>
        item.kind === 'screen' &&
        item.id === preferred.id &&
        item.width === preferred.width &&
        item.height === preferred.height,
    )
    if (!matching || merged) {
      initialScreen.current = undefined
      return
    }
    if (info.selected !== matching.id) {
      if (!requestedScreen.current) {
        requestedScreen.current = true
        peer.requestScreen(matching.id)
      } else initialScreen.current = undefined
      return
    }
    initialScreen.current = undefined
    setView((v) => ({ ...v, zoom: preferred.zoom, dx: 0, dy: 0 }))
    if (handHeld && preferred.touch) setPointing(preferred.touch)
  }, [info.selected, phase, snap.waitingFrame, info.recoveringUntil, info.paused, snap.switchingPath])
  useEffect(() => {
    if (editing && panel !== 'game') setEditing(false)
  }, [panel])
  useEffect(() => {
    if (phase === 'ready' && !editing) writeLocal('layout', layout)
  }, [layout, editing, phase])
  useEffect(() => {
    if ((touch || physical || editing) && pointing === 'precision') setPointing('direct')
  }, [touch, physical, editing, pointing])
  const settingsLayout = (l: Layout) => setLayout(l)
  const toolbar = (id: Panel, label: string, icon: ReactNode, badge = false) => (
    <button
      type="button"
      className={'tool ' + (panel === id ? 'selected ' : '') + (badge ? 'badge' : '')}
      title={panels[id]}
      aria-label={panels[id]}
      onClick={() => togglePanel(id)}
    >
      {icon}
      <span>{label}</span>
    </button>
  )
  const zoom = (amount: number) =>
    setView((current) => {
      const zoom = clamped(current.zoom + amount, 0.5, 4)
      const ratio = zoom / current.zoom
      return { ...current, zoom, dx: current.dx * ratio, dy: current.dy * ratio }
    })
  const fit = (value: Settings['fit']) => setView({ ...view, fit: value, dx: 0, dy: 0, zoom: 1 })
  const localView = (on: boolean) => {
    keys.release()
    if (document.pointerLockElement) document.exitPointerLock()
    setLock(on)
  }
  const mouseBar = handHeld || pointing === 'safe'
  const quick = !mini &&
    !host &&
    !tv &&
    !fileOnly &&
    !merged &&
    (!immersive || (pointing === 'safe' && control)) &&
    !editing &&
    !confirm &&
    !touch &&
    !pen &&
    !info.paused &&
    !info.recoveringUntil &&
    phase === 'ready' &&
    !snap.waitingFrame &&
    !snap.switchingPath &&
    pointing !== 'precision' &&
    pointing !== 'look' && (
      <ViewBar
        keys={keys}
        aim={aim}
        notice={notice}
        mobile={mouseBar}
        pointing={pointing}
        locked={locked}
        canInput={grants.control}
        view={view}
        mode={() => (pointing === 'safe' ? togglePanel('input') : choosePointer('safe'))}
        zoom={zoom}
        fit={() => fit('contain')}
        browse={() => localView(!locked)}
      />
    )
  const tools = (
    <>
      {!fileOnly && toolbar('view', '画面', <Settings2 size={18} />)}
      {control && toolbar('input', '键鼠', <Keyboard size={19} />)}
      {control && toolbar('game', '手柄', <Gamepad2 size={20} />)}
      {!fileOnly && (
        <button
          className={'tool ' + (pen ? 'selected' : '')}
          title="屏幕标注"
          aria-label="屏幕标注"
          disabled={info.paused}
          onClick={() => {
            setEditing(false)
            setPen(pen ? undefined : { color: '#ff5d61', width: 3 })
            if (host && !snap.preview) notice('请先打开预览')
          }}
        >
          <PenLine size={18} />
          <span>标注</span>
        </button>
      )}
      {!fileOnly &&
        toolbar(
          'files',
          '文件',
          <FolderSync size={18} />,
          !!offered.length || !!snap.catalog?.incoming,
        )}
      {toolbar('chat', '消息', <MessageCircle size={18} />, unread)}
      {grants.voice && (
        <button
          className={'tool ' + (snap.mic || snap.micPending ? 'selected' : '')}
          aria-label={micAction}
          title={micAction}
          disabled={info.paused || phase !== 'ready'}
          onClick={() => void peer.microphone(!(snap.mic || snap.micPending))}
        >
          {snap.mic ? <Mic size={18} /> : <MicOff size={18} />}
          <span>{snap.micPending ? '取消申请' : '对讲'}</span>
        </button>
      )}
      {host && toolbar('access', '权限', <ShieldCheck size={18} />)}
      {toolbar(
        'more',
        '更多',
        <MoreHorizontal size={19} />,
        !!snap.wake && (host ? snap.wake.phase === 'requested' : snap.wake.phase === 'offered'),
      )}
    </>
  )
  return (
    <div
      className={
        'session ' +
        (mini ? 'compact-session ' : '') +
        (immersive || tv ? 'immersive ' : '') +
        (fileOnly ? 'file-only ' : '') +
        (editing ? 'layout-edit ' : '') +
        (panel ? 'has-panel' : '')
      }
      ref={shell}
      onDragOver={(e) => {
        e.preventDefault()
        if (!mini && !tv && e.dataTransfer.types.includes('Files')) setDrag(true)
      }}
      onDragLeave={(e) => {
        if (!shell.current?.contains(e.relatedTarget as Node)) setDrag(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDrag(false)
        if (mini) return notice('请还原窗口后发送文件')
        if (tv) return notice('请切换至标准模式后发送文件')
        if (!grants.files || info.paused || phase !== 'ready')
          return notice('文件通道不可用，请检查权限、共享状态和连接')
        if (e.dataTransfer.files.length || e.dataTransfer.types.includes('Files')) {
          open('files')
          void batch.drop(e.dataTransfer)
        }
      }}
    >
      <audio ref={audio} autoPlay />
      {mini ? (
        <header className="compact-head">
          <div className="compact-title" title={info.remoteName + ' · 仅观看，拖动此处移动小窗'}>
            <i className={'status-dot ' + (phase === 'ready' && !info.paused ? 'online' : '')} />
            <strong>{info.remoteName}</strong>
            <small>{info.paused ? '暂停' : '仅观看'}</small>
          </div>
          {recording && (
            <IconButton title="结束录制" className="compact-record" onClick={() => void movie.stop()}>
              <CircleStop size={16} />
            </IconButton>
          )}
          {snap.remoteMic && <Mic size={14} aria-label="对方正在使用麦克风" />}
          {unread && (
            <IconButton
              className="compact-badge"
              title="还原并查看消息"
              onClick={() => void switchMini(false, 'chat')}
            >
              <MessageCircle size={15} />
            </IconButton>
          )}
          {!!(offered.length || listNotice) && (
            <IconButton
              className="compact-badge"
              title="还原并查看文件"
              onClick={() => void switchMini(false, 'files')}
            >
              <FileUp size={15} />
            </IconButton>
          )}
          {info.displays.length > 1 && (
            <IconButton
              title={boardSet ? '下一资料页' : '切换下一画面'}
              disabled={info.paused || phase !== 'ready'}
              onClick={() =>
                peer.requestScreen(
                  info.displays[
                    (info.displays.findIndex((d) => d.id === info.selected) + 1) % info.displays.length
                  ].id,
                )
              }
            >
              <MonitorPlay size={16} />
            </IconButton>
          )}
          <IconButton title={volume ? '静音' : '打开声音'} onClick={() => setVolume(volume ? 0 : 85)}>
            {volume ? <Volume2 size={16} /> : <VolumeX size={16} />}
          </IconButton>
          <IconButton title="还原窗口" onClick={() => void switchMini(false)}>
            <PanelTopOpen size={16} />
          </IconButton>
          <IconButton className="compact-end" title="结束会话" onClick={close}>
            <PhoneOff size={15} />
          </IconButton>
        </header>
      ) : (
        <header className="session-head">
          <div className="session-tag">
            <img src="./star.svg" />
            <div>
              <strong title={info.remoteName}>{info.remoteName}</strong>
              <small>
                <i className={'status-dot ' + (phase === 'ready' && !info.paused ? 'online' : '')} />
                {info.recoveringUntil
                  ? '恢复中 ' + duration((info.recoveringUntil - now) / 1000)
                  : info.paused
                    ? '共享暂停'
                    : merged
                      ? '合并预览'
                      : host
                        ? '共享中'
                        : demo
                          ? '本机回环'
                          : fileOnly
                            ? '文件会话'
                            : grants.control
                              ? '控制中'
                              : '仅观看'}{' '}
                · {duration((now - info.since) / 1000)}
              </small>
            </div>
          </div>
          <div className="session-indicators">
            {info.travel && (
              <span
                className="travel-banner"
                title={
                  host
                    ? (local.share.travelPower ? powerText(local.share.travelPower) : '') +
                      '结束本次会话将同时撤销外出访问'
                    : '可在授权时限内使用本机重新连接'
                }
              >
                外出访问 · {leftText(info.travel.expires, now)}
              </span>
            )}
            {recording && (
              <button className="record-pill" onClick={() => void movie.stop()}>
                <CircleStop size={15} />
                录制中
              </button>
            )}
            {snap.remoteRecording && <span className="record-pill">对方录制中</span>}
            {snap.remoteMic && <Mic size={15} aria-label="对方正在使用麦克风" />}
            {snap.mic && (
              <button
                className="local-mic"
                aria-label="关闭本机对讲"
                onClick={() => void peer.microphone(false)}
              >
                <Mic size={14} />
                传音中
              </button>
            )}
          </div>
          <div className="session-actions">
            <button
              className="stats-link"
              aria-label="网络统计"
              title="网络统计"
              onClick={() => togglePanel('stats')}
            >
              <Signal size={17} />
              <span>{stats.latency < 0 ? '—' : stats.latency + ' ms'}</span>
            </button>
            {!fileOnly && (
              <IconButton
                title={volume ? '静音' : '打开声音'}
                onClick={() => setVolume(volume ? 0 : 85)}
              >
                {volume ? <Volume2 size={18} /> : <VolumeX size={18} />}
              </IconButton>
            )}
            {host && (
              <button
                className="glass pause-share"
                disabled={!!info.recoveringUntil || webHost?.snapshot().busy}
                onClick={hostPause}
              >
                {info.paused ? <Play size={15} /> : <Pause size={15} />}
                <span>{info.paused ? (webHost && !fileOnly ? '重新选取画面' : '继续') : '暂停'}</span>
              </button>
            )}
            {!fileOnly && (
              <IconButton title={full ? '退出全屏' : '全屏'} onClick={() => void toggleFull()}>
                {full ? <Minimize size={17} /> : <Maximize size={17} />}
              </IconButton>
            )}
            <button className="hang-up" title="结束会话" aria-label="结束会话" onClick={close}>
              <PhoneOff size={16} />
              <span>断开</span>
            </button>
            {window.star && !full && <WinControls />}
          </div>
        </header>
      )}
      {snap.desk?.pending && <DeskReview {...sessionProps} />}
      <div className="session-main">
        <div className="stage-column">
          {fileOnly ? (
            <div className="file-only-body">
              <section>
                <h2>文件传输</h2>
                <p>仅交换双方选择的文件，不共享桌面。</p>
                <FileTools
                  {...sessionProps}
                  pick={batch.pick}
                  resumeFiles={local.settings.resumeFiles}
                />
              </section>
            </div>
          ) : (
            <Stage
              peer={peer}
              snap={snap}
              keys={keys}
              pageUrl={pageUrl}
              exitPrecision={() => setPointing('direct')}
              video={video}
              stage={stage}
              view={mini ? { fit: 'contain', dx: 0, dy: 0, zoom: 1 } : view}
              change={setView}
              pointing={pointing}
              localPointer={localPointer}
              aim={aim}
              speed={speed}
              pen={pen}
              locked={locked}
              enabled={!mini && !tv && !editing && !confirm}
              notice={notice}
            >
              {!mini &&
                boardSet &&
                (info.displays.length > 1 || canRead) &&
                phase === 'ready' &&
                !info.paused &&
                !info.recoveringUntil &&
                !tv &&
                !pen &&
                !immersive && (
                  <nav
                    className="board-bar"
                    aria-label="资料翻页"
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    {info.displays.length > 1 && (
                      <>
                        <IconButton
                          title="上一资料页"
                          disabled={!merged && pageAt <= 0}
                          onClick={() =>
                            peer.requestScreen(
                              info.displays[merged ? info.displays.length - 1 : pageAt - 1].id,
                            )
                          }
                        >
                          <ChevronLeft size={19} />
                        </IconButton>
                        <span aria-live="polite">
                          {merged ? '全部资料页' : pageAt + 1 + ' / ' + info.displays.length}
                        </span>
                        <IconButton
                          title="下一资料页"
                          disabled={!merged && pageAt >= info.displays.length - 1}
                          onClick={() => peer.requestScreen(info.displays[merged ? 0 : pageAt + 1].id)}
                        >
                          <ChevronRight size={19} />
                        </IconButton>
                        {info.grid && !merged && (
                          <IconButton title="并排查看资料页" onClick={() => peer.requestScreen(GRID)}>
                            <LayoutGrid size={17} />
                          </IconButton>
                        )}
                      </>
                    )}
                    {canRead && (
                      <button
                        className="board-original"
                        aria-pressed={!!pageUrl}
                        title={
                          fetching
                            ? '取消传输'
                            : copy
                              ? '切换 PNG 和视频显示'
                              : '获取本页 PNG，会通知对方'
                        }
                        onClick={() => {
                          if (fetching) return peer.shots.discard()
                          if (copy) return hidePage(pageUrl ? copy : '')
                          if (snap.snapshot) return notice('请先在会话工具中保存并丢弃已有截图')
                          peer.shots.request()
                        }}
                      >
                        {fetching ? '取消接收' : pageUrl ? '返回视频' : '原色阅读'}
                      </button>
                    )}
                  </nav>
                )}
              {tv && (
                <TvBar
                  {...{ peer, snap, video, control, volume, full, unread, close }}
                  blocked={confirm}
                  offers={!!offered.length || !!listNotice}
                  mute={() => setVolume(volume ? 0 : 85)}
                  fullscreen={() => void toggleFull()}
                  standard={() => {
                    standard()
                    if (unread) open('chat')
                  }}
                />
              )}
              {touch && control && !pen && !confirm && (
                <TouchKeys
                  keys={keys}
                  value={layout}
                  change={settingsLayout}
                  editing={editing}
                  selected={selected}
                  select={select}
                />
              )}
              {!mini && overlayStats && (
                <div className="stats-overlay">
                  {stats.width} × {stats.height}　{stats.fps} FPS　{stats.mbps.toFixed(1)} Mbps　
                  {stats.codec}
                  <div>
                    往返 {stats.latency < 0 ? '—' : stats.latency + ' ms'}
                    {!host && stats.captureToDisplay != null && !info.paused && !pageUrl
                      ? '　画面约 ' + Math.round(stats.captureToDisplay) + ' ms'
                      : ''}
                  </div>
                </div>
              )}
              {pen && (
                <div className="pen-tools">
                  {(['#ff5d61', '#3a89ff', '#10c7a0', '#ffcb42'] as Drawing['color'][]).map((color) => (
                    <button
                      key={color}
                      style={{ background: color }}
                      className={pen.color === color ? 'selected' : ''}
                      onClick={() => setPen({ ...pen, color })}
                      aria-label={'画笔 ' + color}
                    />
                  ))}
                  <input
                    aria-label="画笔粗细"
                    type="range"
                    min="1"
                    max="8"
                    value={pen.width}
                    onChange={(e) => setPen({ ...pen, width: Number(e.target.value) })}
                  />
                  <IconButton title="清除标注" onClick={() => peer.clearDrawing()}>
                    <Trash2 size={16} />
                  </IconButton>
                  <IconButton title="结束标注" onClick={() => setPen(undefined)}>
                    <Check size={17} />
                  </IconButton>
                </div>
              )}
              {!mini && locked && !host && grants.control && !merged && !info.paused && !pen && (
                <button className="resume-control" onClick={() => localView(false)}>
                  <Lock size={14} />
                  本地浏览 · 恢复控制
                </button>
              )}
              {sequence && control && (
                <button
                  className="resume-control stop-sequence"
                  aria-label="停止顺序点按"
                  onClick={() => keys.stopSequence()}
                >
                  <CircleStop size={15} />
                  停止点按 · {sequence.index}/{sequence.count}
                </button>
              )}
              {immersive && (
                <button className="restore" title="显示工具栏" onClick={() => setImmersive(false)}>
                  <ChevronDown size={19} />
                </button>
              )}
            </Stage>
          )}
          {mouseBar && quick}
          {!mini && (
            <footer className="session-toolbar">
              {!mouseBar && quick}
              <div className="tools">{tools}</div>
              {!fileOnly && (
                <IconButton
                  className="hide-tools"
                  title="隐藏工具栏"
                  onClick={() => {
                    open(undefined)
                    setImmersive(true)
                  }}
                >
                  <ChevronUp size={19} />
                </IconButton>
              )}
            </footer>
          )}
          {!window.star &&
            !host &&
            !tv &&
            !mini &&
            !panel &&
            !fileOnly &&
            !immersive &&
            !merged &&
            !editing &&
            !pen &&
            !confirm &&
            !locked &&
            !info.paused &&
            phase === 'ready' &&
            !snap.waitingFrame &&
            (pocket || handHeld) && (
              <PhoneDock
                key={info.selected}
                shell={shell}
                stage={stage}
                view={view}
                change={setView}
                release={() => keys.release()}
                send={
                  control && info.displays.find((d) => d.id === info.selected)?.textInput !== false
                    ? (text) => peer.input({ t: 'text', value: text })
                    : undefined
                }
              />
            )}
        </div>
        {!mini && panel && !(panel === 'files' && fileOnly) && (
          <aside className={'tool-panel panel-' + panel}>
            <div className="panel-title">
              <h3>{panels[panel]}</h3>
              <IconButton title="收起面板" onClick={() => togglePanel(panel)}>
                <X size={19} />
              </IconButton>
            </div>
            <div className="panel-scroll">
              {panel === 'files' && (
                <FileTools
                  {...sessionProps}
                  pick={batch.pick}
                  resumeFiles={local.settings.resumeFiles}
                />
              )}
              {panel === 'chat' && <ChatTools {...sessionProps} />}
              {panel === 'access' && (
                <>
                  <GrantTools {...sessionProps} webHost={webHost} />
                  {host && info.travel && local.share.travelPower && (
                    <p role="status" className="hint-row">
                      {powerText(local.share.travelPower)}锁屏或休眠仍会撤销授权。
                    </p>
                  )}
                  {host && local.os === 'win32' && (
                    <LayerTools snap={snap} notice={notice} mode={layer} />
                  )}
                </>
              )}
              {panel === 'stats' && <MetricsTools {...sessionProps} />}
              {panel === 'game' && (
                <GameTools
                  {...{
                    keys,
                    editing,
                    setEditing,
                    selected,
                    select,
                    touch,
                    setTouch,
                    physical,
                    setPhysical,
                    pad,
                    notice,
                  }}
                  value={layout}
                  change={settingsLayout}
                />
              )}
              {panel === 'input' && (
                <KeyboardTools
                  keys={keys}
                  textInput={info.displays.find((d) => d.id === info.selected)?.textInput !== false}
                  pointing={pointing}
                  setPointing={choosePointer}
                  unlock={() => {
                    if (document.pointerLockElement) document.exitPointerLock()
                  }}
                  speed={speed}
                  onSpeed={setSpeed}
                  notice={notice}
                />
              )}
              {panel === 'view' && (
                <div className="stack">
                  {info.displays.length > 1 ? (
                    <label>
                      {boardSet ? '当前资料页' : windowSet ? '当前应用窗口' : '当前显示器'}
                      <select
                        aria-label={boardSet ? '切换资料页' : windowSet ? '切换应用窗口' : '切换显示器'}
                        value={info.selected}
                        onChange={(e) => peer.requestScreen(e.target.value)}
                        disabled={info.paused}
                      >
                        {info.displays.map((d, i) => (
                          <option key={d.id} value={d.id}>
                            {windowSet
                              ? host
                                ? i + 1 + ' · ' + d.name
                                : d.name
                              : d.name + ' · ' + d.width + ' × ' + d.height}
                          </option>
                        ))}
                        {info.grid && <option value={GRID}>合并预览 · 仅观看</option>}
                      </select>
                    </label>
                  ) : (
                    <p className="note break">{viewName}</p>
                  )}
                  {boardSet && (
                    <p className="note">只共享已勾选的资料，不采集桌面和电脑声音。双方均可切页。</p>
                  )}
                  {windowSet && (
                    <p className="note">限于被控端勾选的应用窗口。不能操作键鼠或获取电脑声音。</p>
                  )}
                  {merged && (
                    <p className="note">
                      {boardSet
                        ? '点按一页即可单独查看。'
                        : windowSet
                          ? '点击任一窗口单独查看。每个预览最高 960 × 540、24 帧。'
                          : '点击任一屏幕即可单独查看。合并时暂停键鼠操作，每屏预览最高 960 × 540、24 帧。'}
                    </p>
                  )}
                  {merged && info.displays.length === 2 && (
                    <div className="grid-layout">
                      <small>双画面排列</small>
                      <Segments
                        label="双画面排列"
                        value={view.dual || 'auto'}
                        onChange={(dual) => setView({ ...view, dual, zoom: 1, dx: 0, dy: 0 })}
                        items={[
                          { id: 'auto', label: '自动' },
                          { id: 'row', label: '左右' },
                          { id: 'column', label: '上下' },
                        ]}
                      />
                    </div>
                  )}
                  {merged && !host && <SplitPanel {...split} />}
                  {!host && <ScreenFacts snap={snap} stage={stage} video={video} />}
                  {!host && motionSwitch && (
                    <Field
                      label="稳定时尝试 60 帧"
                      hint="保持当前分辨率和码率上限。网络或设备吃紧时自动降帧，关闭后最高 30 帧。"
                    >
                      <Switch
                        label="稳定时尝试 60 帧"
                        checked={requested.fps === 60}
                        disabled={
                          info.paused ||
                          !!info.recoveringUntil ||
                          snap.switchingPath ||
                          snap.phase !== 'ready'
                        }
                        onChange={(v) => peer.setQuality({ ...requested, fps: v ? 60 : 30 })}
                      />
                    </Field>
                  )}

                  {!host &&
                    !merged &&
                    grants.control &&
                    pointing === 'direct' &&
                    (!handHeld || window.matchMedia('(any-pointer:fine)').matches) && (
                      <Field
                        label="高亮本地指针"
                        hint="青色箭头跟随本机鼠标。画面里的系统指针随视频刷新，可能稍晚到达。"
                      >
                        <Switch
                          label="高亮本地指针"
                          checked={localPointer}
                          onChange={(v) => {
                            highlight(v)
                            writeLocal('localPointer', v)
                          }}
                        />
                      </Field>
                    )}
                  <Segments
                    value={view.fit}
                    onChange={fit}
                    items={[
                      { id: 'contain', label: '完整显示' },
                      { id: 'cover', label: '铺满' },
                      { id: 'native', label: '原始尺寸' },
                    ]}
                  />
                  <div className="zoom-line">
                    <IconButton title="缩小" onClick={() => zoom(-0.25)}>
                      <Minus size={16} />
                    </IconButton>
                    <span>{Math.round(view.zoom * 100)}%</span>
                    <IconButton title="放大" onClick={() => zoom(0.25)}>
                      <Plus size={16} />
                    </IconButton>
                    <button className="text-btn push" onClick={resetView}>
                      <RotateCcw size={14} />
                      还原
                    </button>
                  </div>
                  {!host && !merged && grants.control ? (
                    <Field label="本地浏览" hint="暂停远程输入，拖动查看放大后的画面">
                      <Switch checked={locked} onChange={localView} label="本地浏览" />
                    </Field>
                  ) : (
                    !merged && <p className="note">双指或 Ctrl 加滚轮可缩放，拖动查看放大的细节。</p>
                  )}
                  <label>
                    播放音量 · {volume}%
                    <input
                      type="range"
                      min="0"
                      max="100"
                      value={volume}
                      onChange={(e) => setVolume(Number(e.target.value))}
                    />
                  </label>
                  <VoicePanel {...sessionProps} player={host ? audio : video} />
                  <Field label="画面上显示统计">
                    <Switch checked={overlayStats} onChange={setOverlayStats} label="浮动统计" />
                  </Field>
                  {mobile.canWake && (
                    <Field
                      label="会话期间常亮"
                      hint={
                        mobile.awake
                          ? mobile.keeping
                            ? '屏幕将保持点亮'
                            : '暂未生效，返回前台后重试'
                          : '仅在本次会话前台播放时生效'
                      }
                    >
                      <Switch label="会话期间常亮" checked={mobile.awake} onChange={mobile.setAwake} />
                    </Field>
                  )}
                  {mobile.canRotate && (
                    <button className="secondary" onClick={() => void mobile.rotate()}>
                      <Maximize size={16} />
                      {mobile.landscape ? '恢复自动旋转' : pocket ? '锁定横屏' : '横屏全屏'}
                    </button>
                  )}
                  {host && local.os === 'win32' && (
                    <LayerTools snap={snap} notice={notice} mode={layer} />
                  )}
                  {!host && (
                    <>
                      {info.travel && (
                        <div className="stack">
                          <p className="hint-row">
                            外出访问剩余 {leftText(info.travel.expires, now)}。请保持原来的专网连接。
                            {pocket
                              ? '断开后可在星渡首页点「重新连接」。'
                              : '断开后请用这台手机的同一浏览器打开连接页。地址里不含验证码。'}
                          </p>
                          {!pocket && (
                            <button
                              className="secondary"
                              onClick={() =>
                                void copyValue(
                                  location.origin + '/',
                                  notice,
                                  '已复制连接页地址，请在同一浏览器收藏',
                                )
                              }
                            >
                              <Link2 size={16} />
                              复制连接页地址
                            </button>
                          )}
                        </div>
                      )}
                      {info.mobile && !fileOnly && (
                        <Departure peer={peer} snap={snap} video={video} now={now} />
                      )}
                      {traffic}
                      {info.mobile && (
                        <div className="hint-row">
                          专网路径 · {routeNames[info.mobileRoute || 'unknown']}。
                          {info.mobileRoute === 'direct'
                            ? '手机与电脑通过专网直接通信。'
                            : info.mobileRoute === 'derp' || info.mobileRoute === 'peer'
                              ? '当前经中继转发。若画面卡顿，可先用本次省流。后续自动尝试直连。'
                              : '开始传输后自动检测。'}
                        </div>
                      )}
                      {!fileOnly && (peer.canUseCompatiblePath || snap.switchingPath) && (
                        <div className="stack">
                          <button
                            className="secondary"
                            disabled={recording || movie.selecting || snap.switchingPath}
                            onClick={() => peer.useCompatiblePath()}
                          >
                            <RefreshCw size={15} />
                            切换到兼容通道
                          </button>
                          <p className="note">
                            {recording || movie.selecting ? '请先结束录制。' : ''}
                            画面卡住或网络持续波动时，可改用当前加密连接。常规上限 1080p、30
                            帧。重新连接后恢复自动选择。
                          </p>
                        </div>
                      )}
                      {peer.usingStream && !fileOnly && (
                        <button
                          className="secondary"
                          disabled={info.paused || snap.phase !== 'ready' || !!info.recoveringUntil}
                          onClick={() => {
                            peer.refreshVideo()
                            window.dispatchEvent(new Event('star-refresh-video'))
                          }}
                        >
                          <RefreshCw size={15} />
                          刷新远程画面
                        </button>
                      )}
                      <h4>串流画质</h4>
                      {peer.usingStream && (
                        <p className="note">
                          {stats.codec === 'JPEG'
                            ? 'JPEG 兼容模式最高 810p、12 帧。'
                            : stats.codec === 'H264'
                              ? 'H.264 兼容模式支持 1080p 30 帧，也可在 720p 或以下尝试 60 帧。'
                              : '加密兼容模式最高 1080p、30 帧。'}{' '}
                          {stats.hostFlowStep
                            ? '电脑端已根据积压自动限速，稳定后逐档恢复。'
                            : stats.hostEncodeHeight && stats.hostEncodeHeight < 1080
                              ? '电脑编码负载偏高，已临时降至 ' + stats.hostEncodeHeight + 'p 以内。'
                              : '通道会根据网络和编码负载自动调整。'}
                          {stats.width > 0 && stats.height > 0
                            ? ' 当前 ' +
                              stats.width +
                              ' × ' +
                              stats.height +
                              ' · ' +
                              stats.fps +
                              ' 帧/秒。'
                            : ''}
                        </p>
                      )}
                      {motionAvailable && !motionSwitch && (
                        <button
                          className="secondary"
                          disabled={info.paused || !!info.recoveringUntil || snap.phase !== 'ready'}
                          onClick={() =>
                            peer.setQuality({
                              height: 720,
                              fps: 60,
                              mbps: 6,
                              adaptive: true,
                              detail: false,
                            })
                          }
                        >
                          试用 720p · 60 帧 · 6 Mbps
                        </button>
                      )}
                      <Playout
                        value={snap.playout}
                        change={(v) => peer.setPlayout(v)}
                        unavailable={snap.delayUnavailable}
                        actual={stats.buffer}
                        stream={peer.usingStream}
                      />
                      <Field
                        label={peer.usingStream ? 'WebRTC 弱网保护' : '弱网保护'}
                        hint={
                          peer.usingStream
                            ? '保存后用于 WebRTC 连接，不影响当前兼容通道的自动限速。'
                            : '持续丢包或解码过慢时暂降画质，稳定后逐档恢复'
                        }
                      >
                        <Switch
                          label="弱网保护"
                          checked={!!snap.protection}
                          onChange={(on) => peer.protect(on)}
                        />
                      </Field>
                      {snap.protection && snap.protection.step > 0 && (
                        <div
                          role="status"
                          aria-label="弱网保护状态"
                          className="hint-row"
                          data-protection={snap.protection.cause || 'restoring'}
                        >
                          当前限制为 {snap.quality.height}p · {snap.quality.fps} FPS ·{' '}
                          {snap.quality.mbps} Mbps。
                          {snap.protection.cause === 'decode'
                            ? '解码耗时偏高'
                            : snap.protection.cause === 'network'
                              ? '多次丢包或播放缓冲积压，连接仍在继续'
                              : '正在逐档恢复'}
                          。
                        </div>
                      )}
                      <QualityPanel
                        value={snap.protection?.ceiling || snap.quality}
                        onChange={(q) => peer.setQuality(q)}
                      />
                      {preferences && (
                        <div className="stack device-quality">
                          <p className="note">
                            {preferences.device.label} ·{' '}
                            {profile ? '已使用独立连接设置' : '正在使用默认设置'}
                            。可记住画质、播放缓冲、适配方式、声音开关和指针速度。
                            {choice?.success && '下次在获准屏幕中匹配同一显示器，恢复缩放和触控偏好。'}
                          </p>
                          <button
                            className="secondary"
                            onClick={() => {
                              const saved = preferences.change({
                                ...profileDefaults(settings),
                                mode: profile?.mode || info.mode,
                                quality: snap.protection?.ceiling || snap.quality,
                                protectVideo: !!snap.protection,
                                playout: snap.playout,
                                fit: view.fit,
                                cursorSpeed: speed,
                                computerSound: volume > 0,
                                ...(choice?.success ? { screen: choice.data } : {}),
                              })
                              if (saved !== false) notice('已为这台设备保存，下次连接自动应用')
                            }}
                          >
                            仅为这台设备保存
                          </button>
                          {profile && (
                            <button
                              className="text-btn"
                              onClick={() => {
                                if (preferences.change(undefined) !== false)
                                  notice('这台设备下次连接将使用默认设置')
                              }}
                            >
                              下次恢复默认设置
                            </button>
                          )}
                        </div>
                      )}
                      <button
                        className="secondary"
                        onClick={async () => {
                          if (
                            await save({
                              ...local.settings,
                              ...(info.mobile ? { mobileQuality: 'custom' as const } : {}),
                              quality: snap.protection?.ceiling || snap.quality,
                              playout: snap.playout,
                              protectVideo: !!snap.protection,
                              fit: view.fit,
                              cursorSpeed: speed,
                            })
                          )
                            notice('已保存为默认画质')
                        }}
                      >
                        保存为默认画质
                      </button>
                    </>
                  )}
                </div>
              )}
              {panel === 'more' && (
                <div className="stack">
                  <DesktopTools
                    {...sessionProps}
                    blocked={locked || !!pen || mini || editing || !!info.recoveringUntil}
                  />
                  {snap.wake && <WakePanel {...sessionProps} local={local} devices={devices} />}
                  <div className="tool-list">
                    <button onClick={() => togglePanel('access')}>
                      <ShieldCheck size={18} />
                      会话权限
                    </button>
                    <button onClick={() => togglePanel('stats')}>
                      <Activity size={18} />
                      网络统计
                    </button>
                    {!fileOnly && (
                      <>
                        {!host && !merged && grants.control && (
                          <button onClick={() => localView(!locked)}>
                            {locked ? <Unlock size={18} /> : <Lock size={18} />}
                            {locked ? '恢复本地输入' : '暂停本地输入'}
                          </button>
                        )}
                        {window.star && !host && (
                          <button
                            disabled={full || info.paused || phase !== 'ready' || movie.selecting}
                            title="小窗仅观看，按 Esc 还原。全屏时请先退出全屏。"
                            onClick={() => void switchMini(true)}
                          >
                            <PanelTopClose size={18} />
                            置顶小窗
                          </button>
                        )}
                        <button
                          disabled={
                            info.paused || phase !== 'ready' || !!snap.surface || !!snap.waitingFrame
                          }
                          onClick={() => void picture()}
                        >
                          <PictureInPicture2 size={18} />
                          画中画
                        </button>
                        {window.star && (
                          <button onClick={async () => setTop(await window.star!.window('float'))}>
                            <Pin size={18} />
                            {top ? '取消置顶' : '窗口置顶'}
                          </button>
                        )}
                        {!host && (
                          <>
                            <button
                              disabled={
                                !grants.record ||
                                info.paused ||
                                !!snap.waitingFrame ||
                                phase !== 'ready'
                              }
                              onClick={() => {
                                try {
                                  if (snap.surface) still(snap.surface.canvas)
                                  else if (video.current) still(video.current)
                                } catch (e) {
                                  notice(reason(e))
                                }
                              }}
                            >
                              <Camera size={18} />
                              保存截图
                            </button>
                            <button
                              disabled={
                                !grants.record ||
                                info.paused ||
                                movie.selecting ||
                                (!recording && !!snap.surface)
                              }
                              onClick={() => void (recording ? movie.stop() : movie.start())}
                            >
                              {recording ? <CircleStop size={18} /> : <Video size={18} />}
                              {recording ? '结束录制' : '录制画面'}
                            </button>
                            {!recording && !snap.surface && movie.canStream && (
                              <button
                                disabled={!grants.record || info.paused || movie.selecting}
                                onClick={() => void movie.start(true)}
                              >
                                <Video size={18} />
                                {movie.selecting ? '选择文件中' : '长录制到文件'}
                              </button>
                            )}
                          </>
                        )}
                      </>
                    )}
                  </div>
                  {recording && (
                    <div className="hint-row">
                      <CircleStop size={16} />
                      {movie.long ? '录制到文件' : '短录制'} · {duration((now - movie.started) / 1000)}
                      {movie.long ? ' · ' + byteSize(movie.bytes) : ''}
                    </div>
                  )}
                  {!host && !fileOnly && snap.surface && (
                    <p className="note">
                      正在直接显示画面，暂时无法使用画中画和录制。
                      {grants.record ? '可保存当前画面或请求源截图。' : ''}
                    </p>
                  )}
                  {!host &&
                    !fileOnly &&
                    !snap.surface &&
                    grants.record &&
                    movie.canStream &&
                    !recording && (
                      <p className="note">
                        短录制达到 256 MiB 自动结束。长录制将视频分段写入新 WebM
                        文件，暂停或撤权时停止。
                      </p>
                    )}
                  {!snap.wake && host && (
                    <WakePanel {...sessionProps} local={local} devices={devices} />
                  )}
                  {!host && !fileOnly && <OriginalShot {...sessionProps} />}
                  {!grants.record && !host && !fileOnly && (
                    <p className="note">截图与录制需被控端授权。</p>
                  )}
                  <p className="note">
                    会话类型 · {intentText[info.mode]}
                    <br />
                    连接方式 · {stats.network || '协商中'}
                    {info.mobile && (
                      <>
                        <br />
                        专网路径 · {routeNames[info.mobileRoute || 'unknown']}
                      </>
                    )}
                  </p>
                  <button className="danger" onClick={close}>
                    <PhoneOff size={16} />
                    结束会话
                  </button>
                </div>
              )}
            </div>
          </aside>
        )}
      </div>
      {batch.modal}
      {drag && (
        <div className="drop-cover">
          <FileUp size={36} />
          {grants.files ? '松开以选择文件' : '尚未授权文件传输'}
        </div>
      )}
      {confirm && (
        <Modal title="确认结束会话" onClose={() => setConfirm(false)}>
          <div className="stack">
            <p>
              {tasks.length || recording
                ? '当前传输会中断。桌面端开启续传后，重新连接并发送相同文件即可尝试继续。录制的视频会尝试保存。'
                : '断开后将返回连接页面，重新连接需要对方再次确认。'}
            </p>
            <div className="actions">
              <button className="secondary" onClick={() => setConfirm(false)}>
                继续会话
              </button>
              <button
                className="danger"
                onClick={async () => {
                  if (recording) await movie.stop()
                  leave()
                }}
              >
                结束会话
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
