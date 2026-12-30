import { axisKeys, type Layout, type Binding, type StickSettings } from './layouts'
import type { RemotePeer } from './peer'
import { attached, PadBinding, type PadChoice } from './gamepads'
import { LocalFeedback, type HapticDevice } from './feedback'
export const clamped = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v))
export const supported =
  /^(Key[A-Z]|Digit\d|Numpad\w+|Arrow(Left|Up|Down|Right)|F([1-9]|1\d|2[0-4])|(Shift|Control|Alt|Meta)(Left|Right)|Enter|Tab|Space|Backspace|Delete|Escape|CapsLock|PageUp|PageDown|Home|End|Insert|Pause|NumLock|ScrollLock|ContextMenu|BracketLeft|BracketRight|Backslash|Semicolon|Comma|Period|Slash|Quote|Minus|Equal|Backquote|IntlBackslash)$/
export function editable(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || !!target.closest('input,textarea,select,[contenteditable],dialog'))
  )
}
/** Integrate mouse speed over time. Retaining fractional pixels avoids stalls at small angles. */
export class StickMotion {
  private last: number | undefined
  private remainders = [0, 0]
  reset() {
    this.last = undefined
    this.remainders = [0, 0]
  }
  step(x: number, y: number, ts: number, profile: StickSettings) {
    if (![x, y, ts].every(Number.isFinite)) {
      this.reset()
      return
    }
    const dt = this.last === undefined ? 0 : clamped(ts - this.last, 0, 36)
    const radius = Math.hypot(x, y)
    if (radius <= profile.deadZone) {
      this.reset()
      this.last = ts
      return
    }
    if (this.last !== undefined && dt < 7) return
    this.last = ts
    const power = clamped((radius - profile.deadZone) / (1 - profile.deadZone))
    const scale = (power ** 1.65 * profile.sensitivity * 1.32 * dt) / radius
    const delta = (v: number, i: number) => {
      const actual = v * scale + this.remainders[i]
      const n = Math.round(actual)
      this.remainders[i] = actual - n
      return n || 0
    }
    const dx = delta(x, 0),
      dy = delta(profile.invertY ? -y : y, 1)
    if (dx || dy) return { t: 'relative' as const, dx, dy }
  }
}
type Position = { x: number; y: number }
export function mouseCodes(buttons: number) {
  return [1, 4, 2, 8, 16].flatMap((flag, b) => (buttons & flag ? ['Mouse' + b] : []))
}
export class KeyController {
  private bySource = new Map<string, string[]>()
  private serial = 0
  private timers = new Set<ReturnType<typeof setTimeout>>()
  private motion = new StickMotion()
  private pendingStep?: ReturnType<typeof setTimeout>
  private step?: { index: number; count: number }
  private macroListeners = new Set<() => void>()
  sequenceState = () => this.step
  watchSequence = (listener: () => void) => {
    this.macroListeners.add(listener)
    return () => {
      this.macroListeners.delete(listener)
    }
  }
  private showStep(step?: { index: number; count: number }) {
    this.step = step
    this.macroListeners.forEach((fn) => fn())
  }
  private resetHandlers = new Set<() => void>()
  onReset(handler: () => void) {
    this.resetHandlers.add(handler)
    return () => {
      this.resetHandlers.delete(handler)
    }
  }
  holds(source: string) {
    return this.bySource.has(source)
  }
  private status = ''
  private binding = new PadBinding()
  readonly feedback = new LocalFeedback()
  get selectedPad() {
    return this.binding.choice
  }
  assignPad(key?: PadChoice) {
    this.stopPad()
    this.binding.choose(key)
    this.status = ''
  }
  waitForPad() {
    this.stopPad()
    this.binding.wait()
  }
  private gameSources = new Set<string>()
  constructor(readonly peer: Pick<RemotePeer, 'input' | 'release'>) {}
  private emit(code: string, down: boolean, at?: Position) {
    if (/^Mouse[0-4]$/.test(code))
      this.peer.input({ t: 'button', b: Number(code.slice(-1)), down, ...at })
    else if (supported.test(code)) this.peer.input({ t: 'key', code, down })
  }
  private allHeld() {
    return new Set([...this.bySource.values()].flat())
  }
  set(source: string, keys: string[], at?: Position) {
    const old = this.bySource.get(source) || []
    if (old.length === keys.length && old.every((v, i) => v === keys[i])) return
    const before = this.allHeld()
    if (keys.length) this.bySource.set(source, keys)
    else this.bySource.delete(source)
    const after = this.allHeld()
    for (const code of [...before].reverse()) if (!after.has(code)) this.emit(code, false, at)
    for (const code of after) if (!before.has(code)) this.emit(code, true, at)
  }
  press(source: string, b: Binding) {
    if (b.action === 'sequence') this.sequence(b.keys, b.holdMs, b.gapMs)
    else this.set(source, b.keys)
  }
  tap(keys: string[], delay = 75) {
    const id = 'tap' + ++this.serial
    this.set(id, keys)
    this.later(() => this.set(id, []), delay)
  }
  private later(fn: () => void, ms: number) {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      fn()
    }, ms)
    this.timers.add(timer)
  }
  sequence(keys: string[], hold = 70, gap = 50) {
    this.stopSequence()
    if (!keys.length) return
    const codes = keys.slice(0, 12)
    const down = clamped(hold, 40, 400),
      rest = clamped(gap, 30, 700)
    // Schedule one transition at a time. A stalled tab must never replay a burst of old actions.
    const delay = (fn: () => void, ms: number) => {
      const until = performance.now() + ms + 750
      this.pendingStep = setTimeout(() => {
        if (performance.now() > until) {
          this.stopSequence()
          return
        }
        fn()
      }, ms)
    }
    const play = (index: number) => {
      this.showStep({ index: index + 1, count: codes.length })
      this.set('sequence', [codes[index]])
      delay(() => {
        this.set('sequence', [])
        if (index + 1 >= codes.length) {
          this.stopSequence()
          return
        }
        delay(() => play(index + 1), rest)
      }, down)
    }
    delay(() => play(0), 0)
  }
  stopSequence() {
    clearTimeout(this.pendingStep)
    this.pendingStep = undefined
    this.set('sequence', [])
    if (this.step) this.showStep()
  }
  release() {
    this.binding.wait()
    this.feedback.release()
    this.stopSequence()
    this.timers.forEach(clearTimeout)
    this.timers.clear()
    this.bySource.clear()
    this.gameSources.clear()
    this.motion.reset()
    for (const reset of this.resetHandlers) reset()
    this.peer.release()
  }
  clearGroup(prefix: string) {
    for (const name of this.bySource.keys()) if (name.startsWith(prefix)) this.set(name, [])
  }
  poll(layout: Layout, ts: number, onStatus: (name: string) => void) {
    let pad: Gamepad | null | undefined
    let report = ''
    try {
      const active = this.binding.current(
        attached(navigator.getGamepads?.() || []),
        layout.sticks.deadZone,
      )
      pad = active.pad
      report = active.status || (!navigator.getGamepads ? '当前浏览器不支持手柄' : '')
    } catch {
      report = '当前页面无法读取手柄'
    }
    if (report !== this.status) {
      this.status = report
      onStatus(report)
    }
    this.acceptGamepad(pad, layout, ts)
  }
  acceptGamepad(
    pad:
      | (Pick<Gamepad, 'connected' | 'axes'> &
          HapticDevice & { buttons: readonly Pick<GamepadButton, 'pressed'>[] })
      | null
      | undefined,
    layout: Layout,
    ts: number,
  ) {
    if (!pad?.connected) {
      this.stopPad()
      return
    }
    const active = new Set<string>()
    const hold = (key: string, codes: string[]) => {
      active.add(key)
      this.set(key, codes)
    }
    const prefs = layout.sticks
    if (pad.axes.length >= 2)
      hold('pad:left', axisKeys(pad.axes[0], pad.axes[1], prefs.deadZone, prefs.movement))
    if (pad.axes.length >= 4) {
      const movement = this.motion.step(pad.axes[2], pad.axes[3], ts, prefs)
      if (movement) this.peer.input(movement)
    } else this.motion.reset()
    let pressed = false
    layout.physical.forEach((code, i) => {
      if (!code || !pad.buttons[i]?.pressed) return
      const name = 'pad:' + i
      if (!this.gameSources.has(name)) pressed = true
      hold(name, [code])
    })
    if (pressed) this.feedback.press(pad, ts)
    for (const prev of this.gameSources) if (!active.has(prev)) this.set(prev, [])
    this.gameSources = active
  }
  stopPad() {
    this.feedback.release()
    this.clearGroup('pad:')
    this.gameSources.clear()
    this.motion.reset()
  }
}
export function normalized(
  x: number,
  y: number,
  rect: { left: number; top: number; width: number; height: number },
) {
  return {
    x: clamped((x - rect.left) / Math.max(1, rect.width)),
    y: clamped((y - rect.top) / Math.max(1, rect.height)),
  }
}
export function fitSize(
  vw: number,
  vh: number,
  areaWidth: number,
  areaHeight: number,
  fit: 'contain' | 'cover' | 'native',
  zoom: number,
) {
  const w = Math.max(1, vw),
    h = Math.max(1, vh)
  const factors = [areaWidth / w, areaHeight / h]
  const base = fit === 'contain' ? Math.min(...factors) : fit === 'cover' ? Math.max(...factors) : 1
  return { width: Math.round(w * base * zoom), height: Math.round(h * base * zoom) }
}
