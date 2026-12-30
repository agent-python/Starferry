import { app, shell, Notification } from 'electron'
import { join } from 'node:path'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { action, moonArgs, newer, updateURL, type Status } from '../shared/companion'
import { manifest, verifiedFile, type Item } from './download'
export function companion(idle: () => boolean) {
  const config = join(app.getPath('userData'), 'updates-v1.json')
  const home = process.env.ProgramFiles || 'C:\\Program Files'
  const moon = join(home, 'Moonlight Game Streaming', 'Moonlight.exe')
  const sun = join(home, 'Sunshine', 'sunshine.exe')
  let origin = '',
    auto = false,
    latest: Item | undefined,
    checked: number | undefined,
    running = false,
    busy = false
  try {
    const saved = JSON.parse(readFileSync(config, 'utf8'))
    origin = updateURL(saved.origin)
    auto = saved.auto === true
  } catch {}
  const status = (message?: string): Status => ({
    origin,
    auto,
    moon: existsSync(moon),
    sun: existsSync(sun),
    startup: process.platform === 'win32' && app.isPackaged && app.getLoginItemSettings().openAtLogin,
    running,
    latest: latest?.version,
    newer: !!latest && newer(app.getVersion(), latest.version),
    checked,
    message,
  })
  async function check() {
    if (!origin) throw Error('请先保存更新地址')
    latest = undefined
    checked = undefined
    try {
      latest = await manifest(origin)
      checked = Date.now()
    } catch {
      throw Error('无法验证 updates.json，请检查下载站配置与网络')
    }
  }
  async function scheduled() {
    if (!auto || busy) return
    busy = true
    try {
      await check()
      if (status().newer && Notification.isSupported())
        new Notification({
          title: '星渡远程有新版本',
          body: '可在设置的「设备与更新」中下载 ' + latest!.version,
        }).show()
    } catch {
    } finally {
      busy = false
    }
  }
  function start() {
    if (process.platform !== 'win32') return
    setTimeout(scheduled, 30000).unref()
    setInterval(scheduled, 24 * 3600_000).unref()
  }
  async function request(value: unknown) {
    const a = action.parse(value)
    if (a.type === 'status') return status()
    if (!idle() || process.platform !== 'win32') throw Error('请在本机关闭共享和连接后操作')
    if (busy) throw Error('正在处理，请稍候')
    busy = true
    try {
      switch (a.type) {
        case 'autostart':
          if (!app.isPackaged) throw Error('请使用正式打包的程序')
          app.setLoginItemSettings({ openAtLogin: a.enabled })
          return status('已提交登录启动设置，不会自动开启共享')
        case 'source': {
          const base = a.origin ? updateURL(a.origin.trim()) : ''
          if (!base && a.auto) throw Error('自动检查需要下载站地址')
          writeFileSync(config, JSON.stringify({ origin: base, auto: a.auto }), { mode: 0o600 })
          origin = base
          auto = a.auto
          latest = undefined
          checked = undefined
          return status('更新设置已保存')
        }
        case 'check':
          await check()
          return status()
        case 'download': {
          if (!latest || !status().newer) throw Error('请先检查新版')
          const file = join(app.getPath('downloads'), latest.file)
          if (existsSync(file)) throw Error('下载目录已有同名文件，请先检查')
          const res = await fetch(origin + '/' + latest.file, {
            redirect: 'error',
            signal: AbortSignal.timeout(600000),
          })
          await verifiedFile(res, latest, file)
          if (idle()) shell.showItemInFolder(file)
          return status('SHA-256 校验通过。请退出旧版后将 ZIP 解压到新目录。')
        }
        case 'sunshine':
          if (!existsSync(sun)) throw Error('未检测到 Sunshine')
          await shell.openExternal('https://localhost:47990/')
          return status()
        case 'pair':
        case 'play': {
          if (!existsSync(moon) || running) throw Error('请安装 Moonlight 或先退出当前串流')
          const args = a.type === 'play' ? moonArgs(a.game) : ['pair', a.host]
          await new Promise<void>((resolve, reject) => {
            const child = spawn(moon, args, { shell: false, stdio: 'ignore' })
            child.once('error', reject)
            child.once('spawn', () => {
              running = true
              resolve()
            })
            child.once('exit', () => {
              running = false
            })
          })
          return status('已启动 Moonlight，请在其窗口确认结果')
        }
      }
    } finally {
      busy = false
    }
  }
  return { request, start }
}
