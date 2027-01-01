import { VideoProbe } from './VideoProbe'
import { Companion } from './Companion'
import { PairDevices, RotateIdentity } from './PairDevices'
import { CustomCode } from './CustomCode'
import { WebLink } from './WebLink'
import { ServerSetup } from './ServerSetup'
import { Playout } from './Playout'
import { NoticeChoice } from './MobileTraffic'
import { useEffect, useState } from 'react'
import { Lock, Plus, RefreshCw, Save, ShieldCheck, Trash2 } from 'lucide-react'
import { byteSize, codec, presetName, profiles, type Codec, type Quality } from '../shared/protocol'
import { settings, type Settings } from '../shared/config'
import { Brand, Field, IconButton, Modal, Password, Segments, Switch, copy, reason } from './common'
import type { DashboardProps } from './App'
export function QualityPanel({
  value,
  onChange,
}: {
  value: Quality
  onChange: (value: Quality) => void
}) {
  const change = (v: Partial<Quality>) => onChange({ ...value, ...v })
  const preset = (Object.keys(profiles) as (keyof typeof profiles)[]).find((key) =>
    Object.entries(profiles[key]).every(([k, v]) => value[k as keyof Quality] === v),
  )
  return (
    <div className="quality-form stack">
      <div className="presets">
        {(Object.keys(profiles) as (keyof typeof profiles)[]).map((key) => (
          <button
            type="button"
            key={key}
            className={key === preset ? 'selected' : ''}
            aria-pressed={key === preset}
            onClick={() => onChange({ ...profiles[key] })}
          >
            {presetName[key]}
          </button>
        ))}
      </div>
      <Field label="分辨率上限">
        <select
          aria-label="分辨率上限"
          value={value.height}
          onChange={(e) => change({ height: Number(e.target.value) as Quality['height'] })}
        >
          {[540, 720, 1080, 1440, 2160].map((h) => (
            <option key={h} value={h}>
              {h}p{h === 2160 ? ' · 4K' : ''}
            </option>
          ))}
        </select>
      </Field>
      <Field label="帧率上限">
        <select
          aria-label="帧率上限"
          value={value.fps}
          onChange={(e) => change({ fps: Number(e.target.value) })}
        >
          {[15, 24, 30, 45, 60, 90, 120, 144].map((v) => (
            <option key={v} value={v}>
              {v} FPS
            </option>
          ))}
        </select>
      </Field>
      <div className="range-line">
        <Field label="码率上限">
          <strong>{value.mbps} Mbps</strong>
        </Field>
        <input
          aria-label="码率"
          type="range"
          min="1"
          max="150"
          value={value.mbps}
          onChange={(e) => change({ mbps: Number(e.target.value) })}
        />
      </div>
      <Field label="动态平衡画质和帧率" hint="关闭后优先保持帧率">
        <Switch
          checked={value.adaptive}
          label="动态平衡"
          onChange={(adaptive) => change({ adaptive, detail: adaptive ? false : value.detail })}
        />
      </Field>
      <Field label="文字清晰优先" hint="优先维持分辨率，适合文档与代码">
        <Switch
          checked={value.detail}
          label="文字清晰优先"
          onChange={(detail) => change({ detail, adaptive: detail ? false : value.adaptive })}
        />
      </Field>
      <p className="note">
        实际画质取决于源屏幕、采集速度、编码器和网络。帧率及码率为上限，静止画面会自动减少发送。
      </p>
    </div>
  )
}
const groups = [
  ['general', '通用'],
  ['stream', '画质和声音'],
  ['network', '网络'],
  ['security', '安全'],
  ['extras', '设备与更新'],
  ['about', '关于'],
]
export function Preferences({
  info,
  notice,
  save,
  update,
  initial,
  share,
}: DashboardProps & { initial: string }) {
  const [group, setGroup] = useState(initial)
  const [draft, setDraft] = useState<Settings>(() => structuredClone(info.settings))
  const [editLock, setEditLock] = useState<'set' | 'clear'>()
  const [old, setOld] = useState(''),
    [next, setNext] = useState(''),
    [again, setAgain] = useState('')
  const [saving, setSaving] = useState(false)
  const [probing, setProbing] = useState(false)
  const [health, setHealth] = useState<{ ok: boolean; text: string }>()
  useEffect(() => setHealth(undefined), [draft.network.relay, draft.network.signalProxy])
  async function checkSignal() {
    if (probing) return
    setProbing(true)
    setHealth(undefined)
    try {
      const data = await window.star!.checkRelay(draft.network.relay, draft.network.signalProxy)
      setHealth({
        ok: true,
        text: (data.viaProxy ? '经代理' : '直接') + '连通信令服务 · ' + data.duration + ' ms',
      })
    } catch (e) {
      setHealth({ ok: false, text: reason(e) })
    } finally {
      setProbing(false)
    }
  }
  const [cache, setCache] = useState({ count: 0, bytes: 0 })
  const [clearCache, askClearCache] = useState(false)
  useEffect(() => {
    void window.star
      ?.transferCache()
      .then(setCache)
      .catch((e) => notice(reason(e)))
  }, [])
  const [mics, setMics] = useState<MediaDeviceInfo[]>([])
  const changed = JSON.stringify(draft) !== JSON.stringify(info.settings)
  useEffect(() => setGroup(initial), [initial])
  useEffect(() => {
    void navigator.mediaDevices
      .enumerateDevices()
      .then((devices) => setMics(devices.filter((d) => d.kind === 'audioinput' && d.deviceId)))
      .catch(() => {})
  }, [])
  const change = (part: Partial<Settings>) => setDraft({ ...draft, ...part })
  const network = (part: Partial<Settings['network']>) =>
    change({ network: { ...draft.network, ...part } })
  const { ice } = draft.network
  const field = (
    name: 'recordHistory' | 'computerSound' | 'muteLocal' | 'resumeFiles',
    label: string,
    hint?: string,
    disabled = false,
  ) => (
    <Field key={name} label={label} hint={hint}>
      <Switch
        label={label}
        disabled={disabled}
        checked={draft[name]}
        onChange={(v) => change({ [name]: v })}
      />
    </Field>
  )
  const submit = async () => {
    if (saving) return
    if (!draft.name.trim()) return notice('设备名称不能为空')
    if (!settings.safeParse(draft).success) return notice('请检查设备名、端口号和 ICE 地址格式')
    if (draft.network.token && draft.network.token.length < 32) return notice('信令密钥至少需要 32 位')
    setSaving(true)
    if (await save(draft)) {
      setDraft(settings.parse(draft))
      notice('设置已保存')
    }
    setSaving(false)
  }
  const setLock = async () => {
    if (editLock === 'set' && (!/^\d{6,12}$/.test(next) || next !== again))
      return notice('请两次输入相同的 6 到 12 位安全码')
    try {
      if (!(await window.star!.changeLock(old, editLock === 'set' ? next : '')))
        return notice('旧安全码不正确')
      setEditLock(undefined)
      setOld('')
      setNext('')
      setAgain('')
      await update()
      notice('客户端安全锁已更新')
    } catch (e) {
      notice(reason(e))
    }
  }
  return (
    <div className="page-inner preferences">
      <div className="text-tabs pref-tabs">
        {groups
          .filter(([key]) => key !== 'extras' || !!window.star?.companion)
          .map(([k, v]) => (
            <button key={k} className={group === k ? 'chosen' : ''} onClick={() => setGroup(k)}>
              {v}
            </button>
          ))}
      </div>
      <div className="card settings-card">
        {group === 'extras' && <Companion info={info} share={share} notice={notice} />}
        {group === 'general' && (
          <>
            <h3>本机与外观</h3>
            <Field label="设备名称" hint="发起连接时向对方显示">
              <input
                aria-label="设备名称"
                maxLength={40}
                value={draft.name}
                onChange={(e) => change({ name: e.target.value })}
              />
            </Field>
            <Field label="颜色主题">
              <Segments
                value={draft.theme}
                items={[
                  { id: 'system', label: '跟随系统' },
                  { id: 'light', label: '浅色' },
                  { id: 'dark', label: '深色' },
                ]}
                onChange={(theme) => change({ theme })}
              />
            </Field>
            <Field label="画面适配">
              <select
                aria-label="画面适配"
                value={draft.fit}
                onChange={(e) => change({ fit: e.target.value as Settings['fit'] })}
              >
                <option value="contain">完整显示</option>
                <option value="cover">铺满窗口</option>
                <option value="native">原始尺寸</option>
              </select>
            </Field>
            <Field label="触控板和相对鼠标灵敏度">
              <div className="inline">
                <input
                  aria-label="灵敏度"
                  type="range"
                  value={draft.cursorSpeed}
                  min=".2"
                  step=".1"
                  max="3"
                  onChange={(e) => change({ cursorSpeed: Number(e.target.value) })}
                />
                <span>{draft.cursorSpeed.toFixed(1)}×</span>
              </div>
            </Field>
            {field(
              'recordHistory',
              '保存活动与最近连接',
              '仅在本机保存。关掉后，已有记录仍可在对应页面清理。',
            )}
            <h3>文件传输</h3>
            {field(
              'resumeFiles',
              '保留断点以便续传',
              '接收 1 MiB 以上文件时使用本机应用缓存。会话中断后可重新发送同一文件。缓存超过 7 天后在下次启动时清理。',
            )}
            <Field label="未完成的接收" hint={cache.count + ' 个文件 · ' + byteSize(cache.bytes)}>
              <button className="secondary" disabled={!cache.count} onClick={() => askClearCache(true)}>
                清理断点
              </button>
            </Field>
          </>
        )}
        {group === 'stream' && (
          <>
            <h3>默认画质</h3>
            <QualityPanel value={draft.quality} onChange={(quality) => change({ quality })} />
            <Field label="手机专网起始画质" hint="作为主控连接专网时生效。已为单台设备保存的偏好优先。">
              <select
                aria-label="手机专网起始画质"
                value={draft.mobileQuality}
                onChange={(e) => change({ mobileQuality: e.target.value as Settings['mobileQuality'] })}
              >
                <option value="smooth">跟手 · 720p 稳定时尝试 60 帧</option>
                <option value="economy">流畅 · 720p 30 帧</option>
                <option value="low">省流 · 540p 15 帧</option>
                <option value="custom">使用默认画质</option>
              </select>
            </Field>
            <Field
              label="专网用量提醒"
              hint="按每次专网连接估算收发量，包含 Wi-Fi。达到提醒值时不影响连接。"
            >
              <NoticeChoice
                value={draft.mobileNotice}
                change={(mobileNotice) => change({ mobileNotice })}
              />
            </Field>
            <Playout value={draft.playout} change={(playout) => change({ playout })} />
            <Field
              label="弱网保护"
              hint="检测到持续丢包、抖动或解码吃紧时，逐步降低串流上限。恢复稳定后逐档回升。"
            >
              <Switch
                label="弱网保护"
                checked={draft.protectVideo}
                onChange={(protectVideo) => change({ protectVideo })}
              />
            </Field>
            <Field label="偏好视频编码" hint="下次连接生效，双方不兼容时自动回退">
              <select
                aria-label="偏好视频编码"
                value={draft.codec}
                onChange={(e) => change({ codec: e.target.value as Codec })}
              >
                {codec.options.map((k) => (
                  <option value={k} key={k}>
                    {k === 'auto' ? '自动协商' : k}
                  </option>
                ))}
              </select>
            </Field>
            <h3>音频</h3>
            {field('computerSound', '播放远程声音', '连接后仍可独立调节音量')}
            {field(
              'muteLocal',
              '共享系统声音时静音本机',
              '仅 Windows 被控端可用。对方仍能听到共享的系统音频。',
              !info.audioSupported,
            )}
            <Field label="对讲麦克风">
              <select
                value={draft.deviceAudioId}
                aria-label="对讲麦克风"
                onChange={(e) => change({ deviceAudioId: e.target.value })}
              >
                <option value="">系统默认</option>
                {mics
                  .filter((m) => m.deviceId !== 'default')
                  .map((d, i) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || '音频输入 ' + (i + 1)}
                    </option>
                  ))}
              </select>
            </Field>
          </>
        )}
        {group === 'network' && (
          <>
            <h3>局域网共享</h3>
            <Field
              label="允许附近设备发现"
              hint="局域网共享期间，向同一子网的星渡设备提供名称、设备码、连接地址和公开证书指纹。不会发送验证码。"
            >
              <Switch
                checked={draft.network.discoverable}
                onChange={(discoverable) => network({ discoverable })}
                label="允许附近设备发现"
              />
            </Field>
            <Field label="本机网卡" hint="只监听选定的一个 IPv4 地址">
              <div className="inline">
                <select
                  value={draft.network.address}
                  aria-label="选择网卡"
                  onChange={(e) => network({ address: e.target.value })}
                >
                  <option value="">自动选择 {info.interfaces[0]?.address || ''}</option>
                  {info.interfaces.map((n) => (
                    <option key={n.address} value={n.address}>
                      {n.name} · {n.address}
                    </option>
                  ))}
                </select>
                <IconButton title="重新检测网卡" onClick={() => void update()}>
                  <RefreshCw size={16} />
                </IconButton>
              </div>
            </Field>
            <Field
              label="画面传输"
              hint="自动模式优先直连，手机专网优先 TCP。若多网卡、代理或网络限制导致连接失败，会复用加密连接（WSS）。"
            >
              <select
                aria-label="画面传输"
                value={draft.network.mediaPath}
                onChange={(e) =>
                  network({ mediaPath: e.target.value as 'auto' | 'direct' | 'tcp' | 'web' })
                }
              >
                <option value="auto">自动切换（推荐）</option>
                <option value="tcp">优先 TCP</option>
                <option value="web">兼容多网卡 · WSS</option>
                <option value="direct">局域网仅直连</option>
              </select>
            </Field>
            <Field label="HTTPS 端口" hint="允许 1024 至 65535，默认 43826">
              <input
                aria-label="HTTPS 端口"
                type="number"
                min="1024"
                max="65535"
                value={draft.network.port || ''}
                onChange={(e) => network({ port: Number(e.target.value) })}
              />
            </Field>
            <details>
              <summary>查看本机唤醒信息</summary>
              {info.interfaces.map((d) => (
                <div key={d.address} className="field">
                  <div className="field-info">
                    <strong>{d.name}</strong>
                    <small>
                      {d.address} · {d.mac}
                    </small>
                  </div>
                  <button className="text-btn" onClick={() => copy(d.mac, notice)}>
                    复制 MAC
                  </button>
                </div>
              ))}
            </details>
            {info.mobileAvailable && (
              <>
                <h3>手机流量远控</h3>
                <Field
                  label="Tailscale 私有网络"
                  hint="从首页进入手机流量远控。电脑和手机使用同一账号，入口仅在你开启共享时在线。"
                >
                  <button
                    className="secondary"
                    onClick={() => void window.star?.mobile('download').catch((e) => notice(reason(e)))}
                  >
                    官方下载
                  </button>
                </Field>
                {info.mobileSaved && (
                  <Field
                    label="已保存本机登录"
                    hint="清除会移除本机专网身份和对应证书。要撤销云端设备，请到 Tailscale 管理页移除 starferry。"
                  >
                    <button
                      className="secondary"
                      disabled={info.share.status !== 'off'}
                      onClick={() =>
                        void window.star
                          ?.mobile('forget')
                          .then(async () => {
                            await update()
                            notice('已清除本机专网登录')
                          })
                          .catch((e) => notice(reason(e)))
                      }
                    >
                      清除登录
                    </button>
                  </Field>
                )}
              </>
            )}
            <h3>自托管跨网连接</h3>
            <ServerSetup
              value={draft.network}
              ready={!probing && !saving && info.share.status === 'off'}
              change={network}
            />
            <p className="note">
              自行部署时需要可信的 HTTPS 信令服务，复杂网络可能还需要
              TURN。手机专网和局域网连接不使用以下服务。
            </p>
            <Field label="信令服务地址" hint="主控和被控使用同一地址">
              <input
                type="url"
                disabled={probing}
                placeholder="https://relay.example.com"
                value={draft.network.relay}
                onChange={(e) => network({ relay: e.target.value.trim() })}
              />
            </Field>
            <Field
              label="信令代理"
              hint="可选，仅用于本机访问以上信令域名。局域网和音视频不使用此代理。"
            >
              <input
                type="url"
                disabled={probing}
                aria-label="信令代理"
                placeholder="http://proxy.example.org:8080"
                value={draft.network.signalProxy}
                onChange={(e) => network({ signalProxy: e.target.value.trim() })}
              />
            </Field>
            <Field label="服务连通性" hint="匿名检查 HTTPS 服务，不发送密钥，不验证 TURN。">
              <button
                className="secondary"
                disabled={!draft.network.relay || probing}
                onClick={() => void checkSignal()}
              >
                {probing ? '正在检查…' : '检查连接'}
              </button>
            </Field>
            {health && (
              <div role="status" className={health.ok ? 'hint-row' : 'error'}>
                {health.text}
              </div>
            )}
            <Field label="被控端注册密钥" hint="仅被控端需要，切勿写入邀请链接">
              <Password
                placeholder="至少 32 位随机密钥"
                value={draft.network.token}
                onChange={(token) => network({ token })}
              />
            </Field>
            <WebLink
              ready={
                !changed &&
                info.share.status === 'off' &&
                !!draft.network.relay &&
                !!draft.network.token
              }
              notice={notice}
            />
            <Field
              label="使用服务端临时 TURN 账号"
              hint="需由可信信令服务配置，自动更新凭证，无需手动填写 TURN 密码。"
            >
              <Switch
                label="使用服务端临时 TURN 账号"
                checked={draft.network.managedTurn}
                onChange={(managedTurn) => network({ managedTurn })}
              />
            </Field>
            <Field
              label="仅通过 TURN 中继"
              hint="跨网共享时禁用点对点候选。中继不可用时连接将失败，可能增加延迟和流量成本。"
            >
              <Switch
                label="仅通过 TURN 中继"
                checked={draft.network.relayOnly}
                onChange={(relayOnly) => network({ relayOnly })}
              />
            </Field>
            <div className="field">
              <strong>手动添加 STUN / TURN</strong>
              <button
                className="secondary"
                disabled={ice.length >= 8}
                onClick={() => network({ ice: [...ice, { urls: 'stun:' }] })}
              >
                <Plus size={15} />
                添加
              </button>
            </div>
            {ice.map((server, i) => {
              const set = (part: Partial<typeof server>) =>
                network({ ice: ice.map((s, n) => (n === i ? { ...s, ...part } : s)) })
              return (
                <div className="ice-row" key={i}>
                  <div className="inline">
                    <input
                      placeholder="turns:turn.example.com:5349"
                      value={server.urls}
                      onChange={(e) => set({ urls: e.target.value.trim() })}
                    />
                    <IconButton
                      title="删除服务器"
                      onClick={() => network({ ice: ice.filter((_, n) => i !== n) })}
                    >
                      <Trash2 size={16} />
                    </IconButton>
                  </div>
                  {server.urls.startsWith('turn') && (
                    <div className="inline">
                      <input
                        placeholder="TURN 用户名"
                        value={server.username || ''}
                        onChange={(e) => set({ username: e.target.value })}
                      />
                      <Password
                        value={server.credential || ''}
                        placeholder="TURN 密码"
                        onChange={(credential) => set({ credential })}
                      />
                    </div>
                  )}
                </div>
              )
            })}
            <p className="note">
              已批准的主控端能获取这些 ICE 凭证。请使用限定期限的 TURN
              账号，信令服务也必须由你信任的人管理。
            </p>
          </>
        )}
        {group === 'security' && (
          <>
            <h3>访问权限</h3>
            <Field
              label="连接前本机授权"
              hint="默认逐次确认。只有你单独授权的专网手机能在外出访问时限内重连。验证码 10 分钟轮换，申请 60 秒失效。"
            >
              <span className="status ok">
                <ShieldCheck size={14} />
                始终开启
              </span>
            </Field>
            <Field label="最长共享时长">
              <select
                aria-label="最长共享时长"
                value={draft.timeout}
                onChange={(e) => change({ timeout: Number(e.target.value) })}
              >
                {[0, 15, 30, 60, 120, 240, 480, 720].map((v) => (
                  <option key={v} value={v}>
                    {v ? v + ' 分钟' : '手动结束'}
                  </option>
                ))}
              </select>
            </Field>
            <Field
              label="紧急停止"
              hint="仅在共享开启且系统允许注册快捷键时有效。也可点击悬浮条的结束按钮。"
            >
              <kbd>{info.os === 'darwin' ? '⌘' : 'Ctrl'} + Shift + F12</kbd>
            </Field>
            {info.os === 'darwin' && (
              <>
                <h3>macOS 隐私与安全性</h3>
                <Field
                  label="交换远端 Ctrl 和 ⌘"
                  hint="适合使用 Windows 键盘控制本机。开启后 Ctrl+C 将发送 ⌘C，Windows 键对应 Control。关闭共享后可修改。"
                >
                  <Switch
                    label="交换远端 Ctrl 和 ⌘"
                    checked={!!draft.swapCommand}
                    disabled={info.share.status !== 'off'}
                    onChange={(swapCommand) => change({ swapCommand })}
                  />
                </Field>
                <Field
                  label="屏幕录制"
                  hint={
                    info.screenAccess === 'granted'
                      ? '已获系统允许，仍需逐次选择共享范围。'
                      : '首次共享时按系统提示操作，授权后可能需要重启星渡。'
                  }
                >
                  <button className="secondary" onClick={() => void update()}>
                    <RefreshCw size={15} />
                    刷新状态
                  </button>
                </Field>
                <Field
                  label="辅助功能"
                  hint="仅远程操控本机时需要。授权后刷新状态，下次连接仍需单独勾选键鼠控制。"
                >
                  {info.inputSupported ? (
                    <span className="status ok">已允许</span>
                  ) : (
                    <button
                      className="secondary"
                      disabled={info.share.status !== 'off'}
                      onClick={async () => {
                        try {
                          const allowed = await window.star!.requestMacInput()
                          await update()
                          if (!allowed) notice('请在系统设置的辅助功能列表中确认权限，然后刷新状态')
                        } catch (e) {
                          notice(reason(e))
                        }
                      }}
                    >
                      请求系统授权
                    </button>
                  )}
                </Field>
              </>
            )}
            {info.os === 'linux' && (
              <Field
                label="实验性 X11 输入"
                hint="开启共享时检查普通用户、本机登录、锁屏服务、单屏 100% 缩放和紧急快捷键。仅在本机确认键鼠后开放。Wayland 仅观看。"
              >
                <span className={'status ' + (info.inputSupported ? 'ok' : '')}>
                  {info.share.status !== 'ready'
                    ? '共享时检测'
                    : info.inputSupported
                      ? '可用'
                      : '仅观看'}
                </span>
              </Field>
            )}
            <PairDevices key={info.id} notice={notice} />
            <CustomCode info={info} notice={notice} update={update} />
            <RotateIdentity info={info} notice={notice} update={update} />
            <h3>本机安全锁</h3>
            <Field
              label={info.hasLock ? '已设置安全码' : '未设置安全码'}
              hint="锁定会断开当前会话并关闭共享。安全码仅用于本机客户端。"
            >
              <div className="inline">
                {info.hasLock && (
                  <button className="text-btn danger-text" onClick={() => setEditLock('clear')}>
                    移除
                  </button>
                )}
                <button className="secondary" onClick={() => setEditLock('set')}>
                  <Lock size={15} />
                  {info.hasLock ? '更改' : '设置安全码'}
                </button>
              </div>
            </Field>
            <Field label="空闲后自动锁定" hint="仅在没有活动会话时生效">
              <select
                disabled={!info.hasLock}
                aria-label="自动锁定"
                value={draft.lockMinutes}
                onChange={(e) => change({ lockMinutes: Number(e.target.value) })}
              >
                {[0, 1, 5, 10, 15, 30, 60].map((v) => (
                  <option key={v} value={v}>
                    {v ? v + ' 分钟' : '关闭'}
                  </option>
                ))}
              </select>
            </Field>
          </>
        )}
        {group === 'about' && (
          <div className="about stack">
            <Brand />
            <p>
              版本 {info.version} ·{' '}
              {info.os === 'win32'
                ? 'Windows x64'
                : info.os === 'darwin'
                  ? 'macOS 预览版'
                  : 'Linux 预览版'}
            </p>
            <p>
              星渡是一款独立开发的跨屏协作工具。可在信任的设备间共享画面、使用键鼠、交流和收发文件。
            </p>
            <Field label="运行环境" hint="浏览器内置 WebRTC">
              {typeof RTCPeerConnection !== 'undefined' ? '可用' : '不可用'}
            </Field>
            <Field label="原生输入组件">{info.inputSupported ? '可用' : '仅观看'}</Field>
            <Field label="系统声音采集">{info.audioSupported ? '可用' : '当前系统不支持'}</Field>
            <VideoProbe />
            <Field label="可协商的视频编码">
              {[
                ...new Set(
                  RTCRtpSender.getCapabilities('video')
                    ?.codecs.map((c) => c.mimeType.split('/')[1])
                    .filter((c) => /^(VP8|VP9|AV1|H264|H265)$/i.test(c)) || [],
                ),
              ].join(' · ')}
            </Field>
          </div>
        )}
      </div>
      {((group !== 'about' && group !== 'extras') || changed) && (
        <div className="save-row">
          <button
            className="text-btn"
            onClick={() => setDraft(structuredClone(info.settings))}
            disabled={!changed}
          >
            撤销更改
          </button>
          <button className="primary" onClick={submit} disabled={!changed || saving}>
            <Save size={16} />
            {changed ? '保存设置' : '设置已保存'}
          </button>
        </div>
      )}
      {clearCache && (
        <Modal title="清理未完成的接收" onClose={() => askClearCache(false)}>
          <div className="stack">
            <p>清理后，相关文件需要从头接收。已经保存的文件不受影响。</p>
            <div className="actions">
              <button className="secondary" onClick={() => askClearCache(false)}>
                取消
              </button>
              <button
                className="danger"
                onClick={async () => {
                  try {
                    setCache(await window.star!.transferCache(true))
                    askClearCache(false)
                    notice('已清理本机的断点缓存')
                  } catch (e) {
                    notice(reason(e))
                  }
                }}
              >
                确认清理
              </button>
            </div>
          </div>
        </Modal>
      )}
      {editLock && (
        <Modal
          title={editLock === 'set' ? '设置本机安全码' : '移除本机安全码'}
          onClose={() => {
            setEditLock(undefined)
            setOld('')
            setNext('')
            setAgain('')
          }}
        >
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              void setLock()
            }}
          >
            {info.hasLock && (
              <Password value={old} onChange={setOld} digits autoFocus placeholder="当前安全码" />
            )}
            {editLock === 'set' && (
              <>
                <Password
                  value={next}
                  onChange={setNext}
                  digits
                  placeholder="新安全码，6 到 12 位数字"
                />
                <Password value={again} onChange={setAgain} digits placeholder="再次输入安全码" />
                <p className="note">请妥善保管。此客户端没有云账号找回功能。</p>
              </>
            )}
            <button className="primary" type="submit">
              确认
            </button>
          </form>
        </Modal>
      )}
    </div>
  )
}
