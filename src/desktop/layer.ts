import { BrowserWindow, globalShortcut, dialog } from 'electron'
import { release } from 'node:os'
import { join } from 'node:path'
import { drawing, type LayerMode, type StartInfo } from '../shared/protocol'
import type { Capture } from './capture'
import { coverOptions } from '../shared/config'

type Context = {
  main: BrowserWindow
  source: Capture
  local: string
  simulate: boolean
  active: () => StartInfo | undefined
  canStop: () => boolean
  change: () => void
  notice: (text: string) => void
}
const restoreKey = 'CommandOrControl+Shift+F11'
type Layer = {
  window: BrowserWindow
  mode: Exclude<LayerMode, 'off'>
  id: string
  epoch: number | undefined
  selected: string
}
export class LocalLayer {
  private current?: Layer
  private reserved = false
  private restore?: ReturnType<typeof setTimeout>
  private revision = 0
  private burst = 0
  private began = 0
  constructor(private ctx: Context) {}
  get mode(): LayerMode {
    return this.current?.mode || 'off'
  }
  private matches(layer: Layer) {
    const active = this.ctx.active()
    return (
      !!active &&
      !active.paused &&
      active.id === layer.id &&
      active.epoch === layer.epoch &&
      active.selected === layer.selected
    )
  }
  sync() {
    if (this.current && !this.matches(this.current)) this.close(false)
  }
  close(notify = true) {
    this.revision++
    clearTimeout(this.restore)
    this.restore = undefined
    const old = this.current
    this.current = undefined
    if (this.reserved) {
      globalShortcut.unregister(restoreKey)
      this.reserved = false
    }
    if (old && !old.window.isDestroyed()) old.window.destroy()
    if (old && notify) this.ctx.change()
  }
  async set(id: string, mode: LayerMode, options?: unknown, signal?: AbortSignal) {
    const { main, local, source, simulate } = this.ctx
    const active = this.ctx.active()
    if (!active || active.id !== id) throw Error('会话已结束')
    if (mode === 'off') {
      this.close()
      return
    }
    if (
      !['blue', 'dark', 'sea', 'violet', 'ink'].includes(mode) ||
      active.paused ||
      !active.displays.some((d) => d.id === active.selected && d.kind === 'screen')
    )
      throw Error('仅在共享完整显示器时可用')
    if (!simulate) {
      if (process.platform !== 'win32' || Number(release().split('.')[2]) < 19041)
        throw Error('此功能需要 Windows 10 2004 或更新版本')
      if (!this.ctx.canStop()) throw Error('紧急停止快捷键不可用，本机遮挡暂不可用')
      if (!main.isFocused()) throw Error('请先切回星渡主窗口')
    }
    const selection = active.selected,
      epoch = active.epoch
    const projection = mode === 'ink'
    const config = coverOptions.safeParse(
      options === undefined || projection ? { note: '', minutes: 0 } : options,
    )
    if (!config.success) throw Error('请检查本机留言或恢复时间')
    const { note, minutes } = config.data
    this.close()
    const revision = this.revision
    if (!simulate) {
      const choice = await dialog.showMessageBox(main, {
        type: 'question',
        title: projection ? '显示桌面标注' : '隐私屏 · 遮挡当前显示器',
        ...(signal ? { signal } : {}),
        message: projection ? '在本机桌面上显示会话标注' : '在本机显示共享提示，遮挡当前屏幕',
        detail: projection
          ? '双方画出的笔迹会在桌面上显示 12 秒，不会阻挡点击。按 Ctrl + Shift + F11 关闭桌面标注。'
          : '仅遮挡本机当前共享屏幕。对方仍可查看授权内容。本机输入仍有效，请勿盲目操作。全屏程序、系统提示或部分采集方式可能影响效果。按 Ctrl + Shift + F11 取消遮挡，按 Ctrl + Shift + F12 结束共享。' +
            (minutes ? '本机将在 ' + minutes + ' 分钟后恢复显示，会话继续。' : ''),
        buttons: ['取消', projection ? '显示标注' : '遮挡当前屏幕'],
        cancelId: 0,
        defaultId: 0,
      })
      if (choice.response !== 1) return
    }
    if (
      signal?.aborted ||
      revision !== this.revision ||
      active !== this.ctx.active() ||
      active.epoch !== epoch ||
      active.paused ||
      active.selected !== selection
    )
      throw Error('共享状态已改变，请重新选择')
    const bounds = simulate
      ? { x: 0, y: 0, width: 1000, height: 640 }
      : source.monitor(selection)?.bounds
    if (!bounds) throw Error('未找到对应的本机屏幕')
    if (!simulate) {
      this.reserved = globalShortcut.register(restoreKey, () => this.close())
      if (!this.reserved) throw Error('恢复显示快捷键已被占用，未启用此功能')
    }
    try {
      const win = new BrowserWindow({
        ...bounds,
        show: false,
        title: '星渡本机提示',
        frame: false,
        focusable: false,
        alwaysOnTop: true,
        transparent: projection,
        backgroundColor: projection ? '#00000000' : '#0b101a',
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        hasShadow: false,
        skipTaskbar: true,
        enableLargerThanScreen: true,
        webPreferences: {
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          devTools: false,
          backgroundThrottling: false,
          preload: join(__dirname, 'layer-preload.cjs'),
          additionalArguments: ['--star-layer=' + mode],
        },
      })
      const layer: Layer = { id, epoch, selected: selection, mode, window: win }
      this.current = layer
      win.setIgnoreMouseEvents(true)
      win.setAlwaysOnTop(true, 'floating')
      if (!simulate) {
        win.setContentProtection(true)
        if (!win.isContentProtected()) throw Error('系统未能启用屏幕遮挡，已恢复显示')
      }
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('will-navigate', (e) => e.preventDefault())
      const lost = () => {
        if (this.current !== layer) return
        this.close()
        this.ctx.notice('本机提示窗口已关闭')
      }
      win.webContents.on('render-process-gone', lost)
      win.on('unresponsive', lost)
      win.on('closed', lost)
      await win.loadURL(local + 'layer.html')
      if (this.current !== layer) return
      if (signal?.aborted || !this.matches(layer)) {
        this.close()
        return
      }
      if (!projection) {
        const duration = minutes * 60_000
        win.webContents.send('local-note', { note, until: duration ? Date.now() + duration : 0 })
        if (duration)
          this.restore = setTimeout(() => {
            if (this.current !== layer) return
            this.close()
            this.ctx.notice('已按设置恢复本机显示，共享仍在继续')
          }, duration)
      }
      if (!simulate) {
        win.setBounds(bounds)
        win.showInactive()
      }
      this.ctx.change()
    } catch (e) {
      if (revision === this.revision) this.close()
      throw e
    }
  }
  mark(id: string, value: unknown) {
    const layer = this.current
    if (
      !layer ||
      layer.id !== id ||
      layer.mode !== 'ink' ||
      !this.matches(layer) ||
      layer.window.isDestroyed()
    )
      return
    const now = Date.now()
    if (now - this.began > 1000) {
      this.burst = 0
      this.began = now
    }
    if (value === null) {
      layer.window.webContents.send('stroke', null)
      return
    }
    if (++this.burst > 24) return
    const parsed = drawing.safeParse(value)
    if (parsed.success) layer.window.webContents.send('stroke', parsed.data)
  }
}
