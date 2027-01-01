import { useEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { Keyboard, Maximize, Send, X } from 'lucide-react'
import { anchoredOffset, type Position } from '../client/viewport'
import { fitSize } from '../client/control'
import type { ViewOptions } from './Stage'
import './phone-dock.css'

// Coordinates stay local. No reading of other applications' editable controls.
export function PhoneDock({
  shell,
  stage,
  view,
  change,
  send,
  release,
}: {
  shell: RefObject<HTMLDivElement | null>
  stage: RefObject<HTMLDivElement | null>
  view: ViewOptions
  change: (v: ViewOptions) => void
  send?: (text: string) => void
  release: () => void
}) {
  const [draft, setDraft] = useState('')
  const [writing, write] = useState(false)
  const [reading, read] = useState(false)
  const saved = useRef<ViewOptions | null>(null)
  const focus = useRef<Position>({ x: 0.5, y: 0.5 })
  const input = useRef<HTMLInputElement>(null)
  const latest = useRef(view)
  latest.current = view
  useEffect(() => {
    const node = stage.current
    if (!node) return
    const point = (e: PointerEvent) => {
      const box = node.querySelector('.video-frame')?.getBoundingClientRect()
      if (!box || !box.width || !box.height) return
      const x = (e.clientX - box.left) / box.width,
        y = (e.clientY - box.top) / box.height
      if (x >= 0 && x <= 1 && y >= 0 && y <= 1) focus.current = { x, y }
    }
    node.addEventListener('pointerup', point, true)
    return () => node.removeEventListener('pointerup', point, true)
  }, [stage])
  useEffect(() => {
    const root = shell.current,
      node = stage.current
    if (!root || !node || (!writing && !reading)) return
    const vv = window.visualViewport
    const sync = () => {
      if (!writing) return
      if (vv && vv.scale === 1) {
        root.style.setProperty('--sf-visible-height', Math.floor(vv.height) + 'px')
        root.style.setProperty('--sf-visible-top', Math.floor(vv.offsetTop) + 'px')
      }
    }
    const adjust = () => {
      const area = { width: node.clientWidth, height: node.clientHeight }
      const box = node.querySelector('.video-frame')?.getBoundingClientRect()
      if (!area.width || !area.height || !box?.width || !box.height) return
      const zoom = reading
        ? Math.min(4, Math.max(1.2, (area.height / area.width) * (box.width / box.height)))
        : 1
      const image = fitSize(box.width, box.height, area.width, area.height, 'contain', zoom)
      change({
        ...latest.current,
        fit: 'contain',
        zoom,
        ...anchoredOffset(area, image, focus.current, { x: area.width / 2, y: area.height / 2 }),
      })
    }
    if (writing) root.classList.add('phone-writing')
    sync()
    const observer = new ResizeObserver(adjust)
    observer.observe(node)
    vv?.addEventListener('resize', sync)
    vv?.addEventListener('scroll', sync)
    return () => {
      observer.disconnect()
      root.classList.remove('phone-writing')
      root.style.removeProperty('--sf-visible-height')
      root.style.removeProperty('--sf-visible-top')
      vv?.removeEventListener('resize', sync)
      vv?.removeEventListener('scroll', sync)
    }
  }, [writing, reading, stage, shell, change])
  useEffect(() => {
    if (!send && writing) {
      setDraft('')
      write(false)
      if (!reading && saved.current) {
        change(saved.current)
        saved.current = null
      }
    }
  }, [!!send, writing, reading, change])
  useEffect(
    () => () => {
      if (saved.current) change(saved.current)
    },
    [change],
  )
  const toggle = (typing: boolean, zoom: boolean) => {
    if (!typing && !zoom) {
      if (saved.current) change(saved.current)
      saved.current = null
    } else if (!saved.current) saved.current = view
    write(typing)
    read(zoom)
  }
  return (
    <div className="phone-dock">
      {writing && send ? (
        <>
          <input
            ref={input}
            aria-label="发往远程输入框"
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="off"
            placeholder="先点远程输入框，再发送"
            maxLength={1200}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button
            aria-label="发送到远程输入框"
            disabled={!draft}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => {
              if (draft) {
                send(draft)
                setDraft('')
                input.current?.focus()
              }
            }}
          >
            <Send size={18} />
          </button>
          <button
            aria-label="收起手机输入"
            onClick={() => {
              setDraft('')
              toggle(false, reading)
            }}
          >
            <X size={18} />
          </button>
        </>
      ) : (
        <>
          <button aria-pressed={reading} onClick={() => toggle(false, !reading)}>
            <Maximize size={16} />
            {reading ? '还原画面' : '放大点按区域'}
          </button>
          {send && (
            <button
              onClick={() => {
                release()
                flushSync(() => toggle(true, reading))
                input.current?.focus()
              }}
            >
              <Keyboard size={17} />
              手机输入
            </button>
          )}
        </>
      )}
    </div>
  )
}
