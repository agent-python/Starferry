import { GRID, canCombine } from '../shared/protocol'
import type { RemotePeer } from './peer'
import { randomId } from './transfer'
type Tile = {
  key: string
  slot: number
  bus: BroadcastChannel
  session: string
  ready: boolean
  start: number
  last: number
  sent: number
  seq: number
  requested: boolean
  frame: number
  invalid: boolean
  waiting: boolean
}
type Options = {
  video: () => HTMLVideoElement | null
  notice: (message: string) => void
  change: (slots: number[]) => void
}

export function tileRegion(width: number, height: number, count: number, slot: number) {
  if (
    ![width, height, count, slot].every(Number.isSafeInteger) ||
    count < 2 ||
    count > 4 ||
    slot < 0 ||
    slot >= count
  )
    return
  const rows = Math.ceil(count / 2)
  if (width < 8 || height < 8 || Math.abs(width / height - 32 / (9 * rows)) > 0.1) return
  const w = Math.floor(width / 2),
    h = Math.floor(height / rows)
  return { left: (slot % 2) * w, top: Math.floor(slot / 2) * h, width: w, height: h }
}

/** Local-only fanout. Never open a second signaling/media connection. */
export class DetachedDisplays {
  private entries = new Map<number, Tile>()
  private timer?: ReturnType<typeof setInterval>
  constructor(
    private peer: RemotePeer,
    private opt: Options,
  ) {}
  private allowed() {
    const { info, phase } = this.peer.snapshot()
    return (
      this.peer.role === 'viewer' &&
      phase === 'ready' &&
      !info.paused &&
      !info.recoveringUntil &&
      info.grid &&
      info.selected === GRID &&
      canCombine(info.displays)
    )
  }
  bind() {
    const off = this.peer.subscribe(() => {
      if (this.entries.size && !this.allowed()) this.clear()
    })
    const close = () => this.clear()
    window.addEventListener('pagehide', close)
    return () => {
      off()
      window.removeEventListener('pagehide', close)
      this.clear()
    }
  }
  private refresh() {
    if (this.entries.size && !this.timer) this.timer = setInterval(() => this.tick(), 64)
    if (!this.entries.size) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    this.opt.change([...this.entries.keys()])
  }
  private close(tile: Tile, warn?: string) {
    if (tile.invalid) return
    tile.invalid = true
    tile.bus.postMessage({ type: 'end' })
    tile.bus.close()
    this.entries.delete(tile.slot)
    void window.star?.split(tile.session, tile.slot, tile.key, false).catch(() => {})
    this.refresh()
    if (warn) this.opt.notice(warn)
  }
  clear() {
    for (const item of this.entries.values()) this.close(item)
  }
  toggle(slot: number) {
    const existing = this.entries.get(slot)
    if (existing) {
      this.close(existing)
      return
    }
    const { displays, route, id } = this.peer.snapshot().info
    if (!this.allowed() || !displays[slot]) return
    if (!('BroadcastChannel' in window) || typeof createImageBitmap !== 'function')
      return this.opt.notice('此环境不支持分窗预览')
    const key = randomId()
    const bus = new BroadcastChannel('star-screen-' + key)
    const tile: Tile = {
      key,
      bus,
      slot,
      session: route === 'demo' ? 'demo' : id,
      ready: false,
      start: performance.now(),
      sent: 0,
      last: 0,
      seq: 0,
      requested: true,
      frame: -1,
      invalid: false,
      waiting: false,
    }
    this.entries.set(slot, tile)
    this.refresh()
    bus.onmessage = ({ data }) => {
      if (tile.invalid || !data) return
      if (!this.allowed() || data.type === 'closed') {
        this.close(tile)
        return
      }
      if (data.type === 'ready' && !tile.ready) {
        tile.ready = true
        tile.bus.postMessage({ type: 'title', name: displays[slot].name })
      }
      if (data.type === 'request') tile.requested = true
      if (data.type === 'drawn' && data.seq === tile.seq) tile.waiting = false
    }
    bus.onmessageerror = () => this.close(tile, '分窗已停止，请尝试使用主窗口或画中画')
    if (window.star)
      void window.star
        .split(tile.session, slot, key, true)
        .catch(() => this.close(tile, '分窗无法打开，请检查当前共享状态'))
    else {
      try {
        window.open('./screen.html#' + key, '_blank', 'popup,noopener,noreferrer,width=760,height=476')
      } catch {
        this.close(tile, '请允许本页面打开分窗')
      }
    }
  }
  private tick() {
    if (!this.allowed()) {
      this.clear()
      return
    }
    const video = this.opt.video()
    const now = performance.now()
    for (const tile of this.entries.values()) {
      if (!tile.ready) {
        if (now - tile.start > 6000) this.close(tile, '无法打开分窗，请检查浏览器的弹窗权限')
        continue
      }
      if (tile.waiting) {
        if (now - tile.sent > 6000) this.close(tile, '分窗已停止响应')
        continue
      }
      if (!video || video.readyState < 2 || video.paused || !video.videoWidth) continue
      const frame =
        video.getVideoPlaybackQuality?.().totalVideoFrames ?? Math.floor(video.currentTime * 24)
      if (frame !== tile.frame || tile.requested) {
        const region = tileRegion(
          video.videoWidth,
          video.videoHeight,
          this.peer.snapshot().info.displays.length,
          tile.slot,
        )
        if (!region) continue
        tile.frame = frame
        tile.requested = false
        tile.sent = now
        tile.waiting = true
        tile.seq++
        void this.draw(tile, video, region)
      } else if (now - tile.last >= 1000) {
        tile.bus.postMessage({ type: 'alive' })
        tile.last = now
      }
    }
  }
  private async draw(
    tile: Tile,
    video: HTMLVideoElement,
    region: NonNullable<ReturnType<typeof tileRegion>>,
  ) {
    let image: ImageBitmap | undefined
    try {
      const { left, top, width, height } = region
      image = await createImageBitmap(video, left, top, width, height, {
        resizeWidth: Math.min(960, width),
        resizeHeight: Math.min(540, height),
      })
      if (tile.invalid || !this.allowed()) return
      tile.bus.postMessage({ type: 'frame', image, seq: tile.seq })
    } catch {
      this.close(tile, '当前环境无法分窗解码，请使用合并预览')
    } finally {
      image?.close()
    }
  }
}
