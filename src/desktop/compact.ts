import { screen, type BrowserWindow, type Rectangle } from 'electron'
import { compactBounds, compactMin, visibleBounds } from '../shared/compact'

type Saved = {
  session: string
  bounds: Rectangle
  content: Rectangle
  minimum: number[]
  maximized: boolean
  top: boolean
  maximizable: boolean
}
// Keep the same renderer, RTC connection and media track. The main process
// remembers each setting it changed even if the peer leaves unexpectedly.
export class CompactWindow {
  private saved?: Saved
  constructor(private win: BrowserWindow) {}
  get active() {
    return !!this.saved
  }
  enter(session: string, ratio: number) {
    const w = this.win
    if (this.saved || w.isFullScreen() || w.isMinimized() || w.isDestroyed())
      throw Error('请先还原到普通窗口')
    const area = screen.getDisplayMatching(w.getBounds()).workArea
    if (area.width < compactMin[0] || area.height < compactMin[1]) throw Error('可用显示区域太小')
    const bounds = compactBounds(area, ratio)
    this.saved = {
      session,
      bounds: w.getNormalBounds(),
      content: w.getContentBounds(),
      minimum: w.getMinimumSize(),
      maximized: w.isMaximized(),
      top: w.isAlwaysOnTop(),
      maximizable: w.isMaximizable(),
    }
    try {
      if (this.saved.maximized) w.unmaximize()
      if (process.platform !== 'linux') w.setMaximizable(false)
      w.setMinimumSize(...compactMin)
      w.setBounds(bounds)
      w.setAlwaysOnTop(true, 'floating')
    } catch (e) {
      this.restore()
      throw e
    }
  }
  restore(session?: string) {
    const saved = this.saved,
      w = this.win
    if (!saved || (session !== undefined && session !== saved.session)) return
    this.saved = undefined
    if (w.isDestroyed()) return
    if (w.isMaximized()) w.unmaximize()
    w.setAlwaysOnTop(saved.top)
    if (process.platform !== 'linux') w.setMaximizable(saved.maximizable)
    w.setMinimumSize(saved.minimum[0], saved.minimum[1])
    const area = screen.getDisplayMatching(saved.bounds).workArea
    const target = visibleBounds(saved.bounds, area)
    w.setBounds(target)
    // On Windows, a frameless window can report a DIP that includes a
    // fractional non-client edge on either side. Passing that reported size
    // straight back to setBounds can enlarge it on every compact cycle.
    if (
      process.platform === 'win32' &&
      !saved.maximized &&
      screen.getDisplayMatching(target).scaleFactor !== 1
    ) {
      const keys = ['x', 'y', 'width', 'height'] as const
      const best = { ...target },
        trial = { ...target }
      const distance = { x: Infinity, y: Infinity, width: Infinity, height: Infinity }
      for (let i = 0; i < 3; i++) {
        const seen = w.getBounds(),
          inner = w.getContentBounds()
        let changed = false
        for (const key of keys) {
          const size = key === 'width' || key === 'height'
          const diff = target[key] - seen[key]
          const detail = size && target[key] === saved.bounds[key] ? saved.content[key] - inner[key] : 0
          const score = Math.abs(diff) * 10 + Math.min(4, Math.abs(detail))
          if (score < distance[key]) {
            best[key] = trial[key]
            distance[key] = score
          }
          const offset = diff || detail
          if (i < 2 && offset && Math.abs(offset) <= 3) {
            trial[key] += offset
            changed = true
          }
        }
        if (!changed) break
        w.setBounds(trial)
      }
      if (keys.some((k) => trial[k] !== best[k])) w.setBounds(best)
    }
    if (saved.maximized) w.maximize()
  }
  checkPosition() {
    if (!this.saved || this.win.isDestroyed() || this.win.isMinimized()) return
    const bounds = this.win.getBounds()
    this.win.setBounds(visibleBounds(bounds, screen.getDisplayMatching(bounds).workArea))
  }
}
