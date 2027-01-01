import { RouterWake } from './RouterWake'
import { PocketUpdates } from './PocketUpdates'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  ArrowRight,
  Bookmark,
  BookmarkCheck,
  ChevronRight,
  FileImage,
  ImagePlus,
  Link2,
  Monitor,
  Play,
  Power,
  ScanLine,
  ShieldCheck,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react'
import { PrivatePhone } from './PrivatePhone'
import { PhonePath, CellGuide } from './PhonePath'
import { PocketScan } from './PocketScan'
import { Radar, Tv } from 'lucide-react'
import { PocketNearby } from './PocketNearby'
import {
  deviceProfile,
  profileDefaults,
  isLocalIp,
  isMeshIp,
  isBrowserOrigin,
  validateOrigin,
  webPrefs,
  type DeviceProfile,
  type Destination,
  type LocalInfo,
} from '../shared/config'
import { ProfileEditor, ProfileSummary } from './ProfileEditor'
import type { SessionDevice } from '../shared/book'
import { DEVICE_ID, FINGERPRINT, SHORT_CODE, formatId, type Intent } from '../shared/protocol'
import { wakeAddress, wakeMac } from '../shared/lan-wake'
import {
  pocketWake,
  bundledRoute,
  observePrivate,
  privateState,
  pocketPair,
  pocketReady,
} from '../client/pocket'
import { usePocketPair } from './PocketPair'
import { invitationText, readInvitation } from '../client/invite-image'
import {
  Brand,
  Field,
  IconButton,
  Modal,
  Modes,
  Password,
  Switch,
  brandName,
  readLocal,
  reason,
  writeLocal,
  type Notify,
} from './common'
import { DevicesArt } from './art'
import { WebInbox } from './WebInbox'
import './pocket.css'

export type Favorite = SessionDevice & { label: string; wakeMac?: string; profile?: DeviceProfile }
const key = 'pocket.book'
function favorites() {
  const list = readLocal<unknown>(key, [])
  const result: Favorite[] = []
  for (const value of Array.isArray(list) ? list.slice(0, 24) : []) {
    try {
      const { origin, id, fingerprint, label } = value
      if (
        typeof id !== 'string' ||
        !DEVICE_ID.test(id) ||
        typeof origin !== 'string' ||
        validateOrigin(origin) !== origin ||
        typeof fingerprint !== 'string' ||
        typeof label !== 'string' ||
        !brandName(label)
      )
        continue
      if (isLocalIp(new URL(origin).hostname) ? !FINGERPRINT.test(fingerprint) : !!fingerprint) continue
      if (result.some((v) => v.id === id && v.origin === origin)) continue
      const parsed = deviceProfile.safeParse(value.profile)
      result.push({
        origin,
        id,
        fingerprint,
        label: brandName(label),
        wakeMac: wakeAddress(origin) ? wakeMac(value.wakeMac) : undefined,
        profile: parsed.success ? parsed.data : undefined,
      })
    } catch {
      /* Ignore invalid entries restored by the OS. */
    }
  }
  return result
}
function sameFavorite(item: Favorite, identity: SessionDevice) {
  return (
    item.origin === identity.origin &&
    item.id === identity.id &&
    item.fingerprint === identity.fingerprint
  )
}
export function pocketFavorite(target: SessionDevice) {
  return favorites().find((item) => sameFavorite(item, target))
}
// Only explicit opt-in after a successful start may create a shortcut.
// Construct the stored object field by field: the dial request can also carry a PIN.
export function rememberApproved(target: SessionDevice, label: string): Favorite | undefined {
  const { id, origin, fingerprint } = target
  if (!DEVICE_ID.test(id) || validateOrigin(origin) !== origin) return
  if (isLocalIp(new URL(origin).hostname) ? !FINGERPRINT.test(fingerprint) : !!fingerprint) return
  const items = favorites()
  const prior = items.find((item) => item.id === id && item.origin === origin)
  if (prior) return sameFavorite(prior, target) ? prior : undefined
  if (items.length >= 24) return
  const item = { id, origin, fingerprint, label: brandName(label) || '电脑 ' + id.slice(-4) }
  if (writeLocal(key, [item, ...items])) return item
}

function PairedConnect({
  item,
  busy,
  connect,
}: {
  item: Favorite
  busy: boolean
  connect: () => void
}) {
  const [until, set] = useState(0)
  useEffect(() => {
    if (!item.fingerprint) return
    let alive = true
    const refresh = () => {
      void pocketPair('pair-check', item)
        .then((expiration) => {
          if (alive) set(expiration)
        })
        .catch(() => {
          if (alive) set(0)
        })
    }
    refresh()
    window.addEventListener('star-pocket-visible', refresh)
    return () => {
      alive = false
      window.removeEventListener('star-pocket-visible', refresh)
    }
  }, [item])
  if (until <= Date.now()) return null
  return (
    <button
      type="button"
      className="text-btn fast-apply"
      disabled={busy}
      aria-label={'向' + item.label + '免码申请'}
      onClick={() => {
        if (until <= Date.now()) return set(0)
        connect()
      }}
    >
      免码申请
    </button>
  )
}
export function changePocketProfile(identity: SessionDevice, profile?: DeviceProfile) {
  const items = favorites()
  const current = items.find((item) => sameFavorite(item, identity))
  if (!current) return
  const next = { ...current, profile: profile ? deviceProfile.parse(profile) : undefined }
  if (
    writeLocal(
      key,
      items.map((item) => (item === current ? next : item)),
    )
  )
    return next
}
import { TravelList } from './Travel'
type Props = {
  troubleshooting?: ReactNode
  info: LocalInfo
  invitation: Destination
  load: (value: Destination) => void
  notice: Notify
  practice: () => void
  television: () => void
  join: (request: {
    dest: Destination
    mode: Intent
    name: string
    returnId?: string
    saveComputer?: boolean
  }) => void
}
const blank = (): Destination => ({ origin: '', pin: '', id: '', fingerprint: '' })
export function Pocket({
  troubleshooting,
  info,
  invitation: dest,
  load,
  notice,
  practice,
  join,
  television,
}: Props) {
  const [discover, find] = useState(false)
  const image = useRef<HTMLInputElement>(null)
  const [raw, type] = useState('')
  const [busy, working] = useState(false)
  const [name, rename] = useState(info.settings.name)
  const [mode, select] = useState<Intent>('control')
  const [pin, code] = useState('')
  const [saved, list] = useState(favorites)
  const [keep, rememberAfter] = useState(false)
  const [editing, edit] = useState<Favorite>()
  const [deleting, remove] = useState<Favorite>()
  const [error, warn] = useState('')
  const [ready, online] = useState(pocketReady)
  const [explain, help] = useState(false)
  const [camera, showCamera] = useState(false)
  const scan = useRef(0)
  const match = (f: Favorite) => f.id === dest.id && f.origin === dest.origin
  const known = saved.find(match)
  const changed = !!known && known.fingerprint !== dest.fingerprint
  const target = dest.id && dest.origin
  const trustedSite = !!target && isBrowserOrigin(dest.origin)
  const mesh = trustedSite || (!!target && isMeshIp(new URL(dest.origin).hostname))
  const network = useSyncExternalStore(observePrivate, privateState)
  const waiting = mesh && bundledRoute(network) === 'waiting'
  const pair = usePocketPair(dest, !!(ready && dest.fingerprint && (known || keep) && !changed), notice)
  const store = (next: Favorite[]) => {
    if (!writeLocal(key, next)) {
      notice('本机存储空间不足，请先清理')
      return false
    }
    list(next)
    return true
  }
  useEffect(() => {
    const done = () => online(true)
    if (pocketReady()) done()
    window.addEventListener('star-pocket-ready', done)
    return () => {
      scan.current++
      window.removeEventListener('star-pocket-ready', done)
    }
  }, [])
  useEffect(() => {
    scan.current++
    working(false)
    rememberAfter(false)
    type('')
    warn('')
    code('')
    edit(undefined)
    remove(undefined)
    help(false)
  }, [dest])
  useEffect(() => {
    select((!changed && known?.profile?.mode) || 'control')
  }, [dest])
  const paste = () => {
    try {
      load(invitationText(raw.trim()))
    } catch {
      warn('请粘贴完整邀请，包括设备码和一次性凭证。局域网邀请还需包含证书指纹。')
    }
  }
  const read = async (file: File) => {
    const nonce = ++scan.current
    working(true)
    warn('')
    try {
      const item = await readInvitation(file)
      if (nonce === scan.current) load(item.dest)
    } catch (e) {
      if (nonce === scan.current) warn(reason(e))
    } finally {
      if (nonce === scan.current) working(false)
    }
  }
  function connect() {
    const label = brandName(name)
    if (!ready) return notice('手机连接组件尚未就绪')
    if (waiting) return notice('请完成内置专网连接或改用外部连接')
    if (!label) return notice('请填写这台手机的名称')
    if (!target || (!pair.paired && !dest.pin && !SHORT_CODE.test(pin)))
      return notice('请输入对方当前的 8 位临时验证码')
    if (changed) return notice('此设备的证书指纹已变化，请核对并重新收藏')
    writeLocal('web', webPrefs({ ...info.settings, name: label }))
    const selected = {
      ...dest,
      pin: pair.paired ? '' : dest.pin || pin,
      pairId: pair.paired ? 'local' : undefined,
      remember: pair.request,
    }
    code('')
    join({ name: label, mode, dest: selected, saveComputer: !!(keep && !known) })
  }
  async function forget(favorite: Favorite) {
    if (busy) return false
    if (!favorite.fingerprint) return true
    working(true)
    try {
      await pocketPair('pair-forget', favorite)
      return true
    } catch (e) {
      notice(reason(e))
      return false
    } finally {
      working(false)
    }
  }
  const clearFavorite = async () => {
    if (!deleting || !(await forget(deleting))) return
    if (store(saved.filter((f) => f !== deleting))) remove(undefined)
  }
  const wake = async () => {
    if (!known || !known.wakeMac || busy || changed || !ready) return
    const stored = pocketFavorite(known)
    if (!stored || stored.wakeMac !== known.wakeMac) return notice('收藏信息已变化，请核对这台电脑')
    const current = scan.current
    working(true)
    try {
      const sent = await pocketWake(known.origin, known.wakeMac)
      if (current === scan.current)
        notice(sent ? '已发送一个局域网唤醒包。请等待电脑启动后再连接。' : '已取消唤醒')
    } catch (e) {
      if (current === scan.current) notice(reason(e))
    } finally {
      if (current === scan.current) working(false)
    }
  }
  const save = async () => {
    if (!editing || !brandName(editing.label)) return
    if (saved.length >= 24 && !known) return notice('最多可收藏 24 台设备')
    const mac = wakeAddress(dest.origin) ? wakeMac(editing.wakeMac) : undefined
    if (editing.wakeMac?.trim() && !mac) return notice('请检查电脑的网卡 MAC 地址，或留空关闭唤醒')
    const favorite = {
      wakeMac: mac,
      id: dest.id,
      origin: dest.origin,
      fingerprint: dest.fingerprint,
      label: brandName(editing.label),
      profile: editing.profile ? deviceProfile.parse(editing.profile) : undefined,
    }
    if (changed && known && !(await forget(known))) return
    if (store([favorite, ...saved.filter((f) => !match(f))])) {
      select(favorite.profile?.mode || mode)
      edit(undefined)
      notice('已收藏设备，未保存邀请凭证')
    }
  }
  const remember = () =>
    edit({
      id: dest.id,
      origin: dest.origin,
      fingerprint: dest.fingerprint,
      label: known?.label || '电脑 ' + dest.id.slice(-4),
      wakeMac: changed ? undefined : known?.wakeMac,
      profile: changed ? undefined : known?.profile,
    })
  return (
    <main className="pocket">
      <div className="pocket-frame">
        <header>
          <Brand />
          <div className="inline">
            <button className="text-btn" onClick={television}>
              <Tv size={15} />
              大屏
            </button>
            <button className="text-btn" onClick={() => help(true)}>
              连接帮助
            </button>
          </div>
        </header>
        {troubleshooting}
        <PocketUpdates disabled={busy || camera || !ready} banner />
        <WebInbox notice={notice} />
        <TravelList
          name={info.settings.name}
          join={join}
          notice={notice}
          busy={busy || !ready || camera}
        />
        {!target && saved.length > 0 && (
          <section className="pocket-book">
            <h3>收藏的设备</h3>
            <small className="note">有效外出授权请点上方「重新连接」。免码申请仍需电脑端确认。</small>
            {saved.map((item) => (
              <div key={item.id + item.origin} className="card inline">
                <button
                  className="pocket-row"
                  onClick={() =>
                    load({ id: item.id, origin: item.origin, fingerprint: item.fingerprint, pin: '' })
                  }
                >
                  <span className="mini-icon">
                    <Monitor size={18} />
                  </span>
                  <span>
                    <strong>{item.label}</strong>
                    <small>
                      {formatId(item.id)} · {new URL(item.origin).host}
                    </small>
                  </span>
                  <ChevronRight size={16} />
                </button>
                {ready && item.fingerprint && (
                  <PairedConnect
                    item={item}
                    busy={busy || camera}
                    connect={() => {
                      const label = brandName(name)
                      if (!label) return notice('请填写这台手机的名称')
                      if (
                        isMeshIp(new URL(item.origin).hostname) &&
                        bundledRoute(network) === 'waiting'
                      )
                        return notice('请先连接原来的专网')
                      if (!pocketFavorite(item)) return notice('收藏信息已变化，请重新核对设备')
                      const { id, origin, fingerprint } = item
                      join({
                        name: label,
                        mode: item.profile?.mode || 'control',
                        dest: { id, origin, fingerprint, pin: '', pairId: 'local' },
                      })
                    }}
                  />
                )}
                <IconButton title={'移除收藏 ' + item.label} onClick={() => remove(item)}>
                  <Trash2 size={16} />
                </IconButton>
              </div>
            ))}
          </section>
        )}
        <PrivatePhone busy={busy || !ready || camera} />
        {!target && !network && <CellGuide ready={ready} />}
        {!target ? (
          <section className="card pocket-connect">
            <div className="pocket-hero">
              <div>
                <small>
                  <Smartphone size={13} />
                  {network ? '星渡专网 · 安卓主控端' : '安卓主控端'}
                </small>
                <h1>连接我的电脑</h1>
                <p>载入邀请，再向对方申请连接。</p>
              </div>
              <DevicesArt />
            </div>
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault()
                paste()
              }}
            >
              <label>
                邀请链接
                <Password
                  value={raw}
                  onChange={(v) => {
                    type(v.slice(0, 1024))
                    warn('')
                  }}
                  placeholder="粘贴电脑发来的完整邀请"
                />
              </label>
              {error && (
                <p className="error" role="alert">
                  {error}
                </p>
              )}
              <button className="primary large" disabled={!raw.trim() || busy}>
                <Link2 size={18} />
                载入邀请
              </button>
              <div className="pocket-scan-row">
                <button
                  type="button"
                  className="secondary"
                  disabled={busy || !ready}
                  onClick={() => showCamera(true)}
                >
                  <ScanLine size={17} />
                  扫一扫
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => image.current?.click()}
                >
                  <ImagePlus size={17} />
                  {busy ? '正在识别…' : '选择二维码图片'}
                </button>
              </div>
              <input
                type="file"
                hidden
                ref={image}
                aria-label="邀请二维码图片"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  if (file) void read(file)
                }}
              />
              <button
                type="button"
                className="text-btn"
                disabled={busy || !ready}
                onClick={() => find(true)}
              >
                <Radar size={16} />
                发现附近电脑
              </button>
              <small className="centered">也可在其他应用中选择分享链接到星渡远程</small>
            </form>
          </section>
        ) : (
          <section className="card pocket-target stack">
            <div className="inline">
              <span className="mini-icon">
                <Monitor size={20} />
              </span>
              <div className="pocket-address">
                <h2>{known?.label || '远程设备'}</h2>
                <b>{formatId(dest.id)}</b>
              </div>
              <IconButton title="更换设备" onClick={() => load(blank())}>
                <X size={18} />
              </IconButton>
            </div>
            <div className="pocket-route">
              <div className="inline wrap">
                <ShieldCheck size={16} />
                {trustedSite
                  ? '手机专网 · 系统证书验证'
                  : mesh
                    ? '手机专网 · 核验证书指纹'
                    : dest.fingerprint
                      ? '局域网 · 核验证书指纹'
                      : '自托管 · 系统证书验证'}
              </div>
              <code>{dest.origin}</code>
              {dest.fingerprint && (
                <details>
                  <summary>查看 SHA-256 指纹</summary>
                  <code>{dest.fingerprint.match(/.{8}/g)?.join(' ')}</code>
                </details>
              )}
              {changed && (
                <div className="warning">
                  收藏记录与新邀请的证书不同。请先与对方核实，确认后重新收藏。
                </div>
              )}
              <button type="button" className="text-btn" onClick={remember}>
                {known ? <BookmarkCheck size={15} /> : <Bookmark size={15} />}
                {changed ? '核对并重新收藏' : known ? '编辑收藏' : '收藏这台设备'}
              </button>
            </div>
            {!changed && known?.wakeMac && (
              <div className="stack">
                <button
                  className="secondary"
                  type="button"
                  disabled={!ready || busy || camera}
                  onClick={() => void wake()}
                >
                  <Power size={16} />
                  局域网唤醒
                </button>
                <small className="note">
                  直接唤醒限同一局域网。在外可用已授权的家中电脑代发，或通过 VPN
                  登录支持唤醒的路由器。唤醒不会自动登录 Windows。
                </small>
                <RouterWake />
              </div>
            )}
            {(dest.fingerprint || trustedSite) && !changed && (
              <PhonePath
                key={dest.origin + dest.id + dest.fingerprint}
                dest={dest}
                ready={ready}
                busy={busy}
                working={working}
              />
            )}
            <label>
              手机名称
              <input maxLength={40} value={name} onChange={(e) => rename(e.target.value)} />
            </label>
            <div className="mode-selector">
              连接方式
              <Modes value={mode} onChange={select} />
            </div>
            {!changed && known?.profile && <ProfileSummary value={known.profile} />}
            {!known && saved.length < 24 && (
              <Field
                label="记住这台电脑"
                hint="连接成功后保存在本机，不保存验证码。异地重连需另开外出访问。"
              >
                <Switch label="记住这台电脑" checked={keep} onChange={rememberAfter} />
              </Field>
            )}
            {pair.panel}
            {pair.paired ? null : dest.pin ? (
              <div className="hint-row">
                <ShieldCheck size={16} />
                已载入一次性邀请
              </div>
            ) : (
              <label>
                临时验证码
                <input
                  autoComplete="one-time-code"
                  type="password"
                  inputMode="numeric"
                  maxLength={8}
                  value={pin}
                  placeholder="8 位临时验证码"
                  onChange={(e) => code(e.target.value.replace(/\D/g, '').slice(0, 8))}
                />
              </label>
            )}
            <button
              className="primary large"
              disabled={
                !ready ||
                waiting ||
                busy ||
                changed ||
                (!pair.paired && !dest.pin && !SHORT_CODE.test(pin))
              }
              onClick={connect}
            >
              申请连接
              <ArrowRight size={17} />
            </button>
            <button className="text-btn" onClick={() => load(blank())}>
              使用其他邀请
            </button>
          </section>
        )}
        {!ready && (
          <p role="status" className="note centered">
            正在载入本机连接组件…
          </p>
        )}

        {!target && (
          <button className="pocket-demo" onClick={practice}>
            <span className="mini-icon">
              <Play size={16} />
            </span>
            <span>
              <strong>先体验触控桌面</strong>
              <small>用模拟画面练习，不连接真实电脑</small>
            </span>
            <ChevronRight size={17} />
          </button>
        )}
        <PocketUpdates disabled={busy || camera || !ready} />
        <footer>
          {network ? '星渡专网' : '星渡远程'} · Android 预览版 {info.version}
        </footer>
      </div>
      {camera && (
        <PocketScan
          close={() => showCamera(false)}
          found={(target) => {
            showCamera(false)
            load(target)
          }}
        />
      )}
      {discover && (
        <PocketNearby
          close={() => find(false)}
          choose={(target) => {
            find(false)
            load(target)
          }}
        />
      )}
      {editing && (
        <Modal title={changed ? '重新核对设备' : '收藏设备'} onClose={() => edit(undefined)}>
          <div className="stack">
            <label>
              备注名
              <input
                maxLength={40}
                value={editing.label}
                onChange={(e) => edit({ ...editing, label: e.target.value })}
              />
            </label>
            <p className="note">
              本机保存设备码、地址、备注、证书指纹和你选定的偏好。配对需另行申请。
              {changed && '更新指纹会移除旧配对与原有偏好。'}
            </p>
            {wakeAddress(dest.origin) && (
              <details className="pocket-route" open={!!known?.wakeMac}>
                <summary>局域网唤醒设置</summary>
                <label>
                  网卡 MAC 地址
                  <input
                    maxLength={17}
                    autoCapitalize="characters"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="02:AB:CD:12:34:56"
                    value={editing.wakeMac || ''}
                    onChange={(e) => edit({ ...editing, wakeMac: e.target.value })}
                  />
                </label>
                <small>
                  填写电脑支持网络唤醒的网卡地址，留空关闭。地址仅保存在本机。连接到同一 Wi-Fi
                  后，在设备页点「局域网唤醒」并确认。
                </small>
              </details>
            )}
            <Field label="使用独立连接设置">
              <Switch
                label="使用独立连接设置"
                checked={!!editing.profile}
                onChange={(on) =>
                  edit({
                    ...editing,
                    profile: on ? { ...profileDefaults(info.settings), mode } : undefined,
                  })
                }
              />
            </Field>
            {editing.profile && (
              <ProfileEditor
                value={editing.profile}
                change={(profile) => edit({ ...editing, profile })}
              />
            )}
            {changed && (
              <div className="pocket-route">
                <strong>新证书指纹</strong>
                <code>{dest.fingerprint.match(/.{8}/g)?.join(' ')}</code>
                <strong>原证书指纹</strong>
                <code>{known?.fingerprint.match(/.{8}/g)?.join(' ')}</code>
              </div>
            )}
            <button
              className="primary"
              disabled={busy || !brandName(editing.label)}
              onClick={() => void save()}
            >
              {changed ? '已核对，更新收藏' : '保存收藏'}
            </button>
          </div>
        </Modal>
      )}
      {deleting && (
        <Modal title="移除收藏" onClose={() => remove(undefined)}>
          <div className="stack">
            <p>
              从本机移除“{deleting.label}
              ”的地址、指纹、独立设置和配对记录。有效的外出授权需在外出访问列表中单独移除。
            </p>
            <button className="danger" disabled={busy} onClick={() => void clearFavorite()}>
              确认移除
            </button>
          </div>
        </Modal>
      )}
      {explain && (
        <Modal title="从手机连接电脑" icon={<FileImage size={18} />} onClose={() => help(false)}>
          <div className="stack">
            <p>
              1. 在电脑首页选择「手机流量远控」。
              {network
                ? '手机点「启用内置专网」并在浏览器完成登录，返回星渡。'
                : '手机安装并打开 Tailscale。'}
              请用和电脑相同的 Tailscale 账号。同一局域网内也可直接开启共享。
            </p>
            <p>
              2.
              点“扫一扫”对准电脑上的邀请二维码，或从可信渠道获取完整链接和二维码图片。核对设备码、服务器地址和局域网证书指纹。
            </p>
            <p>
              3.
              可先点「测试连接」核对地址和证书。选择需要的权限，点「申请连接」，等电脑端确认。轻协助端仅提供观看与协作。
            </p>
            {network && (
              <p className="note">
                出门前，请在电脑上为这台手机保留外出访问。返回时先连接原来的内置专网，再点「重新连接」。清除专网身份后需重新授权。
              </p>
            )}
            <p className="note">
              安卓端使用系统
              WebView，请保持更新。首次对讲时需允许麦克风。切到后台会停止对讲，返回后需主动开启。手机暂存最多
              2 GiB，退出前请另存文件。
            </p>
            <p className="note">
              收藏局域网电脑后可另行申请配对。移除收藏会同时清除这台设备的手机配对。丢失手机时请在电脑端撤销。
            </p>
            <button
              className="text-btn danger-text"
              onClick={() => {
                help(false)
                pair.clearAll()
              }}
            >
              清除手机上的所有配对
            </button>
            <button className="primary" onClick={() => help(false)}>
              知道了
            </button>
          </div>
        </Modal>
      )}
      {pair.confirm}
    </main>
  )
}
