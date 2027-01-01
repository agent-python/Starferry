import { dialog, screen, type BrowserWindow } from 'electron'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import {
  approvalLimit,
  canUseTools,
  commitLimit,
  deskCommand,
  restartDelay,
  sensitive,
  type DeskCommand,
  type DeskResult,
} from '../shared/desktop-tools'
import type { StartInfo } from '../shared/protocol'
import type { Capture } from './capture'
import type { LocalLayer } from './layer'

type Context = {
  main: BrowserWindow
  capture: Capture
  layer: LocalLayer
  simulate: boolean
  active: () => StartInfo | undefined
  blocked: () => boolean
  canMinimize: () => boolean
  release: () => void
}
type Review = {
  request: DeskCommand
  abort: AbortController
  ready?: number
  confirmedAt?: number
  expires: number
}

function same(a: DeskCommand, b: DeskCommand) {
  return a.id === b.id && a.epoch === b.epoch && a.n === b.n && a.tool === b.tool
}

// This is deliberately not the client window API: no close, focus, global
// clipboard, approval, filesystem, shell text or arbitrary window target.
export class ScreenTools {
  private current?: Review
  private lastPrompt = -Infinity
  private lastWindow = -Infinity
  private timeout?: ReturnType<typeof setTimeout>
  constructor(private ctx: Context) {}
  get busy() {
    return !!this.current
  }
  private allowed(request: DeskCommand) {
    const active = this.ctx.active()
    return (
      (process.platform === 'win32' || this.ctx.simulate) &&
      !this.ctx.blocked() &&
      !this.ctx.main.isDestroyed() &&
      canUseTools(active) &&
      active.id === request.id &&
      active.epoch === request.epoch &&
      !!this.ctx.capture.bounds(active.selected)
    )
  }
  reset() {
    const old = this.current
    this.current = undefined
    clearTimeout(this.timeout)
    old?.abort.abort()
  }
  sync() {
    if (this.current && !this.allowed(this.current.request)) this.reset()
  }
  private resize(command: DeskCommand): DeskResult {
    const { main, capture, simulate } = this.ctx
    if (main.isFullScreen()) return 'unavailable'
    if (performance.now() - this.lastWindow < 225) return 'busy'
    this.lastWindow = performance.now()
    if (simulate) return 'simulated'
    const session = this.ctx.active()
    const monitor = session && capture.monitor(session.selected)
    if (!monitor) return 'unavailable'
    const bounds = main.isMinimized() ? main.getNormalBounds() : main.getBounds()
    if (screen.getDisplayMatching(bounds).id !== monitor.id) return 'otherScreen'
    this.ctx.release()
    if (command.tool === 'minimize') {
      if (!this.ctx.canMinimize()) return 'unavailable'
      if (!main.isMinimized()) main.minimize()
    } else if (command.tool === 'restore' || command.tool === 'maximize') {
      if (main.isMinimized()) main.restore()
      if (command.tool === 'maximize' && !main.isMaximized()) main.maximize()
      if (command.tool === 'restore' && main.isMaximized()) main.unmaximize()
    } else return 'unavailable'
    return 'applied'
  }
  private async commit(request: DeskCommand): Promise<DeskResult> {
    const entry = this.current
    if (
      request.tool !== 'restart' ||
      !entry ||
      !same(request, entry.request) ||
      entry.ready === undefined ||
      entry.confirmedAt === undefined ||
      entry.abort.signal.aborted
    )
      return 'unavailable'
    // Check both clocks. Suspend, long stalls and clock changes cannot shorten
    // the local warning time or keep a stale consent alive.
    const elapsed = performance.now() - entry.confirmedAt
    const now = Date.now()
    if (elapsed < restartDelay || now < entry.ready) return 'unavailable'
    this.reset()
    if (
      elapsed >= restartDelay + commitLimit ||
      now >= entry.expires ||
      !this.allowed(request) ||
      this.ctx.layer.mode !== 'off'
    )
      return 'expired'
    this.ctx.release()
    if (this.ctx.simulate) return 'simulated'
    if (process.platform !== 'win32' || !process.env.SystemRoot) return 'unavailable'
    // Fixed local operation. /t 0 keeps Windows from implying /f. Never
    // terminate programs forcibly or accept any arguments from the peer.
    const executable = join(process.env.SystemRoot, 'System32', 'shutdown.exe')
    return new Promise<DeskResult>((resolve) => {
      execFile(
        executable,
        ['/r', '/t', '0'],
        { windowsHide: true, shell: false, timeout: 5000 },
        (error) => resolve(error ? 'failed' : 'restarting'),
      )
    })
  }
  async run(value: unknown): Promise<DeskResult> {
    const parsed = deskCommand.safeParse(value)
    if (!parsed.success) return 'unavailable'
    const command = parsed.data
    if (command.stage === 'cancel') {
      if (this.current && same(command, this.current.request)) this.reset()
      return 'cancelled'
    }
    if (!this.allowed(command)) return 'unavailable'
    if (command.stage === 'commit') return this.commit(command)
    if (this.current) return 'busy'
    if (!sensitive(command.tool)) return this.resize(command)
    if (this.ctx.layer.mode !== 'off' || (!this.ctx.simulate && !this.ctx.main.isFocused()))
      return 'unavailable'
    if (performance.now() - this.lastPrompt < 9500) return 'busy'
    this.lastPrompt = performance.now()
    const entry: Review = {
      request: command,
      abort: new AbortController(),
      expires: Date.now() + approvalLimit,
    }
    const signal = entry.abort.signal
    this.current = entry
    this.ctx.release()
    this.timeout = setTimeout(() => {
      if (this.current === entry) this.reset()
    }, approvalLimit)
    try {
      if (command.tool === 'privacy') {
        await this.ctx.layer.set(command.id, 'dark', { note: '', minutes: 5 }, signal)
        return this.current === entry && !signal.aborted && String(this.ctx.layer.mode) === 'dark'
          ? this.ctx.simulate
            ? 'simulated'
            : 'applied'
          : 'cancelled'
      }
      if (!this.ctx.simulate) {
        const response = await dialog.showMessageBox(this.ctx.main, {
          type: 'warning',
          title: '本机重启授权',
          message: '允许对方在本次会话中重启这台电脑一次？',
          detail:
            '请先保存工作。等待 15 秒后，对方有 30 秒时间最终确认。倒计时期间本机可取消。重启会中断连接并取消外出授权，Windows 登录后须重新授权。',
          buttons: ['取消', '允许本次重启'],
          defaultId: 0,
          cancelId: 0,
          signal,
        })
        if (response.response !== 1) return 'cancelled'
      }
      if (
        this.current !== entry ||
        signal.aborted ||
        Date.now() >= entry.expires ||
        !this.allowed(command)
      )
        return 'cancelled'
      entry.confirmedAt = performance.now()
      entry.ready = Date.now() + restartDelay
      entry.expires = entry.ready + commitLimit
      clearTimeout(this.timeout)
      this.timeout = setTimeout(() => {
        if (this.current === entry) this.reset()
      }, restartDelay + commitLimit)
      return 'countdown'
    } finally {
      if (this.current === entry && !entry.ready) this.reset()
    }
  }
}
