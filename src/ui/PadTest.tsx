import { useEffect, useRef, useState } from 'react'
import { Gamepad2, LocateFixed } from 'lucide-react'
import {
  attached,
  atRest,
  deviation,
  recommendedZone,
  samePad,
  type PadChoice,
} from '../client/gamepads'
import { gameButtons, keyNames, type Layout } from '../client/layouts'
import { Modal, Progress } from './common'
import { PadEffect } from '../client/feedback'
import './pad-test.css'
type Props = {
  current?: PadChoice
  layout?: Layout
  use?: (key: PadChoice, dead?: number) => void
  close: () => void
}
type Panel = {
  available: PadChoice[]
  chosen?: PadChoice
  axes: number[]
  buttons: number[]
  mapping: string
  neutral: boolean
  restricted: boolean
}
type Sample = { device: PadChoice; start: number; peak: number; count: number }
const empty: Panel = {
  available: [],
  axes: [],
  buttons: [],
  mapping: '',
  neutral: false,
  restricted: false,
}
const pct = (x: number) => Math.round(x * 100) + '%'
function Gauge({ x, y, label, zone }: { x: number; y: number; label: string; zone: number }) {
  return (
    <div className="pad-gauge">
      <strong>{label}</strong>
      <div className="test-circle">
        <div className="deadzone" style={{ width: pct(zone), height: pct(zone) }} />
        <i
          className={Math.hypot(x, y) > zone ? 'moving' : ''}
          style={{ left: pct(0.5 + 0.5 * x), top: pct(0.5 + 0.5 * y) }}
        />
      </div>
      <span>
        X {x.toFixed(2)}　Y {y.toFixed(2)}
      </span>
    </div>
  )
}
export function PadTest({ current, layout, use, close }: Props) {
  const [key, choose] = useState(current)
  const [panel, show] = useState(empty)
  const [peak, rate] = useState<number>()
  const [progress, indicate] = useState<number>()
  const [note, warn] = useState('')
  const [effect, text] = useState('')
  const [testing, setTesting] = useState(false)
  const motor = useRef(new PadEffect())
  const pulseVersion = useRef(0)
  const sampling = useRef<Sample | undefined>(undefined)
  const zone = layout?.sticks.deadZone ?? 0.22
  const next = peak === undefined ? undefined : recommendedZone(peak)
  const clear = () => {
    sampling.current = undefined
    indicate(undefined)
    rate(undefined)
    warn('')
  }
  useEffect(() => {
    let request = 0,
      last = -100,
      previous = ''
    function draw(time: number) {
      request = requestAnimationFrame(draw)
      if (time - last < 32) return
      last = time
      let pads: ReturnType<typeof attached> = [],
        restricted = false
      try {
        if (!navigator.getGamepads) restricted = true
        else pads = attached(navigator.getGamepads())
      } catch {
        restricted = true
      }
      const selected = key ? pads.find((p) => samePad(key, p.key)) : pads[0]
      if (!key && selected) choose(selected.key)
      const pad = selected?.pad
      const axes = Array.from(pad?.axes || [])
        .slice(0, 4)
        .map((n) => (Number.isFinite(n) ? Math.max(-1, Math.min(1, n)) : 0))
      const buttons = Array.from(pad?.buttons || [])
        .slice(0, 32)
        .map((b) => Math.max(0, Math.min(1, b.pressed ? b.value || 1 : b.value || 0)))
      const snapshot: Panel = {
        available: pads.map((p) => p.key),
        chosen: selected?.key,
        axes,
        buttons,
        mapping: pad?.mapping || '',
        neutral: !!pad && atRest(pad, zone),
        restricted,
      }
      const signature = JSON.stringify(snapshot)
      if (signature !== previous) {
        show(snapshot)
        previous = signature
      }
      const task = sampling.current
      if (!task) return
      if (
        !pad ||
        !samePad(task.device, selected?.key) ||
        document.hidden ||
        pad.buttons.some((b) => b.pressed)
      ) {
        clear()
        warn('检测已取消，请保持当前窗口可见并松开按键')
        return
      }
      task.peak = Math.max(task.peak, deviation(axes))
      task.count++
      const ratio = (time - task.start) / 2000
      indicate(Math.max(0, ratio))
      if (ratio >= 1) {
        sampling.current = undefined
        indicate(undefined)
        if (task.count < 18 || recommendedZone(task.peak) === undefined) {
          warn('采样不足或摇杆偏移过大，请松开摇杆后重试')
          return
        }
        rate(task.peak)
      }
    }
    request = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(request)
  }, [key, zone])
  function start() {
    if (!panel.chosen) return
    clear()
    indicate(0)
    sampling.current = { device: panel.chosen, start: performance.now(), peak: 0, count: 0 }
  }
  const { chosen, axes, buttons } = panel
  useEffect(() => {
    const stop = () => {
      pulseVersion.current++
      motor.current.stop()
      text('')
      setTesting(false)
    }
    stop()
    window.addEventListener('blur', stop)
    return () => {
      pulseVersion.current++
      motor.current.stop()
      window.removeEventListener('blur', stop)
    }
  }, [chosen?.index, chosen?.id])
  async function preview() {
    if (testing || !chosen || progress !== undefined || document.hidden || !document.hasFocus()) return
    const version = ++pulseVersion.current
    const unavailable = '手柄或当前浏览器不支持振动，或系统未允许。'
    try {
      const pad = attached(navigator.getGamepads()).find((entry) => samePad(chosen, entry.key))?.pad
      setTesting(true)
      text('')
      const started = performance.now()
      const complete = await motor.current.play(pad, started, true)
      if (version === pulseVersion.current)
        text(complete ? '试振指令已完成，请根据实际触感判断。' : unavailable)
    } catch {
      if (version === pulseVersion.current) text(unavailable)
    } finally {
      setTimeout(() => {
        if (version === pulseVersion.current) setTesting(false)
      }, 500)
    }
  }
  return (
    <Modal title="手柄检测" onClose={close} wide icon={<Gamepad2 size={23} />}>
      <div className="stack pad-tester">
        <div className="hint-row">
          <Gamepad2 size={18} />
          仅本机检测，暂停发送远程输入。
        </div>
        {panel.available.length > 0 && (
          <select
            aria-label="选择实体手柄"
            value={chosen?.index ?? -1}
            onChange={(e) => {
              clear()
              choose(panel.available.find((p) => p.index === Number(e.target.value)))
            }}
          >
            {!chosen && <option value={-1}>所选手柄已断开</option>}
            {panel.available.map((p) => (
              <option key={p.index} value={p.index}>
                {p.index + 1} · {p.id}
              </option>
            ))}
          </select>
        )}
        {chosen ? (
          <>
            <div className="pad-test-state">
              <strong>{panel.mapping === 'standard' ? '标准手柄' : '自定义手柄'}</strong>
              <span>{panel.neutral ? '按键已松开，摇杆已归中' : '检测到输入'}</span>
            </div>
            {axes.length >= 2 && (
              <div className="pad-gauges">
                <Gauge label="左摇杆" x={axes[0]} y={axes[1]} zone={next ?? zone} />
                {axes.length >= 4 && (
                  <Gauge label="右摇杆" x={axes[2]} y={axes[3]} zone={next ?? zone} />
                )}
              </div>
            )}
            <div className="test-buttons">
              {buttons.map((value, i) => (
                <div
                  className={value > 0.01 ? 'on' : ''}
                  key={i}
                  aria-label={(gameButtons[i] || '按钮 ' + (i + 1)) + ' ' + pct(value)}
                >
                  <strong title={gameButtons[i]}>
                    {i === 10 ? 'L3' : i === 11 ? 'R3' : gameButtons[i] || i + 1}
                  </strong>
                  <small>
                    {value > 0.01 ? pct(value) : (layout && keyNames[layout.physical[i]]) || '—'}
                  </small>
                </div>
              ))}
            </div>
            {axes.length >= 2 && (
              <div className="pad-measure">
                <div className="inline">
                  <button className="secondary" onClick={start} disabled={progress !== undefined}>
                    <LocateFixed size={16} />
                    {progress === undefined ? '检测漂移' : '检测中'}
                  </button>
                  <p className="note">
                    {next !== undefined && peak !== undefined
                      ? '静止最大偏移 ' + pct(peak) + ' · 建议死区 ' + pct(next)
                      : '松开两个摇杆，保持 2 秒。当前死区 ' + pct(zone) + '。'}
                  </p>
                </div>
                {progress !== undefined && <Progress value={progress} />}
                {note && <p className="error">{note}</p>}
              </div>
            )}
            <div className="inline">
              <button
                className="secondary"
                onClick={() => void preview()}
                disabled={testing || progress !== undefined}
              >
                手柄试振
              </button>
              <small role="status">{effect || '只让当前选择的手柄短振一次。'}</small>
            </div>
            {panel.mapping !== 'standard' && (
              <p className="note">非标准手柄按通道顺序显示。请先按实际按钮核对对应位置。</p>
            )}
          </>
        ) : (
          <div className="empty-pad">
            <Gamepad2 size={48} />
            <strong>
              {panel.restricted ? '浏览器暂未提供手柄接口' : key ? '所选手柄已断开' : '等待手柄连接'}
            </strong>
            <p className="note">
              {panel.restricted
                ? '请使用支持手柄的较新版浏览器。'
                : '通过 USB 或蓝牙连接后，在本窗口按一下手柄按钮，或轻推摇杆。'}
            </p>
          </div>
        )}
        <div className="actions">
          <button className="secondary" onClick={close}>
            关闭
          </button>
          {use && (
            <button
              className="primary"
              disabled={!chosen || progress !== undefined}
              onClick={() => {
                if (chosen) use(chosen, next)
              }}
            >
              {next !== undefined ? '使用手柄与建议死区' : '使用这只手柄'}
            </button>
          )}
        </div>
      </div>
    </Modal>
  )
}
