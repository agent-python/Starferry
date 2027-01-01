import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react'
import { Hand, Minus, Plus, MousePointer2, Mouse, Scan } from 'lucide-react'
import type { KeyController } from '../client/control'
import type { PeerSnapshot } from '../client/peer'
import type { Position } from '../client/viewport'
import type { PointerMode, ViewOptions } from './Stage'
import type { Notify } from './common'
import { localPixels } from '../client/pocket'
import { estimateScreen, type ScreenPixels } from '../shared/screen-pixels'
import './view-tools.css'

type Target = RefObject<Position | undefined>
type Common = { keys: KeyController; aim: Target; notice: Notify }
function ClickKey({ keys, aim, notice, button }: Common & { button: 0 | 2 }) {
  const source = 'dock:button' + button
  const pointer = useRef<number | undefined>(undefined)
  const [held, hold] = useState(false)
  const label = button ? '右键' : '左键'
  const reset = () => {
    pointer.current = undefined
    hold(false)
  }
  useEffect(() => {
    const stop = keys.onReset(reset)
    return () => {
      stop()
      keys.set(source, [])
    }
  }, [keys, source])
  function press() {
    if (!aim.current) {
      notice('先轻触画面定位，再按左键或右键')
      return false
    }
    keys.set(source, ['Mouse' + button], aim.current)
    return true
  }
  function finish(e: PointerEvent) {
    if (pointer.current !== e.pointerId) return
    keys.set(source, [], aim.current)
    reset()
  }
  return (
    <button
      type="button"
      aria-label={'鼠标' + label}
      aria-pressed={held}
      title={'按住' + label + '，另一指在画面上拖动'}
      onPointerDown={(e) => {
        e.preventDefault()
        if (pointer.current !== undefined || e.button !== 0) return
        try {
          e.currentTarget.setPointerCapture(e.pointerId)
        } catch {
          return
        }
        if (!press()) return
        pointer.current = e.pointerId
        hold(true)
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onClick={(e) => {
        // Keyboard and assistive activation have no preceding pointerdown.
        if (!e.detail && pointer.current === undefined && press()) keys.set(source, [], aim.current)
      }}
    >
      {label}
    </button>
  )
}

function ScrollKey({ keys, aim, notice }: Common) {
  const start = useRef<{ id: number; y: number; moved: boolean } | undefined>(undefined)
  const wheel = (dy: number) => {
    if (!aim.current) return notice('先在画面上定位要滚动的区域')
    keys.peer.input({ t: 'wheel', dx: 0, dy })
  }
  const clear = () => {
    start.current = undefined
  }
  useEffect(() => keys.onReset(clear), [keys])
  return (
    <button
      type="button"
      className="scroll-key"
      aria-label="鼠标滚轮"
      title="上下滑动滚轮，点上半或下半滚动一格"
      onPointerDown={(e) => {
        e.preventDefault()
        if (start.current || e.button !== 0) return
        try {
          e.currentTarget.setPointerCapture(e.pointerId)
        } catch {
          return
        }
        start.current = { id: e.pointerId, y: e.clientY, moved: false }
      }}
      onPointerMove={(e) => {
        const last = start.current
        if (!last || last.id !== e.pointerId) return
        const dy = e.clientY - last.y
        if (Math.abs(dy) < 3) return
        last.y = e.clientY
        last.moved = true
        wheel(Math.max(-480, Math.min(480, Math.round(dy * 4))))
      }}
      onPointerUp={(e) => {
        if (start.current?.id !== e.pointerId) return
        if (!start.current.moved) {
          const r = e.currentTarget.getBoundingClientRect()
          wheel(e.clientY - r.top < r.height / 2 ? -100 : 100)
        }
        clear()
      }}
      onPointerCancel={clear}
      onLostPointerCapture={clear}
      onClick={(e) => {
        if (!e.detail) wheel(e.shiftKey ? -100 : 100)
      }}
    >
      <Mouse size={15} aria-hidden="true" />
      <span>滚轮</span>
    </button>
  )
}

type BarProps = Common & {
  pointing: PointerMode
  mode: () => void
  mobile: boolean
  locked: boolean
  canInput: boolean
  view: ViewOptions
  zoom: (by: number) => void
  fit: () => void
  browse: () => void
}
export function ViewBar({
  pointing,
  mode,
  mobile,
  locked,
  canInput,
  view,
  zoom,
  fit,
  browse,
  ...props
}: BarProps) {
  const safe = pointing === 'safe'
  return (
    <nav
      aria-label="画面快捷操作"
      className={'view-bar' + (mobile ? ' handheld' : '')}
      onContextMenu={(e) => e.preventDefault()}
    >
      {mobile && canInput && !locked && (
        <button
          type="button"
          className="mode-key"
          aria-label={safe ? '仅移动，选择触控方式' : '切换到仅移动'}
          title={safe ? '轻触定位，按键点击。点这里选择其他触控方式' : '启用防误触鼠标'}
          onClick={mode}
        >
          <MousePointer2 size={15} aria-hidden="true" />
          {safe ? '仅移动' : '防误触'}
        </button>
      )}
      {mobile && canInput && !locked && safe && (
        <div className="mouse-bank" role="group" aria-label="独立鼠标按键">
          <ClickKey {...props} button={0} />
          <ScrollKey {...props} />
          <ClickKey {...props} button={2} />
        </div>
      )}
      {canInput && (!mobile || !safe || locked) && (
        <button
          type="button"
          aria-label={locked ? '结束平移' : '平移画面'}
          aria-pressed={locked}
          title={locked ? '恢复远程操作' : '拖动查看放大的画面，暂停远程操作'}
          onClick={browse}
        >
          <Hand size={16} aria-hidden="true" />
          {mobile && (locked ? '恢复' : '平移')}
        </button>
      )}
      <div className="zoom-bank" role="group" aria-label="本地画面缩放">
        <button
          type="button"
          aria-label="缩小画面"
          title="缩小画面"
          disabled={view.zoom <= 0.5}
          onClick={() => zoom(-0.25)}
        >
          <Minus size={16} />
        </button>
        <button
          type="button"
          className="fit-key"
          aria-label="适应窗口"
          title="恢复完整显示并居中"
          onClick={fit}
        >
          <Scan size={15} aria-hidden="true" />
          <span>{Math.round(view.zoom * 100)}%</span>
        </button>
        <button
          type="button"
          aria-label="放大画面"
          title="放大画面"
          disabled={view.zoom >= 4}
          onClick={() => zoom(0.25)}
        >
          <Plus size={16} />
        </button>
      </div>
    </nav>
  )
}

function pixels(width?: number, height?: number) {
  return width && height && width > 1 && height > 1
    ? Math.round(width) + ' × ' + Math.round(height)
    : '待测'
}
export function ScreenFacts({
  snap,
  stage,
  video,
}: {
  snap: PeerSnapshot
  stage: RefObject<HTMLDivElement | null>
  video: RefObject<HTMLVideoElement | null>
}) {
  const { info, stats, surface } = snap
  const source = info.displays.find((d) => d.id === info.selected)
  const [, measure] = useState(0)
  useEffect(() => {
    const refresh = () => measure((i) => i + 1)
    const ro = new ResizeObserver(refresh)
    if (stage.current) ro.observe(stage.current)
    const player = video.current
    player?.addEventListener('resize', refresh)
    window.addEventListener('resize', refresh)
    return () => {
      ro.disconnect()
      player?.removeEventListener('resize', refresh)
      window.removeEventListener('resize', refresh)
    }
  }, [stage, video, !!surface])
  const [display, setDisplay] = useState<ScreenPixels>()
  useEffect(() => {
    let generation = 0,
      delayed: ReturnType<typeof setTimeout> | undefined
    async function read() {
      const current = ++generation
      if (document.hidden) return
      const native = await localPixels().catch(() => undefined)
      if (current === generation)
        setDisplay((old) =>
          native?.width === old?.width &&
          native?.height === old?.height &&
          native?.refreshHz === old?.refreshHz
            ? old
            : native,
        )
    }
    const refresh = () => {
      clearTimeout(delayed)
      generation++
      delayed = setTimeout(read, 120)
    }
    // Moving the desktop window between two monitors with equal scaling
    // need not resize the page. Check only while this panel is mounted.
    const timer = window.star?.viewerScreen ? setInterval(read, 2200) : undefined
    window.addEventListener('resize', refresh)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    void read()
    return () => {
      generation++
      clearTimeout(delayed)
      clearInterval(timer)
      window.removeEventListener('resize', refresh)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])
  const local =
    display || estimateScreen(window.screen.width, window.screen.height, window.devicePixelRatio || 1)

  const live =
    snap.phase === 'ready' &&
    !info.paused &&
    !snap.waitingFrame &&
    !snap.switchingPath &&
    !info.recoveringUntil
  const w = surface?.width || video.current?.videoWidth || stats.width
  const h = surface?.height || video.current?.videoHeight || stats.height
  const received = live ? pixels(w, h) : '等待画面'
  return (
    <section className="screen-facts" aria-label="两端分辨率">
      <dl>
        {source && (
          <>
            <dt>
              {source.pathType === 'virtual'
                ? '对方虚拟屏'
                : source.kind === 'screen'
                  ? '对方屏幕'
                  : '共享内容'}
            </dt>
            <dd>
              {pixels(source.width, source.height)}
              {source.refreshHz ? ' · ' + source.refreshHz + ' Hz' : ''}
            </dd>
          </>
        )}
        <dt>收到的画面</dt>
        <dd>
          {received}
          {live && stats.fps > 0 ? ' · ' + stats.fps + ' 帧/秒' : ''}
        </dd>
        <dt>{display ? '本机屏幕' : '本机屏幕约'}</dt>
        <dd>
          {pixels(local?.width, local?.height)}
          {display?.refreshHz ? ' · ' + display.refreshHz + ' Hz' : ''}
        </dd>
        <dt>可用画布</dt>
        <dd>{pixels(stage.current?.clientWidth, stage.current?.clientHeight)} CSS px</dd>
      </dl>
      {live && stats.fps > 0 && (
        <div className="frame-details">
          <span>视频平均每 {Math.round(1000 / stats.fps)} 毫秒一帧</span>
          {stats.latency >= 0 && <span>网络往返 {stats.latency} 毫秒</span>}
        </div>
      )}
      <p className="note">
        {live && stats.fps > 0 && stats.fps < 25
          ? '静止时帧率会降低。如果移动时鼠标仍跳动，可尝试 720p 或降低码率。'
          : live && stats.latency >= 140
            ? '本次网络往返时间较长。视频里的指针会晚于本机的定位标记。'
            : live &&
                stats.fps > 0 &&
                stats.fps <= 32 &&
                stats.codec === 'H264' &&
                snap.quality.height > 720
              ? '追求跟手感可在下方试用 720p 60 帧。实际帧率取决于电脑编码速度和网络。'
              : source && w && h && (source.width > w || source.height > h)
                ? '传输画面已缩小。放大便于定位，需要更多细节可提高画质。'
                : display
                  ? '本机屏幕显示当前模式的像素数。画布是扣除工具栏后的可用区域。'
                  : '本机屏幕按系统缩放比例估算。画布为扣除工具栏后的可用区域。'}
      </p>
    </section>
  )
}
