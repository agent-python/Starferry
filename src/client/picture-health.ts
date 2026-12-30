// RTP media and the ordered control channel may fail independently. A static
// desktop is valid. Only a growing, fresh source counter can establish a stall.
export type PictureSample = {
  at: number
  sent: number
  decoded: number
  epoch: number
}

export class RtcPictureWatch {
  private previous?: PictureSample
  private updates = 0
  private lastChange = 0
  private since = 0
  private startFrames = 0
  reset() {
    this.previous = undefined
    this.updates = 0
  }
  observe(sample?: PictureSample) {
    if (
      !sample ||
      !Number.isSafeInteger(sample.sent) ||
      sample.sent < 0 ||
      !Number.isSafeInteger(sample.decoded) ||
      sample.decoded < 0 ||
      !Number.isFinite(sample.at) ||
      !Number.isSafeInteger(sample.epoch) ||
      sample.epoch < 1
    ) {
      this.reset()
      return false
    }
    const old = this.previous
    this.previous = { ...sample }
    if (
      !old ||
      sample.epoch !== old.epoch ||
      sample.at <= old.at ||
      sample.at - old.at > 2400 ||
      sample.sent < old.sent ||
      sample.decoded !== old.decoded ||
      sample.at - this.lastChange > 2450
    ) {
      this.lastChange = this.since = sample.at
      this.startFrames = sample.sent
      this.updates = 0
      return false
    }
    if (sample.sent === old.sent) return false
    this.lastChange = sample.at
    return ++this.updates >= 4 && sample.sent - this.startFrames >= 8 && sample.at - this.since >= 3700
  }
}

export const pictureEvents = {
  'rtc-video': '电脑在发送新画面，接收端解码帧数没有增加。正在切换兼容通道',
  'rtc-player': '视频已经解码，播放器没有刷新。正在切换兼容通道',
  'path-failed': '兼容通道未响应，保留原连接',
  'path-ready': '已在兼容通道收到新画面',
  reconnect: '控制通道暂时中断，已停止远程输入',
  resumed: '控制通道已重新连通',
  refresh: '控制通道在线，画面未更新，已请求新帧',
  player: '视频已经解码，播放器没有刷新。正在尝试直接显示',
  vp8: 'H.264 解码没有响应，正在切换为 VP8',
  jpeg: '视频解码没有响应，正在切换为兼容图片',
  fresh: '画面已恢复',
} as const
export type PictureEvent = keyof typeof pictureEvents
export type PictureIncident = { event: PictureEvent; elapsedMs: number }
export class PictureHistory {
  // Session-relative time only. No host name, peer address, PIN, media or application text.
  private entries: PictureIncident[] = []
  private wantPaint?: 'path-ready' | 'fresh'
  constructor(
    private clock = () => performance.now(),
    private start = clock(),
  ) {}
  note(event: PictureEvent) {
    if (!Object.hasOwn(pictureEvents, event)) return
    const elapsedMs = Math.max(0, Math.round(this.clock() - this.start))
    if (this.entries.at(-1)?.event !== event) {
      this.entries.push({ event, elapsedMs })
      if (this.entries.length > 24) this.entries.shift()
    }
    if (event === 'rtc-video' || event === 'rtc-player') this.wantPaint = 'path-ready'
    if (event === 'path-failed') this.wantPaint = undefined
    if (event === 'player' || event === 'vp8' || event === 'jpeg' || event === 'refresh')
      this.wantPaint ??= 'fresh'
  }
  painted() {
    if (this.wantPaint) this.note(this.wantPaint)
    this.wantPaint = undefined
  }
  get list(): readonly PictureIncident[] {
    return this.entries
  }
}

export function pictureReport(events: readonly PictureIncident[]) {
  return events
    .slice(-24)
    .filter(
      (e) =>
        typeof e?.event === 'string' &&
        Object.hasOwn(pictureEvents, e.event) &&
        Number.isSafeInteger(e.elapsedMs) &&
        e.elapsedMs >= 0,
    )
    .map((e) => ({ event: e.event, elapsedMs: e.elapsedMs }))
}
export function pictureTime(ms: number) {
  const seconds = Math.floor(ms / 1000)
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}
