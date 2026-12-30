import { boardDisplays, boardSize, imageShape, type BoardPage } from '../shared/board'
import { onHalt, type CaptureProvider } from './media'
import type { Display } from '../shared/protocol'
import { regionBounds, type SourceRegion } from './region'

// A page is reachable only through its current approved live stream. The
// decoder and PNG transfer never get access to the user's original file.
const approvedPages = new WeakMap<MediaStream, () => { canvas: HTMLCanvasElement; image: Blob }>()
export async function pagePng(stream: MediaStream, selection?: SourceRegion) {
  const current = approvedPages.get(stream)
  if (!current) return
  const { canvas, image } = current()
  if (!selection) return image
  const r = regionBounds(canvas.width, canvas.height, selection)
  const part = surface(r.width, r.height)
  try {
    part.ctx.drawImage(canvas, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height)
    return await encodePage(part.canvas)
  } finally {
    part.canvas.width = part.canvas.height = 1
  }
}

export type Material = { kind: 'photo' | 'note'; page: BoardPage; image: Blob; url: string }
export type Tone = 'paper' | 'night' | 'mint'
const cases: Record<Tone, readonly string[]> = {
  paper: ['#fbf8f1', '#282e3c', '#4c60c9', '#d9d9e0'],
  night: ['#112640', '#fcfcff', '#7ac9fc', '#435570'],
  mint: ['#e3f6ed', '#133c33', '#178060', '#a0d1bd'],
}
function surface(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw Error('暂时无法创建画面')
  return { canvas, ctx }
}

export function noteCanvas(heading: string, body: string, tone: Tone) {
  const { canvas, ctx } = surface(1800, 1200)
  const [base, ink, accent, line] = cases[tone]
  ctx.fillStyle = base
  ctx.fillRect(0, 0, 1800, 1200)
  const font = '"Segoe UI Variable","Microsoft YaHei UI","PingFang SC","Noto Sans CJK SC",sans-serif'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = accent
  ctx.beginPath()
  ctx.roundRect(110, 87, 14, 64, 7)
  ctx.fill()
  ctx.font = 'bold 62px ' + font
  const title = heading.trim() || '随手记'
  if (ctx.measureText(title).width > 1510) throw Error('标题太长，请精简后再试')
  ctx.fillStyle = ink
  ctx.fillText(title, 159, 118)
  ctx.fillStyle = line
  ctx.fillRect(110, 194, 1580, 2)
  ctx.font = '44px ' + font
  const lines = ['']
  for (const ch of body.trim().replace(/\r\n?/g, '\n').replace(/\t/g, '    ')) {
    if (ch === '\n' || ctx.measureText(lines.at(-1) + ch).width > 1580) lines.push('')
    if (ch !== '\n') lines[lines.length - 1] += ch
    if (lines.length > 13) throw Error('内容超过一页，请分成多张便签')
  }
  ctx.fillStyle = ink
  for (const [i, text] of lines.entries()) ctx.fillText(text, 112, 269 + i * 66)
  ctx.fillStyle = line
  ctx.fillRect(110, 1121, 1580, 2)
  ctx.fillStyle = accent
  ctx.font = '600 24px ' + font
  ctx.fillText('星渡远程   /   资料副屏', 112, 1159)
  return canvas
}

export async function imageCanvas(file: File) {
  if (file.size > 32 * 1024 * 1024) throw Error('单张图片请控制在 32 MiB 以内')
  const header = imageShape(new Uint8Array(await file.slice(0, 1024 * 1024).arrayBuffer()))
  const bitmap = await createImageBitmap(file.slice(0, file.size, header.mime))
  try {
    if (bitmap.width * bitmap.height !== header.width * header.height) throw Error('图片尺寸不一致')
    const { width, height } = boardSize(bitmap.width, bitmap.height)
    const { canvas, ctx } = surface(width, height)
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, 0, 0, width, height)
    return canvas
  } finally {
    bitmap.close()
  }
}
export function encodePage(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((ok, fail) =>
    canvas.toBlob((blob) => (blob?.size ? ok(blob) : fail(Error('页面生成失败'))), 'image/png'),
  )
}
class Board {
  private items: readonly Material[] = []
  draft?: { title: string; text: string; tone: Tone }
  private subscribers = new Set<() => void>()
  private version = 0
  subscribe = (fn: () => void) => {
    this.subscribers.add(fn)
    return () => {
      this.subscribers.delete(fn)
    }
  }
  snapshot = () => this.items
  private refresh(next: readonly Material[]) {
    this.version++
    this.items = next
    this.subscribers.forEach((fn) => fn())
  }
  async add(
    sources: (() => Promise<HTMLCanvasElement> | HTMLCanvasElement)[],
    kind: Material['kind'],
    valid: () => boolean,
  ) {
    if (!sources.length || this.items.length + sources.length > 4) throw Error('最多准备 4 页资料')
    const version = this.version
    const batch: { image: Blob; page: BoardPage }[] = []
    let bytes = this.items.reduce((n, p) => n + p.image.size, 0)
    for (const make of sources) {
      if (!valid() || version !== this.version) return false
      const canvas = await make()
      try {
        if (!valid() || version !== this.version) return false
        const page = {
          id: 'board:' + crypto.randomUUID().replaceAll('-', ''),
          width: canvas.width,
          height: canvas.height,
        }
        boardDisplays([page])
        const image = await encodePage(canvas)
        bytes += image.size
        if (bytes > 80 * 1024 * 1024) throw Error('处理后的资料合计超过 80 MiB，请减少图片')
        batch.push({ image, page })
      } finally {
        canvas.width = canvas.height = 1
      }
    }
    if (!valid() || version !== this.version) return false
    this.refresh([
      ...this.items,
      ...batch.map((m) => ({ ...m, kind, url: URL.createObjectURL(m.image) })),
    ])
    return true
  }
  move(id: string, by: 1 | -1) {
    const next = [...this.items]
    const index = next.findIndex((m) => m.page.id === id)
    if (index < 0 || !next[index + by]) return
    const a = next[index]
    next[index] = next[index + by]
    next[index + by] = a
    this.refresh(next)
  }
  keep(ids: string[]) {
    const wanted = new Set(ids)
    this.refresh(
      this.items.filter((item) => {
        if (wanted.has(item.page.id)) return true
        URL.revokeObjectURL(item.url)
        return false
      }),
    )
  }
  clear = () => {
    this.draft = undefined
    this.keep([])
  }
  source(displays: Display[]): CaptureProvider {
    if (displays.some((d) => d.kind !== 'board' || d.canInput)) throw Error('资料页不可与桌面混用')
    const approved = boardDisplays(displays.map(({ id, width, height }) => ({ id, width, height })))
    this.draft = undefined
    this.keep(approved.map((d) => d.id))
    const version = this.version
    return async (id, audio) => {
      const item = this.items.find((m) => m.page.id === id)
      const display = approved.find((d) => d.id === id)
      if (
        version !== this.version ||
        audio ||
        !item ||
        !display ||
        item.page.width !== display.width ||
        item.page.height !== display.height
      )
        throw Error('资料页已失效，请重新选择')
      const bitmap = await createImageBitmap(item.image)
      try {
        if (version !== this.version) throw Error('共享已结束')
        const { canvas, ctx } = surface(display.width, display.height)
        ctx.drawImage(bitmap, 0, 0)
        const stream = canvas.captureStream(3)
        // The picture is static. Repaint a tiny identical patch to supply a
        // fresh frame to a late subscriber without redrawing the full page.
        const tick = () => {
          if (version === this.version) ctx.drawImage(canvas, 0, 0, 2, 2, 0, 0, 2, 2)
        }
        const timer = setInterval(tick, 600)
        approvedPages.set(stream, () => {
          if (version !== this.version) throw Error('资料页已失效')
          return { canvas, image: item.image }
        })
        onHalt(stream, () => {
          approvedPages.delete(stream)
          clearInterval(timer)
          canvas.width = canvas.height = 1
        })
        tick()
        return stream
      } finally {
        bitmap.close()
      }
    }
  }
}
export const board = new Board()
