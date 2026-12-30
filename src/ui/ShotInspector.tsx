import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ContactEvent,
  type KeyboardEvent,
} from 'react'
import {
  Crop,
  Download,
  Focus,
  Minus,
  Plus,
  Scan,
  ScanEye,
  SquareDashedMousePointer,
} from 'lucide-react'
import type { RemotePeer } from '../client/peer'
import type { Snapshot } from '../client/snapshot'
import { clamped } from '../client/control'
import { objectDownload } from '../client/transfer'
import { pixelAt, regionPng, rgbText, selectRegion, type Region } from '../client/crop'
import { anchoredOffset, boundedOffset, sourcePoint, type Position } from '../client/viewport'
import { CopyButton, IconButton, Modal, reason, Segments, type Notify } from './common'
import './inspector.css'

type Props = {
  shot: Extract<Snapshot, { state: 'ready' }>
  peer: RemotePeer
  save: () => void
  close: () => void
  notice: Notify
}
type Gesture = {
  id: number
  start: Position
  origin: Position
  distance?: number
  scale: number
  dragged: boolean
}
type Mode = 'inspect' | 'crop'
const size = (shot: Props['shot'], scale: number) => ({
  width: shot.width * scale,
  height: shot.height * scale,
})
const zero = { dx: 0, dy: 0, zoom: 0 }
export function ShotInspector({ shot, peer, save, close, notice }: Props) {
  const container = useRef<HTMLDivElement>(null),
    img = useRef<HTMLImageElement>(null),
    lens = useRef<HTMLCanvasElement>(null)
  const [area, setArea] = useState({ width: 1, height: 1 })
  const [mode, setMode] = useState<Mode>('inspect')
  const [view, setView] = useState(zero)
  const [sample, pick] = useState({ x: Math.floor(shot.width / 2), y: Math.floor(shot.height / 2) })
  const [rect, crop] = useState<Region>()
  const [loaded, ready] = useState(false)
  const [busy, setBusy] = useState(false)
  const [color, swatch] = useState({ hex: '', rgb: '' })
  const points = useRef(new Map<number, Position>())
  const gesture = useRef<Gesture | undefined>(undefined)
  const fit = Math.min(area.width / shot.width, area.height / shot.height, 1)
  const zoom = clamped(view.zoom || fit, fit, 8)
  const frame = size(shot, zoom)
  const pan = boundedOffset(area, frame, view)
  const middle = { x: area.width / 2, y: area.height / 2 }
  const position = (e: { clientX: number; clientY: number }) => {
    const box = container.current!.getBoundingClientRect()
    return { x: e.clientX - box.left, y: e.clientY - box.top }
  }
  const locate = (p: Position) => sourcePoint(area, frame, pan, p)
  const moveTo = (z: number, at = middle, origin = locate(at)) => {
    const scale = clamped(z, fit, 8)
    setView({ zoom: scale === fit ? 0 : scale, ...anchoredOffset(area, size(shot, scale), origin, at) })
  }
  useEffect(() => {
    const box = container.current!
    const update = () => setArea({ width: box.clientWidth, height: box.clientHeight })
    const observer = new ResizeObserver(update)
    observer.observe(box)
    update()
    box.focus({ preventScroll: true })
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const box = container.current!
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      moveTo(zoom * Math.exp(-e.deltaY * (e.deltaMode ? 0.07 : 0.002)), position(e))
    }
    box.addEventListener('wheel', wheel, { passive: false })
    return () => box.removeEventListener('wheel', wheel)
  }, [area, view])
  useEffect(() => {
    if (!loaded || !img.current || !lens.current) return
    const ctx = lens.current.getContext('2d', { willReadFrequently: true })
    if (!ctx) return
    try {
      ctx.imageSmoothingEnabled = false
      ctx.fillStyle = '#131d2f'
      ctx.fillRect(0, 0, 11, 11)
      ctx.drawImage(img.current, 5 - sample.x, 5 - sample.y)
      swatch(rgbText(ctx.getImageData(5, 5, 1, 1).data))
    } catch {
      swatch({ hex: '', rgb: '' })
    }
  }, [loaded, sample])
  const metrics = () => {
    const [a, b] = [...points.current.values()]
    return {
      at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
    }
  }
  const start = (e: ContactEvent<HTMLDivElement>) => {
    if (!loaded || e.button !== 0 || points.current.size >= 2) return
    e.preventDefault()
    const box = e.currentTarget
    box.focus({ preventScroll: true })
    box.setPointerCapture(e.pointerId)
    const current = position(e)
    points.current.set(e.pointerId, current)
    if (points.current.size === 2) {
      const { at, distance } = metrics()
      gesture.current = {
        id: e.pointerId,
        start: at,
        origin: locate(at),
        scale: zoom,
        distance,
        dragged: true,
      }
      if (mode === 'crop') crop(undefined)
    } else {
      const origin = locate(current)
      gesture.current = { id: e.pointerId, start: current, origin, scale: zoom, dragged: false }
      if (mode === 'crop') {
        const px = pixelAt(shot, origin)
        crop(selectRegion(px, px))
      }
    }
  }
  const move = (e: ContactEvent<HTMLDivElement>) => {
    const g = gesture.current
    if (!g || !points.current.has(e.pointerId)) return
    const current = position(e)
    points.current.set(e.pointerId, current)
    if (g.distance && points.current.size > 1) {
      const { at, distance } = metrics()
      moveTo((g.scale * distance) / g.distance, at, g.origin)
      return
    }
    if (g.distance || g.id !== e.pointerId) return
    if (Math.hypot(current.x - g.start.x, current.y - g.start.y) > 3) g.dragged = true
    if (mode === 'crop') crop(selectRegion(pixelAt(shot, g.origin), pixelAt(shot, locate(current))))
    else if (g.dragged) moveTo(zoom, current, g.origin)
  }
  const finish = (e: ContactEvent<HTMLDivElement>) => {
    const g = gesture.current
    if (!points.current.delete(e.pointerId)) return
    if (g && !g.distance && e.pointerId === g.id) {
      if (e.type === 'pointerup') {
        const end = pixelAt(shot, locate(position(e)))
        if (mode === 'crop') crop(selectRegion(pixelAt(shot, g.origin), end))
        else if (!g.dragged) pick(end)
      } else if (mode === 'crop') crop(undefined)
    }
    if (!points.current.size) gesture.current = undefined
  }
  const key = (e: KeyboardEvent) => {
    if (e.key === '+' || e.key === '=') {
      e.preventDefault()
      moveTo(zoom * 1.5)
      return
    }
    if (e.key === '-') {
      e.preventDefault()
      moveTo(zoom / 1.5)
      return
    }
    if (e.key === '0') {
      e.preventDefault()
      setView(zero)
      return
    }
    if (mode !== 'inspect' || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key))
      return
    e.preventDefault()
    const n = e.shiftKey ? 10 : 1
    const x = clamped(
      sample.x + (e.key === 'ArrowLeft' ? -n : e.key === 'ArrowRight' ? n : 0),
      0,
      shot.width - 1,
    )
    const y = clamped(
      sample.y + (e.key === 'ArrowUp' ? -n : e.key === 'ArrowDown' ? n : 0),
      0,
      shot.height - 1,
    )
    pick({ x, y })
    const left = pan.dx + middle.x + (x + 0.5 - shot.width / 2) * zoom,
      top = pan.dy + middle.y + (y + 0.5 - shot.height / 2) * zoom
    if (left < 0 || left >= area.width || top < 0 || top >= area.height)
      moveTo(zoom, middle, { x: (x + 0.5) / shot.width, y: (y + 0.5) / shot.height })
  }
  async function saveArea() {
    if (busy || !rect || !img.current) return
    setBusy(true)
    try {
      const data = await regionPng(img.current, rect)
      const s = peer.snapshot()
      if (
        !img.current ||
        s.snapshot !== shot ||
        s.info.paused ||
        s.phase !== 'ready' ||
        !s.info.grants.record
      )
        return
      objectDownload(data, '星渡选区-' + rect.width + 'x' + rect.height + '-' + Date.now() + '.png')
    } catch (e) {
      notice(reason(e))
    } finally {
      setBusy(false)
    }
  }
  const region = mode === 'crop' && rect
  return (
    <Modal title="查看源画面" icon={<ScanEye size={22} />} onClose={close}>
      <div className="shot-lab">
        <div className="shot-head">
          <Segments
            label="查看工具"
            value={mode}
            onChange={setMode}
            items={[
              { id: 'inspect', label: '取色', icon: <Focus size={15} /> },
              { id: 'crop', label: '选区', icon: <Crop size={15} /> },
            ]}
          />
          <small>
            {shot.width} × {shot.height} · PNG
          </small>
          <div className="shot-scale">
            <IconButton title="原图缩小" disabled={zoom <= fit} onClick={() => moveTo(zoom / 1.5)}>
              <Minus size={16} />
            </IconButton>
            <button title="实际大小" onClick={() => moveTo(1)}>
              {Math.round(zoom * 100)}%
            </button>
            <IconButton title="原图放大" disabled={zoom >= 8} onClick={() => moveTo(zoom * 1.5)}>
              <Plus size={16} />
            </IconButton>
            <IconButton title="显示完整原图" onClick={() => setView(zero)}>
              <Scan size={16} />
            </IconButton>
          </div>
        </div>
        <div
          className={'shot-stage ' + mode}
          aria-label="源画面查看区"
          ref={container}
          tabIndex={0}
          onKeyDown={key}
          onPointerDown={start}
          onPointerMove={move}
          onPointerUp={finish}
          onPointerCancel={finish}
          onLostPointerCapture={finish}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div
            className="shot-raw"
            style={{
              ...frame,
              left: middle.x + pan.dx - frame.width / 2,
              top: middle.y + pan.dy - frame.height / 2,
            }}
          >
            <img
              ref={img}
              draggable={false}
              src={shot.url}
              alt="原始截图"
              style={{ imageRendering: zoom >= 1.5 ? 'pixelated' : 'auto' }}
              onLoad={() => ready(true)}
              onError={() => {
                notice('原图已不可用')
                close()
              }}
            />
            {mode === 'inspect' && (
              <i
                className="pick-mark"
                style={{ left: (sample.x + 0.5) * zoom, top: (sample.y + 0.5) * zoom }}
              />
            )}
            {region && (
              <i
                className="crop-shade"
                style={{
                  left: region.x * zoom,
                  top: region.y * zoom,
                  width: region.width * zoom,
                  height: region.height * zoom,
                }}
              />
            )}
          </div>
        </div>
        <div className="shot-bottom">
          <div className="shot-lens" hidden={mode !== 'inspect'}>
            <canvas ref={lens} width={11} height={11} />
          </div>
          {mode === 'inspect' ? (
            <div className="shot-value">
              <div>
                <b style={{ background: color.hex }} />
                <strong>{color.hex || '读取中'}</strong>
                {color.hex && <CopyButton title="复制色值" value={color.hex} notice={notice} />}
              </div>
              <small>
                RGB {color.rgb}　·　{sample.x}, {sample.y}
              </small>
            </div>
          ) : (
            <div className="shot-value">
              <div>
                <SquareDashedMousePointer size={18} />
                <strong>{rect ? rect.width + ' × ' + rect.height : '拖动选择区域'}</strong>
              </div>
              <small>{rect ? '左上角 ' + rect.x + ', ' + rect.y : '可双指缩放定位'}</small>
            </div>
          )}
          <p className="note">
            {mode === 'inspect'
              ? '点击像素取色，方向键微调。滚轮或双指缩放，拖动平移。'
              : '在图上拖选，松开后可保存为原尺寸 PNG。'}
          </p>
          <button
            className="primary"
            disabled={!loaded || busy || (mode === 'crop' && !rect)}
            onClick={() => (mode === 'inspect' ? save() : void saveArea())}
          >
            <Download size={16} />
            {mode === 'inspect' ? '保存原图' : busy ? '处理中' : '保存选区'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
