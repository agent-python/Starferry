import { useEffect, useRef, useState, type PointerEvent as ReactPointer, type RefObject } from 'react'
import { ArrowDownToLine, ArrowUpToLine, Move, MousePointer2, X } from 'lucide-react'
import { aimAt, aimPosition, lensPosition, precisionTarget, type Box } from '../client/precision'
import type { KeyController } from '../client/control'
import type { Position } from '../client/viewport'
import './precision.css'

type Props = {
  keys: KeyController
  video: RefObject<HTMLVideoElement | null>
  speed: number
  exit: () => void
}
type Aim = { point: Position; mark: Position }
type Contact = {
  pointer: number
  start: Position
  origin: Position
  drag: boolean
  frame: Box
  area: Box
}
const finger = (e: ReactPointer) => ({ x: e.clientX, y: e.clientY })
const mouse = 'precision:one'
export function PrecisionPointer({ keys, video, speed, exit }: Props) {
  const root = useRef<HTMLDivElement>(null),
    lens = useRef<HTMLCanvasElement>(null)
  const gesture = useRef<Contact | undefined>(undefined),
    latest = useRef<Aim | undefined>(undefined)
  const repeat = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [aim, show] = useState<Aim>()
  const [armed, arm] = useState(false)
  const [top, dock] = useState(false)
  const [moving, setMoving] = useState(false)
  const [glass, setGlass] = useState<Box>()
  function stop() {
    if (keys.holds(mouse)) keys.set(mouse, [], latest.current?.point)
    gesture.current = undefined
    arm(false)
    setMoving(false)
    setGlass(undefined)
  }
  function reset() {
    clearTimeout(repeat.current)
    repeat.current = undefined
    stop()
    latest.current = undefined
    show(undefined)
  }
  useEffect(() => {
    const v = video.current,
      box = root.current
    if (!v || !box) return
    const off = keys.onReset(reset)
    const resize = new ResizeObserver(reset)
    resize.observe(box)
    resize.observe(v)
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      if (gesture.current || !latest.current || document.hidden) return
      keys.peer.input({ t: 'move', ...latest.current.point })
      const scale = e.deltaMode === 1 ? 36 : e.deltaMode === 2 ? box.clientHeight : 1
      const step = (n: number) => Math.max(-4096, Math.min(4096, n * scale))
      keys.peer.input({ t: 'wheel', dx: step(e.deltaX), dy: step(e.deltaY) })
    }
    box.addEventListener('wheel', wheel, { passive: false })
    return () => {
      off()
      resize.disconnect()
      box.removeEventListener('wheel', wheel)
      clearTimeout(repeat.current)
      keys.set(mouse, [], latest.current?.point)
    }
  }, [keys, video])
  useEffect(() => {
    const node = lens.current,
      v = video.current
    if (!moving || !node || !v) return
    const ctx = node.getContext('2d', { alpha: false })
    if (!ctx) return
    // Sample only what the viewer is already seeing. No capture permission,
    // pixel readback, persisted image, or extra channel is used.
    const draw = () => {
      const a = latest.current,
        c = gesture.current
      if (!a || !c || !v.videoWidth || v.readyState < 2) return
      const width = (node.width * 0.125 * v.videoWidth) / c.frame.width
      const height = (node.height * 0.125 * v.videoHeight) / c.frame.height
      ctx.fillStyle = '#0b1527'
      ctx.fillRect(0, 0, node.width, node.height)
      ctx.imageSmoothingEnabled = false
      try {
        ctx.drawImage(
          v,
          v.videoWidth * a.point.x - width / 2,
          v.videoHeight * a.point.y - height / 2,
          width,
          height,
          0,
          0,
          node.width,
          node.height,
        )
      } catch {}
    }
    draw()
    const timer = setInterval(draw, 40)
    return () => clearInterval(timer)
  }, [moving, video])
  function update(point: Position, contact: Contact, at: Position) {
    const next = { point, mark: aimPosition(contact.frame, contact.area, point) }
    latest.current = next
    show(next)
    setGlass(lensPosition(contact.area, at, top, next.mark))
    keys.peer.input({ t: 'move', ...point })
  }
  function begin(e: ReactPointer<HTMLDivElement>) {
    e.preventDefault()
    if (gesture.current) {
      reset()
      return
    }
    if (
      e.button !== 0 ||
      !e.isPrimary ||
      document.hidden ||
      !video.current ||
      !root.current ||
      video.current.readyState < 2
    )
      return
    clearTimeout(repeat.current)
    repeat.current = undefined
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    const area = root.current.getBoundingClientRect(),
      frame = video.current.getBoundingClientRect()
    const start = finger(e)
    if (
      !armed &&
      (start.x < frame.left || start.y < frame.top || start.x > frame.right || start.y > frame.bottom)
    )
      return
    const drag = armed && !!latest.current
    const origin = drag ? latest.current?.point : aimAt(frame, area, start)
    if (!origin) return
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      return
    }
    gesture.current = { pointer: e.pointerId, origin, start, drag, area, frame }
    update(origin, gesture.current, start)
    setMoving(true)
    if (drag) keys.set(mouse, ['Mouse0'], origin)
  }
  function move(e: ReactPointer<HTMLDivElement>) {
    const g = gesture.current
    if (!g || g.pointer !== e.pointerId) return
    const point = precisionTarget(
      g.frame,
      g.area,
      g.origin,
      g.start,
      finger(e),
      speed * (g.drag ? 1 : 0.25),
    )
    if (point) update(point, g, finger(e))
  }
  function end(e: ReactPointer<HTMLDivElement>) {
    if (gesture.current?.pointer !== e.pointerId) return
    if (e.type === 'pointerup') move(e)
    stop()
  }
  function press(button: number, twice = false) {
    const a = latest.current
    if (!a || gesture.current || repeat.current !== undefined || document.hidden) return
    arm(false)
    const click = () => {
      if (latest.current !== a || document.hidden || gesture.current) return
      keys.set(mouse, ['Mouse' + button], a.point)
      keys.set(mouse, [], a.point)
    }
    click()
    if (twice) {
      const until = performance.now() + 325
      repeat.current = setTimeout(() => {
        repeat.current = undefined
        if (performance.now() <= until) click()
      }, 95)
    }
  }
  const disabled = !aim || moving
  return (
    <div className="fine-pointer" ref={root} onContextMenu={(e) => e.preventDefault()}>
      <div
        className="fine-surface"
        aria-label="指针定位区"
        onPointerDown={begin}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onLostPointerCapture={end}
      />
      {aim && <i className="fine-target" style={{ left: aim.mark.x, top: aim.mark.y }} />}
      {moving && (
        <div className="fine-glass" style={glass ? glass : { display: 'none' }}>
          <canvas ref={lens} width={340} height={220} />
          <i className="fine-target" />
        </div>
      )}
      <div className={'fine-controls' + (top ? ' top' : '')} aria-label="精细指针操作" role="group">
        {!moving && (!aim || armed) && (
          <small>{armed ? '在画面上滑动一次拖动，松手即放开' : '按住画面微调位置，松手后选操作'}</small>
        )}
        <button disabled={disabled} onClick={() => press(0)}>
          <MousePointer2 size={14} />
          左键
        </button>
        <button disabled={disabled} onClick={() => press(0, true)}>
          双击
        </button>
        <button disabled={disabled} onClick={() => press(2)}>
          右键
        </button>
        <button disabled={disabled} aria-pressed={armed} onClick={() => arm(!armed)}>
          <Move size={14} />
          {armed ? '取消' : '拖动'}
        </button>
        <button
          aria-label={top ? '操作条移到底部' : '操作条移到顶部'}
          disabled={moving}
          onClick={() => dock(!top)}
        >
          {top ? <ArrowDownToLine size={16} /> : <ArrowUpToLine size={16} />}
        </button>
        <button
          aria-label="退出精细指针"
          onClick={() => {
            reset()
            exit()
          }}
        >
          <X size={16} />
        </button>
      </div>
    </div>
  )
}
