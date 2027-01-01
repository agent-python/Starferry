import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { inputEvent, type RemoteInput } from '../shared/protocol'

export type Bounds = { x: number; y: number; width: number; height: number }
const keys: Record<string, number> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  NumpadEnter: 269,
  ShiftLeft: 160,
  ShiftRight: 161,
  ControlLeft: 162,
  ControlRight: 419,
  AltLeft: 164,
  AltRight: 421,
  Pause: 19,
  CapsLock: 20,
  Escape: 27,
  Space: 32,
  PageUp: 289,
  PageDown: 290,
  End: 291,
  Home: 292,
  ArrowLeft: 293,
  ArrowUp: 294,
  ArrowRight: 295,
  ArrowDown: 296,
  PrintScreen: 300,
  Insert: 301,
  Delete: 302,
  MetaLeft: 347,
  MetaRight: 348,
  ContextMenu: 349,
  NumpadMultiply: 106,
  NumpadAdd: 107,
  NumpadSubtract: 109,
  NumpadDecimal: 110,
  NumpadDivide: 367,
  NumLock: 400,
  ScrollLock: 145,
  AudioVolumeMute: 173,
  AudioVolumeDown: 174,
  AudioVolumeUp: 175,
  MediaTrackNext: 176,
  MediaTrackPrevious: 177,
  MediaStop: 178,
  MediaPlayPause: 179,
  Semicolon: 186,
  Equal: 187,
  Comma: 188,
  Minus: 189,
  Period: 190,
  Slash: 191,
  Backquote: 192,
  BracketLeft: 219,
  Backslash: 220,
  BracketRight: 221,
  Quote: 222,
  IntlBackslash: 226,
}
for (let i = 0; i < 26; i++) keys['Key' + String.fromCharCode(65 + i)] = 65 + i
for (let i = 0; i < 10; i++) {
  keys['Digit' + i] = 48 + i
  keys['Numpad' + i] = 96 + i
}
for (let i = 1; i <= 24; i++) keys['F' + i] = 111 + i
export function translate(evt: RemoteInput, rect: Bounds) {
  const { x, y, width, height } = rect
  const position = (px: number, py: number) =>
    'A ' + Math.round(x + px * (width - 1)) + ' ' + Math.round(y + py * (height - 1)) + '\n'
  switch (evt.t) {
    case 'pulse':
      return 'P\n'
    case 'reset':
      return 'R\n'
    case 'move':
      return position(evt.x, evt.y)
    case 'relative':
      return 'M ' + Math.round(evt.dx) + ' ' + Math.round(evt.dy) + '\n'
    case 'wheel':
      return 'W ' + Math.round(evt.dx) + ' ' + Math.round(evt.dy) + '\n'
    case 'button':
      return (
        (evt.x !== undefined && evt.y !== undefined ? position(evt.x, evt.y) : '') +
        'B ' +
        evt.b +
        ' ' +
        Number(evt.down) +
        '\n'
      )
    case 'key':
      return Object.hasOwn(keys, evt.code) ? 'K ' + keys[evt.code] + ' ' + Number(evt.down) + '\n' : ''
    case 'text':
      return 'T ' + Buffer.from(evt.value).toString('base64') + '\n'
  }
}
export function windowsViewport(rect: Bounds) {
  const { x, y, width, height } = rect
  if (
    ![x, y, width, height].every(Number.isSafeInteger) ||
    Math.abs(x) > 100000 ||
    Math.abs(y) > 100000 ||
    width < 1 ||
    height < 1 ||
    width > 65536 ||
    height > 65536
  )
    return ''
  return 'V ' + x + ' ' + y + ' ' + width + ' ' + height + '\n'
}
export type MacContext = { focused: boolean; protected: Bounds[]; swapCommand?: boolean }
const macSwap: Record<string, string> = {
  ControlLeft: 'MetaLeft',
  MetaLeft: 'ControlLeft',
  ControlRight: 'MetaRight',
  MetaRight: 'ControlRight',
}
export function macLine(evt: RemoteInput, bounds: Bounds, local: MacContext) {
  const input =
    evt.t === 'key' && local.swapCommand && Object.hasOwn(macSwap, evt.code)
      ? { ...evt, code: macSwap[evt.code] }
      : evt
  return JSON.stringify({ ...input, bounds, focused: local.focused, protected: local.protected }) + '\n'
}
export class Controls {
  private pipe?: ChildProcessWithoutNullStreams
  private viewport = ''
  private blockedAt = 0
  private time = 0
  private count = 0
  constructor(
    private executable: string,
    private warn: (text: string) => void,
    private dryRun = false,
    private mac?: () => MacContext,
  ) {}
  get ready() {
    const p = this.pipe
    return (
      !!p &&
      !!p.pid &&
      !p.killed &&
      p.exitCode === null &&
      p.stdin.writable &&
      p.stdin.writableLength <= 16384 &&
      (!this.blockedAt || Date.now() - this.blockedAt > 8000)
    )
  }
  private get endLine() {
    return this.mac ? '{"t":"reset"}\n' : 'R\n'
  }
  start() {
    if (this.pipe) return
    const p = spawn(this.executable, [this.dryRun ? '--dry-run' : String(process.pid)], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.viewport = ''
    this.pipe = p
    const failed = () => {
      if (this.pipe === p) {
        this.stop()
        this.warn('输入组件已停止，请结束并重新连接')
      }
    }
    p.on('error', failed)
    p.on('exit', failed)
    p.stdin.on('error', failed)
    p.stdout.on('data', (data) => {
      if (p !== this.pipe) return
      if (String(data).includes('scope-invalid')) {
        this.stop()
        this.warn('屏幕范围已变化，已停止控制，请核对显示设置后重连')
        return
      }
      if (String(data).includes('blocked') && Date.now() - this.blockedAt > 8000) {
        this.blockedAt = Date.now()
        this.warn(
          process.platform === 'linux'
            ? '输入已停止，请检查当前 X11 会话与锁屏状态'
            : this.mac
              ? '输入已停止，请检查本机的辅助功能权限'
              : '当前窗口拒绝模拟输入，请在普通权限桌面中使用',
        )
      }
    })
  }
  send(raw: unknown, rect: Bounds) {
    const parsed = inputEvent.safeParse(raw)
    if (!parsed.success || !this.pipe) return
    const now = Date.now()
    if (now - this.time >= 1000) {
      this.count = 0
      this.time = now
    }
    if (++this.count > 900 || this.pipe.stdin.writableLength > 16384) {
      this.stop()
      this.warn('输入过于频繁，已停止控制')
      return
    }
    const line = this.mac ? macLine(parsed.data, rect, this.mac()) : translate(parsed.data, rect)
    if (!line) return
    if (!this.mac) {
      const scope = windowsViewport(rect)
      if (!scope) {
        this.stop()
        this.warn('无法确认屏幕范围，已停止控制')
        return
      }
      if (scope !== this.viewport) {
        this.viewport = scope
        this.pipe.stdin.write(scope + line)
        return
      }
    }
    this.pipe.stdin.write(line)
  }
  reset() {
    this.pipe?.stdin.write(this.endLine)
  }
  stop() {
    const p = this.pipe
    this.pipe = undefined
    if (p) {
      p.stdin.end(this.endLine)
      setTimeout(() => {
        if (p.exitCode === null) p.kill()
      }, 2000).unref()
    }
  }
}
