import { ScreenChoice, VirtualScreenSetup } from './VirtualScreen'
import { MonitorUp } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import QRCode from 'qrcode'
import { MobileSetup } from './MobileSetup'
import { TravelStandby } from './Travel'
import { expiryText, type TravelMinutes } from '../shared/travel'
import { readInvitation } from '../client/invite-image'
import { objectDownload } from '../client/transfer'
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Eye,
  EyeOff,
  Download,
  Signal,
  ScanLine,
  Globe,
  History,
  Laptop,
  Link2,
  LockKeyhole,
  Monitor,
  MonitorSmartphone,
  Plus,
  Power,
  Presentation,
  QrCode,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Timer,
  Wifi,
  X,
  Radar,
  LoaderCircle,
} from 'lucide-react'
import {
  type Display,
  type Intent,
  type Grant,
  duration,
  formatId,
  formatPin,
  grantHint,
  grantText,
  intentText,
  suggestedGrant,
  canCombine,
} from '../shared/protocol'
import { inviteUrl, parseDestination, type Device, type Nearby } from '../shared/config'
import { deviceLimit } from '../shared/book'
import {
  Brand,
  CopyButton,
  Field,
  IconButton,
  Modal,
  Modes,
  Segments,
  Switch,
  WinControls,
  copy,
  readClip,
  reason,
  useNow,
  type WithInfo,
} from './common'
import type { DashboardProps } from './App'
import { DevicesArt, Scene } from './art'
import { PrepareBoard, BoardSelect, useBoard } from './Board'
import { boardDisplays } from '../shared/board'
import { board } from '../client/board'
import { ShareWindows } from './ShareWindows'
import { Preferences } from './Preferences'
import { Guide } from './Guide'
import { lanDestination } from './PairDevices'
import { ActivityPage, DevicePage, DeviceTile, EditDevice } from './Devices'

const tabs = [
  { id: 'home', label: '远程连接', icon: MonitorSmartphone },
  { id: 'devices', label: '我的设备', icon: Laptop },
  { id: 'activity', label: '活动记录', icon: History },
  { id: 'guide', label: '使用指南', icon: BookOpen },
  { id: 'prefs', label: '设置', icon: Settings2 },
] as const
type Tab = (typeof tabs)[number]['id']

export function Dashboard(props: DashboardProps) {
  const { info, notice, devices, onDevices, demo, connect } = props
  const [tab, setTab] = useState<Tab>(props.launch?.kind === 'page' ? props.launch.page : 'home')
  const [add, setAdd] = useState(false)
  const [discover, setDiscover] = useState(false)
  const [filter, setFilter] = useState<'recent' | 'favorite'>('recent')
  const [settingsTab, setSettingsTab] = useState('general')
  const [nextVersion, nextUpdate] = useState<string>()
  useEffect(() => {
    const api = window.star?.companion
    if (!api) return
    let live = true
    function refresh() {
      void api?.({ type: 'status' })
        .then((s) => {
          if (live) nextUpdate(s.newer ? s.latest : undefined)
        })
        .catch(() => {})
    }
    refresh()
    const timer = setInterval(refresh, 20000)
    window.addEventListener('focus', refresh)
    return () => {
      live = false
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [tab])
  const list =
    filter === 'recent'
      ? devices.filter((d) => d.last > 0).sort((a, b) => b.last - a.last)
      : devices.filter((d) => d.favorite)
  const toggle = (d: Device) =>
    onDevices(devices.map((item) => (item === d ? { ...item, favorite: !item.favorite } : item)))
  const prefs = (id: string) => {
    setSettingsTab(id)
    setTab('prefs')
  }
  const nav = (t: (typeof tabs)[number]) => (
    <button
      key={t.id}
      className={'nav-item ' + (t.id === tab ? 'active' : '')}
      aria-current={t.id === tab ? 'page' : undefined}
      onClick={() => {
        setTab(t.id)
        if (t.id === 'prefs') setSettingsTab('general')
      }}
    >
      <t.icon size={20} />
      {t.label}
    </button>
  )
  const ready = info.share.status === 'ready'
  const lock = () => {
    if (!info.hasLock) {
      prefs('security')
      notice('请先设置本机安全码')
      return
    }
    void window.star?.lock().catch((e) => notice(reason(e)))
  }
  return (
    <div className="shell">
      <aside className="side">
        <Brand />
        <nav>{tabs.slice(0, 3).map(nav)}</nav>
        <nav className="lower">{tabs.slice(3).map(nav)}</nav>
        <button className="profile" onClick={() => prefs('general')}>
          <span className="avatar">
            <Monitor size={20} />
          </span>
          <div>
            <strong title={info.settings.name}>{info.settings.name}</strong>
            <small>
              <i className={'status-dot ' + (ready ? 'online' : '')} />
              {ready ? '共享中' : '本机设备'}
            </small>
          </div>
          <ChevronRight size={15} />
        </button>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <h1>{tabs.find((t) => t.id === tab)!.label}</h1>
          <div className="top-actions">
            {tab !== 'home' && ready && (
              <button className="text-btn" onClick={() => setTab('home')}>
                <i className="status-dot online" />
                本机共享中
              </button>
            )}
            {nextVersion && tab === 'home' && (
              <button className="text-btn" onClick={() => prefs('extras')}>
                更新至 {nextVersion}
              </button>
            )}
            <IconButton title="锁定客户端" onClick={lock}>
              <LockKeyhole size={17} />
            </IconButton>
            <i className="separator" />
            <WinControls />
          </div>
        </header>
        <main className="page" key={tab}>
          {tab === 'home' && (
            <div className="home page-inner">
              {props.troubleshooting}
              <div className="pair-grid">
                <ConnectCard {...props} />
                <ShareCard {...props} network={() => prefs('network')} />
              </div>
              <section className="recent">
                <div className="section-title">
                  <div className="text-tabs">
                    <button
                      className={filter === 'recent' ? 'chosen' : ''}
                      onClick={() => setFilter('recent')}
                    >
                      最近连接
                    </button>
                    <button
                      className={filter === 'favorite' ? 'chosen' : ''}
                      onClick={() => setFilter('favorite')}
                    >
                      收藏设备
                    </button>
                  </div>
                  <button className="text-btn subtle" onClick={() => setTab('devices')}>
                    全部设备
                    <ChevronRight size={15} />
                  </button>
                </div>
                <div className="device-grid">
                  {list.slice(0, 5).map((d) => (
                    <DeviceTile
                      key={d.origin + d.id}
                      device={d}
                      connect={connect}
                      favorite={() => toggle(d)}
                    />
                  ))}
                  {filter === 'recent' && (
                    <button className="demo-tile tile" onClick={demo}>
                      <div className="demo-art">
                        <Scene />
                        <span className="demo-tag">本机体验</span>
                      </div>
                      <div className="tile-line">
                        <span className="mini-icon">
                          <Monitor size={18} />
                        </span>
                        <div>
                          <strong>体验桌面</strong>
                          <small>无需第二台设备</small>
                        </div>
                        <ArrowRight size={17} />
                      </div>
                    </button>
                  )}
                  <button className="add-tile tile" onClick={() => setAdd(true)}>
                    <span>
                      <Plus size={24} />
                    </span>
                    <strong>{filter === 'favorite' ? '添加收藏设备' : '添加设备'}</strong>
                  </button>
                  {filter === 'recent' && list.length === 0 && (
                    <button className="tile discovery-tile" onClick={() => setDiscover(true)}>
                      <div className="radar-art">
                        <Radar size={35} />
                      </div>
                      <strong>发现附近设备</strong>
                      <small>查找同一局域网的星渡电脑</small>
                    </button>
                  )}
                </div>
              </section>
              <div className="page-foot">
                <ShieldCheck size={15} />
                连接前由本机确认，结束后临时验证码自动更新
              </div>
            </div>
          )}
          {tab === 'devices' && <DevicePage {...props} discover={() => setDiscover(true)} />}
          {tab === 'activity' && <ActivityPage {...props} />}
          {tab === 'prefs' && <Preferences {...props} initial={settingsTab} />}
          {tab === 'guide' && <Guide info={info} onDemo={demo} prefs={prefs} navigate={setTab} />}
        </main>
      </div>
      {discover && <Discover {...props} onClose={() => setDiscover(false)} />}
      {add && (
        <EditDevice
          info={info}
          notice={notice}
          onClose={() => setAdd(false)}
          onSave={(d) => {
            const next = [d, ...devices.filter((item) => item.origin !== d.origin || item.id !== d.id)]
            if (next.length > deviceLimit) return notice('地址簿已满，请先移除不再使用的设备')
            onDevices(next)
            setFilter(d.favorite ? 'favorite' : 'recent')
            setAdd(false)
            if (!d.favorite) setTab('devices')
            notice(d.favorite ? '已加入收藏' : '设备已保存')
          }}
        />
      )}
    </div>
  )
}
function ConnectCard({ info, notice, connect, launch }: DashboardProps) {
  const [raw, setValue] = useState(launch?.kind === 'connect' ? launch.address : '')
  const [remember, setRemember] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const version = useRef(0)
  const [scanning, setScanning] = useState(false)
  function setRaw(v: string) {
    version.current++
    setValue(v)
    setRemember(false)
    setScanning(false)
  }
  async function decode(image: File) {
    const attempt = ++version.current
    setScanning(true)
    try {
      const result = await readInvitation(image)
      if (attempt === version.current) {
        setRaw(result.text)
        notice('已识别星渡邀请，请核对目标设备后发起连接')
      }
    } catch (e) {
      if (attempt === version.current) {
        setRaw('')
        notice(reason(e))
      }
    } finally {
      if (attempt === version.current) setScanning(false)
    }
  }
  useEffect(
    () => () => {
      version.current++
    },
    [],
  )
  let canPair = false
  let preview = ''
  if (raw.includes('#'))
    try {
      const dest = parseDestination(raw)
      canPair = !!dest.pin && lanDestination(dest)
      if (dest.pin) preview = (dest.id ? formatId(dest.id) + '  ·  ' : '') + new URL(dest.origin).host
    } catch {
      /* Incomplete address. */
    }
  const [mode, setMode] = useState<Intent>(launch?.kind === 'connect' ? launch.mode : 'control')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (scanning) return
    const code = raw.replace(/\s/g, '')
    if (/^[1-9]\d{8}$/.test(code) && !info.settings.network.relay) {
      notice('正在局域网查找设备…')
      void window
        .star!.nearby()
        .then((list) => {
          const found = list.filter((d) => d.id === code)
          if (found.length === 1) {
            notice('找到 ' + found[0].name)
            connect({ ...found[0], pin: '', fingerprint: '' }, mode)
          } else notice('未发现唯一设备，请粘贴完整邀请链接或配置信令服务')
        })
        .catch((e) => notice(reason(e)))
      return
    }
    try {
      const dest = parseDestination(raw, info.settings.network.relay)
      if (info.share.addresses.includes(dest.origin) && (!dest.id || dest.id === info.id))
        throw Error('这是本机的共享地址，试试下方的体验桌面')
      connect({ ...dest, remember: canPair && remember }, mode)
    } catch (err) {
      notice(reason(err))
    }
  }
  return (
    <form className="card connect-card" onSubmit={submit}>
      <DevicesArt />
      <div className="hero-title">
        <h2>连接远程设备</h2>
        <p>从这里访问另一台电脑</p>
      </div>
      <div className="connect-form">
        <Modes value={mode} onChange={setMode} />
        <div
          className="input-combo target-field"
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('Files')) e.preventDefault()
          }}
          onDrop={(e) => {
            if (e.dataTransfer.files.length) {
              e.preventDefault()
              void decode(e.dataTransfer.files[0])
            }
          }}
          onPaste={(e) => {
            if (e.clipboardData.files.length) {
              e.preventDefault()
              void decode(e.clipboardData.files[0])
            }
          }}
        >
          <input
            type={raw.includes('#') ? 'password' : 'text'}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="邀请链接、IP 地址或设备码"
            value={raw}
            onChange={(e) => setRaw(e.target.value)}
            aria-label="远程设备地址"
          />
          {raw ? (
            <IconButton title="清空地址" onClick={() => setRaw('')}>
              <X size={16} />
            </IconButton>
          ) : (
            <IconButton
              title="粘贴邀请"
              onClick={() =>
                readClip()
                  .then((t) => setRaw(t.trim().slice(0, 1024)))
                  .catch(() => notice('请使用 Ctrl + V 粘贴'))
              }
            >
              <ClipboardPaste size={18} />
            </IconButton>
          )}
          <IconButton
            title="从图片识别邀请二维码"
            disabled={scanning}
            onClick={() => file.current?.click()}
          >
            {scanning ? <LoaderCircle className="spin" size={16} /> : <ScanLine size={18} />}
          </IconButton>
        </div>
        <input
          ref={file}
          hidden
          type="file"
          aria-label="选择邀请图片"
          accept="image/png,image/jpeg,image/webp"
          onChange={(e) => {
            const item = e.target.files?.[0]
            e.target.value = ''
            if (item) void decode(item)
          }}
        />
        {preview && (
          <div className="target-preview" title={preview}>
            <ShieldCheck size={14} />
            <span>{preview}</span>
          </div>
        )}
        {canPair && (
          <label className="check-line pair-check">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            申请局域网配对 · 30 天免输码，仍需确认
          </label>
        )}
        <button className="connect-cta large" type="submit" disabled={scanning}>
          发起连接
          <ArrowRight size={19} />
        </button>
      </div>
    </form>
  )
}
export function Discover({
  connect,
  onClose,
  devices,
  notice,
}: Pick<DashboardProps, 'connect' | 'devices' | 'notice'> & { onClose: () => void }) {
  const [items, setItems] = useState<Nearby[]>([])
  const [busy, setBusy] = useState(true)
  const [mode, setMode] = useState<Intent>('control')
  async function refresh() {
    setBusy(true)
    try {
      setItems(await window.star!.nearby())
    } catch (e) {
      notice(reason(e))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void refresh()
  }, [])
  return (
    <Modal title="发现附近设备" onClose={onClose} icon={<Radar size={22} />}>
      <div className="stack">
        <Modes value={mode} onChange={setMode} />
        {busy ? (
          <div className="searching">
            <LoaderCircle className="spin" size={24} />
            正在查找同一局域网的星渡设备…
          </div>
        ) : items.length ? (
          items.map((n) => (
            <button
              key={n.origin}
              className="request-summary nearby-row"
              onClick={() => {
                const trusted = devices.find((d) => d.id === n.id && d.origin === n.origin)
                onClose()
                connect(
                  { origin: n.origin, id: n.id, pin: '', fingerprint: trusted?.fingerprint || '' },
                  mode,
                )
              }}
            >
              <Monitor size={19} />
              <div>
                <strong>{n.name}</strong>
                <small>
                  {formatId(n.id)} · {n.origin.replace('https://', '')}
                </small>
              </div>
              <ChevronRight size={16} />
            </button>
          ))
        ) : (
          <p className="note">
            没有找到设备。请确认两台电脑在同一局域网，对方已在设置的网络页启用“允许附近设备发现”，并已开启本机共享。
          </p>
        )}
        <p className="note">
          附近设备信息仅用于查找。首次连接仍需核对证书指纹，输入验证码并由对方确认。
        </p>
        <button className="secondary" disabled={busy} onClick={() => void refresh()}>
          <RefreshCw size={16} />
          重新查找
        </button>
      </div>
    </Modal>
  )
}
function ShareCard({
  info,
  devices,
  share,
  notice,
  network,
}: DashboardProps & { network: () => void }) {
  const state = info.share
  const ready = state.status === 'ready',
    opening = state.status === 'opening'
  const [visible, setVisible] = useState(false)
  const [route, setRoute] = useState<'lan' | 'relay' | 'mobile'>(state.mobile ? 'mobile' : state.route)
  const [mobileSetup, setMobileSetup] = useState(!!state.mobile && opening)
  const [invite, setInvite] = useState(false)
  const [digest, showDigest] = useState(false)
  const pages = useBoard()
  const [preparing, setPreparing] = useState(false)
  const [checkingScreen, checkScreen] = useState(false)
  useEffect(() => {
    if (mobileSetup && state.mobile === 'online' && ready) {
      setMobileSetup(false)
      if (!state.pending && !state.active) setInvite(true)
    }
  }, [mobileSetup, state.mobile, ready, state.pending, state.active])
  useEffect(() => {
    if (info.share.pending) {
      setPreparing(false)
      checkScreen(false)
      showDigest(false)
      setInvite(false)
    }
  }, [info.share.pending])
  const now = useNow()
  const configured = !!(info.settings.network.relay && info.settings.network.token)
  const url = ready ? inviteUrl(state.addresses[0], info.id, state.secret, state.fingerprint) : ''
  const [qr, setQr] = useState('')
  useEffect(() => {
    setQr('')
    if (!invite || !url) return
    let stale = false
    void QRCode.toDataURL(url, {
      width: 420,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#13254aff', light: '#ffffffff' },
    })
      .then((data) => {
        if (!stale) setQr(data)
      })
      .catch(() => {
        if (!stale) notice('二维码生成失败，可复制完整邀请')
      })
    return () => {
      stale = true
    }
  }, [invite, url])
  const code = ready && visible ? formatPin(state.pin) : '•••• ••••'
  if (state.travel && state.mobile)
    return (
      <TravelStandby
        travel={state.travel}
        loginMode={
          info.os === 'win32' && !state.browserName && !info.hasLock ? !!state.resumeOnLogin : undefined
        }
        toggleLogin={() =>
          void window
            .star!.share(state.resumeOnLogin ? 'disarm-login' : 'arm-login')
            .catch((e) => notice(reason(e)))
        }
        helper={{ info, devices, notice }}
        power={state.travelPower}
        now={now}
        checking={!!state.mobileChecking}
        connecting={!!state.pending?.returning}
        stop={() => void share('off')}
      />
    )
  return (
    <section className="card share-card">
      <div className="share-head">
        <h2>本机共享</h2>
        <span role="status" className={'status ' + (ready && !state.mobileChecking ? 'ok' : '')}>
          <i className="status-dot" />
          {state.mobileChecking
            ? '正在恢复专网'
            : ready
              ? state.mobile
                ? '手机专网'
                : '共享中'
              : opening
                ? '开启中'
                : '未开启'}
        </span>
        <button
          className="text-btn board-setup"
          aria-label="准备资料副屏"
          title="准备要在另一台设备上查看的参考图或便签"
          onClick={() => setPreparing(true)}
        >
          <Presentation size={16} />
          资料副屏{pages.length > 0 && <b>{pages.length}</b>}
        </button>
        {ready ? (
          <button className="text-btn danger-text" aria-label="关闭共享" onClick={() => share('off')}>
            <Power size={15} />
            关闭
          </button>
        ) : null}
      </div>
      {state.mobileChecking && (
        <p role="status" className="note">
          等待专网恢复，最长 15 秒。暂时不接收连接。
        </p>
      )}
      <div className="credentials">
        <div className="credential">
          <div>
            <small>本机设备码</small>
            <strong className="numeric">{formatId(info.id)}</strong>
          </div>
          <CopyButton title="复制本机设备码" value={info.id} notice={notice} />
        </div>
        <div className="credential">
          <div>
            <small>
              临时验证码{' '}
              {ready && (
                <span className="clock">
                  <Timer size={12} />
                  {duration((state.expires - now) / 1000)}
                </span>
              )}
            </small>
            <strong className={'numeric ' + (!ready || !visible ? 'masked' : '')}>{code}</strong>
          </div>
          <div className="inline">
            <IconButton
              title={visible ? '隐藏验证码' : '显示验证码'}
              disabled={!ready}
              onClick={() => setVisible(!visible)}
            >
              {visible ? <EyeOff size={17} /> : <Eye size={17} />}
            </IconButton>
            <IconButton
              title="刷新验证码和链接"
              disabled={!ready}
              onClick={() => {
                void share('refresh')
                notice('旧邀请和临时验证码已失效')
              }}
            >
              <RefreshCw size={16} />
            </IconButton>
            {ready && <CopyButton title="复制临时验证码" value={state.pin} notice={notice} />}
          </div>
        </div>
      </div>
      {info.customCode && !state.mobile && (ready ? state.route : route) === 'lan' && (
        <small className="note">局域网自定义验证码已启用，可在安全设置中移除</small>
      )}
      <div className="share-bottom">
        {ready ? (
          <div className="share-details">
            <span className="subtle">
              {state.mobile ? (
                <Signal size={15} />
              ) : state.route === 'lan' ? (
                <Wifi size={15} />
              ) : (
                <Globe size={15} />
              )}{' '}
              {state.addresses[0].replace(/^https:\/\//, '')}
            </span>
            <div className="inline">
              {state.fingerprint && (
                <button className="text-btn" onClick={() => showDigest(true)}>
                  核对指纹
                </button>
              )}
              <CopyButton value={state.addresses[0]} title="复制访问地址" notice={notice} />
            </div>
          </div>
        ) : (
          <div className="route-options">
            <button
              className="mobile-start"
              disabled={opening && !state.mobile}
              onClick={() => {
                setRoute('mobile')
                setMobileSetup(true)
              }}
            >
              <Signal size={14} />
              手机流量远控
            </button>
            <label className="minimal-select">
              {route === 'mobile' ? (
                <Signal size={16} />
              ) : route === 'lan' ? (
                <Wifi size={16} />
              ) : (
                <Globe size={16} />
              )}
              <select
                aria-label="共享方式"
                value={route}
                onChange={(e) => setRoute(e.target.value as 'lan' | 'relay' | 'mobile')}
                disabled={opening}
              >
                <option value="lan">局域网</option>
                <option value="mobile">手机流量</option>
                <option value="relay">自托管跨网</option>
              </select>
              <ChevronDown size={15} />
            </label>
          </div>
        )}
        {ready ? (
          <div className="invite-actions">
            <button
              className="primary large"
              onClick={() => copy(url, notice, '邀请链接已复制，请仅发送给信任的人')}
            >
              <Link2 size={18} />
              复制邀请链接
            </button>
            <button className="secondary large" title="扫码连接" onClick={() => setInvite(true)}>
              <QrCode size={19} />
              <span>扫码</span>
            </button>
          </div>
        ) : (
          <button
            className="primary large full"
            disabled={opening}
            onClick={() =>
              route === 'mobile'
                ? setMobileSetup(true)
                : route === 'relay' && !configured
                  ? network()
                  : share(route)
            }
          >
            <Power size={18} />
            {opening
              ? '正在开启…'
              : route === 'mobile'
                ? '设置手机流量远控'
                : route === 'relay' && !configured
                  ? '配置信令服务'
                  : '开启共享'}
          </button>
        )}
      </div>
      {info.os === 'win32' && !ready && !opening && (
        <button className="text-btn display-check" type="button" onClick={() => checkScreen(true)}>
          <MonitorUp size={14} />
          虚拟屏与本机显示器
        </button>
      )}
      {checkingScreen && !state.pending && <VirtualScreenSetup close={() => checkScreen(false)} />}
      {mobileSetup && !ready && (
        <MobileSetup
          info={info}
          notice={notice}
          start={(browser) => void share(browser ? 'mobile-web' : 'mobile')}
          close={() => {
            setMobileSetup(false)
            if (opening) void share('off')
            if (!ready) setRoute('lan')
          }}
        />
      )}
      {preparing && !info.share.pending && <PrepareBoard close={() => setPreparing(false)} />}
      {ready && digest && state.fingerprint && (
        <Modal
          title="核对本机 HTTPS 证书"
          icon={<ShieldCheck size={20} />}
          onClose={() => showDigest(false)}
        >
          <div className="stack">
            <div className="near-heading">
              <ShieldCheck />
              <div>
                <strong>{info.settings.name}</strong>
                <small>
                  {formatId(info.id)} · {new URL(state.addresses[0]).host}
                </small>
              </div>
            </div>
            <p className="note">请与手机或电视上的 SHA-256 指纹逐组比对。所有字符都相同时再继续。</p>
            <div className="near-digest host-digest">
              {state.fingerprint.match(/.{8}/g)?.map((part, i) => (
                <code key={i}>{part}</code>
              ))}
            </div>
            <button className="primary" onClick={() => showDigest(false)}>
              完成核对
            </button>
          </div>
        </Modal>
      )}
      {ready && invite && (
        <Modal title="扫码连接本机" onClose={() => setInvite(false)} icon={<QrCode size={22} />}>
          <div className="stack center-items">
            <p className="note">
              {state.browserName
                ? '手机用同一账号接入 Tailscale，用相机扫描下方邀请。'
                : state.mobile
                  ? '手机打开 Tailscale 并登录同一账号，再用星渡安卓端扫码。'
                  : state.route === 'lan'
                    ? '用同一局域网内的手机相机扫描'
                    : '使用手机相机扫描下方二维码'}
            </p>
            {qr && <img className="qr" alt="一次性邀请二维码" src={qr} />}
            <div className="hint-row">
              <Timer size={16} />
              有效期剩余 {duration((state.expires - now) / 1000)}
            </div>
            <div className="inline wrap">
              <code>{state.addresses[0]}</code>
              <CopyButton value={state.addresses[0]} notice={notice} />
            </div>
            {state.fingerprint && (
              <details>
                <summary>核对本机 HTTPS 证书</summary>
                <p className="note break">
                  此设备使用自签名证书。首次访问请核对 SHA-256 指纹，无法确认时请改用桌面端邀请链接。
                </p>
                <code className="break">{state.fingerprint.match(/.{8}/g)?.join(' ')}</code>
              </details>
            )}
            {state.browserName && (
              <p className="note centered">
                请在同一专网内用 Safari 或其他浏览器打开。系统会核验证书，若有证书警告请停止。
              </p>
            )}
            <p className="note centered">二维码包含一次性邀请，请只发给可信的人。</p>
            <div className="inline wrap">
              <button
                className="secondary"
                disabled={!qr}
                onClick={() => {
                  const data = Uint8Array.from(atob(qr.split(',')[1]), (c) => c.charCodeAt(0))
                  objectDownload(
                    new Blob([data], { type: 'image/png' }),
                    '星渡邀请-' + Date.now() + '.png',
                  )
                }}
              >
                <Download size={16} />
                保存二维码
              </button>
              <button className="primary" onClick={() => copy(url, notice)}>
                复制完整邀请
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  )
}
export function Incoming({ info, notice, onReject }: WithInfo & { onReject: () => void }) {
  const p = info.share.pending!
  const [grants, setGrants] = useState<Grant>(() =>
    info.os === 'linux' ? { ...suggestedGrant(p.mode), control: false } : suggestedGrant(p.mode),
  )
  const [displays, setDisplays] = useState<Display[]>([])
  const pages = useBoard()
  const [travel, setTravel] = useState<TravelMinutes | 0>(0)
  const [keepAwake, setKeepAwake] = useState(false)
  const [scope, setScope] = useState<'window' | 'screen' | 'board'>(
    pages.length || board.draft ? 'board' : 'screen',
  )
  const windows = scope === 'window',
    materials = scope === 'board'
  const [selected, select] = useState('')
  const [picked, pick] = useState<string[]>([])
  const [update, refresh] = useState(0)
  const resetScope = () => {
    setDisplays([])
    select('')
    setGrid(false)
    setMulti(false)
    pick([])
    setError('')
  }
  const [multi, setMulti] = useState(false)
  const [grid, setGrid] = useState(false)
  const [remember, setRemember] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const now = useNow()
  useEffect(() => {
    let stale = false
    if (p.mode !== 'files' && !materials)
      void window
        .star!.displays(windows)
        .then((list) => {
          if (stale) return
          const options = list.filter((d) => d.kind === (windows ? 'window' : 'screen'))
          setDisplays(options)
          select(windows ? '' : options[0]?.id || '')
          setError(!options.length ? '没有可用的共享来源，请切换共享类型' : '')
        })
        .catch((e) => !stale && setError(reason(e)))
    return () => {
      stale = true
    }
  }, [scope, update])
  const screen = displays.find((d) => d.id === selected)
  const chosenPages = materials
    ? picked.flatMap((id) => pages.filter((m) => m.page.id === id).map((m) => m.page))
    : []
  const choose = materials
    ? chosenPages.length
      ? boardDisplays(chosenPages)
      : []
    : windows
      ? picked.flatMap((id) => displays.filter((d) => d.id === id))
      : multi
        ? displays
        : screen
          ? [screen]
          : []
  const eligible =
    !!p.canTravel &&
    !!info.stopKey &&
    info.share.mobile === 'online' &&
    scope === 'screen' &&
    !multi &&
    choose.length === 1
  useEffect(() => {
    setTravel(0)
    setKeepAwake(false)
  }, [scope, multi, selected])
  const allow: Grant = {
    ...grants,
    control:
      grants.control && !windows && !materials && choose.length > 0 && choose.every((d) => d.canInput),
    systemAudio: grants.systemAudio && !windows && !materials && info.audioSupported,
  }
  const decline = () => {
    void window.star!.host({ type: 'decline', id: p.id }).catch((e) => notice(reason(e)))
    onReject()
  }
  const approve = async () => {
    if (p.recoveringUntil) return
    setBusy(true)
    try {
      await window.star!.host({
        type: 'decide',
        approval: {
          id: p.id,
          grants: allow,
          selected: materials ? choose[0]?.id || '' : selected,
          board: materials ? chosenPages : undefined,
          displays: choose.map((d) => d.id),
          grid: grid && canCombine(choose),
          remember: !!p.remember && remember,
          ...(eligible && travel
            ? { travelMinutes: travel, keepAwake: info.os !== 'linux' && keepAwake }
            : {}),
        },
      })
    } catch (e) {
      setError(reason(e))
      setBusy(false)
    }
  }
  return (
    <Modal
      wide
      title="有人请求连接本机"
      icon={<ShieldCheck size={22} />}
      onClose={decline}
      dismiss={false}
    >
      <div className="stack">
        <div className="request-summary">
          <span className="emblem">
            <Laptop size={25} />
          </span>
          <div>
            <strong>{p.name}</strong>
            <small>
              {p.route === 'lan' ? p.source : '自托管信令'} · 请求{intentText[p.mode]}
            </small>
          </div>
          <span className="clock">
            <Timer size={15} />
            {duration(((p.recoveringUntil || p.until) - now) / 1000)}
          </span>
        </div>
        {p.recoveringUntil && (
          <p className="note" role="status">
            手机暂时断开，正在等待原申请恢复。恢复后请核对再批准，当前仍可拒绝。
          </p>
        )}
        {p.pairedName && (
          <div className="hint-row">
            <ShieldCheck size={17} />
            已配对 · 配对时名称为「{p.pairedName}」
          </div>
        )}
        {p.customCode && (
          <div className="hint-row">
            <ShieldCheck size={17} />
            对方使用了局域网自定义验证码，请核对来访身份
          </div>
        )}
        {p.remember && (
          <Field label="允许局域网配对" hint="同意后，对方可在 30 天内免输码申请。每次连接都要你确认。">
            <Switch label="允许局域网配对" checked={remember} onChange={setRemember} />
          </Field>
        )}
        {p.mode !== 'files' ? (
          <>
            <Segments
              label="共享范围"
              items={[
                { id: 'screen', label: '显示器' },
                { id: 'window', label: '应用窗口 · 仅观看' },
                { id: 'board', label: '资料副屏' },
              ]}
              value={scope}
              onChange={(id) => {
                if (scope === id) return
                resetScope()
                setScope(id)
              }}
            />
            {materials ? (
              <BoardSelect
                items={pages}
                picked={picked}
                set={(ids) => {
                  pick(ids)
                  setGrid(false)
                }}
              />
            ) : windows ? (
              <ShareWindows
                items={displays}
                picked={picked}
                set={(ids) => {
                  pick(ids)
                  select(ids[0] || '')
                  setGrid(false)
                }}
                refresh={() => {
                  resetScope()
                  refresh((n) => n + 1)
                }}
              />
            ) : (
              <select
                aria-label="选择共享来源"
                value={selected}
                onChange={(e) => select(e.target.value)}
              >
                {displays.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} · {d.width} × {d.height}
                  </option>
                ))}
              </select>
            )}
            {!materials && !windows && info.os === 'win32' && (
              <ScreenChoice
                items={displays}
                value={screen}
                multi={multi}
                choose={(id) => {
                  select(id)
                  setMulti(false)
                  setGrid(false)
                }}
              />
            )}
            {!materials && !windows && displays.length > 1 && (
              <Field label="允许对方切换所有显示器">
                <Switch
                  label="允许切屏"
                  checked={multi}
                  onChange={(on) => {
                    setMulti(on)
                    setGrid(false)
                  }}
                />
              </Field>
            )}
            {canCombine(choose) && (
              <Field
                label="允许合并预览"
                hint={
                  materials
                    ? '可同时查看已选的多张资料页。'
                    : windows
                      ? '同时采集勾选的窗口，可在对方设备分窗查看。'
                      : '同时采集所有已选屏幕。合并预览时不能操作键鼠。'
                }
              >
                <Switch label="允许合并预览" checked={grid} onChange={setGrid} />
              </Field>
            )}
            <div className="grant-grid">
              {(Object.keys(grants) as (keyof Grant)[])
                .filter((k) => k !== 'control' || p.mode === 'control')
                .map((k) => {
                  const disabled =
                    (k === 'control' &&
                      (materials ||
                        windows ||
                        !choose.length ||
                        !info.inputSupported ||
                        !choose.every((d) => d.canInput))) ||
                    (k === 'systemAudio' && (!info.audioSupported || windows || materials))
                  return (
                    <label
                      key={k}
                      title={grantHint[k]}
                      className={'check-line ' + (disabled ? 'muted' : '')}
                    >
                      <input
                        type="checkbox"
                        checked={allow[k]}
                        disabled={disabled}
                        onChange={(e) => setGrants({ ...grants, [k]: e.target.checked })}
                      />
                      {grantText[k]}
                    </label>
                  )
                })}
            </div>
            {info.os === 'linux' && p.mode === 'control' && !materials && !windows && (
              <p className="note">
                {choose[0]?.canInput
                  ? '实验性 X11 操作默认关闭。只支持实体键位映射，中文请通过消息或手动剪贴板交换。'
                  : '此桌面未满足 X11 输入条件。仍可观看或传送文件。'}
              </p>
            )}
            {allow.control && (
              <p className="warning">
                允许控制后，对方可以操作你的电脑和应用。请先核实来访者身份，关闭敏感内容。
              </p>
            )}
            {!allow.control && <p className="note">仅分享所选画面。对方无法通过本次连接操作键鼠。</p>}
          </>
        ) : (
          <p className="note">此次只建立文件和聊天通道，不共享桌面。接收文件前仍需手动选择保存位置。</p>
        )}
        {eligible && (
          <div className="travel-consent">
            <Field label="外出访问">
              <select
                aria-label="外出访问"
                value={travel}
                onChange={(e) => {
                  const duration = Number(e.target.value) as TravelMinutes | 0
                  setTravel(duration)
                  if (!duration) setKeepAwake(false)
                }}
              >
                <option value={0}>仅本次连接</option>
                <option value={60}>保留 1 小时</option>
                <option value={240}>保留 4 小时</option>
                <option value={480}>保留 8 小时</option>
                {p.travelMax === 720 && <option value={720}>保留 12 小时</option>}
                {p.travelDay && <option value={1440}>保留 24 小时（仅限本人手机）</option>}
              </select>
            </Field>
            {!!travel && info.os !== 'linux' && (
              <label className="check-line travel-power-choice">
                <input
                  type="checkbox"
                  checked={keepAwake}
                  onChange={(e) => setKeepAwake(e.target.checked)}
                />
                授权期间接电时保持唤醒，允许屏幕熄灭
              </label>
            )}
            <p className="note">
              {travel
                ? '预计到 ' +
                  expiryText(now + travel * 60000, now) +
                  '。这台专网手机可重连本屏幕，沿用已选权限，语音和录制除外。锁屏、休眠、关闭共享或按 ' +
                  info.stopKey +
                  ' 可撤销。'
                : '如需出门后重连，选择仅为这台手机保留的时长。'}
            </p>
            {!!travel && info.hasLock && info.settings.lockMinutes > 0 && (
              <p className="note">
                已设置空闲 {info.settings.lockMinutes}{' '}
                分钟自动锁定星渡。手机离开后，电脑空闲达到该时长会撤销授权。
              </p>
            )}
            {!!travel && info.settings.timeout > 0 && (
              <p className="note">单次会话达到 {info.settings.timeout} 分钟也会结束授权。</p>
            )}
          </div>
        )}
        {error && <p className="error">{error}</p>}
        <div className="actions">
          <button className="secondary" autoFocus onClick={decline}>
            拒绝
          </button>
          <button
            className="primary"
            disabled={
              busy ||
              !!p.recoveringUntil ||
              (p.mode !== 'files' && (materials ? !choose.length : !screen))
            }
            onClick={approve}
          >
            <Check size={17} />
            {eligible && travel ? '允许连接并保留授权' : '允许本次连接'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
