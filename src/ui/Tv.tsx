import { useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  Delete,
  Eye,
  Gamepad2,
  Keyboard,
  LayoutGrid,
  Maximize,
  Minimize,
  Monitor,
  MousePointer2,
  PhoneOff,
  ShieldCheck,
  SlidersHorizontal,
  Tv,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { clamped } from '../client/control'
import { pocket } from '../client/pocket'
import type { RemotePeer, PeerSnapshot } from '../client/peer'
import { DEVICE_ID, SHORT_CODE, presetName, profiles, type Intent } from '../shared/protocol'
import { isLocalIp, type Destination } from '../shared/config'
import { Brand, type Notify } from './common'
import './tv.css'

const directions: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
}
const ok = (key: string) => ['Enter', 'Select', 'Accept', ' '].includes(key)
const back = (key: string) => ['Escape', 'Backspace', 'BrowserBack', 'GoBack', 'Exit'].includes(key)
const direction = (key: string) => (Object.hasOwn(directions, key) ? directions[key] : undefined)
const consume = (event: KeyboardEvent) => {
  event.preventDefault()
  event.stopImmediatePropagation()
}

/** Select the nearest enabled button in the direction of travel, using its actual position
 * so the same remote works with compact displays and wrapped toolbars. */
export function navigate(root: HTMLElement, event: KeyboardEvent) {
  const d = direction(event.key)
  if (!d && !ok(event.key)) return
  consume(event)
  const buttons = [...root.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')].filter(
    (b) => b.getClientRects().length > 0,
  )
  const from = buttons.find((b) => b === document.activeElement)
  if (!from) {
    ;(root.querySelector<HTMLButtonElement>('[data-first]:not(:disabled)') || buttons[0])?.focus()
    return
  }
  if (!d) {
    if (!event.repeat) from.click()
    return
  }
  const box = from.getBoundingClientRect()
  let best = Infinity,
    target: HTMLButtonElement | undefined
  for (const button of buttons) {
    if (button === from) continue
    const r = button.getBoundingClientRect()
    const x = (r.left + r.right - box.left - box.right) * 0.5
    const y = (r.top + r.bottom - box.top - box.bottom) * 0.5
    const ahead = x * d[0] + y * d[1]
    if (ahead <= 3) continue
    const side = Math.abs(y * d[0] + x * d[1])
    const gap = Math.max(0, side - (d[0] ? box.height + r.height : box.width + r.width) / 2)
    const score = ahead + gap * 3 + side * 0.25
    if (score < best) {
      best = score
      target = button
    }
  }
  target?.focus()
}

type TvJoinProps = {
  invitation: Destination
  load: (value: Destination) => void
  join: (request: { dest: Destination; name: string; mode: Intent }) => void
  standard: () => void
  notice: Notify
  blocked: boolean
}
export function TvJoin({ invitation, load, join, standard, notice, blocked }: TvJoinProps) {
  const root = useRef<HTMLDivElement>(null)
  const lan = pocket ? !!invitation.fingerprint : isLocalIp(location.hostname)
  const [id, setId] = useState(invitation.id)
  const [pin, setPin] = useState('')
  const [field, choose] = useState<'id' | 'pin'>(lan || id ? 'pin' : 'id')
  const [mode, setMode] = useState<'watch' | 'control'>('watch')
  const ready = !!invitation.pin
  const focus = (name: string) =>
    root.current?.querySelector<HTMLButtonElement>('[data-nav="' + name + '"]')?.focus()
  useEffect(() => {
    setId(invitation.id)
    setPin('')
    choose(invitation.id || lan ? 'pin' : 'id')
  }, [invitation, lan])
  useEffect(() => {
    if (!blocked) focus(ready ? 'apply' : '1')
  }, [ready, blocked])
  const add = (v: string) => {
    if (ready || blocked) return
    if (field === 'id') {
      if (id.length >= 9) return
      setId(id + v)
      if (id.length === 8) choose('pin')
    } else if (pin.length < 8) {
      setPin(pin + v)
      if (pin.length === 7) focus('apply')
    }
  }
  const erase = (all = false) => {
    if (ready) return load({ ...invitation, pin: '' })
    if (field === 'id') setId(all ? '' : id.slice(0, -1))
    else if (pin || all) setPin(all ? '' : pin.slice(0, -1))
    else if (!pocket && id) {
      choose('id')
      setId(id.slice(0, -1))
    }
  }
  function submit() {
    if (blocked) return
    if ((!lan || id) && !DEVICE_ID.test(id)) {
      choose('id')
      focus('1')
      return notice('请填写 9 位设备码')
    }
    if (!ready && !SHORT_CODE.test(pin)) {
      choose('pin')
      focus('1')
      return notice('请填写 8 位临时验证码')
    }
    if (pocket && (!invitation.origin || !DEVICE_ID.test(invitation.id) || id !== invitation.id))
      return notice('请重新核对设备')
    join({
      dest: { ...invitation, id, pin: invitation.pin || pin },
      name: pocket ? '安卓大屏' : '大屏浏览器',
      mode,
    })
  }
  useEffect(() => {
    function press(event: KeyboardEvent) {
      if (
        !root.current ||
        blocked ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        document.querySelector('dialog[open]')
      )
        return
      if (/^\d$/.test(event.key)) {
        consume(event)
        if (!event.repeat) add(event.key)
      } else if (event.key === 'Backspace' || event.key === 'Delete') {
        consume(event)
        erase(event.key === 'Delete')
      } else if (back(event.key)) {
        consume(event)
        if (!event.repeat) standard()
      } else navigate(root.current, event)
    }
    window.addEventListener('keydown', press, true)
    return () => window.removeEventListener('keydown', press, true)
  })
  const select = (name: 'id' | 'pin') => {
    if (ready) {
      load({ ...invitation, pin: '' })
      return
    }
    choose(name)
    focus('1')
  }
  return (
    <div ref={root} className="tv-home tv-surface">
      <div className="tv-inner">
        <div className="tv-nav">
          <Brand />
          <span>
            <Tv />
            大屏模式
          </span>
          <button onClick={standard}>
            <ArrowLeft />
            标准模式
          </button>
        </div>
        <div className="tv-pair">
          <section>
            <h1>连接电脑</h1>
            <p className="tv-target">{pocket ? invitation.origin : location.host}</p>
            <div className="tv-entry">
              <button
                aria-pressed={!ready && field === 'id'}
                onClick={() =>
                  pocket ? load({ origin: '', id: '', pin: '', fingerprint: '' }) : select('id')
                }
                aria-label={pocket ? '更换设备' : '填写设备码'}
              >
                <span>{pocket ? '更换设备' : '设备码'}</span>
                <b>{(id || '').padEnd(9, '–').match(/.{3}/g)?.join(' ')}</b>
              </button>
              <button
                aria-pressed={!ready && field === 'pin'}
                onClick={() => select('pin')}
                aria-label="填写验证码"
              >
                <span>验证码</span>
                {ready ? (
                  <span className="tv-valid">
                    <ShieldCheck />
                    已载入邀请
                  </span>
                ) : (
                  <b>{'•'.repeat(pin.length).padEnd(8, '–').match(/.{4}/g)?.join(' ')}</b>
                )}
              </button>
            </div>
            <div className="tv-mode">
              <button aria-pressed={mode === 'watch'} onClick={() => setMode('watch')}>
                <Eye />
                仅观看
              </button>
              <button aria-pressed={mode === 'control'} onClick={() => setMode('control')}>
                <Gamepad2 />
                远程控制
              </button>
            </div>
            <button className="tv-apply" data-nav="apply" onClick={submit}>
              申请连接
              <ArrowRight />
            </button>
          </section>
          <div className="tv-pad">
            {ready ? (
              <div className="tv-auto">
                <ShieldCheck />
                <h2>一次性邀请</h2>
                <p>请核对设备码，选择连接方式后发起申请。</p>
                <button onClick={() => erase(true)}>改用验证码</button>
              </div>
            ) : (
              <>
                <div className="tv-pad-label">
                  <Keyboard />
                  正在填写{field === 'id' ? '设备码' : '验证码'}
                </div>
                <div className="tv-digits">
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9', '清空', '0', '退格'].map((n) => (
                    <button
                      key={n}
                      aria-label={n}
                      data-nav={n}
                      onClick={() => (n.length === 1 ? add(n) : erase(n === '清空'))}
                    >
                      {n === '退格' ? <Delete /> : n}
                    </button>
                  ))}
                </div>
                <p>
                  {pocket
                    ? '请填写电脑当前的 8 位验证码'
                    : lan
                      ? '局域网直连可留空设备码'
                      : '请先输入设备码，再输入验证码'}
                </p>
              </>
            )}
          </div>
        </div>
        <div className="tv-help">
          <span>方向键选择　·　确认键操作</span>
          <span>
            <ShieldCheck />
            每次连接都需对方确认
          </span>
        </div>
      </div>
    </div>
  )
}

type TvBarProps = {
  peer: RemotePeer
  snap: PeerSnapshot
  video: RefObject<HTMLVideoElement | null>
  control: boolean
  full: boolean
  volume: number
  mute: () => void
  fullscreen: () => void
  standard: () => void
  close: () => void
  unread: boolean
  offers: boolean
  blocked: boolean
}
type TvMode = 'menu' | 'watch' | 'keys' | 'mouse'
const qualities = ['economy', 'balanced', 'game', 'ultra'] as const
export function TvBar({
  peer,
  snap,
  video,
  control,
  full,
  volume,
  mute,
  fullscreen,
  standard,
  close,
  unread,
  offers,
  blocked,
}: TvBarProps) {
  const root = useRef<HTMLDivElement>(null)
  const [mode, setMode] = useState<TvMode>('menu')
  const [point, setPoint] = useState({ x: 0.5, y: 0.5 })
  const cursor = useRef(point)
  const { info, stats, quality } = snap
  const { displays, selected } = info
  const active = mode === 'mouse' || mode === 'keys'
  const ready = snap.phase === 'ready' && !info.paused
  const profile = qualities.findIndex((k) =>
    Object.entries(profiles[k]).every(
      ([name, value]) => quality[name as keyof typeof quality] === value,
    ),
  )
  function changeMode(next: TvMode) {
    if ((next === 'keys' || next === 'mouse') && !control) return
    if (active) peer.release()
    if (next !== 'menu') void video.current?.play().catch(() => {})
    setMode(next)
    if (next === 'mouse') {
      cursor.current = { x: 0.5, y: 0.5 }
      setPoint(cursor.current)
    }
  }
  useEffect(() => {
    if (mode === 'menu' && !blocked)
      root.current?.querySelector<HTMLButtonElement>('[data-first]')?.focus()
  }, [mode, blocked])
  useEffect(() => {
    if (active) changeMode('menu')
  }, [control, selected, info.epoch, blocked])
  useEffect(() => {
    const stop = () => {
      peer.release()
      setMode('menu')
    }
    const hidden = () => {
      if (document.hidden) stop()
    }
    window.addEventListener('blur', stop)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      peer.release()
      window.removeEventListener('blur', stop)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [peer])
  useEffect(() => {
    function press(event: KeyboardEvent) {
      if (
        !root.current ||
        blocked ||
        event.altKey ||
        event.metaKey ||
        event.ctrlKey ||
        document.querySelector('dialog[open]')
      )
        return
      const d = direction(event.key)
      if (back(event.key) || event.key === 'ContextMenu' || event.key === 'Menu') {
        consume(event)
        if (!event.repeat) changeMode(mode === 'menu' ? 'watch' : 'menu')
        return
      }
      if (mode === 'menu') {
        navigate(root.current, event)
        return
      }
      if (!d && !ok(event.key)) return
      consume(event)
      if (mode === 'watch') {
        if (!event.repeat) changeMode('menu')
        return
      }
      if (!control || !ready || !video.current?.videoWidth) return
      if (mode === 'keys') {
        if (!d && event.repeat) return
        const code = d ? event.key : 'Enter'
        peer.input({ t: 'key', code, down: true })
        peer.input({ t: 'key', code, down: false })
      } else if (d) {
        const step = event.repeat ? 0.026 : 0.008
        const p = {
          x: clamped(cursor.current.x + d[0] * step),
          y: clamped(
            cursor.current.y + (d[1] * step * video.current.videoWidth) / video.current.videoHeight,
          ),
        }
        cursor.current = p
        setPoint(p)
        peer.input({ t: 'move', ...p })
      } else if (!event.repeat) {
        peer.input({ t: 'button', b: 0, down: true, ...cursor.current })
        peer.input({ t: 'button', b: 0, down: false, ...cursor.current })
      }
    }
    window.addEventListener('keydown', press, true)
    return () => window.removeEventListener('keydown', press, true)
  })
  const parent = video.current?.parentElement
  const preset = profile < 0 ? '自定义' : presetName[qualities[profile]]
  const fileHint = offers ? '有待接收文件' : unread ? '有新消息' : ''
  return (
    <div ref={root} className={'tv-surface tv-bar tv-' + mode}>
      {mode === 'menu' ? (
        <>
          <div className="tv-status">
            <span>
              <Monitor />
              {info.remoteName}
            </span>
            {ready && (
              <span>
                {stats.width ? stats.width + ' × ' + stats.height : ''}
                {stats.fps > 0 ? '　' + stats.fps + ' FPS' : ''}
                {stats.latency >= 0 ? '　' + stats.latency + ' ms' : ''}
              </span>
            )}
            <small>左右选择　确认执行　返回隐藏</small>
          </div>
          <nav aria-label="大屏菜单">
            <button data-first onClick={() => changeMode('watch')}>
              <ChevronDown />
              纯净观看
            </button>
            <button onClick={fullscreen}>
              {full ? <Minimize /> : <Maximize />}
              {full ? '退出全屏' : '全屏'}
            </button>
            <button onClick={mute}>
              {volume ? <Volume2 /> : <VolumeX />}
              {volume ? '静音' : '开声音'}
            </button>
            {control && (
              <>
                <button onClick={() => changeMode('keys')}>
                  <Gamepad2 />
                  遥控按键
                </button>
                <button onClick={() => changeMode('mouse')}>
                  <MousePointer2 />
                  遥控鼠标
                </button>
              </>
            )}
            {displays.length > 1 && (
              <button
                disabled={!ready}
                onClick={() =>
                  peer.requestScreen(
                    displays[(displays.findIndex((d) => d.id === selected) + 1) % displays.length].id,
                  )
                }
              >
                <LayoutGrid />
                切屏
              </button>
            )}
            <button
              disabled={!ready}
              onClick={() =>
                peer.setQuality({ ...profiles[qualities[(profile + 1) % qualities.length]] })
              }
            >
              <SlidersHorizontal />
              {preset}
            </button>
            <button onClick={standard}>
              <ArrowUpRight />
              {fileHint || '标准模式'}
            </button>
            <button className="tv-end" onClick={close}>
              <PhoneOff />
              断开
            </button>
          </nav>
        </>
      ) : (
        <>
          {mode === 'mouse' &&
            control &&
            parent &&
            createPortal(
              <MousePointer2
                className="tv-pointer"
                style={{ left: point.x * 100 + '%', top: point.y * 100 + '%' }}
              />,
              parent,
            )}
          <button className="tv-back" onClick={() => changeMode('menu')}>
            {active ? (
              <>
                <Check />
                {mode === 'mouse' ? '移动指针 · 确认单击' : '发送方向键与回车'}　返回打开菜单
              </>
            ) : (
              <>
                <Tv />
                确认键打开菜单{fileHint ? ' · ' + fileHint : ''}
              </>
            )}
          </button>
        </>
      )}
    </div>
  )
}
