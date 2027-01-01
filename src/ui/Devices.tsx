import { useState, useRef } from 'react'
import {
  ArrowDownLeft,
  ArrowUpRight,
  Ban,
  Clock3,
  Download,
  File,
  History,
  Laptop,
  Monitor,
  Pencil,
  Plus,
  Power,
  Search,
  Star,
  Trash2,
  Radar,
  BookUser,
  Upload,
} from 'lucide-react'
import { bookSchema, deviceLimit, exportBook, importBook } from '../shared/book'
import {
  inviteUrl,
  parseDestination,
  profileDefaults,
  type Activity,
  type Device,
  type DeviceProfile,
} from '../shared/config'
import { ProfileEditor, ProfileSummary } from './ProfileEditor'
import { duration, formatId, type Intent } from '../shared/protocol'
import { Field, IconButton, Modal, Modes, Switch, reason, type WithInfo } from './common'
import type { Connect, DashboardProps } from './App'
import { objectDownload, randomId } from '../client/transfer'
import { Scene } from './art'

function time(ms: number) {
  if (!ms) return '尚未连接'
  const date = new Date(ms),
    now = new Date()
  return (
    (date.toDateString() === now.toDateString()
      ? '今天'
      : date.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })) +
    ' ' +
    date.toTimeString().slice(0, 5)
  )
}
function destination(d: Device) {
  return { origin: d.origin, id: d.id, fingerprint: d.fingerprint, pin: '' }
}
export function DeviceTile({
  device: d,
  connect,
  favorite,
  edit,
}: {
  device: Device
  connect: Connect
  favorite: () => void
  edit?: () => void
}) {
  const [mode, setMode] = useState<Intent>(d.profile?.mode || 'control')
  const [options, setOptions] = useState(false)
  return (
    <div className="tile device-tile">
      <button
        className="tile-click"
        onClick={() => {
          setMode(d.profile?.mode || 'control')
          setOptions(true)
        }}
        aria-label={'连接 ' + d.label}
      >
        <div className="demo-art">
          <Scene green={d.origin.includes('192.168')} />
          <span className="demo-tag">{d.group || '远程设备'}</span>
        </div>
        <div className="tile-line">
          <span className="mini-icon">
            <Monitor size={18} />
          </span>
          <div>
            <strong>{d.label}</strong>
            <small>{time(d.last)}</small>
          </div>
        </div>
      </button>
      <IconButton
        title={d.favorite ? '取消收藏' : '收藏设备'}
        className={'tile-star ' + (d.favorite ? 'favorited' : '')}
        onClick={favorite}
      >
        <Star size={16} fill={d.favorite ? 'currentColor' : 'none'} />
      </IconButton>
      {edit && (
        <IconButton title="编辑设备" className="tile-edit" onClick={edit}>
          <Pencil size={15} />
        </IconButton>
      )}
      {options && (
        <Modal title={d.label} onClose={() => setOptions(false)} icon={<Laptop size={20} />}>
          <div className="stack">
            <p className="note break">
              {d.id ? formatId(d.id) + ' · ' : ''}
              {d.origin}
            </p>
            <Modes value={mode} onChange={setMode} />
            {d.profile && mode !== 'files' && <ProfileSummary value={d.profile} />}
            <button
              className="primary full"
              onClick={() => {
                setOptions(false)
                connect(destination(d), mode)
              }}
            >
              发起连接
            </button>
            <p className="note">为保护隐私，设备列表不保存临时验证码。</p>
          </div>
        </Modal>
      )}
    </div>
  )
}
export function EditDevice({
  info,
  notice,
  device,
  onSave,
  onClose,
  onRemove,
  onWake,
}: WithInfo & {
  device?: Device
  onSave: (d: Device) => void
  onClose: () => void
  onRemove?: () => void
  onWake?: (d: Device) => void
}) {
  const [address, setAddress] = useState(
    device ? inviteUrl(device.origin, device.id, '', device.fingerprint) : '',
  )
  const [label, setLabel] = useState(device?.label || '')
  const [group, setGroup] = useState(device?.group || '')
  const [mac, setMac] = useState(device?.mac || '')
  const [broadcast, setBroadcast] = useState(device?.broadcast || info.interfaces[0]?.broadcast || '')
  const [favorite, setFav] = useState(device?.favorite ?? true)
  const [profile, customize] = useState<DeviceProfile | undefined>(device?.profile)
  const [remove, ask] = useState(false)
  const value = (): Device => {
    const { id, origin, fingerprint } = parseDestination(address, info.settings.network.relay)
    const name = label.trim() || new URL(origin).hostname
    if (mac && !/^[a-fA-F0-9]{12}$/.test(mac.replace(/[-:]/g, ''))) throw Error('请检查 MAC 地址')
    const candidate = {
      id,
      origin,
      fingerprint,
      label: name,
      group: group.trim(),
      favorite,
      last: device?.last || 0,
      mac: mac.toUpperCase(),
      broadcast,
      profile,
    }
    if (!bookSchema.safeParse({ devices: [candidate], activity: [] }).success)
      throw Error('请检查设备名、地址和分组格式')
    return candidate
  }
  return (
    <Modal title={device ? '编辑设备' : '添加设备'} onClose={onClose} icon={<Monitor size={20} />}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          try {
            onSave(value())
          } catch (err) {
            notice(reason(err))
          }
        }}
      >
        <label>
          设备名称
          <input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            maxLength={36}
            placeholder="例如，家里的电脑"
          />
        </label>
        <label>
          邀请链接或主机地址
          <input
            type={address.includes('key=') ? 'password' : 'text'}
            autoComplete="off"
            placeholder="IP 地址、邀请链接或设备码"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
          <small>只保存地址、设备码和证书指纹。</small>
        </label>
        <label>
          分组
          <input
            placeholder="工作、家用、游戏…"
            value={group}
            maxLength={16}
            onChange={(e) => setGroup(e.target.value)}
          />
        </label>
        <Field label="收藏设备">
          <Switch label="收藏设备" checked={favorite} onChange={setFav} />
        </Field>
        <Field label="使用独立连接设置" hint="记住此设备的连接方式、画面、声音和指针速度">
          <Switch
            label="使用独立连接设置"
            checked={!!profile}
            onChange={(v) => customize(v ? profileDefaults(info.settings) : undefined)}
          />
        </Field>
        {profile && <ProfileEditor value={profile} change={customize} />}
        <details open={!!device?.mac}>
          <summary>局域网唤醒设置</summary>
          <div className="stack">
            <label>
              目标网卡 MAC 地址
              <input
                placeholder="A0:12:34:56:78:9A"
                value={mac}
                onChange={(e) => setMac(e.target.value.trim())}
              />
            </label>
            <label>
              广播网络
              <select value={broadcast} onChange={(e) => setBroadcast(e.target.value)}>
                {info.interfaces.map((n) => (
                  <option key={n.address} value={n.broadcast}>
                    {n.name} · {n.broadcast}
                  </option>
                ))}
              </select>
            </label>
            <small>目标设备需要启用 Wake-on-LAN 并保持网卡供电。唤醒后仍需本机开启共享。</small>
            {onWake && (
              <button
                type="button"
                className="secondary"
                disabled={!mac || !broadcast}
                onClick={() => {
                  try {
                    onWake(value())
                  } catch (e) {
                    notice(reason(e))
                  }
                }}
              >
                <Power size={16} />
                发送唤醒包
              </button>
            )}
          </div>
        </details>
        <div className="actions">
          {onRemove && (
            <button
              type="button"
              className="text-btn danger-text pull-left"
              onClick={() => (remove ? onRemove() : ask(true))}
            >
              <Trash2 size={15} />
              {remove ? '确认移除' : '移除'}
            </button>
          )}
          <button className="secondary" type="button" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="primary" disabled={!address.trim()}>
            保存设备
          </button>
        </div>
      </form>
    </Modal>
  )
}

import { SyncFavorites } from './SyncFavorites'
import { openBook, sealBook } from '../client/book-vault'
function ManageBook({
  devices,
  onDevices,
  notice,
  onClose,
}: Pick<DashboardProps, 'devices' | 'onDevices' | 'notice'> & { onClose: () => void }) {
  const picker = useRef<HTMLInputElement>(null)
  const [password, setPassword] = useState(''),
    [working, setWorking] = useState(false)
  async function encrypt() {
    setWorking(true)
    setError('')
    try {
      const blob = await sealBook(exportBook(devices), password)
      objectDownload(blob, '星渡地址簿-' + new Date().toISOString().slice(0, 10) + '.sfbook')
      setPassword('')
    } catch (e) {
      setError(reason(e))
    } finally {
      setWorking(false)
    }
  }
  const [imported, setImported] = useState<ReturnType<typeof importBook>>()
  const [error, setError] = useState('')
  const read = async (file?: File) => {
    if (!file) return
    setImported(undefined)
    setError('')
    try {
      setWorking(true)
      const encrypted = file.name.toLowerCase().endsWith('.sfbook')
      if (!encrypted && file.size > 1024 * 1024) throw Error('地址簿超过 1 MiB')
      setImported(importBook(encrypted ? await openBook(file, password) : await file.text(), devices))
      setPassword('')
    } catch (e) {
      setError(reason(e))
    } finally {
      setWorking(false)
    }
  }
  const backup = () => {
    try {
      objectDownload(
        new Blob([exportBook(devices)], { type: 'application/json' }),
        '星渡地址簿-' + new Date().toISOString().slice(0, 10) + '.json',
      )
    } catch {
      setError('无法生成地址簿，请检查设备信息')
    }
  }
  return (
    <Modal title="地址簿管理" icon={<BookUser size={20} />} onClose={onClose}>
      <div className="stack">
        <p className="note">
          本机共 {devices.length}{' '}
          台。导出文件包含名称、地址、设备码、分组和收藏状态。请妥善保管这份明文文件。
        </p>
        <p className="note">
          不包含连接凭证、指纹和唤醒设置。导入后首次连接仍需核对设备身份。已有设备会自动跳过。
        </p>
        <div className="inline">
          <input
            type="password"
            aria-label="地址簿加密口令"
            placeholder="加密口令（至少 12 位）"
            autoComplete="new-password"
            maxLength={256}
            disabled={working}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <button
            className="primary"
            disabled={working || !devices.length || password.trim().length < 12}
            onClick={() => void encrypt()}
          >
            加密导出
          </button>
          <p className="note">
            可保存到自己的同步盘。在另一台设备输入相同口令，选择 .sfbook 文件并确认合并。口令无法找回。
          </p>
          <button
            className="secondary"
            onClick={backup}
            disabled={working || !!password || !devices.length}
          >
            <Download size={16} />
            导出地址簿
          </button>
          <button className="secondary" onClick={() => picker.current?.click()}>
            <Upload size={16} />
            选择地址簿
          </button>
          <input
            ref={picker}
            type="file"
            hidden
            disabled={working}
            accept=".json,.sfbook,application/json"
            onChange={(e) => {
              void read(e.target.files?.[0])
              e.target.value = ''
            }}
          />
        </div>
        {error && <p className="error">{error}</p>}
        {window.star?.companion && navigator.userAgent.includes('Windows') && (
          <SyncFavorites
            devices={devices}
            apply={(list) => {
              setImported(undefined)
              onDevices(list)
            }}
            password={password}
            clear={() => setPassword('')}
            disabled={working || !!imported}
          />
        )}
        {imported && (
          <>
            <strong>
              可新增 {imported.fresh.length} 台 · 已跳过 {imported.skipped} 台
            </strong>
            {imported.fresh.length > 0 && (
              <div className="book-preview">
                {imported.fresh.map((d) => (
                  <div key={d.origin + d.id}>
                    <strong>{d.label}</strong>
                    <small>
                      {d.origin}
                      {d.id ? ' · ' + formatId(d.id) : ''}
                    </small>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
        <div className="actions">
          <button className="secondary" onClick={onClose}>
            取消
          </button>
          <button
            className="primary"
            disabled={!imported?.fresh.length}
            onClick={() => {
              if (!imported?.fresh.length) return
              onDevices([...imported.fresh, ...devices])
              onClose()
              notice('已导入 ' + imported.fresh.length + ' 台设备')
            }}
          >
            确认导入
          </button>
        </div>
      </div>
    </Modal>
  )
}
export function DevicePage({
  devices,
  onDevices,
  info,
  notice,
  connect,
  onActivity,
  activity,
  discover,
  launch,
}: DashboardProps & { discover: () => void }) {
  const [manage, setManage] = useState(false)
  const [editing, setEditing] = useState<Device | null | undefined>()
  const [search, setSearch] = useState(launch?.kind === 'page' ? launch.search || '' : '')
  const [group, setGroup] = useState('')
  const [favorites, setFavorites] = useState(false)
  const groups = [...new Set(devices.map((d) => d.group).filter(Boolean))]
  const list = devices.filter(
    (d) =>
      (!favorites || d.favorite) &&
      (!group || group === d.group) &&
      [d.label, d.id, d.origin, d.group].join(' ').toLowerCase().includes(search.trim().toLowerCase()),
  )
  const wake = async (device: Device) => {
    try {
      await window.star!.wake(device.mac!, device.broadcast!)
      notice('已发送唤醒包，是否开机取决于目标设备设置')
      if (info.settings.recordHistory)
        onActivity(
          [
            {
              id: randomId(),
              time: Date.now(),
              kind: 'wake',
              name: device.label,
              text: '已发送局域网唤醒包',
            },
            ...activity,
          ].slice(0, 250) as Activity[],
        )
    } catch (e) {
      notice(reason(e))
    }
  }
  return (
    <section className="page-inner">
      <div className="toolbar">
        <div className="input-combo search">
          <Search size={17} />
          <input
            placeholder="搜索名称、设备码或地址"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <select aria-label="按分组筛选" value={group} onChange={(e) => setGroup(e.target.value)}>
          <option value="">所有分组</option>
          {groups.map((g) => (
            <option key={g}>{g}</option>
          ))}
        </select>
        <button
          className={'secondary ' + (favorites ? 'flagged' : '')}
          onClick={() => setFavorites(!favorites)}
        >
          <Star size={16} fill={favorites ? 'currentColor' : 'none'} />
          收藏
        </button>
        <div className="inline push">
          <IconButton title="发现附近设备" onClick={discover}>
            <Radar size={19} />
          </IconButton>
          <IconButton title="地址簿管理" onClick={() => setManage(true)}>
            <BookUser size={18} />
          </IconButton>
          <button className="primary" onClick={() => setEditing(null)}>
            <Plus size={17} />
            添加设备
          </button>
        </div>
      </div>
      {list.length ? (
        <div className="device-grid">
          {list.map((d) => (
            <DeviceTile
              key={d.origin + d.id}
              device={d}
              connect={connect}
              edit={() => setEditing(d)}
              favorite={() =>
                onDevices(devices.map((v) => (v === d ? { ...v, favorite: !v.favorite } : v)))
              }
            />
          ))}
        </div>
      ) : (
        <div className="empty card">
          <span className="emblem">
            <Laptop size={30} />
          </span>
          <h3>{devices.length ? '没有匹配的设备' : '还没有添加设备'}</h3>
          <p>
            {devices.length
              ? '换一个关键词或清除筛选条件'
              : '保存设备地址，下一次连接只需输入临时验证码。'}
          </p>
          <button
            className="secondary"
            onClick={() =>
              devices.length ? (setSearch(''), setGroup(''), setFavorites(false)) : setEditing(null)
            }
          >
            {devices.length ? '清除筛选' : '添加第一台设备'}
          </button>
        </div>
      )}
      {manage && (
        <ManageBook
          devices={devices}
          onDevices={onDevices}
          notice={notice}
          onClose={() => setManage(false)}
        />
      )}
      {editing !== undefined && (
        <EditDevice
          info={info}
          notice={notice}
          device={editing || undefined}
          onClose={() => setEditing(undefined)}
          onSave={(d) => {
            const next = [
              d,
              ...devices.filter((v) => v !== editing && (v.origin !== d.origin || v.id !== d.id)),
            ]
            if (next.length > deviceLimit) return notice('地址簿已满，请先移除不再使用的设备')
            onDevices(next)
            setEditing(undefined)
            setGroup('')
            notice('设备已保存')
          }}
          onRemove={
            editing
              ? () => {
                  onDevices(devices.filter((d) => d !== editing))
                  setEditing(undefined)
                }
              : undefined
          }
          onWake={(d) => void wake(d)}
        />
      )}
    </section>
  )
}
const labels = {
  host: '本机共享',
  viewer: '远程连接',
  denied: '已拒绝',
  file: '文件传输',
  wake: '远程唤醒',
  event: '其他',
}
const icons = {
  host: ArrowDownLeft,
  viewer: ArrowUpRight,
  denied: Ban,
  file: File,
  wake: Power,
  event: Clock3,
}
export function ActivityPage({ activity, onActivity, info, notice }: DashboardProps) {
  const [kind, setKind] = useState('')
  const [q, setQ] = useState('')
  const [confirm, setConfirm] = useState(false)
  const list = activity.filter(
    (item) =>
      (!kind || item.kind === kind) && (item.text + item.name).toLowerCase().includes(q.toLowerCase()),
  )
  const exportLog = () => {
    const rows = list.map((a) => ({
      time: new Date(a.time).toISOString(),
      type: labels[a.kind],
      device: a.name,
      description: a.text,
      duration: a.seconds,
    }))
    objectDownload(
      new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' }),
      '星渡活动记录-' + new Date().toISOString().slice(0, 10) + '.json',
    )
  }
  return (
    <section className="page-inner">
      <div className="toolbar">
        <div className="input-combo search">
          <Search size={17} />
          <input placeholder="搜索设备或文件名" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="活动类型">
          <option value="">全部活动</option>
          {Object.entries(labels).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <button className="secondary push" disabled={!list.length} onClick={exportLog}>
          <Download size={16} />
          导出
        </button>
        <IconButton title="清空记录" disabled={!activity.length} onClick={() => setConfirm(true)}>
          <Trash2 size={17} />
        </IconButton>
      </div>
      <div className="card log">
        {list.length ? (
          list.map((item) => {
            const Icon = icons[item.kind]
            return (
              <div key={item.id} className="log-row">
                <span className="mini-icon">
                  <Icon size={18} />
                </span>
                <div>
                  <strong>
                    {item.name} · {labels[item.kind]}
                  </strong>
                  <small>
                    {item.text} {item.seconds !== undefined && ' · ' + duration(item.seconds)}
                  </small>
                </div>
                <time>
                  {new Date(item.time).toLocaleDateString('zh-CN')}{' '}
                  {new Date(item.time).toTimeString().slice(0, 8)}
                </time>
              </div>
            )
          })
        ) : (
          <div className="empty">
            <span className="emblem">
              <History size={27} />
            </span>
            <h3>{activity.length ? '没有符合条件的记录' : '尚无活动记录'}</h3>
            <p>
              {info.settings.recordHistory
                ? '连接和传输记录仅保存在这台设备上。'
                : '已在设置中关闭活动记录。'}
            </p>
          </div>
        )}
      </div>
      <p className="page-foot">本机最多保留最近 250 条活动，不记录验证码、剪贴板和聊天正文。</p>
      {confirm && (
        <Modal title="清空活动记录" onClose={() => setConfirm(false)}>
          <div className="stack">
            <p>将清除本机的全部活动记录，已保存的设备和文件不受影响。</p>
            <div className="actions">
              <button className="secondary" onClick={() => setConfirm(false)}>
                取消
              </button>
              <button
                className="danger"
                onClick={() => {
                  onActivity([])
                  setConfirm(false)
                  notice('记录已清空')
                }}
              >
                确认清空
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  )
}
