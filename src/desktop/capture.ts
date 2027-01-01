import {
  desktopCapturer,
  screen,
  BrowserWindow,
  type DesktopCapturerSource,
  type Session,
} from 'electron'
import { randomUUID } from 'node:crypto'
import { GRID, type Display, type StartInfo } from '../shared/protocol'
import type { Bounds } from './input'
import { detectPath, readPaths } from './display-paths'
type CaptureTicket = {
  id: string
  source: Pick<DesktopCapturerSource, 'id' | 'name'>
  audio: boolean
  expires: number
  selected: string
  epoch?: number
}
export class Capture {
  private sources = new Map<string, DesktopCapturerSource>()
  private ticket?: CaptureTicket
  private enumeration = 0
  constructor(
    private simulate: boolean,
    private inputSupported: () => boolean,
    private current: () => StartInfo | undefined,
    private appFrameOnly = false,
    private inputExe?: string,
  ) {}
  private async windows() {
    const sources = await desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: 0, height: 0 },
      fetchWindowIcons: false,
    })
    const handles = new Set(
      BrowserWindow.getAllWindows()
        .filter((w) => !w.isDestroyed())
        .map((w) => w.getMediaSourceId().split(':')[1]),
    )
    return sources.filter((source) => {
      const [kind, handle, own] = source.id.split(':')
      return kind === 'window' && !!handle && own !== '1' && !handles.has(handle)
    })
  }
  async list(windows: boolean): Promise<Display[]> {
    const generation = ++this.enumeration
    if (this.simulate)
      return windows
        ? [
            '便签 · 模拟窗口',
            '项目进度 · 模拟窗口',
            '参考图 · 模拟窗口',
            '讨论 · 模拟窗口',
            '日历 · 模拟窗口',
            '未选文档 · 模拟窗口',
          ].map((name, i) => ({
            id: 'test-window' + (i ? i + 1 : ''),
            name,
            width: i === 1 ? 1440 : 1280,
            height: i === 1 ? 900 : 720,
            kind: 'window',
            primary: false,
            canInput: false,
          }))
        : [
            {
              id: 'test-1',
              width: 1280,
              height: 720,
              kind: 'screen',
              name: '模拟显示器 1',
              primary: true,
              canInput: true,
            },
            {
              id: 'test-2',
              width: 1440,
              height: 900,
              kind: 'screen',
              name: '模拟显示器 2',
              pathType: 'virtual',
              refreshHz: 60,
              primary: false,
              canInput: true,
            },
          ]
    const [data, paths] = await Promise.all([
      windows
        ? this.windows()
        : desktopCapturer.getSources({
            types: ['screen'],
            thumbnailSize: { width: 0, height: 0 },
            fetchWindowIcons: false,
          }),
      !windows && this.inputExe ? readPaths(this.inputExe).catch(() => []) : Promise.resolve([]),
    ])
    if (generation !== this.enumeration || this.current()) throw Error('共享范围已变化')
    this.sources.clear()
    if (windows)
      return data.map((source) => {
        const id = 'app:' + randomUUID()
        this.sources.set(id, source)
        const name =
          source.name
            .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ')
            .trim()
            .slice(0, 120) || '应用窗口'
        return { id, kind: 'window', name, primary: false, canInput: false, width: 1, height: 1 }
      })
    const primary = screen.getPrimaryDisplay()
    const all = screen.getAllDisplays()
    return data
      .filter((d) => d.id.startsWith('screen:'))
      .map((d, index) => {
        this.sources.set(d.id, d)
        const monitor =
          all.find((m) => String(m.id) === d.display_id) ||
          (!d.display_id && all.length === 1 ? primary : undefined)
        const bounds = monitor ? this.physical(monitor) : undefined
        const pathType = detectPath(paths, bounds)
        const label =
          pathType === 'virtual'
            ? '虚拟显示器'
            : pathType === 'indirect'
              ? '间接显示器'
              : pathType === 'mirror'
                ? '镜像显示器'
                : '显示器'
        const refreshHz = Math.round(monitor?.displayFrequency || 0)
        return {
          id: d.id,
          kind: 'screen' as const,
          ...(pathType ? { pathType } : {}),
          ...(refreshHz > 0 && refreshHz <= 1000 ? { refreshHz } : {}),
          name: (label + ' ' + (index + 1) + (monitor?.label ? ' · ' + monitor.label : '')).slice(
            0,
            120,
          ),
          primary: monitor?.id === primary.id,
          canInput: !!monitor && this.inputSupported(),
          ...(process.platform === 'linux' ? { textInput: false } : {}),
          width: bounds?.width || 1,
          height: bounds?.height || 1,
        }
      })
      .sort((a, b) => Number(b.primary) - Number(a.primary))
  }
  private physical(display: Electron.Display) {
    return process.platform === 'win32' ? screen.dipToScreenRect(null, display.bounds) : display.bounds
  }
  monitor(id: string) {
    const src = this.sources.get(id)
    if (!src?.id.startsWith('screen:')) return
    const all = screen.getAllDisplays()
    return (
      all.find((m) => String(m.id) === src.display_id) ||
      (!src.display_id && all.length === 1 ? all[0] : undefined)
    )
  }
  bounds(id: string): Bounds | undefined {
    if (this.simulate) return { x: 0, y: 0, width: 1280, height: 720 }
    const target = this.monitor(id)
    if (target) return this.physical(target)
  }
  async arm(id: string, display: string, audio: boolean) {
    const active = this.current(),
      source = this.appFrameOnly
        ? { id: display, name: 'Isolated renderer' }
        : this.sources.get(display)
    if (
      !source ||
      !active ||
      active.id !== id ||
      active.paused ||
      active.mode === 'files' ||
      !active.displays.some((d) => d.id === display && d.kind !== 'board') ||
      (active.selected !== display && !(active.selected === GRID && active.grid))
    )
      throw Error('未获授权或显示器已断开')
    const { selected, epoch } = active
    if (!this.simulate && source.id.startsWith('window:')) {
      // Re-check both the native id and the title before a new capture.
      // Reject a mismatch. Never substitute a monitor or another source.
      const listing = await this.windows()
      const fresh = listing.find((item) => item.id === source.id && item.name === source.name)
      if (!fresh) throw Error('原窗口已关闭、改名或不可用，请重新选择后共享')
      const now = this.current()
      if (
        !now ||
        now.id !== id ||
        now.paused ||
        now.selected !== selected ||
        now.epoch !== epoch ||
        this.sources.get(display) !== source
      )
        throw Error('当前共享范围已变化')
      this.ticket = { id, source: fresh, selected, epoch, audio: false, expires: Date.now() + 5000 }
      return
    }
    this.ticket = {
      id,
      source,
      selected,
      epoch,
      audio: audio && active.grants.systemAudio && process.platform === 'win32',
      expires: Date.now() + 5000,
    }
  }
  clear() {
    this.enumeration++
    this.ticket = undefined
    this.sources.clear()
  }
  install(session: Session, win: BrowserWindow, mute: () => boolean) {
    session.setDisplayMediaRequestHandler((request, callback) => {
      const ticket = this.ticket,
        active = this.current()
      this.ticket = undefined
      if (
        !ticket ||
        win.isDestroyed() ||
        request.frame !== win.webContents.mainFrame ||
        ticket.expires < Date.now() ||
        !active ||
        active.paused ||
        active.id !== ticket.id ||
        active.selected !== ticket.selected ||
        active.epoch !== ticket.epoch
      )
        return callback(null)
      // Tests can capture only their own isolated Chromium frame. No OS monitor or audio source is enumerated.
      if (this.simulate) return callback(this.appFrameOnly ? { video: request.frame } : null)
      const audio =
        request.audioRequested && ticket.audio && active.grants.systemAudio
          ? mute()
            ? 'loopbackWithMute'
            : 'loopback'
          : undefined
      callback({ video: ticket.source, audio })
    })
  }
}
