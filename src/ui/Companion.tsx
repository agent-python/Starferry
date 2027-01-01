import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { inviteUrl } from '../shared/config'
import { leftText } from '../shared/travel'
import { game, type Action, type Game, type Status } from '../shared/companion'
import type { DashboardProps } from './App'
import { PairDevices } from './PairDevices'
import { MobileSetup } from './MobileSetup'
import { Field, Modal, Switch, reason, useNow } from './common'
import { AwayCheck } from './AwayCheck'
import { officialUpdates } from '../shared/companion'
import { WakeGuide } from './WakeGuide'
import './companion.css'

type Props = Pick<DashboardProps, 'info' | 'share' | 'notice'>
function Devices({ info, share, notice }: Props) {
  const s = info.share,
    now = useNow()
  const [setup, setSetup] = useState(false),
    [show, setShow] = useState(false)
  const [image, setImage] = useState<{ url: string; data: string }>()
  const ready =
    s.status === 'ready' && s.route === 'lan' && !s.pending && !s.active && !s.travel && s.expires > now
  const url =
    show && ready && s.addresses[0] ? inviteUrl(s.addresses[0], info.id, s.secret, s.fingerprint) : ''
  useEffect(() => {
    if (setup && ready) {
      setSetup(false)
      setShow(true)
    }
    if (s.pending || s.active || s.travel || s.status === 'off') setShow(false)
  }, [s.pending, s.active, s.travel, s.status, setup, ready])
  useEffect(() => {
    let live = true
    if (url)
      void QRCode.toDataURL(url, { width: 360, margin: 3 })
        .then((data) => {
          if (live) setImage({ url, data })
        })
        .catch(() => notice('生成失败，请刷新邀请'))
    else setImage(undefined)
    return () => {
      live = false
    }
  }, [url])
  return (
    <>
      <h3>个人设备</h3>
      <p className="note">
        在电脑旁扫码，核对手机后再授权。专网外出访问支持限时重连。局域网配对只记住身份。
      </p>
      {s.status === 'off' ? (
        <div className="inline wrap">
          {info.mobileAvailable && (
            <button className="primary" onClick={() => setSetup(true)}>
              设置外出访问
            </button>
          )}
          <button className="secondary" onClick={() => void share('lan').then(() => setShow(true))}>
            开启局域网共享并扫码
          </button>
        </div>
      ) : (
        <>
          {s.travel ? (
            <Field
              label={s.travel.name}
              hint={s.travel.screen + ' · ' + (s.travel.control ? '可控制' : '仅观看')}
            >
              剩余 {leftText(s.travel.expires, now)}
            </Field>
          ) : ready ? (
            <button className="secondary" onClick={() => setShow(true)}>
              显示本次配对二维码
            </button>
          ) : (
            <p className="note">共享已开启。请在首页查看当前申请或连接。</p>
          )}
          <button className="secondary danger-text" onClick={() => void share('off')}>
            关闭共享并撤销外出访问
          </button>
        </>
      )}
      {setup && !ready && (
        <MobileSetup
          info={info}
          notice={notice}
          start={(browser) => void share(browser ? 'mobile-web' : 'mobile')}
          close={() => {
            setSetup(false)
            if (s.status === 'opening') void share('off')
          }}
        />
      )}
      {url && (
        <Modal title={s.mobile ? '绑定外出手机' : '局域网配对'} onClose={() => setShow(false)}>
          <div className="stack center-items">
            {image?.url === url && <img className="qr" src={image.data} alt="一次性配对邀请" />}
            <p>
              {s.mobile
                ? '用同一专网的手机扫码。收到申请后选一个显示器，在电脑上选择外出访问时长。兼容的手机最长可选 24 小时。'
                : '用同一局域网的星渡安卓端扫码，勾选申请配对。电脑端批准后 30 天内免输码，仍需确认。'}
            </p>
            <small>
              邀请剩余 {Math.ceil((s.expires - now) / 1000)} 秒。请勿截图转发。关闭此窗口不会关闭共享。
            </small>
            <button className="secondary" onClick={() => void share('refresh')}>
              更换邀请
            </button>
          </div>
        </Modal>
      )}
      <PairDevices notice={notice} />
    </>
  )
}
export function Companion(props: Props) {
  const { info, notice } = props
  const [state, set] = useState<Status>(),
    [busy, wait] = useState(false),
    [error, fail] = useState('')
  const [origin, source] = useState(''),
    [auto, toggle] = useState(false)
  const [session, edit] = useState<Game>({ host: '', title: 'Desktop', preset: 'balanced' })
  const call = window.star?.companion
  useEffect(() => {
    if (!call) return
    let live = true
    void call({ type: 'status' })
      .then((v) => {
        if (live) {
          set(v)
          source(v.origin)
          toggle(v.auto)
        }
      })
      .catch((e) => fail(reason(e)))
    const timer = setInterval(() => {
      void call({ type: 'status' })
        .then((v) => {
          if (live) set(v)
        })
        .catch(() => {})
    }, 5000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [])
  async function run(a: Action) {
    if (!call || busy) return
    wait(true)
    fail('')
    try {
      const v = await call(a)
      set(v)
      if (v.message) notice(v.message)
      if (a.type === 'source') source(v.origin)
    } catch (e) {
      fail(reason(e))
    } finally {
      wait(false)
    }
  }
  const [client, setClient] = useState<'RDP' | 'TigerVNC' | 'RustDesk'>('RDP')
  const [target, setTarget] = useState(''),
    [port, setPort] = useState('')
  const locked = busy || info.share.status !== 'off'
  const changed = origin !== state?.origin || auto !== state?.auto
  return (
    <div className="stack companion">
      <Devices {...props} />
      {info.os === 'win32' && state && (
        <>
          <Field
            label="登录 Windows 后打开星渡"
            hint="默认只打开界面。仅本机明确预约后可恢复一次本人手机待命。"
          >
            <Switch
              label="登录后启动"
              checked={state.startup}
              disabled={locked}
              onChange={(enabled) => void run({ type: 'autostart', enabled })}
            />
          </Field>
          <AwayCheck info={info} startup={state.startup} />
          <WakeGuide locked={locked} />
          <h3>版本更新 · {info.version}</h3>
          {info.share.status !== 'off' && (
            <p className="note">请先关闭共享，再更改本机配置或启动独立串流。</p>
          )}
          <Field
            label="更新来源"
            block
            hint="官方更新会验证清单签名和文件内容。自建下载站仅支持手动保存安装文件。"
          >
            <input
              aria-label="可信下载站"
              placeholder="https://www.example.com"
              value={origin}
              disabled={locked}
              onChange={(e) => source(e.target.value)}
            />
          </Field>
          {origin !== officialUpdates && (
            <button className="text-btn" disabled={locked} onClick={() => source(officialUpdates)}>
              恢复官方地址
            </button>
          )}
          <Field
            label="启动后和每天检查一次"
            hint="仅在应用运行时检查。发现新版本时显示系统通知和首页提示。"
          >
            <Switch label="自动检查更新" checked={auto} disabled={locked} onChange={toggle} />
          </Field>
          <div className="inline wrap">
            <button
              className="secondary"
              disabled={locked || !changed}
              onClick={() => void run({ type: 'source', origin, auto })}
            >
              保存更新设置
            </button>
            <button
              className="secondary"
              disabled={locked || changed || !origin}
              onClick={() => void run({ type: 'check' })}
            >
              {state.checking ? '正在检查…' : '检查更新'}
            </button>
            {state.newer && state.installerBytes && state.latest && (
              <button
                className="primary"
                disabled={locked || changed || state.checking}
                onClick={() => void run({ type: 'install', version: state.latest! })}
              >
                {busy
                  ? '正在处理…'
                  : '下载并安装 ' +
                    state.latest +
                    ' · ' +
                    (state.installerBytes / 1e6).toFixed(1) +
                    ' MB'}
              </button>
            )}
            {state.newer && state.deltaBytes && (
              <button
                className="primary"
                disabled={locked || changed}
                onClick={() => void run({ type: 'download', delta: true })}
              >
                下载增量包 · {(state.deltaBytes / 1e6).toFixed(2)} MB
              </button>
            )}
            {state.newer && (
              <button
                className="primary"
                disabled={locked || changed}
                onClick={() => void run({ type: 'download' })}
              >
                下载便携 ZIP · {state.latest}
              </button>
            )}
          </div>
          {state.checkError && <small role="status">{state.checkError}</small>}
          {state.newer && state.installerBytes && (
            <small>下载后由你确认退出和安装。已有 MSI 安装版会原位升级，便携目录会保留。</small>
          )}
          {state.checked && (
            <small>
              上次检查 {new Date(state.checked).toLocaleString()} ·{' '}
              {state.newer ? '发现新版本 ' + state.latest : '当前无需更新'}
            </small>
          )}
          <h3>其他远程客户端</h3>
          <p className="note">仅启动本机已安装的应用。请在对应应用内验证身份和结束连接。</p>
          <div className="stack">
            <select
              aria-label="远程客户端"
              value={client}
              onChange={(e) => {
                setClient(e.target.value as typeof client)
                setPort('')
                setTarget('')
              }}
            >
              {['RDP', 'TigerVNC', 'RustDesk'].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
            <input
              aria-label="连接目标"
              placeholder={client === 'RustDesk' ? '数字设备 ID' : '主机名或 IPv4'}
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              maxLength={253}
            />
            {client !== 'RustDesk' && (
              <input
                aria-label="端口"
                type="number"
                min={1}
                max={65535}
                placeholder={client === 'RDP' ? '默认 3389' : '默认 5900'}
                value={port}
                onChange={(e) => setPort(e.target.value)}
              />
            )}
            <button
              className="secondary"
              disabled={locked || !target.trim()}
              onClick={() =>
                void run({
                  type: 'viewer',
                  client,
                  target: target.trim(),
                  port: port ? Number(port) : undefined,
                })
              }
            >
              打开 {client}
            </button>
          </div>
          <h3>原生游戏串流</h3>
          <p className="note">
            游戏电脑使用 Sunshine，本机使用 Moonlight。首次配对需在游戏电脑确认
            PIN。串流由独立应用处理，请在 Moonlight 中结束。
          </p>
          <Field label="Sunshine 主机" hint="默认安装路径检测。管理页仅在本机打开。">
            {state.sun ? (
              <button
                className="secondary"
                disabled={locked}
                onClick={() => void run({ type: 'sunshine' })}
              >
                本机管理页
              </button>
            ) : (
              '未检测到'
            )}
          </Field>
          <Field
            label="Moonlight 客户端"
            hint={
              state.moon
                ? '请填写可直达的主机名或 IPv4 地址。'
                : '请从 moonlight-stream.org 安装 Windows 客户端。'
            }
          >
            <button className="secondary" disabled={busy} onClick={() => void run({ type: 'status' })}>
              {state.running ? '已启动 · 刷新' : state.moon ? '已检测 · 刷新' : '重新检测'}
            </button>
          </Field>
          <Field label="游戏电脑">
            <input
              aria-label="游戏电脑"
              placeholder="例如 192.168.1.20"
              value={session.host}
              onChange={(e) => edit({ ...session, host: e.target.value })}
            />
          </Field>
          <Field label="应用名称">
            <input
              aria-label="应用名称"
              value={session.title}
              onChange={(e) => edit({ ...session, title: e.target.value })}
            />
          </Field>
          <Field label="串流预设">
            <select
              aria-label="串流预设"
              value={session.preset}
              onChange={(e) => edit({ ...session, preset: e.target.value as Game['preset'] })}
            >
              <option value="balanced">1080p 60 · 15 Mbps</option>
              <option value="fast">1080p 120 · 30 Mbps</option>
              <option value="detail">4K 60 · 55 Mbps</option>
            </select>
          </Field>
          <div className="inline wrap">
            <button
              className="secondary"
              disabled={
                locked ||
                !state.moon ||
                state.running ||
                !game.shape.host.safeParse(session.host).success
              }
              onClick={() => void run({ type: 'pair', host: session.host })}
            >
              配对主机
            </button>
            <button
              className="primary"
              disabled={locked || !state.moon || state.running || !game.safeParse(session).success}
              onClick={() => void run({ type: 'play', game: session })}
            >
              启动串流
            </button>
          </div>
        </>
      )}
      {busy && <p role="status">正在处理，请稍候…</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
