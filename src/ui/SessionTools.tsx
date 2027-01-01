import { pictureEvents, pictureTime } from '../client/picture-health'
import { routeNames } from '../shared/protocol'
import { trafficText } from '../client/traffic'
import { CatalogPanel } from './CatalogPanel'
import { GroupReceive } from './GroupReceive'
import { WebInbox, InboxSave } from './WebInbox'
import { inboxBytes } from '../client/inbox'
import { pocket } from '../client/pocket'
import { ClipboardPanel } from './ClipboardPanel'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  Clipboard,
  Copy,
  Download,
  FilePlus2,
  FolderOpen,
  Lock,
  Pause,
  Play,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react'
import { byteSize, grantHint, grantText, type Grant, type LayerMode } from '../shared/protocol'
import { RegionPicker } from './RegionPicker'
import { Camera, ZoomIn, SquareDashedMousePointer } from 'lucide-react'
import { ShotInspector } from './ShotInspector'
import { riskyFile } from '../shared/files'
import type { PeerSnapshot, RemotePeer } from '../client/peer'
import type { CoverOptions } from '../shared/config'
import { advice, diagnosticReport, summarize } from '../client/diagnostics'
import { download, finished, phaseName, objectDownload } from '../client/transfer'
import { Field, IconButton, Progress, Segments, Switch, copy, reason, type Notify } from './common'
import { timeline } from '../client/frame-timing'

export type SessionToolsProps = { peer: RemotePeer; snap: PeerSnapshot; notice: Notify }
export function FileTools({
  peer,
  snap,
  notice,
  pick,
  resumeFiles,
}: SessionToolsProps & { pick: (files: File[]) => void; resumeFiles: boolean }) {
  const picker = useRef<HTMLInputElement>(null)
  const choose = (directory: boolean) => {
    if (!picker.current) return
    picker.current.webkitdirectory = directory
    picker.current.click()
  }
  const ok = snap.info.grants.files && snap.phase === 'ready' && !snap.info.paused
  const rows = snap.transfers
  const pickerAvailable =
    !pocket &&
    !window.star &&
    typeof (window as Window & { showSaveFilePicker?: unknown }).showSaveFilePicker === 'function'
  return (
    <div className="stack file-tools">
      <input
        type="file"
        multiple
        hidden
        ref={picker}
        onChange={(e) => {
          if (ok) pick(Array.from(e.target.files || []))
          e.target.value = ''
          e.target.webkitdirectory = false
        }}
      />
      {!snap.info.grants.files ? (
        <div className="note">
          <Lock size={16} /> 需要被控端先在会话权限中允许文件传输。
        </div>
      ) : (
        <>
          <button
            className="send-file"
            aria-label="选择要发送的文件"
            disabled={!ok}
            onClick={() => choose(false)}
          >
            <FilePlus2 size={25} />
            <strong>选择要发送的文件</strong>
            <small>也可以拖放到会话窗口</small>
          </button>
          {'webkitdirectory' in HTMLInputElement.prototype && (
            <button className="secondary full" disabled={!ok} onClick={() => choose(true)}>
              <FolderOpen size={16} />
              发送文件夹
            </button>
          )}
          {snap.info.route === 'demo' && (
            <p className="note">体验端接收后只校验内容，不在本机保存副本。</p>
          )}
        </>
      )}
      {(snap.info.paused || snap.phase === 'recovering') && (
        <p className="note">会话已暂停，恢复连接后继续传输。</p>
      )}
      {!window.star && <WebInbox notice={notice} />}
      {ok && <CatalogPanel {...{ snap, peer, notice }} />}
      <div className="list-title">
        <h4>传输队列</h4>
        <small>{rows.length} 项</small>
      </div>
      {snap.info.route !== 'demo' && (
        <GroupReceive rows={rows} ok={ok} files={peer.files} resumeFiles={resumeFiles} />
      )}
      {peer.files.queued > 0 && (
        <div className="hint-row">
          另有 {peer.files.queued} 项排队中
          <button className="text-btn" onClick={() => peer.files.cancelQueued()}>
            取消排队
          </button>
        </div>
      )}
      {!rows.length && (
        <p className="note">对方确认后开始传输，完成前自动核对 SHA-256 摘要。只接收可信文件。</p>
      )}
      {rows.map((row) => (
        <article key={row.id} className="transfer-card">
          <div className="inline">
            <span className="mini-icon">
              {row.outgoing ? <ArrowUpRight size={17} /> : <ArrowDownLeft size={17} />}
            </span>
            <div className="transfer-label">
              <strong title={row.name}>{row.name}</strong>
              <small>
                {phaseName[row.phase]} ·{' '}
                {finished(row.phase) || !row.progress ? '' : byteSize(row.progress) + ' / '}
                {byteSize(row.size)}
              </small>
            </div>
          </div>
          {!finished(row.phase) && row.phase !== 'offered' && (
            <Progress value={row.size ? row.progress / row.size : 1} />
          )}
          {!!row.resumed && <small>已从 {byteSize(row.resumed)} 继续传输</small>}
          {row.location && (
            <small className="location">
              {row.phase === 'completed' ? '已保存到' : '目标'}　{row.location}
            </small>
          )}
          {row.error && <p className="error">{row.error}</p>}
          {!row.outgoing && riskyFile(row.name) && row.phase === 'offered' && (
            <p className="warning">此文件可能执行程序，请先确认来源。</p>
          )}
          {row.phase === 'offered' && !row.outgoing && !window.star && !pickerAvailable && (
            <p className={row.size > inboxBytes ? 'warning' : 'note'}>
              {row.size > inboxBytes
                ? pocket
                  ? '超过手机 2 GiB 暂存上限，请用桌面端接收。'
                  : '超过本页 256 MiB 暂存上限，请用桌面端接收。'
                : pocket
                  ? '将写入应用私有缓存。接收后请点“保存到设备”，退出应用会清空暂存。'
                  : '文件将暂存在本页，接收完成后请点“保存到设备”。'}
            </p>
          )}
          <div className="inline wrap">
            {row.phase === 'offered' && !row.outgoing && (
              <>
                <button className="secondary" onClick={() => peer.files.action(row.id, 'deny')}>
                  拒绝
                </button>
                {pickerAvailable && row.size <= inboxBytes && (
                  <button
                    className="text-btn"
                    disabled={!ok}
                    onClick={() => void peer.files.accept(row.id, true)}
                  >
                    暂存到网页
                  </button>
                )}
                <button
                  className="primary push"
                  disabled={!ok || (!window.star && !pickerAvailable && row.size > inboxBytes)}
                  onClick={() => void peer.files.accept(row.id)}
                >
                  <Download size={15} />
                  接收
                </button>
              </>
            )}
            {row.phase === 'completed' && row.hash && (
              <button
                className="text-btn"
                onClick={() => copy(row.hash!, notice, '文件 SHA-256 已复制')}
              >
                <Check size={15} />
                校验通过
              </button>
            )}
            {row.url && <InboxSave url={row.url} />}
            {(row.phase !== 'offered' || row.outgoing) &&
              !finished(row.phase) &&
              row.phase !== 'checking' && (
                <>
                  {row.speed > 0 && row.phase !== 'paused' && <small>{byteSize(row.speed)}/s</small>}
                  <span className="push" />
                  {['receiving', 'sending', 'paused'].includes(row.phase) && (
                    <IconButton
                      title={row.phase === 'paused' ? '继续传输' : '暂停传输'}
                      onClick={() =>
                        peer.files.action(row.id, row.phase === 'paused' ? 'resume' : 'pause')
                      }
                    >
                      {row.phase === 'paused' ? <Play size={14} /> : <Pause size={15} />}
                    </IconButton>
                  )}
                  <IconButton title="取消传输" onClick={() => peer.files.action(row.id, 'cancel')}>
                    <X size={16} />
                  </IconButton>
                </>
              )}
          </div>
        </article>
      ))}
    </div>
  )
}
export function OriginalShot({ peer, snap, notice }: SessionToolsProps) {
  const shot = snap.snapshot
  const [open, show] = useState(false)
  useEffect(() => {
    show(false)
  }, [shot?.state === 'ready' ? shot.url : ''])
  const ok = snap.info.grants.record && !snap.info.paused && snap.phase === 'ready'
  const [picker, setPicker] = useState<{ epoch?: number; selected: string }>()
  const matches = picker && picker.epoch === snap.info.epoch && picker.selected === snap.info.selected
  useEffect(() => {
    if (!ok || !matches) setPicker(undefined)
  }, [ok, matches])
  if (!ok) return null
  const choose = () => setPicker({ epoch: snap.info.epoch, selected: snap.info.selected })
  const save = () => {
    if (shot?.state === 'ready')
      download(
        shot.url,
        (shot.region ? '星渡局部原图-' : '星渡源画面-') +
          new Date().toISOString().slice(0, 19).replace(/:/g, '-') +
          '.png',
      )
  }
  return (
    <>
      <div className="stack shot-card">
        <h4>源画面截图</h4>
        {shot?.state === 'ready' ? (
          <>
            <button className="inspect-preview" aria-label="查看原图细节" onClick={() => show(true)}>
              <img src={shot.url} alt="采集端 PNG 预览" />
              <span>
                <ZoomIn size={15} />
                放大与取色
              </span>
            </button>
            <small>
              {shot.region ? '选区 · ' : ''}
              {shot.width} × {shot.height} · {byteSize(shot.size)} · PNG
            </small>
            {shot.region && (
              <div className="inline">
                <button className="text-btn" onClick={choose}>
                  调整选区
                </button>
                <button className="text-btn push" onClick={() => peer.shots.request(shot.region)}>
                  重拍选区
                </button>
              </div>
            )}
            <div className="inline">
              <button className="secondary" onClick={() => peer.shots.discard()}>
                丢弃
              </button>
              <button className="primary push" onClick={save}>
                <Download size={16} />
                保存原图
              </button>
            </div>
          </>
        ) : shot ? (
          <>
            <Progress value={shot.progress} />
            <div className="inline">
              <small>
                {shot.state === 'waiting'
                  ? '正在获取截图…'
                  : '已接收 ' + Math.floor(shot.progress * 100) + '%'}
              </small>
              <button className="text-btn push" onClick={() => peer.shots.discard()}>
                取消
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="note">
              从已授权的画面直接生成 PNG。网络较慢时，可只传选区。此操作会通知被控端。
            </p>
            <button className="secondary" onClick={() => peer.shots.request()}>
              <Camera size={16} />
              获取源画面截图
            </button>
            {!snap.surface && (
              <button className="secondary" onClick={choose}>
                <SquareDashedMousePointer size={16} />
                截取指定区域
              </button>
            )}
          </>
        )}
      </div>
      {matches && snap.inbound && (
        <RegionPicker
          stream={snap.inbound}
          initial={shot?.state === 'ready' ? shot.region : undefined}
          close={() => setPicker(undefined)}
          capture={(region) => {
            setPicker(undefined)
            const current = peer.snapshot()
            if (current.info.epoch === picker.epoch && current.info.selected === picker.selected)
              peer.shots.request(region)
          }}
        />
      )}
      {open && shot?.state === 'ready' && (
        <ShotInspector shot={shot} peer={peer} close={() => show(false)} save={save} notice={notice} />
      )}
    </>
  )
}
export function ChatTools({ peer, snap, notice }: SessionToolsProps) {
  const [text, setText] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const [showClip, setShowClip] = useState(false)
  const allowClip =
    snap.info.grants.clipboard &&
    !snap.info.paused &&
    !snap.info.recoveringUntil &&
    snap.phase === 'ready'
  const last = snap.messages.at(-1)
  useEffect(() => {
    if (!allowClip) {
      setShowClip(false)
    }
  }, [allowClip])
  useEffect(() => {
    box.current?.scrollTo({ top: box.current.scrollHeight })
  }, [last])
  const send = () => {
    if (!text.trim()) return
    if (peer.text('chat', text.trim())) setText('')
    else notice('消息未发出，请确认当前连接状态')
  }
  return (
    <div className="chat-tools">
      <div className="message-list" ref={box}>
        <p className="note centered">消息仅保留在本次会话中</p>
        {snap.messages.map((m, i) => (
          <div key={m.at + '-' + i} className={'bubble-wrap ' + (m.outgoing ? 'outgoing' : '')}>
            <small>
              {m.outgoing ? '我' : snap.info.remoteName} · {new Date(m.at).toTimeString().slice(0, 5)}
            </small>
            <div className="bubble">
              {m.kind === 'clip' && (
                <strong>
                  <Clipboard size={13} />
                  剪贴板文字
                </strong>
              )}
              <div>{m.text}</div>
              {m.kind === 'clip' && (
                <button className="text-btn" onClick={() => copy(m.text, notice)}>
                  <Copy size={13} />
                  复制到本机
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      <div className="chat-form">
        {allowClip ? (
          <button className="text-btn" onClick={() => setShowClip(!showClip)}>
            <Clipboard size={16} />
            {showClip ? '返回聊天' : '交换剪贴板'}
          </button>
        ) : (
          <small>{snap.info.paused ? '剪贴板交换已暂停' : '剪贴板交换未授权'}</small>
        )}
        {showClip && allowClip ? (
          <ClipboardPanel {...{ peer, snap, notice }} close={() => setShowClip(false)} />
        ) : (
          <>
            <textarea
              aria-label="发送消息"
              placeholder="输入消息，Enter 发送"
              value={text}
              maxLength={2000}
              rows={3}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  send()
                }
              }}
            />
            <button
              className="primary full"
              disabled={!text.trim() || snap.phase !== 'ready'}
              onClick={send}
            >
              <Send size={16} />
              发送
            </button>
          </>
        )}
      </div>
    </div>
  )
}
export function LayerTools({
  snap,
  notice,
  mode,
}: {
  snap: PeerSnapshot
  notice: Notify
  mode: LayerMode
}) {
  const { info, phase } = snap
  const [tone, setTone] = useState<Exclude<LayerMode, 'ink' | 'off'>>('blue')
  const [note, write] = useState('')
  const [minutes, change] = useState<CoverOptions['minutes']>(0)
  const [busy, setBusy] = useState(false)
  if (
    window.star?.platform !== 'win32' ||
    info.displays.find((d) => d.id === info.selected)?.kind !== 'screen'
  )
    return null
  const apply = async (value: LayerMode) => {
    if (busy) return
    setBusy(true)
    try {
      await window.star!.layer(
        info.id,
        value,
        value === 'off' || value === 'ink' ? undefined : { note: note.trim(), minutes },
      )
    } catch (e) {
      notice(reason(e))
    } finally {
      setBusy(false)
    }
  }
  const on = mode !== 'off'
  const disabled = busy || info.paused || phase !== 'ready'
  return (
    <div className="stack local-layer">
      <h4>隐私屏与本机显示</h4>
      {on ? (
        <>
          <p className="note">
            {mode === 'ink' ? '新笔迹会在本机桌面显示 12 秒' : '当前共享屏幕已用提示页遮挡'}。按 Ctrl +
            Shift + F11 可恢复。
          </p>
          <button className="secondary" disabled={busy} onClick={() => void apply('off')}>
            {mode === 'ink' ? '关闭桌面标注' : '恢复本机显示'}
          </button>
        </>
      ) : (
        <>
          <div className="inline">
            <select
              aria-label="遮挡样式"
              value={tone}
              onChange={(e) => setTone(e.target.value as typeof tone)}
            >
              <option value="blue">深蓝提示页</option>
              <option value="dark">深色提示页</option>
              <option value="sea">青海提示页</option>
              <option value="violet">暮紫提示页</option>
            </select>
            <button className="secondary" disabled={disabled} onClick={() => void apply(tone)}>
              遮挡本机屏幕
            </button>
          </div>
          <details className="cover-options">
            <summary>自定义提示与时长</summary>
            <label>
              本机留言
              <input
                aria-label="本机留言"
                maxLength={48}
                placeholder="例如 会议进行中，请稍候"
                value={note}
                onChange={(e) => write(e.target.value)}
              />
            </label>
            <label>
              自动恢复显示
              <select
                aria-label="自动恢复显示"
                value={minutes}
                onChange={(e) => change(Number(e.target.value) as CoverOptions['minutes'])}
              >
                <option value={0}>不定时</option>
                {[1, 5, 10, 30, 60].map((n) => (
                  <option key={n} value={n}>
                    {n} 分钟后
                  </option>
                ))}
              </select>
            </label>
            <p className="note">留言仅用于当前提示页。恢复显示后远程会话仍然继续。</p>
          </details>
          <button className="secondary" disabled={disabled} onClick={() => void apply('ink')}>
            标注同步到桌面
          </button>
          <p className="note">
            隐私屏需本机同意，会保留共享提示和紧急停止。遮挡不会停用键鼠或锁屏，部分全屏程序和采集方式可能不兼容。
          </p>
        </>
      )}
    </div>
  )
}
export function GrantTools({
  peer,
  snap,
  notice,
  webHost,
}: SessionToolsProps & { webHost?: import('../client/browser-host').BrowserHost }) {
  const { info } = snap
  const host = peer.role === 'host'
  const update = (key: keyof Grant, value: boolean) => {
    if (webHost) return webHost.grant({ ...info.grants, [key]: value })
    void window.star
      ?.host({ type: 'grant', id: info.id, grants: { ...info.grants, [key]: value } })
      .catch((e) => notice(reason(e)))
  }
  return (
    <div className="stack permission-tools">
      <div className="hint-row">
        <ShieldCheck size={17} />
        {host ? '可随时撤销已授权限' : '权限由被控端管理'}
      </div>
      {(Object.keys(info.grants) as (keyof Grant)[])
        .filter((key) => info.mode !== 'files' || key === 'files')
        .map((key) => {
          const disabled =
            info.mode === 'files' ||
            (key === 'control' &&
              (info.mode !== 'control' || !info.displays.every((d) => d.canInput))) ||
            (key === 'systemAudio' &&
              (window.star?.platform !== 'win32' || info.displays.some((d) => d.kind !== 'screen')))
          return (
            <Field key={key} label={grantText[key]} hint={grantHint[key]}>
              {host ? (
                <Switch
                  label={grantText[key]}
                  disabled={disabled}
                  checked={info.grants[key]}
                  onChange={(value) => update(key, value)}
                />
              ) : (
                <span className={'status ' + (info.grants[key] ? 'ok' : '')}>
                  {info.grants[key] ? '已授权' : '未授权'}
                </span>
              )}
            </Field>
          )
        })}
      {webHost ? (
        <p className="note">
          网页共享无法操作键鼠或共享系统声音。暂停会关闭采集，继续时请重新选择画面。关闭本页或停止浏览器采集即可结束。
        </p>
      ) : (
        host && (
          <p className="note">
            本机可通过共享悬浮条随时结束。若快捷键注册成功，可按{' '}
            {window.star?.platform === 'darwin' ? '⌘' : 'Ctrl'} + Shift + F12 立即关闭共享。
          </p>
        )
      )}
    </div>
  )
}

export function MetricsTools({ snap, peer, notice }: SessionToolsProps) {
  const events = peer.pictureEvents
  const data = peer.readings
  const aggregate = summarize(data)
  const guidance = advice(data, snap.quality, snap.info.mode)
  const video = snap.info.mode !== 'files'
  const fmt = (v: number | undefined, unit = ' ms') => (v == null ? '—' : v + unit)
  function save() {
    const report = diagnosticReport(
      data,
      peer.role,
      snap.info.route,
      snap.info.mode,
      snap.quality,
      events,
    )
    objectDownload(
      new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }),
      '星渡诊断-' + Date.now() + '.json',
    )
    notice('已请求保存最近的链路统计')
  }
  const m = snap.stats
  const latency = m.latency >= 0 ? m.latency + ' ms' : '测量中'
  const [metric, select] = useState<'latency' | 'captureToDisplay' | 'receiveToDisplay'>('latency')
  const chart = timeline(data.slice(-40).map((r) => (r.playing ? r[metric] : undefined)))
  const label =
    metric === 'latency'
      ? '往返延迟'
      : metric === 'captureToDisplay'
        ? '采集至预计显示'
        : '收帧至预计显示'
  const latest = metric === 'latency' ? latency : fmt(m[metric])
  const playing = video && peer.role === 'viewer'
  const details = [
    ['链路', m.network || '协商中'],
    ...(snap.info.mobile ? [['专网路径', routeNames[snap.info.mobileRoute || 'unknown']]] : []),
    ['往返延迟', latency],
    ['传输层往返', fmt(m.transportRtt)],
    ['近期中位 / P95', fmt(aggregate.medianRttMs, '') + ' / ' + fmt(aggregate.p95RttMs)],
    ['本次会话用量', trafficText(m.sessionBytes)],
    ...(m.hourBytes != null ? [['按近期速率估算', trafficText(m.hourBytes) + ' / 小时']] : []),
    ...(peer.usingStream
      ? [
          ['本端发送额外耗时', fmt(m.queueMs)],
          [
            '本端自动限速',
            m.flowStep == null ? '—' : m.flowStep ? '第 ' + m.flowStep + ' 档' : '未触发',
          ],
          ...(peer.role === 'viewer' && m.hostFlowStep != null
            ? [
                ['对端发送额外耗时', fmt(m.hostQueueMs)],
                ['对端自动限速', m.hostFlowStep ? '第 ' + m.hostFlowStep + ' 档' : '未触发'],
              ]
            : []),
          ...(m.hostEncodeHeight != null ? [['编码负载上限', m.hostEncodeHeight + 'p']] : []),
        ]
      : []),
    ['当前通道发送 / 接收', fmt(m.sentMB, '') + ' / ' + fmt(m.receivedMB, ' MiB')],
    ['预计可用上行', fmt(m.available, ' Mbps')],
    ...(video
      ? [
          ['视频抖动', peer.usingStream ? '不适用' : m.jitter + ' ms'],
          [peer.role === 'host' ? '每帧编码耗时' : '每帧解码耗时', fmt(m.processing)],
          ...(peer.role === 'viewer'
            ? [
                ['采集至预计显示', fmt(m.captureToDisplay)],
                ['收帧至预计显示', fmt(m.receiveToDisplay)],
                [
                  '画面耗时中位 / P95',
                  fmt(aggregate.medianCaptureMs, '') + ' / ' + fmt(aggregate.p95CaptureMs),
                ],
                [
                  '设置的播放缓冲',
                  snap.delayUnavailable
                    ? '未生效'
                    : snap.playout === null
                      ? '自动'
                      : snap.playout === 0
                        ? '低延迟'
                        : fmt(snap.playout),
                ],
                ['单帧抖动缓冲', fmt(m.buffer)],
                ['浏览器目标缓冲', fmt(m.bufferTarget)],
                ['链路最低缓冲', fmt(m.bufferMinimum)],
                ['累计卡顿次数', fmt(m.freezeCount, '')],
                ['累计卡顿时间', fmt(m.freezeSeconds, ' 秒')],
              ]
            : []),
          ['本端音频码率', fmt(m.audioKbps, ' kbps')],
          ['音频抖动', fmt(m.audioJitter)],
          ['视频丢包率', peer.usingStream || !m.packets ? '不适用' : m.loss.toFixed(2) + '%'],
          ['实际帧率', m.fps + ' FPS'],
          ['实际分辨率', m.width && m.height ? m.width + ' × ' + m.height : '—'],
          ['实际视频码率', m.mbps.toFixed(2) + ' Mbps'],
          ['编码格式', m.codec || '—'],
          [peer.role === 'host' ? '已编码帧' : '已解码帧', m.frames.toLocaleString()],
          ['丢弃帧', String(m.dropped)],
          ['重传包', fmt(m.retransmissions, '')],
          ['编解码器', m.decoder || '浏览器未提供'],
          ['高能效编解码', m.powerEfficient == null ? '—' : m.powerEfficient ? '是' : '否'],
          ...(peer.role === 'host'
            ? [
                [
                  '画质限制因素',
                  (
                    { none: '无', cpu: '处理器', bandwidth: '带宽', other: '其他' } as Record<
                      string,
                      string
                    >
                  )[m.qualityReason] || '—',
                ],
              ]
            : []),
        ]
      : []),
    ['连接状态', peer.channelState],
    peer.usingStream ? ['传输通道', 'WSS 加密兼容'] : ['ICE 状态', peer.pc.iceConnectionState],
    [
      '会话入口',
      snap.info.mobile
        ? '手机专网'
        : snap.info.route === 'demo'
          ? '本机回环'
          : snap.info.route === 'lan'
            ? '局域网'
            : '自托管信令',
    ],
  ]
  return (
    <div className="stack">
      {playing && (
        <Segments
          value={metric}
          items={[
            { id: 'latency', label: '网络往返' },
            { id: 'captureToDisplay', label: '画面耗时' },
            { id: 'receiveToDisplay', label: '接收端' },
          ]}
          label="统计曲线"
          onChange={select}
        />
      )}
      <div className="meter">
        <div className="list-title">
          <span>{label}</span>
          <strong>{latest}</strong>
        </div>
        <svg viewBox="0 0 280 76" preserveAspectRatio="none" aria-label={'最近四十秒' + label}>
          {[5, 25, 45, 65].map((y) => (
            <path key={y} d={'M0 ' + y + 'H280'} stroke="currentColor" opacity=".13" />
          ))}
          <path
            d={chart.line}
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </svg>
        <small>
          {chart.points < 2
            ? '等待有效样本'
            : '最近 ' + Math.min(40, data.length) + ' 次采样 · 纵轴最高 ' + chart.ceiling + ' ms'}
        </small>
      </div>
      {metric !== 'latency' && (
        <p className="note">
          {metric === 'captureToDisplay'
            ? '估算从远端采集到本机预计显示的耗时，受两端时钟估算误差影响。'
            : '估算从收到一帧的最后一个数据包到本机预计显示的耗时。'}
          每次取有效视频样本的中位数。缺少时间信息时留空。不含发送输入或显示器的实际响应时间。
        </p>
      )}
      <div className="stack tip-box">
        <strong>{snap.info.paused ? '共享已暂停' : guidance.title}</strong>
        <p className="note">{snap.info.paused ? '暂停期间的数据不计入近期统计。' : guidance.note}</p>
        {peer.role === 'viewer' && guidance.target && !snap.info.paused && (
          <button
            className="secondary"
            onClick={() => {
              peer.setQuality(guidance.target!)
              notice('已应用本次建议，未改动默认画质')
            }}
          >
            调整到 {guidance.target.height}p · {guidance.target.fps} 帧 · {guidance.target.mbps} Mbps
          </button>
        )}
      </div>
      {events.length > 0 && (
        <details className="stack tip-box">
          <summary>恢复记录 · {events.length} 条</summary>
          <p className="note">本次会话经过时间，保留最近 24 条</p>
          {events
            .slice()
            .reverse()
            .map(({ elapsedMs, event }, i) => (
              <p key={events.length - i} className="note">
                <strong>{pictureTime(elapsedMs)}</strong>　{pictureEvents[event]}
              </p>
            ))}
        </details>
      )}
      <div className="diagnostics">
        {details.map(([label, value]) => (
          <div key={label} className="list-title">
            <span>{label}</span>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      <p className="note">
        每秒采样一次，最多保留最近 120 个样本。P95 表示 95%
        的有效样本不高于该值。往返延迟不含全部显示和输入耗时。
      </p>
      <button className="secondary" disabled={!data.length} onClick={save}>
        <Download size={16} />
        导出诊断报告
      </button>
      <p className="note">只含链路指标和画质参数，省略地址、设备名称、验证码、文件和聊天内容。</p>
    </div>
  )
}
