import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointer,
  type RefObject,
  type ReactNode,
} from 'react'
import { EyeOff, LoaderCircle, MonitorOff, Play } from 'lucide-react'
import {
  clamped,
  editable,
  fitSize,
  normalized,
  mouseCodes,
  supported,
  type KeyController,
} from '../client/control'
import type { RemotePeer, PeerSnapshot } from '../client/peer'
import {
  anchoredOffset,
  boundedOffset,
  pairPoint,
  stackPair,
  type DualLayout,
  type Position,
} from '../client/viewport'
import { GRID, type Drawing, type Point } from '../shared/protocol'
import type { Settings } from '../shared/config'
import type { Notify } from './common'
import { PrecisionPointer } from './PrecisionPointer'

export type PointerMode = 'safe' | 'direct' | 'trackpad' | 'look' | 'precision'
export type Pen = Pick<Drawing, 'color' | 'width'>
export type ViewOptions = {
  dual?: DualLayout
  fit: Settings['fit']
  zoom: number
  dx: number
  dy: number
}
type StageProps = {
  peer: RemotePeer
  snap: PeerSnapshot
  keys: KeyController
  view: ViewOptions
  change: (view: ViewOptions) => void
  video: RefObject<HTMLVideoElement | null>
  stage: RefObject<HTMLDivElement | null>
  pageUrl?: string
  exitPrecision: () => void
  localPointer: boolean
  pointing: PointerMode
  aim: RefObject<Position | undefined>
  speed: number
  pen?: Pen
  locked: boolean
  enabled: boolean
  children?: ReactNode
  notice: Notify
}
type Contact = {
  x: number
  y: number
  initialX: number
  initialY: number
  origin: Position
  pressed?: number
  border?: boolean
  moved?: boolean
  multi?: boolean
}
function line(d: Drawing) {
  return (
    <polyline
      points={d.points.map(([x, y]) => x * 1000 + ',' + y * 1000).join(' ')}
      vectorEffect="non-scaling-stroke"
      stroke={d.color}
      strokeWidth={d.width}
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
  )
}
export function Stage({
  peer,
  snap,
  keys,
  view,
  change,
  video,
  stage,
  localPointer,
  pointing,
  aim,
  speed,
  pen,
  locked,
  enabled,
  children,
  notice,
  pageUrl,
  exitPrecision,
}: StageProps) {
  const host = peer.role === 'host'
  const frame = useRef<HTMLDivElement>(null)
  const marker = useRef<HTMLSpanElement>(null)
  const fade = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [area, setArea] = useState({ width: 1, height: 1 })
  const [source, setSource] = useState({ width: 0, height: 0 })
  const [preview, setPreview] = useState(
    snap.info.displays[0]?.kind === 'board' ||
      snap.info.route === 'demo' ||
      (!!window.star?.testOnly && !window.star.appFrameOnly),
  )
  const [draft, setDraft] = useState<Drawing>()
  const [needsPlay, setNeedsPlay] = useState(false)
  const [rowFallback, fallback] = useState(false)
  const lower = useRef<HTMLVideoElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!snap.surface || !surface.current) return
    const { canvas, width, height } = snap.surface
    surface.current.replaceChildren(canvas)
    setSource({ width, height })
    setNeedsPlay(false)
    return () => canvas.remove()
  }, [snap.surface])
  const secondTile = useRef(false)
  const [pointerLock, setPointerLock] = useState(false)
  const contacts = useRef(new Map<number, Contact>())
  const multi = useRef<
    { d: number; mx: number; my: number; scale: number; zoomed: boolean; origin: Position } | undefined
  >(undefined)
  const mousePan = useRef<{ pointer: number; origin: Position } | undefined>(undefined)
  const rightTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const drawing = useRef<Drawing | undefined>(undefined)
  const drawPointer = useRef(-1)
  const { info } = snap
  const present = info.displays.find((d) => d.id === info.selected)
  const merged = info.selected === GRID
  const active =
    enabled &&
    !host &&
    !merged &&
    !snap.waitingFrame &&
    !snap.switchingPath &&
    !info.recoveringUntil &&
    !needsPlay &&
    info.grants.control &&
    !info.paused &&
    !locked &&
    snap.phase === 'ready' &&
    !pen
  const shown = !host || preview
  const stacked =
    !snap.surface &&
    merged &&
    shown &&
    !rowFallback &&
    info.displays.length === 2 &&
    stackPair(view.dual || 'auto', area, source)
  const original =
    pageUrl &&
    present?.kind === 'board' &&
    !host &&
    info.grants.record &&
    shown &&
    !info.paused &&
    !info.recoveringUntil &&
    snap.phase === 'ready'
      ? present
      : undefined
  const w = original
    ? original.width
    : stacked
      ? source.width / 2
      : source.width || Math.max(16, present?.width || 16)
  const h = original
    ? original.height
    : stacked
      ? source.height * 2
      : source.height || Math.max(9, present?.height || 9)
  const size = fitSize(w, h, area.width, area.height, view.fit, view.zoom)
  const { dx, dy } = boundedOffset(area, size, view)
  // Keep the local target in source coordinates. A resize or a pinch moves the
  // video, but must not move the point that will receive the next button.
  const paint = (p: Position) => {
    const el = marker.current
    if (!el) return
    el.style.transform = 'translate3d(' + p.x * size.width + 'px,' + p.y * size.height + 'px,0)'
    el.hidden = false
  }
  const hideTarget = () => {
    clearTimeout(fade.current)
    aim.current = undefined
    if (marker.current) marker.current.hidden = true
  }
  const indicate = (p: Position) => {
    aim.current = p
    paint(p)
    clearTimeout(fade.current)
    if (pointing !== 'safe') fade.current = setTimeout(hideTarget, 700)
  }
  const place = (p: Position) => {
    indicate(p)
    peer.input({ t: 'move', ...p })
  }
  useLayoutEffect(() => {
    if (!active || !aim.current) return
    const x = (aim.current.x - 0.5) * size.width + dx
    const y = (aim.current.y - 0.5) * size.height + dy
    if (Math.abs(x) > area.width / 2 + 0.5 || Math.abs(y) > area.height / 2 + 0.5) {
      keys.clearGroup('dock:')
      hideTarget()
    } else paint(aim.current)
  }, [size.width, size.height, area.width, area.height, dx, dy, active])
  useLayoutEffect(() => {
    hideTarget()
    return hideTarget
  }, [info.selected, info.epoch, pointing, active])
  const canPan =
    enabled && !active && !pen && !merged && (size.width > area.width || size.height > area.height)
  const anchor = (origin: Position, mx: number, my: number, zoom = view.zoom) => {
    const rect = stage.current?.getBoundingClientRect()
    if (!rect) return
    const next = fitSize(w, h, area.width, area.height, view.fit, zoom)
    change({
      ...view,
      zoom,
      ...anchoredOffset(area, next, origin, { x: mx - rect.left, y: my - rect.top }),
    })
  }
  const stream = host ? snap.preview : snap.inbound
  useEffect(() => {
    if (host || info.paused || info.recoveringUntil) return
    let background = document.hidden
    let stale = false
    function hide() {
      background = true
      peer.release()
    }
    function show() {
      if (!background || document.hidden) return
      background = false
      peer.refreshVideo('foreground')
      playAgain()
    }
    function playAgain() {
      const element = video.current
      if (!element || !element.srcObject || !element.paused || snap.surface) return
      void element
        .play()
        .then(() => {
          if (!stale) setNeedsPlay(false)
        })
        .catch(() => {
          if (!stale && !document.hidden && element.paused) setNeedsPlay(true)
        })
    }
    const changed = () => (document.hidden ? hide() : show())
    document.addEventListener('visibilitychange', changed)
    window.addEventListener('star-pocket-hidden', hide)
    window.addEventListener('star-pocket-visible', show)
    window.addEventListener('star-refresh-video', playAgain)
    return () => {
      stale = true
      document.removeEventListener('visibilitychange', changed)
      window.removeEventListener('star-pocket-hidden', hide)
      window.removeEventListener('star-pocket-visible', show)
      window.removeEventListener('star-refresh-video', playAgain)
    }
  }, [host, peer, video, info.paused, info.recoveringUntil, snap.surface])
  useEffect(() => {
    fallback(false)
  }, [info.selected, view.dual])
  const measure =
    !host &&
    !snap.surface &&
    snap.phase === 'ready' &&
    !info.paused &&
    !info.recoveringUntil &&
    !original
  useEffect(() => {
    const node = video.current
    if (node && measure) return peer.followDisplay(node)
  }, [measure, peer, info.selected, video, stream])
  useEffect(() => {
    drawPointer.current = -1
    drawing.current = undefined
    setDraft(undefined)
  }, [info.selected, stacked, info.paused, pen])
  useEffect(() => {
    const v = lower.current,
      t = stream?.getVideoTracks()[0]
    if (!v || !t || !stacked || info.paused) return
    let cancelled = false
    v.srcObject = new MediaStream([t])
    void v.play().catch(() => {
      if (!cancelled) {
        fallback(true)
        notice('此设备无法同时显示两行画面，已恢复左右排列')
      }
    })
    return () => {
      cancelled = true
      v.pause()
      v.srcObject = null
    }
  }, [stacked, stream, info.paused])
  useEffect(() => {
    const parent = stage.current
    if (!parent) return
    const size = () => setArea({ width: parent.clientWidth, height: parent.clientHeight })
    const resize = new ResizeObserver(size)
    resize.observe(parent)
    size()
    return () => resize.disconnect()
  }, [stage])
  useEffect(() => {
    const node = video.current
    if (!node) return
    const resize = () => {
      if (node.videoWidth) setSource({ width: node.videoWidth, height: node.videoHeight })
    }
    node.addEventListener('resize', resize)
    node.addEventListener('loadedmetadata', resize)
    if (stream && shown && !snap.surface) {
      node.srcObject = stream
      void node
        .play()
        .then(() => setNeedsPlay(false))
        .catch((e) => {
          if (e.name !== 'AbortError') setNeedsPlay(true)
        })
    } else node.srcObject = null
    return () => {
      node.removeEventListener('resize', resize)
      node.removeEventListener('loadedmetadata', resize)
    }
  }, [stream, video, shown, snap.surface])
  useEffect(() => {
    const change = () => {
      setPointerLock(!!document.pointerLockElement)
      if (!document.pointerLockElement) release()
    }
    document.addEventListener('pointerlockchange', change)
    return () => {
      document.removeEventListener('pointerlockchange', change)
      if (document.pointerLockElement) document.exitPointerLock()
    }
  }, [])
  function release() {
    clearTimeout(rightTimer.current)
    contacts.current.clear()
    multi.current = undefined
    mousePan.current = undefined
    keys.release()
  }
  useEffect(
    () =>
      keys.onReset(() => {
        hideTarget()
        clearTimeout(rightTimer.current)
        contacts.current.clear()
        multi.current = undefined
        mousePan.current = undefined
      }),
    [keys],
  )
  useEffect(() => {
    if (!active && document.pointerLockElement === frame.current) document.exitPointerLock()
    if (!pen || info.paused) {
      drawing.current = undefined
      drawPointer.current = -1
      setDraft(undefined)
    }
  }, [active, pen, info.paused])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        !active ||
        editable(e.target) ||
        e.isComposing ||
        !supported.test(e.code) ||
        (e.code === 'Escape' && document.pointerLockElement)
      )
        return
      if (e.key === 'F12' && e.ctrlKey && e.shiftKey) return
      if (
        e.target instanceof HTMLButtonElement &&
        (e.code === 'Space' || e.code === 'Enter') &&
        e.target.matches(':focus-visible')
      )
        return
      e.preventDefault()
      const down = e.type === 'keydown'
      if (e.repeat && down) {
        if (keys.holds('kb:' + e.code)) peer.input({ t: 'key', code: e.code, down: true })
        return
      }
      keys.set('kb:' + e.code, down ? [e.code] : [])
    }
    const blur = () => release()
    const vis = () => {
      if (document.hidden) release()
    }
    const focus = (e: FocusEvent) => {
      if (editable(e.target)) release()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)
    window.addEventListener('blur', blur)
    document.addEventListener('visibilitychange', vis)
    document.addEventListener('focusin', focus)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKey)
      window.removeEventListener('blur', blur)
      document.removeEventListener('visibilitychange', vis)
      document.removeEventListener('focusin', focus)
      release()
    }
  }, [active, peer, keys, info.selected, info.epoch, pointing])
  useEffect(() => {
    const node = frame.current
    const container = stage.current
    if (!node || !container) return
    const wheel = (e: WheelEvent) => {
      if (!(e.target instanceof Node)) return
      const inside = node.contains(e.target)
      if (!inside && e.target !== container) return
      e.preventDefault()
      if (!enabled || !shown || info.paused) return
      if (!inside && !e.ctrlKey && active) return
      const scale = e.deltaMode === 1 ? 36 : e.deltaMode === 2 ? area.height : 1
      if (e.ctrlKey || !active) {
        if (e.ctrlKey) {
          const origin = normalized(e.clientX, e.clientY, node.getBoundingClientRect())
          anchor(
            origin,
            e.clientX,
            e.clientY,
            clamped(view.zoom * Math.exp(-e.deltaY * scale * 0.002), 0.5, 4),
          )
        } else
          change({
            ...view,
            ...boundedOffset(area, size, { dx: dx - e.deltaX * scale, dy: dy - e.deltaY * scale }),
          })
        return
      }
      peer.input({
        t: 'wheel',
        dx: clamped(e.deltaX * scale, -4096, 4096),
        dy: clamped(e.deltaY * scale, -4096, 4096),
      })
    }
    container.addEventListener('wheel', wheel, { passive: false })
    return () => container.removeEventListener('wheel', wheel)
  }, [active, view, dx, dy, area, w, h, enabled, info.paused, shown])
  const point = (e: ReactPointer) => {
    const rect = frame.current!.getBoundingClientRect()
    if (pointing !== 'safe' || !stage.current) return normalized(e.clientX, e.clientY, rect)
    const limits = stage.current.getBoundingClientRect()
    return normalized(
      clamped(e.clientX, limits.left, limits.right),
      clamped(e.clientY, limits.top, limits.bottom),
      rect,
    )
  }
  const at = (e?: ReactPointer) =>
    e && !pointerLock && (pointing === 'direct' || pointing === 'safe') ? point(e) : undefined
  const button = (b: number, down: boolean, e?: ReactPointer) =>
    keys.set('surface:touch', down ? ['Mouse' + b] : [], at(e))
  const syncButtons = (e: ReactPointer) => keys.set('surface:mouse', mouseCodes(e.buttons), at(e))
  const relative = (x: number, y: number) => {
    const dx = clamped(Math.round(x * speed), -4096, 4096),
      dy = clamped(Math.round(y * speed), -4096, 4096)
    if (dx || dy) peer.input({ t: 'relative', dx, dy })
  }
  const multiInfo = () => {
    const [a, b] = [...contacts.current.values()]
    return {
      mx: (a.x + b.x) / 2,
      my: (a.y + b.y) / 2,
      d: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
    }
  }
  function begin(e: ReactPointer<HTMLDivElement>) {
    const border = e.currentTarget === stage.current
    if (!enabled || info.paused || !shown || (border && (pen || e.pointerType !== 'touch'))) return
    e.preventDefault()
    if (!pointerLock) {
      try {
        e.currentTarget.setPointerCapture(e.pointerId)
      } catch {}
    }
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    if (pen) {
      if (drawPointer.current !== -1) return
      const raw = point(e)
      secondTile.current = raw.y >= 0.5
      const { x, y } = stacked ? pairPoint(raw) : raw
      drawPointer.current = e.pointerId
      drawing.current = { t: 'draw', ...pen, points: [[x, y]] }
      setDraft(drawing.current)
      return
    }
    if (e.pointerType === 'mouse') {
      if (active) {
        if (pointing === 'look' && !pointerLock) {
          try {
            void e.currentTarget.requestPointerLock().catch(() => notice('浏览器未允许锁定鼠标'))
          } catch {
            notice('此浏览器不支持锁定鼠标')
          }
          return
        }
        syncButtons(e)
      } else if (canPan && e.button === 0) mousePan.current = { pointer: e.pointerId, origin: point(e) }
      return
    }
    const map = contacts.current
    const c: Contact = {
      x: e.clientX,
      y: e.clientY,
      initialX: e.clientX,
      initialY: e.clientY,
      origin: point(e),
      border,
    }
    map.set(e.pointerId, c)
    if (map.size >= 2) {
      clearTimeout(rightTimer.current)
      for (const contact of map.values()) {
        if (contact.pressed !== undefined) button(contact.pressed, false)
        contact.pressed = undefined
        contact.multi = true
      }
      // End a deliberate drag before handling a pinch with two fingers on the frame.
      keys.clearGroup('dock:')
      const start = multiInfo()
      multi.current = {
        ...start,
        scale: view.zoom,
        zoomed: false,
        origin: normalized(start.mx, start.my, frame.current!.getBoundingClientRect()),
      }
    } else if (active && !border) {
      const start = point(e)
      if (pointing === 'safe') {
        // Wait briefly for the second finger. Single taps commit on release.
        rightTimer.current = setTimeout(() => {
          if (!c.moved && !c.multi && map.get(e.pointerId) === c) place(start)
        }, 110)
        return
      }
      rightTimer.current = setTimeout(() => {
        if (c.moved || c.multi || map.get(e.pointerId) !== c) return
        c.pressed = 2
        if (pointing === 'direct') indicate(start)
        keys.set('surface:touch', ['Mouse2'], pointing === 'direct' ? start : undefined)
      }, 500)
    }
  }
  function move(e: ReactPointer<HTMLDivElement>) {
    if (info.paused || !shown) return
    if (pen && drawing.current && e.pointerId === drawPointer.current) {
      const { x, y } = stacked ? pairPoint(point(e), secondTile.current) : point(e),
        points = drawing.current.points
      if (points.length < 2048) {
        drawing.current = { ...drawing.current, points: [...points, [x, y]] }
        setDraft(drawing.current)
      }
      return
    }
    if (e.pointerType === 'mouse') {
      if (mousePan.current?.pointer === e.pointerId && canPan) {
        anchor(mousePan.current.origin, e.clientX, e.clientY)
        return
      }
      if (!active) return
      if (keys.holds('surface:mouse')) syncButtons(e)
      if (pointerLock) relative(e.movementX, e.movementY)
      else if (pointing === 'safe') place(point(e))
      else if (pointing !== 'look') peer.input({ t: 'move', ...point(e) })
      return
    }
    const map = contacts.current,
      c = map.get(e.pointerId)
    if (!c) return
    const x = e.clientX - c.x,
      y = e.clientY - c.y
    c.x = e.clientX
    c.y = e.clientY
    if (Math.hypot(c.x - c.initialX, c.y - c.initialY) > (pointing === 'safe' ? 1 : 6)) {
      c.moved = true
      clearTimeout(rightTimer.current)
    }
    if (map.size >= 2 && multi.current) {
      const prev = multi.current,
        now = multiInfo()
      const sx = now.mx - prev.mx,
        sy = now.my - prev.my
      if (Math.abs(now.d - prev.d) > Math.max(8, prev.d * 0.065)) prev.zoomed = true
      if (
        prev.zoomed ||
        prev.scale > 1 ||
        !active ||
        pointing === 'safe' ||
        [...map.values()].some((v) => v.border)
      ) {
        anchor(
          prev.origin,
          now.mx,
          now.my,
          prev.zoomed ? clamped((prev.scale * now.d) / prev.d, 0.5, 4) : prev.scale,
        )
      } else if (Math.abs(sy) > 1 || Math.abs(sx) > 1)
        peer.input({ t: 'wheel', dx: -sx * 3, dy: -sy * 3 })
      prev.mx = now.mx
      prev.my = now.my
      return
    }
    if (c.multi || !c.moved || c.border) return
    if (!active) {
      if (canPan) anchor(c.origin, e.clientX, e.clientY)
      return
    }
    if (pointing === 'safe') {
      place(point(e))
      return
    }
    if (pointing === 'direct') {
      if (c.pressed === undefined) {
        c.pressed = 0
        keys.set(
          'surface:touch',
          ['Mouse0'],
          normalized(c.initialX, c.initialY, frame.current!.getBoundingClientRect()),
        )
      }
      place(point(e))
    } else relative(x * 1.6, y * 1.6)
  }
  function finish(e: ReactPointer<HTMLDivElement>) {
    clearTimeout(rightTimer.current)
    if (e.pointerId === drawPointer.current) {
      if (e.type !== 'pointercancel' && drawing.current) {
        if (drawing.current.points.length === 1)
          drawing.current.points.push([...drawing.current.points[0]] as Point)
        peer.draw(drawing.current)
      }
      drawPointer.current = -1
      drawing.current = undefined
      setDraft(undefined)
      return
    }
    if (e.pointerType === 'mouse') {
      mousePan.current = undefined
      keys.set('surface:mouse', [], active ? at(e) : undefined)
      return
    }
    const c = contacts.current.get(e.pointerId)
    if (!c) return
    if (active && !c.border) {
      if (pointing === 'safe') {
        if (e.type === 'pointercancel') keys.clearGroup('dock:')
        else if (!c.multi) place(point(e))
      } else if (c.pressed !== undefined) button(c.pressed, false, e)
      else if (!c.moved && !c.multi && e.type !== 'pointercancel') {
        if (pointing === 'direct') indicate(point(e))
        button(0, true, e)
        button(0, false, e)
      }
    }
    contacts.current.delete(e.pointerId)
    if (contacts.current.size < 2) multi.current = undefined
  }
  const ink = (
    <>
      {snap.drawings.map((d, i) => (
        <g key={i}>{line(d)}</g>
      ))}
      {draft && line(draft)}
    </>
  )
  return (
    <div
      ref={stage}
      className={
        'stage ' + (pen ? 'drawing ' : '') + (active ? 'interactive' : canPan ? 'pannable' : '')
      }
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) begin(e)
      }}
      onPointerMove={(e) => {
        if (e.target === e.currentTarget && e.pointerType === 'touch') move(e)
      }}
      onPointerUp={(e) => {
        if (e.target === e.currentTarget && e.pointerType === 'touch') finish(e)
      }}
      onPointerCancel={(e) => {
        if (e.target === e.currentTarget && e.pointerType === 'touch') finish(e)
      }}
      onLostPointerCapture={(e) => {
        if (e.target === e.currentTarget && contacts.current.delete(e.pointerId))
          multi.current = undefined
      }}
    >
      <div
        ref={frame}
        className={
          'video-frame' +
          (stacked ? ' stacked' : '') +
          (active && localPointer && pointing === 'direct' && !pointerLock ? ' local-pointer' : '')
        }
        style={{ ...size, transform: 'translate(calc(-50% + ' + dx + 'px),calc(-50% + ' + dy + 'px))' }}
        onPointerDown={begin}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={(e) => {
          if (e.pointerId === drawPointer.current) {
            drawPointer.current = -1
            drawing.current = undefined
            setDraft(undefined)
          }
          if (e.pointerType === 'mouse') {
            mousePan.current = undefined
            keys.set('surface:mouse', [])
          } else if (contacts.current.has(e.pointerId)) {
            clearTimeout(rightTimer.current)
            contacts.current.delete(e.pointerId)
            multi.current = undefined
            keys.set('surface:touch', [])
            keys.clearGroup('dock:')
          }
        }}
      >
        {!snap.surface && <video ref={video} playsInline autoPlay muted={host} disableRemotePlayback />}
        {snap.surface && (
          <div className="stream-surface" ref={surface} role="img" aria-label="远程实时画面" />
        )}
        {original && (
          <img
            className="board-pixels"
            draggable={false}
            key={pageUrl}
            src={pageUrl}
            alt="当前资料页 PNG"
            onError={() => {
              const current = peer.snapshot().snapshot
              if (current?.state === 'ready' && current.url === pageUrl) {
                peer.shots.discard()
                notice('原图不可用，已恢复视频显示')
              }
            }}
          />
        )}
        {stacked && (
          <video
            className="lower"
            aria-hidden="true"
            ref={lower}
            muted
            playsInline
            autoPlay
            disableRemotePlayback
            disablePictureInPicture
          />
        )}
        {merged && shown && !pen && (
          <div
            className="grid-switch"
            style={{
              gridTemplateRows:
                'repeat(' + (stacked ? 2 : Math.ceil(info.displays.length / 2)) + ',1fr)',
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {info.displays.map((d, i) => (
              <button
                key={d.id}
                disabled={info.paused}
                aria-label={'单独查看 ' + d.name}
                onClick={() => peer.requestScreen(d.id)}
              >
                <span>
                  {d.kind === 'board' || (d.kind === 'window' && !host)
                    ? d.name
                    : i + 1 + ' · ' + d.name}
                </span>
              </button>
            ))}
          </div>
        )}
        <svg
          viewBox={stacked ? '0 0 500 1000' : '0 0 1000 1000'}
          preserveAspectRatio="none"
          className="ink"
        >
          {ink}
        </svg>
        <span className="aim-point" ref={marker} hidden aria-hidden="true" />
        {stacked && (
          <svg viewBox="500 0 500 1000" preserveAspectRatio="none" className="ink lower">
            {ink}
          </svg>
        )}
      </div>
      {snap.phase !== 'ready' ? (
        <div className="stage-message">
          <LoaderCircle className="spin" size={30} />
          <h3>{snap.phase === 'recovering' ? '连接中断，正在恢复原会话' : '正在建立加密连接'}</h3>
          {snap.connectionHint && <p className="connection-hint">{snap.connectionHint}</p>}
        </div>
      ) : snap.switchingPath && !info.paused && !info.recoveringUntil ? (
        <div className="stage-message" role="status">
          <LoaderCircle className="spin" size={30} />
          <h3>正在切换画面通道</h3>
          <p>操作已暂停，等待新画面</p>
        </div>
      ) : info.recoveringUntil ? (
        <div className="stage-message">
          <LoaderCircle className="spin" size={30} />
          <h3>正在恢复原会话</h3>
          <p>信令中断，已暂停画面和操作</p>
        </div>
      ) : info.paused ? (
        <div className="stage-message">
          <EyeOff size={32} />
          <h3>{host ? '本机' : '对方'}已暂停共享</h3>
          <p>画面、声音、控制和文件传输已暂停，仍可发送聊天消息</p>
        </div>
      ) : !shown ? (
        <div className="stage-message host-message">
          <MonitorOff size={32} />
          <h3>
            正在共享
            {merged
              ? info.displays[0]?.kind === 'board'
                ? '资料副屏'
                : info.displays[0]?.kind === 'window'
                  ? '多个应用窗口'
                  : '多个显示器'
              : present?.name}
          </h3>
          <p>预览已隐藏，避免重复显示此窗口。</p>
          <button className="glass" onClick={() => setPreview(true)}>
            显示预览
          </button>
        </div>
      ) : needsPlay ? (
        <div className="stage-message">
          <button
            className="glass"
            onClick={() =>
              void video.current
                ?.play()
                .then(() => setNeedsPlay(false))
                .catch(() => notice('无法开始播放'))
            }
          >
            <Play size={18} />
            播放远程画面
          </button>
        </div>
      ) : snap.waitingFrame && !original ? (
        <div className="stage-message" role="status">
          <LoaderCircle className="spin" size={30} />
          <h3>等待电脑画面</h3>
          <p className="connection-hint">{snap.connectionHint || '画面显示后即可操作'}</p>
        </div>
      ) : null}
      {host && shown && !info.paused && (
        <button className="glass hide-preview" onClick={() => setPreview(false)}>
          隐藏预览
        </button>
      )}
      {pointerLock && <div className="lock-hint">按 Esc 释放鼠标</div>}
      {active && pointing === 'precision' && !info.recoveringUntil && !pointerLock && !needsPlay && (
        <PrecisionPointer
          key={info.selected}
          keys={keys}
          video={video}
          speed={speed}
          exit={exitPrecision}
        />
      )}
      {children}
    </div>
  )
}
