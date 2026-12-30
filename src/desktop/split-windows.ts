import { BrowserWindow, type WebContents } from 'electron'
import { canCombine, GRID, type StartInfo } from '../shared/protocol'

type Options = {
  local: string
  icon: string
  hidden: boolean
  current: () => StartInfo | undefined
  idle: () => boolean
}
type WindowRef = { window: BrowserWindow; session: string; slot: number; key: string }

/** Separate local viewers get no preload, no IPC bridge and no access to capture.
 * Each window can only receive a cropped video tile on its own ephemeral channel. */
export class SplitWindows {
  private windows = new Map<string, WindowRef>()
  constructor(private options: Options) {}
  has(contents: WebContents) {
    return [...this.windows.values()].some(
      (item) => !item.window.isDestroyed() && item.window.webContents === contents,
    )
  }
  private allowed(session: string, slot: number) {
    if (session === 'demo') return this.options.idle() && slot >= 0 && slot < 2
    const current = this.options.current()
    return (
      !!current &&
      current.id === session &&
      !current.paused &&
      !current.recoveringUntil &&
      current.grid &&
      current.selected === GRID &&
      canCombine(current.displays) &&
      slot >= 0 &&
      slot < current.displays.length
    )
  }
  sync() {
    for (const item of this.windows.values()) {
      if (!this.allowed(item.session, item.slot)) this.close(item.key)
    }
  }
  clear() {
    for (const key of this.windows.keys()) this.close(key)
  }
  private close(key: string) {
    const item = this.windows.get(key)
    if (!item) return
    this.windows.delete(key)
    if (!item.window.isDestroyed()) item.window.destroy()
  }
  async configure(session: string, slot: number, key: string, show: boolean) {
    if (
      typeof key !== 'string' ||
      !/^[a-f0-9]{32}$/.test(key) ||
      typeof session !== 'string' ||
      !Number.isInteger(slot) ||
      typeof show !== 'boolean'
    )
      throw Error('分窗参数无效')
    if (!show) {
      this.close(key)
      return
    }
    this.sync()
    if (!this.allowed(session, slot)) throw Error('请先在获准的会话中选择合并预览')
    if (
      this.windows.has(key) ||
      this.windows.size >= 4 ||
      [...this.windows.values()].some((w) => w.slot === slot)
    )
      throw Error('该屏幕已在分窗中显示')
    const popup = new BrowserWindow({
      width: 744,
      height: 486,
      minWidth: 340,
      minHeight: 226,
      show: false,
      autoHideMenuBar: true,
      title: '星渡远程 · 分窗预览',
      icon: this.options.icon,
      backgroundColor: '#090f1c',
      webPreferences: {
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        devTools: false,
        webSecurity: true,
        webviewTag: false,
        backgroundThrottling: false,
        navigateOnDragDrop: false,
      },
    })
    this.windows.set(key, { window: popup, session, slot, key })
    popup.setMenu(null)
    popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    popup.webContents.on('will-navigate', (e) => e.preventDefault())
    popup.webContents.on('render-process-gone', () => this.close(key))
    popup.on('closed', () => {
      if (this.windows.get(key)?.window === popup) this.windows.delete(key)
    })
    popup.on('unresponsive', () => this.close(key))
    try {
      await popup.loadURL(this.options.local + 'screen.html#' + key)
      if (!this.allowed(session, slot)) return this.close(key)
      if (!this.options.hidden && !popup.isDestroyed()) popup.showInactive()
    } catch {
      if (popup.isDestroyed()) return
      this.close(key)
      throw Error('分窗页面无法加载')
    }
  }
}
