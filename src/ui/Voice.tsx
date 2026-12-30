import { useEffect, useRef, useState, type RefObject } from 'react'
import { AudioLines, Mic, RefreshCw } from 'lucide-react'
import { IconButton } from './common'
import type { SessionToolsProps } from './SessionTools'

type OutputSelection = MediaDevices & { selectAudioOutput?: () => Promise<MediaDeviceInfo> }
type Props = SessionToolsProps & { player: RefObject<HTMLMediaElement | null> }

function MicLevel({ stream }: { stream?: MediaStream }) {
  const bar = useRef<HTMLMeterElement>(null)
  useEffect(() => {
    if (!stream || typeof AudioContext === 'undefined') return
    let context: AudioContext | undefined
    let timer: ReturnType<typeof setInterval> | undefined
    try {
      const audio = (context = new AudioContext())
      const source = audio.createMediaStreamSource(stream)
      const analyser = audio.createAnalyser()
      analyser.fftSize = 1024
      // No connection to audio.destination. The local meter never plays the microphone.
      source.connect(analyser)
      analyser.connect(audio.createMediaStreamDestination())
      const wave = new Float32Array(analyser.fftSize)
      void audio.resume().catch(() => {})
      timer = setInterval(() => {
        if (!bar.current || document.hidden) return
        analyser.getFloatTimeDomainData(wave)
        const energy = Math.sqrt(wave.reduce((sum, n) => sum + n * n, 0) / wave.length)
        bar.current.value = Math.min(
          1,
          Math.max(0, (20 * Math.log10(Math.max(energy, 0.001)) + 60) / 60),
        )
      }, 95)
    } catch {
      /* A denied Web Audio context must not interrupt the user's voice call. */
    }
    return () => {
      clearInterval(timer)
      void context?.close().catch(() => {})
    }
  }, [stream])
  if (!stream) return null
  return (
    <div className="inline">
      <span>输入电平</span>
      <meter ref={bar} min="0" max="1" aria-label="麦克风输入电平" />
    </div>
  )
}

export function VoicePanel({ peer, snap, notice, player }: Props) {
  const [expanded, expand] = useState(false)
  const holder = useRef<string | number | null>(null)
  const [held, holding] = useState(false)
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [input, setInput] = useState(peer.microphoneId)
  const [output, setOutput] = useState(player.current?.sinkId || '')
  const [switching, setSwitching] = useState(false)
  const allowed = snap.info.grants.voice && snap.phase === 'ready' && !snap.info.paused
  const started = !!(snap.mic || snap.micPending)
  const media = navigator.mediaDevices as OutputSelection | undefined
  const canRoute = !!player.current?.setSinkId
  const inputs = devices.filter(
    (d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default',
  )
  const outputs = devices.filter(
    (d) => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default',
  )
  async function refresh() {
    try {
      setDevices((await media?.enumerateDevices()) || [])
    } catch {
      notice('当前浏览器未提供音频设备列表')
    }
  }
  async function route(id?: string) {
    const element = player.current
    if (!element?.setSinkId || switching) return
    setSwitching(true)
    try {
      const device = id === undefined ? await media?.selectAudioOutput?.() : undefined
      const next = id ?? device?.deviceId
      if (next === undefined || element !== player.current) return
      await element.setSinkId(next)
      setOutput(element.sinkId)
      if (device) await refresh()
    } catch (e) {
      if ((e as Error).name !== 'AbortError') notice('无法切换输出，请核对浏览器授权和设备连接')
    } finally {
      setSwitching(false)
    }
  }
  function down(id: string | number) {
    if (!allowed || started || holder.current !== null) return
    holder.current = id
    holding(true)
    void peer.microphone(true)
  }
  function up(id?: string | number) {
    if (holder.current === null || (id !== undefined && holder.current !== id)) return
    holder.current = null
    holding(false)
    void peer.microphone(false)
  }
  useEffect(() => {
    const stop = () => up()
    const hidden = () => {
      if (document.hidden) stop()
    }
    const cancel = (event: PointerEvent) => up(event.pointerId)
    window.addEventListener('blur', stop)
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pointerup', cancel, true)
    window.addEventListener('pointercancel', cancel, true)
    return () => {
      window.removeEventListener('blur', stop)
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pointerup', cancel, true)
      window.removeEventListener('pointercancel', cancel, true)
      stop()
    }
  }, [peer])
  useEffect(() => {
    if (!allowed || !expanded) up()
  }, [allowed, expanded])
  useEffect(() => {
    if (!expanded || !media) return
    void refresh()
    const change = () => void refresh()
    media.addEventListener?.('devicechange', change)
    return () => media.removeEventListener?.('devicechange', change)
  }, [expanded, snap.mic])
  if (!media || (!snap.info.grants.voice && !canRoute)) return null
  return (
    <details className="audio-settings" onToggle={(e) => expand(e.currentTarget.open)}>
      <summary>音频设备与对讲</summary>
      {expanded && (
        <div className="stack">
          {snap.info.grants.voice && (
            <>
              <label>
                本次对讲麦克风
                <select
                  aria-label="本次对讲麦克风"
                  value={input}
                  disabled={held || started}
                  onChange={(e) => {
                    const id = e.target.value
                    if (peer.selectMic(id)) setInput(id)
                  }}
                >
                  <option value="">系统默认</option>
                  {input && !inputs.some((d) => d.deviceId === input) && (
                    <option value={input}>已选设备，暂未识别</option>
                  )}
                  {inputs.map((d, i) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || '输入设备 ' + (i + 1)}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className={'secondary voice-hold ' + (held ? 'talking' : '')}
                disabled={!allowed || (!held && started)}
                aria-label="按住说话"
                aria-pressed={held}
                onContextMenu={(e) => e.preventDefault()}
                onPointerDown={(e) => {
                  if (e.button !== 0 || holder.current !== null) return
                  e.preventDefault()
                  try {
                    e.currentTarget.setPointerCapture(e.pointerId)
                  } catch {}
                  down(e.pointerId)
                }}
                onPointerUp={(e) => up(e.pointerId)}
                onLostPointerCapture={(e) => up(e.pointerId)}
                onPointerCancel={(e) => up(e.pointerId)}
                onKeyDown={(e) => {
                  if (e.code === 'Space' || e.code === 'Enter') {
                    e.preventDefault()
                    e.stopPropagation()
                    if (!e.repeat) down(e.code)
                  }
                }}
                onKeyUp={(e) => {
                  if (e.code === 'Space' || e.code === 'Enter') {
                    e.preventDefault()
                    e.stopPropagation()
                    up(e.code)
                  }
                }}
                onBlur={() => {
                  if (typeof holder.current === 'string') up()
                }}
              >
                {held ? <AudioLines size={19} /> : <Mic size={17} />}
                {held ? (snap.mic ? '松开结束' : '等待麦克风…') : started ? '对讲已常开' : '按住说话'}
              </button>
              <MicLevel stream={peer.voiceStream} />
            </>
          )}
          {canRoute && (
            <label>
              会话声音输出
              <select
                aria-label="会话声音输出"
                value={output}
                disabled={switching}
                onChange={(e) => void route(e.target.value)}
              >
                <option value="">系统默认</option>
                {output && !outputs.some((d) => d.deviceId === output) && (
                  <option value={output}>已选输出设备</option>
                )}
                {outputs.map((d, i) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || '输出设备 ' + (i + 1)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="inline">
            <small>仅本次会话生效，建议使用耳机</small>
            <IconButton className="push" title="刷新音频设备" onClick={() => void refresh()}>
              <RefreshCw size={16} />
            </IconButton>
          </div>
          {canRoute && media.selectAudioOutput && (
            <button className="secondary" disabled={switching} onClick={() => void route()}>
              授权其他输出设备
            </button>
          )}
        </div>
      )}
    </details>
  )
}
