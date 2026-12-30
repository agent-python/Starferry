import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as Contact } from 'react'
import { Camera, Move, Scan, SquareDashedMousePointer } from 'lucide-react'
import type { Position } from '../client/viewport'
import {
  markRegion,
  shiftRegion,
  centerRegion,
  compatibleShape,
  type SourceRegion,
} from '../client/region'
import { Modal } from './common'

type Props = {
  stream: MediaStream
  initial?: SourceRegion
  capture: (r: SourceRegion) => void
  close: () => void
}
type Gesture = { id: number; anchor: Position; move: boolean; original: SourceRegion; start: Position }
const fixed = (n: number) => n / 100 + '%'
export function RegionPicker({ stream, initial, capture, close }: Props) {
  const preview = useRef<HTMLVideoElement>(null),
    stage = useRef<HTMLDivElement>(null)
  const lens = useRef<HTMLCanvasElement>(null)
  const [aspect, setAspect] = useState(0)
  const [area, setArea] = useState({ height: 1, width: 1 })
  const [failed, setFailed] = useState(false)
  const [rect, setRect] = useState<SourceRegion>()
  const [drawing, paint] = useState(false)
  const drag = useRef<Gesture | undefined>(undefined)
  const track = stream.getVideoTracks()[0]
  useEffect(() => {
    const box = stage.current!
    const fit = () => setArea({ height: box.clientHeight, width: box.clientWidth })
    const ro = new ResizeObserver(fit)
    ro.observe(box)
    fit()
    box.focus({ preventScroll: true })
    return () => ro.disconnect()
  }, [])
  useEffect(() => {
    const v = preview.current!
    let active = true
    const fail = () => {
      if (active) setFailed(true)
    }
    if (!track || track.readyState !== 'live' || !track.enabled) {
      fail()
      return
    }
    const size = () => {
      if (!v.videoWidth || !v.videoHeight) return
      const value = v.videoWidth / v.videoHeight
      setAspect(value)
      setRect((old) => {
        const r = old || initial
        return r && compatibleShape(value, r.aspect) ? { ...r, aspect: value } : centerRegion(value)
      })
      setFailed(false)
    }
    track.addEventListener('ended', fail)
    v.addEventListener('resize', size)
    v.srcObject = new MediaStream([track])
    const timer = setTimeout(() => {
      if (!v.videoWidth) fail()
    }, 9000)
    void v
      .play()
      .then(() => {
        if (active) size()
      })
      .catch(fail)
    return () => {
      active = false
      clearTimeout(timer)
      track.removeEventListener('ended', fail)
      v.removeEventListener('resize', size)
      v.pause()
      v.srcObject = null
    }
  }, [track])
  const width = Math.min(area.width, area.height * aspect)
  const height = aspect ? width / aspect : 0
  function point(e: Contact) {
    const box = preview.current!.getBoundingClientRect()
    return { x: (e.clientX - box.left) / box.width, y: (e.clientY - box.top) / box.height }
  }
  // The lens uses the already decoded preview. Keep it opposite the finger.
  const inspect = (point: Position) => {
    const c = lens.current,
      v = preview.current
    if (!c || !v || !width || !height || !v.videoWidth) return
    const ctx = c.getContext('2d')
    if (!ctx) return
    c.style.top = point.y > 0.5 ? '10px' : 'auto'
    c.style.bottom = point.y > 0.5 ? 'auto' : '10px'
    c.style.left = height < area.height - 208 ? '50%' : point.x > 0.5 ? '76px' : 'calc(100% - 76px)'
    const x = Math.min(1, Math.max(0, point.x)),
      y = Math.min(1, Math.max(0, point.y))
    const w = (v.videoWidth * 44) / width,
      h = (v.videoHeight * 28) / height
    ctx.fillStyle = '#0c1729'
    ctx.fillRect(0, 0, c.width, c.height)
    ctx.drawImage(v, v.videoWidth * x - w / 2, v.videoHeight * y - h / 2, w, h, 0, 0, c.width, c.height)
    ctx.beginPath()
    ctx.moveTo(132, 18)
    ctx.lineTo(132, 76)
    ctx.moveTo(132, 92)
    ctx.lineTo(132, 150)
    ctx.moveTo(66, 84)
    ctx.lineTo(124, 84)
    ctx.moveTo(140, 84)
    ctx.lineTo(198, 84)
    ctx.strokeStyle = '#152448'
    ctx.lineWidth = 5
    ctx.stroke()
    ctx.strokeStyle = '#8cf3ff'
    ctx.lineWidth = 2
    ctx.stroke()
    c.hidden = false
  }
  const start = (e: Contact<HTMLDivElement>) => {
    if (failed || !rect || !aspect || drag.current || e.button !== 0) return
    e.preventDefault()
    stage.current?.focus({ preventScroll: true })
    e.currentTarget.setPointerCapture(e.pointerId)
    const target = (e.target as HTMLElement).closest<HTMLElement>('[data-edit]')?.dataset.edit
    const start = point(e)
    let anchor = start
    if (target && target !== 'move')
      anchor = {
        x: (target.includes('l') ? rect.right : rect.left) / 10000,
        y: (target.includes('t') ? rect.bottom : rect.top) / 10000,
      }
    drag.current = { id: e.pointerId, anchor, move: target === 'move', original: rect, start }
    if (target !== 'move') inspect(start)
    paint(true)
  }
  const move = (e: Contact) => {
    const g = drag.current
    if (!g || g.id !== e.pointerId) return
    const at = point(e)
    if (!g.move) inspect(at)
    setRect(
      g.move
        ? shiftRegion(
            g.original,
            Math.round((at.x - g.anchor.x) * 1e4),
            Math.round((at.y - g.anchor.y) * 1e4),
          )
        : markRegion(g.anchor, at, aspect),
    )
  }
  const end = (e: Contact) => {
    const g = drag.current
    if (!g || g.id !== e.pointerId) return
    if (e.type === 'pointerup') {
      const p = point(e)
      const distance = Math.hypot((p.x - g.start.x) * width, (p.y - g.start.y) * height)
      if (
        distance >= 2 &&
        (g.move ||
          (Math.abs(p.x - g.anchor.x) * width >= 3 && Math.abs(p.y - g.anchor.y) * height >= 3))
      )
        move(e)
      else setRect(g.original)
    } else setRect(g.original)
    if (lens.current) {
      lens.current.hidden = true
      lens.current.getContext('2d')?.clearRect(0, 0, 264, 168)
    }
    drag.current = undefined
    paint(false)
  }
  const key = (e: KeyboardEvent) => {
    if (!rect || failed || drag.current) return
    const dx = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
    const dy = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0
    if (!dx && !dy) return
    e.preventDefault()
    e.stopPropagation()
    const step = e.altKey ? 10 : 100
    setRect(shiftRegion(rect, dx * step, dy * step, e.shiftKey))
  }
  const percent = rect ? ((rect.right - rect.left) * (rect.bottom - rect.top)) / 1e6 : 0
  const enough =
    rect && (rect.right - rect.left) * width > 360000 && (rect.bottom - rect.top) * height > 360000
  const status = failed
    ? '预览不可用，请重新打开'
    : !rect
      ? '正在获取预览…'
      : percent < 0.1
        ? '小于画面 0.1%'
        : '占画面 ' + Number(percent.toFixed(1)) + '%'
  return (
    <Modal title="截取指定区域" icon={<SquareDashedMousePointer size={22} />} onClose={close}>
      <div className="shot-lab">
        <div className="shot-head region-head">
          <span>拖动框选 · 拖角调整</span>
          <small>可用方向键移动，按住 Shift 调整大小</small>
          <button
            className="secondary push"
            onClick={() => setRect(centerRegion(aspect))}
            disabled={failed || !aspect || drawing}
          >
            <Scan size={16} />
            居中
          </button>
        </div>
        <div
          className="shot-stage region-stage"
          ref={stage}
          tabIndex={0}
          onKeyDown={key}
          aria-label="拖动选择截图范围"
          onContextMenu={(e) => e.preventDefault()}
        >
          <div
            className="region-frame"
            style={{ width, height }}
            onPointerDown={start}
            onPointerMove={move}
            onPointerUp={end}
            onPointerCancel={end}
            onLostPointerCapture={end}
          >
            <video ref={preview} playsInline muted disablePictureInPicture />
            {rect && !failed && (
              <div
                className="crop-shade"
                style={{
                  left: fixed(rect.left),
                  top: fixed(rect.top),
                  width: fixed(rect.right - rect.left),
                  height: fixed(rect.bottom - rect.top),
                }}
              >
                {['tl', 'tr', 'bl', 'br'].map((c) => (
                  <i key={c} data-edit={c} />
                ))}
                {enough && (
                  <i data-edit="move">
                    <Move size={16} />
                  </i>
                )}
              </div>
            )}
          </div>
          <canvas
            className="region-lens"
            ref={lens}
            hidden
            width={264}
            height={168}
            aria-hidden="true"
          />
        </div>
        <div className="shot-bottom">
          <div className="shot-value">
            <strong>{status}</strong>
            <small>由对方裁好再发送</small>
          </div>
          <p className="note">仅获取所选范围。截图时会通知对方。</p>
          <button
            className="primary"
            disabled={failed || !rect || drawing}
            onClick={() => rect && capture(rect)}
          >
            <Camera size={16} />
            获取选区原图
          </button>
        </div>
      </div>
    </Modal>
  )
}
