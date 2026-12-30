import { WebInbox } from './WebInbox'
import { quickAssist, abandonLocal } from '../client/assist'
import { AssistNetwork } from './AssistNetwork'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import QRCode from 'qrcode'
import {
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Globe2,
  MonitorUp,
  Power,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react'
import { BrowserHost } from '../client/browser-host'
import { defaults, inviteUrl, type LocalInfo } from '../shared/config'
import { webTicket, type WebListing } from '../shared/web-host'
import {
  duration,
  emptyShare,
  formatId,
  formatPin,
  grantHint,
  grantText,
  noGrants,
  type Grant,
} from '../shared/protocol'
import { Brand, Field, IconButton, Modal, Notice, Switch, brandName, copy, useNow } from './common'
import { Session } from './Session'
import './web-host.css'

function consume() {
  const ticket = new URLSearchParams(location.hash.slice(1)).get('ticket')
  if (location.hash || location.search)
    history.replaceState(null, '', quickAssist() ? '/assist' : '/host')
  return webTicket.safeParse(ticket).success ? ticket! : ''
}
function WebApproval({
  controller,
  request,
  busy,
}: {
  controller: BrowserHost
  request: NonNullable<WebListing['pending']>
  busy: boolean
}) {
  const now = useNow()
  const [grants, set] = useState(noGrants)
  const files = request.mode === 'files'
  const hasCapture = !!navigator.mediaDevices?.getDisplayMedia
  const cancel = () => controller.decline()
  return (
    <Modal title="有人请求连接" icon={<ShieldCheck size={20} />} onClose={cancel} dismiss={false}>
      <div className="stack">
        <div className="request-summary">
          <MonitorUp size={24} />
          <div>
            <strong>{request.name}</strong>
            <small>
              {files ? '仅交换文件' : '观看本次选择的画面'} · 剩余{' '}
              {duration((request.until - now) / 1000)}
            </small>
          </div>
        </div>
        <p className="note">
          名称由对方填写，请先核对身份。
          {files
            ? '不会读取屏幕或麦克风，接收文件前仍需确认。'
            : '对方无法操作键鼠。请在浏览器弹窗中选择要共享的画面，避开包含隐私信息的内容。'}
        </p>
        {!files && (
          <>
            {!hasCapture && (
              <p className="error">
                当前浏览器不支持共享画面。请拒绝本次请求，改用文件会话或桌面浏览器。
              </p>
            )}
            {(['files', 'clipboard', 'voice', 'record'] as (keyof Grant)[]).map((k) => (
              <Field key={k} label={grantText[k]} hint={grantHint[k]}>
                <Switch
                  label={grantText[k]}
                  checked={grants[k]}
                  disabled={busy}
                  onChange={(value) => set({ ...grants, [k]: value })}
                />
              </Field>
            ))}
          </>
        )}
        <div className="actions">
          <button className="secondary" onClick={cancel}>
            拒绝
          </button>
          <button
            className="primary"
            disabled={busy || (!files && !hasCapture)}
            onClick={() => void controller.approve(grants)}
          >
            {busy ? '等待授权…' : files ? '允许文件会话' : '允许并选择画面'}
          </button>
        </div>
      </div>
    </Modal>
  )
}

function HostLobby({
  state,
  controller,
  notify,
}: {
  state: WebListing
  controller: BrowserHost
  notify: (msg: string) => void
}) {
  const [visible, setVisible] = useState(false),
    [qr, setQr] = useState('')
  const now = useNow()
  const link = inviteUrl(
    state.lan?.origin || location.origin,
    state.id,
    state.secret,
    state.lan?.fingerprint || '',
  )
  useEffect(() => {
    let current = true
    setVisible(false)
    setQr('')
    void QRCode.toDataURL(link, { width: 350, margin: 2, color: { dark: '#142449', light: '#ffffff' } })
      .then((url) => {
        if (current) setQr(url)
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [link])
  return (
    <>
      <div className="hint-row">
        <span className="status-dot online" />
        等待访客申请　·　尚未采集画面
      </div>
      <div className="web-host-share">
        <div>
          <small>临时设备码</small>
          <strong className="numeric">{formatId(state.id)}</strong>
          <small>验证码 · {duration((state.expires - now) / 1000)} 后更新</small>
          <div className="inline">
            <strong className="numeric">{visible ? formatPin(state.pin) : '•••• ••••'}</strong>
            <IconButton
              title={visible ? '隐藏验证码' : '显示验证码'}
              onClick={() => setVisible(!visible)}
            >
              {visible ? <EyeOff size={17} /> : <Eye size={17} />}
            </IconButton>
            <IconButton title="刷新邀请" onClick={() => controller.rotate()}>
              <RefreshCw size={16} />
            </IconButton>
          </div>
        </div>
        {qr && <img src={qr} alt="访客邀请二维码" />}
      </div>
      {state.lan && (
        <div className="assist-id">
          <span>局域网地址</span>
          <strong>{state.lan.origin.slice(8)}</strong>
          <small>浏览器访问前请核对证书 SHA-256 指纹</small>
          <code>
            {state.lan.fingerprint
              .toUpperCase()
              .match(/.{1,8}/g)
              ?.join(' ')}
          </code>
        </div>
      )}
      <button
        className="primary large"
        onClick={() => copy(link, notify, '访客邀请已复制，请仅发送给可信的人')}
      >
        <Copy size={17} />
        复制访客邀请
      </button>
      <p className="note">
        将访客邀请交给另一台设备，保持本页打开。你确认前对方看不到任何画面。房间剩余{' '}
        {duration((state.until - now) / 1000)}。
      </p>
      <button className="text-btn danger-text" onClick={() => controller.close()}>
        关闭临时共享
      </button>
    </>
  )
}

export function WebHost() {
  const [ticket, setTicket] = useState(consume)
  const lite = quickAssist()
  const [adapter, choose] = useState('')
  const [alias, setAlias] = useState(lite ? '轻协助设备' : '网页共享端'),
    [only, setOnly] = useState(false)
  const pendingToken = useRef(ticket)
  const [toast, setToast] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  function notify(text: string) {
    setToast(text)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setToast(''), 5200)
  }
  const [controller, setController] = useState(() => new BrowserHost(notify))
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot)
  const [info] = useState<LocalInfo>(() => ({
    id: '',
    settings: defaults('网页共享端'),
    locked: false,
    hasLock: false,
    os: 'browser',
    interfaces: [],
    share: emptyShare(),
    audioSupported: false,
    inputSupported: false,
    stopKey: '',
    version: '1.5.0',
  }))
  useEffect(() => {
    const end = () => {
      abandonLocal(pendingToken.current)
      pendingToken.current = ''
      setTicket('')
      controller.close()
    }
    const receive = () => {
      if (!location.hash) return
      const next = consume()
      if (lite) return
      const view = controller.snapshot()
      if (view.peer || view.listing || view.opening) {
        notify('当前共享仍在进行，新链接尚未领取')
        return
      }
      if (!next) {
        notify('网页共享链接无效')
        return
      }
      setTicket(next)
      setController(new BrowserHost(notify))
      setToast('')
    }
    window.addEventListener('pagehide', end)
    window.addEventListener('hashchange', receive)
    return () => {
      window.removeEventListener('pagehide', end)
      window.removeEventListener('hashchange', receive)
      clearTimeout(timer.current)
      controller.close()
    }
  }, [controller])
  useEffect(() => {
    document.title =
      (state.peer ? '正在共享 · ' : state.listing?.pending ? '收到连接申请 · ' : '') +
      (lite ? '星渡轻协助' : '星渡网页共享端')
  }, [state.peer, state.listing?.pending, lite])
  const request = state.listing?.pending
  const start = () => {
    if (!brandName(alias)) return notify('请填写本次共享的显示名称')
    if (lite && !adapter) return
    pendingToken.current = ''
    controller.open(ticket, brandName(alias), only, adapter)
    setTicket('')
  }
  return (
    <>
      {state.peer ? (
        <Session
          peer={state.peer}
          webHost={controller}
          info={info}
          notice={notify}
          tv={false}
          standard={() => {}}
          save={async () => false}
          leave={() => controller.close()}
        />
      ) : (
        <div className="web-join">
          <div className="web-frame web-host">
            <Brand />
            <WebInbox notice={notify} />
            <section className="card join-card">
              <div className="join-hero">
                <div>
                  <h1>{lite ? '轻协助' : '临时网页共享'}</h1>
                  <p>{lite ? '同一局域网 · 仅本次有效' : location.host}</p>
                </div>
                <MonitorUp className="host-art" strokeWidth={1.45} />
              </div>
              <div className="join-content stack">
                {state.ended ? (
                  <>
                    <h3 className="inline">
                      <CheckCircle2 size={20} />
                      {state.ended}
                    </h3>
                    <p className="note">
                      本页没有正在共享的内容。
                      {lite ? '再次共享请重新运行轻协助。' : '再次共享需要新的网页共享链接。'}
                    </p>
                  </>
                ) : state.listing ? (
                  <HostLobby state={state.listing} controller={controller} notify={notify} />
                ) : state.opening ? (
                  <p className="hint-row">
                    <Globe2 size={18} />
                    正在连接信令服务…
                  </p>
                ) : !ticket ? (
                  <p>
                    {lite
                      ? '本次启动凭证已使用或失效，请重新打开轻协助。'
                      : '缺少有效的一次性链接。请向此服务的管理员获取网页共享链接，再用浏览器打开。'}
                  </p>
                ) : (
                  <>
                    <label>
                      向访客显示的名称
                      <input value={alias} maxLength={40} onChange={(e) => setAlias(e.target.value)} />
                    </label>
                    {lite ? (
                      <AssistNetwork token={ticket} address={adapter} choose={choose} />
                    ) : (
                      <Field label="仅使用 TURN 中继" hint="需要服务端配置，关闭时可直连">
                        <Switch label="仅使用 TURN 中继" checked={only} onChange={setOnly} />
                      </Field>
                    )}
                    <div className="hint-row">
                      <ShieldCheck size={20} />
                      确认访客后才选择画面，网页端不允许操作系统键鼠。
                    </div>
                    <button className="primary large" disabled={lite && !adapter} onClick={start}>
                      <Power size={18} />
                      开启临时共享
                    </button>
                    <p className="note">
                      可共享屏幕、窗口、标签页或仅传文件。
                      {lite ? '点击开启后才会在所选网卡接受同一子网的申请。' : '此链接仅可领取一次。'}
                      最多一位访客，最长两小时。关闭页面即停止共享。
                    </p>
                    {lite && (
                      <button
                        className="text-btn subtle"
                        onClick={() => {
                          abandonLocal(ticket)
                          pendingToken.current = ''
                          setTicket('')
                          controller.close('本次协助已取消')
                        }}
                      >
                        取消并退出轻协助
                      </button>
                    )}
                  </>
                )}
              </div>
            </section>
            {!lite && (
              <a className="text-btn" href="/">
                前往访客连接页
              </a>
            )}
          </div>
        </div>
      )}
      {request && (
        <WebApproval key={request.id} request={request} controller={controller} busy={state.busy} />
      )}
      <Notice message={toast} clear={() => setToast('')} />
    </>
  )
}
