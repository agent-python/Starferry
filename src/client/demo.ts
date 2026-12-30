import type { DataMessage, RemoteInput, StartInfo } from '../shared/protocol'
import type { Settings } from '../shared/config'
import { RemotePeer } from './peer'
import { randomId } from './transfer'
import { onHalt } from './media'

const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v))
const TAU = Math.PI * 2
const font = '"Microsoft YaHei UI", "PingFang SC", system-ui, sans-serif'
function box(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: string,
) {
  c.fillStyle = fill
  c.beginPath()
  c.roundRect(x, y, w, h, r)
  c.fill()
}
function dot(c: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string) {
  c.fillStyle = fill
  c.beginPath()
  c.arc(x, y, r, 0, TAU)
  c.fill()
}
function text(
  c: CanvasRenderingContext2D,
  value: string,
  x: number,
  y: number,
  size: number,
  weight: number,
  color: string,
  align: CanvasTextAlign = 'left',
) {
  c.font = weight + ' ' + size + 'px ' + font
  c.fillStyle = color
  c.textAlign = align
  c.textBaseline = 'middle'
  c.fillText(value, x, y)
}
function drawSky(canvas: HTMLCanvasElement, second: boolean) {
  const c = canvas.getContext('2d')!,
    w = canvas.width,
    h = canvas.height
  const g = c.createLinearGradient(0, 0, w * 0.25, h)
  g.addColorStop(0, second ? '#12382f' : '#19366d')
  g.addColorStop(0.6, second ? '#4cb798' : '#6e9eea')
  g.addColorStop(0.9, second ? '#fae5a9' : '#f4c2c2')
  g.addColorStop(1, '#fde5d7')
  c.fillStyle = g
  c.fillRect(0, 0, w, h)
  for (let n = 1; n < 110; n++)
    dot(
      c,
      (((n * 155969) % 1000) * w) / 1000,
      (((n * 44953) % 1000) * h) / 1750,
      n % 5 === 0 ? 1.7 : 0.85,
      '#ffffff7d',
    )
  const cx = w * 0.77,
    cy = h * 0.41,
    r = w * 0.092
  const halo = c.createRadialGradient(cx, cy, r, cx, cy, r * 2.3)
  halo.addColorStop(0, '#fffae846')
  halo.addColorStop(1, '#fffae800')
  c.fillStyle = halo
  c.fillRect(0, 0, w, h)
  dot(c, cx, cy, r, '#fff5dd')
  const colors = second
    ? ['#377875', '#285e5f', '#1e5052', '#153d49', '#0c2732']
    : ['#526fae', '#35558e', '#243f74', '#1b3058', '#0f2143']
  for (let layer = 0; layer < 5; layer++) {
    c.beginPath()
    c.moveTo(0, h)
    for (let x = 0; x <= w + 4; x += 4) {
      const y =
        h * (0.54 + layer * 0.089) +
        Math.sin(x / 160 + layer * 9.3) * 73 +
        Math.cos(x / 61 + layer * 0.67) * 16 +
        Math.sin(x / 19 + layer) * 4
      c.lineTo(x, y)
    }
    c.lineTo(w, h)
    c.fillStyle = colors[layer]
    c.fill()
  }
  for (let i = 0; i < 28; i++) {
    const x = (i * 311) % w
    dot(c, x, h - 70 - Math.cos(x / 150) * 18, 1.3, '#8eadde')
  }
}
export class PracticeDesktop {
  private canvas = document.createElement('canvas')
  private sky = document.createElement('canvas')
  private c = this.canvas.getContext('2d')!
  private timer?: ReturnType<typeof setInterval>
  private second = false
  private cursor = { x: 680, y: 360 }
  private pane = { x: 260, y: 164, width: 550, height: 336 }
  private drag?: { dx: number; dy: number }
  private open = true
  private value = ''
  private lastKey = '等待输入'
  private count = 0
  private down = false
  private wheel = 0
  private active = new Set<string>()
  private clicks: { x: number; y: number; time: number }[] = []
  private render = () => {
    const c = this.c,
      w = this.canvas.width,
      h = this.canvas.height,
      t = performance.now()
    c.drawImage(this.sky, 0, 0)
    text(c, '星渡  /  体验桌面 0' + (this.second ? 2 : 1), 34, 38, 17, 600, '#ffffffd9')
    const now = new Date()
    text(
      c,
      now.toLocaleTimeString('zh-CN', { hour12: false }),
      w - 34,
      38,
      17,
      600,
      '#ffffffeb',
      'right',
    )
    for (let i = 0; i < 5; i++) {
      const x = ((t * 0.035 + i * 317) % (w + 160)) - 80,
        y = 90 + i * 37
      const g = c.createLinearGradient(x - 62, y, x, y + 12)
      g.addColorStop(0, '#d6f4ff00')
      g.addColorStop(1, '#d6f4ffbc')
      c.strokeStyle = g
      c.beginPath()
      c.moveTo(x - 62, y)
      c.lineTo(x, y + 12)
      c.lineWidth = 1.6
      c.stroke()
      dot(c, x, y + 12, 2.2, '#e0f1ff')
    }
    box(c, 38, 96, 52, 46, 10, '#fff0b7')
    box(c, 38, 102, 52, 40, 10, '#ffd86a')
    for (let i = 0; i < 3; i++) box(c, 49, 112 + i * 7, 30 - i * 3, 3, 2, '#80532180')
    text(c, '便签', 64, 164, 16, 600, 'white', 'center')
    if (this.open) {
      const { x, y, width, height } = this.pane
      c.save()
      c.translate(x, y)
      c.shadowColor = 'rgba(1,12,34,.32)'
      c.shadowBlur = 48
      c.shadowOffsetY = 20
      box(c, 0, 0, width, height, 18, '#fcfdff')
      c.shadowColor = 'transparent'
      dot(c, 26, 26, 6, '#ff6c72')
      dot(c, 46, 26, 6, '#ffc955')
      dot(c, 66, 26, 6, '#2dd4a1')
      text(c, '跨屏便签', width / 2, 26, 16, 600, '#4c5c7a', 'center')
      box(c, 0, 52, width, 1, 0, '#e4e9f4')
      text(c, this.second ? '你好，第二块屏幕' : '试试远程操作', 28, 91, 26, 700, '#1b2b4c')
      text(c, '拖动标题栏移动窗口，直接输入文字或试试虚拟按键。', 28, 130, 17, 400, '#667696')
      box(c, 28, 159, width - 56, 96, 12, '#eff4fc')
      const value = this.value.slice(-44)
      const rows: string[] = ['']
      c.font = '500 21px ' + font
      for (const ch of value) {
        if (ch === '\n' || c.measureText(rows.at(-1)! + ch).width > width - 100) rows.push('')
        if (ch !== '\n') rows[rows.length - 1] += ch
      }
      rows
        .slice(-2)
        .forEach((line, i) =>
          text(
            c,
            line + (i === Math.min(1, rows.length - 1) && t % 1000 < 550 ? '│' : ''),
            44,
            189 + i * 34,
            21,
            500,
            '#2763da',
          ),
        )
      text(
        c,
        '按键  ' + (this.active.size ? [...this.active].join(' + ').slice(0, 14) : this.lastKey),
        28,
        294,
        16,
        600,
        '#35568d',
      )
      text(
        c,
        '点击  ' + this.count + '     滚轮  ' + Math.round(detent(this.wheel)),
        width - 28,
        294,
        16,
        500,
        '#5b6c8a',
        'right',
      )
      c.restore()
    }
    box(c, w / 2 - 180, h - 72, 360, 48, 24, '#ffffff25')
    text(c, '练习区  ·  操作仅作用于此模拟桌面', w / 2, h - 48, 17, 500, '#f6fbff', 'center')
    this.clicks = this.clicks.filter((item) => t - item.time < 500)
    for (const click of this.clicks) {
      c.beginPath()
      c.arc(click.x, click.y, 9 + (t - click.time) / 12, 0, TAU)
      c.strokeStyle = 'rgba(123,218,255,' + (1 - (t - click.time) / 500) + ')'
      c.lineWidth = 3
      c.stroke()
    }
    const { x, y } = this.cursor
    c.save()
    c.translate(x, y)
    c.beginPath()
    c.moveTo(0, 0)
    c.lineTo(3, 25)
    c.lineTo(9, 18)
    c.lineTo(16, 29)
    c.lineTo(21, 26)
    c.lineTo(14, 15)
    c.lineTo(24, 14)
    c.closePath()
    c.lineWidth = 2
    c.strokeStyle = 'white'
    c.fillStyle = this.down ? '#3b67fe' : '#142043'
    c.fill()
    c.stroke()
    c.restore()
  }
  source = async (selected: string) => {
    if (this.timer) clearInterval(this.timer)
    this.second = selected.endsWith('2')
    const w = this.second ? 1440 : 1280,
      h = this.second ? 900 : 720
    this.sky.width = this.canvas.width = w
    this.sky.height = this.canvas.height = h
    this.pane.x = this.second ? 445 : 260
    this.pane.y = this.second ? 230 : 164
    this.open = true
    drawSky(this.sky, this.second)
    this.render()
    this.timer = setInterval(this.render, 1000 / 24)
    const timer = this.timer
    const stream = this.canvas.captureStream(24)
    onHalt(stream, () => {
      clearInterval(timer)
      if (this.timer === timer) this.timer = undefined
    })
    return stream
  }
  handle = (m: RemoteInput) => {
    const w = this.canvas.width,
      h = this.canvas.height
    if ((m.t === 'move' || m.t === 'button') && m.x !== undefined && m.y !== undefined)
      this.cursor = { x: m.x * w, y: m.y * h }
    if (m.t === 'relative')
      this.cursor = { x: clamp(this.cursor.x + m.dx, 0, w), y: clamp(this.cursor.y + m.dy, 0, h) }
    const { x, y } = this.cursor
    if (this.drag) {
      this.pane.x = clamp(x - this.drag.dx, 0, w - this.pane.width)
      this.pane.y = clamp(y - this.drag.dy, 0, h - this.pane.height)
    }
    if (m.t === 'button') {
      this.down = m.down
      if (m.down) {
        this.count++
        this.clicks.push({ x, y, time: performance.now() })
        if (x > 25 && x < 105 && y > 78 && y < 185) this.open = true
        const dx = x - this.pane.x,
          dy = y - this.pane.y
        if (this.open && dx >= 0 && dx < this.pane.width && dy >= 0 && dy < 52) {
          if (dx < 40) this.open = false
          else this.drag = { dx, dy }
        }
      } else this.drag = undefined
    }
    if (m.t === 'wheel') this.wheel += m.dy
    if (m.t === 'text') this.value = (this.value + m.value).slice(-500)
    if (m.t === 'key') {
      if (!m.down) {
        this.active.delete(m.code)
        return
      }
      this.active.add(m.code)
      this.lastKey = m.code
      if (m.code === 'Enter') this.value += '\n'
      if (m.code === 'Backspace') this.value = this.value.slice(0, -1)
      if (m.code === 'Space') this.value += ' '
      if (/^(Key[A-Z]|Digit\d)$/.test(m.code)) {
        const ch = m.code.slice(-1)
        this.value +=
          this.active.has('ShiftLeft') || this.active.has('ShiftRight') ? ch : ch.toLowerCase()
      }
      this.value = this.value.slice(-500)
    }
    if (m.t === 'reset') {
      this.active.clear()
      this.down = false
      this.drag = undefined
    }
  }
  close() {
    clearInterval(this.timer)
  }
}
export class PracticeScreens {
  private desktops = new Map<string, PracticeDesktop>()
  private active?: PracticeDesktop
  source = async (id: string) => {
    let screen = this.desktops.get(id)
    if (!screen) {
      screen = new PracticeDesktop()
      this.desktops.set(id, screen)
    }
    this.active = screen
    return screen.source(id)
  }
  handle = (event: RemoteInput) => this.active?.handle(event)
  close() {
    for (const screen of this.desktops.values()) screen.close()
    this.desktops.clear()
  }
}
const detent = (v: number) => v / 120
export function practice(
  settings: Settings,
  notice: (message: string) => void,
  end: (reason: string) => void,
) {
  const desktop = new PracticeScreens()
  const info: StartInfo = {
    id: randomId(),
    mode: 'control',
    remoteName: '体验电脑',
    hostId: '100000001',
    route: 'demo',
    since: Date.now(),
    ice: [],
    selected: 'demo-1',
    paused: false,
    grid: true,
    grants: {
      control: true,
      files: true,
      clipboard: true,
      voice: false,
      record: true,
      systemAudio: false,
    },
    displays: [
      {
        id: 'demo-1',
        name: '模拟显示器 1',
        width: 1280,
        height: 720,
        primary: true,
        kind: 'screen',
        canInput: true,
      },
      {
        id: 'demo-2',
        name: '模拟显示器 2',
        width: 1440,
        height: 900,
        primary: false,
        kind: 'screen',
        canInput: true,
      },
    ],
  }
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const later = (fn: () => void, delay = 250) => {
    const t = setTimeout(() => {
      timers.delete(t)
      fn()
    }, delay)
    timers.add(t)
  }
  const receive = (m: DataMessage) => {
    if (m.t === 'chat')
      later(() => host.text('chat', '已收到「' + m.text.slice(0, 60) + '」。这是本机回环消息。'))
    if (m.t === 'clip') later(() => host.text('clip', m.text))
    if (m.t === 'file') later(() => void host.files.accept(m.file.id))
  }
  const change = (selected: string) => {
    const event = { type: 'state' as const, id: info.id, paused: false, selected, grants: info.grants }
    host.change(event)
    viewer.change(event)
  }
  const host: RemotePeer = new RemotePeer({
    role: 'host',
    settings,
    info,
    source: desktop.source,
    input: desktop.handle,
    signal: (m) => {
      void viewer.acceptSignal(m)
    },
    notice,
    stop: end,
    requestScreen: change,
    received: receive,
    destination: async () => ({ write: async () => {}, close: async () => undefined }),
    onFile: (row) =>
      later(() => host.text('chat', '已完成「' + row.name + '」的回环校验，体验端未写入磁盘。')),
  })
  const viewer: RemotePeer = new RemotePeer({
    role: 'viewer',
    settings,
    info,
    signal: (m) => {
      void host.acceptSignal(m)
    },
    notice,
    stop: end,
  })
  void viewer.start()
  void host.start()
  return {
    peer: viewer,
    dispose() {
      timers.forEach((t) => clearTimeout(t))
      host.close()
      viewer.close()
      desktop.close()
    },
  }
}
