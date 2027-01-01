import { exchange } from './folder-sync'
import { officialUpdates } from '../shared/companion'
import { signedRelease, releasePath } from './signed-release'
import { collectUpdates, installUpdate } from './msi-update'
import { app, shell, Notification, dialog, BrowserWindow } from 'electron'
import { join } from 'node:path'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { inspectWake } from './wake-inspect'
import { viewerArgs } from '../shared/viewer'
import { spawn } from 'node:child_process'
import { action, moonArgs, newer, updateURL, type Status } from '../shared/companion'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { matchingDelta } from '../shared/companion'
import { readIndex, manifest, verifiedFile, type Item } from './download'
export function companion(idle: () => boolean, devices: () => import('../shared/config').Device[]) {
  let folderSession: { path: string; password: string; at: number } | undefined,
    revision = 0
  function endSync() {
    revision++
    folderSession = undefined
  }
  let expiry: ReturnType<typeof setTimeout> | undefined
  function renew() {
    clearTimeout(expiry)
    expiry = setTimeout(endSync, 180000)
  }
  const config = join(app.getPath('userData'), 'updates-v1.json')
  const home = process.env.ProgramFiles || 'C:\\Program Files'
  const moon = join(home, 'Moonlight Game Streaming', 'Moonlight.exe')
  const sun = join(home, 'Sunshine', 'sunshine.exe')
  let origin = officialUpdates,
    auto = app.isPackaged && process.platform === 'win32' && !existsSync(config),
    latest: Item | undefined,
    installer: Item | undefined,
    checking = false,
    checkError = '',
    notified = '',
    delta: Item | undefined,
    checked: number | undefined,
    running = false,
    busy = false
  try {
    const saved = JSON.parse(readFileSync(config, 'utf8'))
    origin = saved.origin ? updateURL(saved.origin) : ''
    auto = !!origin && saved.auto === true
    notified = typeof saved.notified === 'string' ? saved.notified : ''
  } catch {}
  const status = (message?: string): Status => ({
    origin,
    auto,
    moon: existsSync(moon),
    sun: existsSync(sun),
    startup: process.platform === 'win32' && app.isPackaged && app.getLoginItemSettings().openAtLogin,
    running,
    latest: latest?.version,
    deltaBytes: delta?.size,
    installerBytes: installer?.size,
    checking,
    checkError,
    newer: !!latest && newer(app.getVersion(), latest.version),
    checked,
    message,
  })
  async function check() {
    delta = undefined
    if (!origin) throw Error('请先保存更新地址')
    latest = installer = undefined
    checked = undefined
    checking = true
    checkError = ''
    try {
      if (origin === officialUpdates) {
        const signed = await signedRelease(origin)
        latest = signed.portable
        installer = signed.installer
      } else latest = await manifest(origin)
      if (origin !== officialUpdates && app.isPackaged && newer(app.getVersion(), latest.version)) {
        try {
          const raw = await readIndex(origin, 'updates-delta.json')
          const hash = createHash('sha256')
          for await (const chunk of createReadStream(process.execPath)) hash.update(chunk)
          delta = matchingDelta(raw, latest, hash.digest('hex'))
        } catch {
          delta = undefined
        }
      }
      checked = Date.now()
    } catch {
      installer = latest = undefined
      checkError =
        origin === officialUpdates
          ? '未取得有效的官方签名更新清单，请稍后再试。当前版本可继续使用。'
          : '无法验证 updates.json，请检查下载站配置与网络'
      throw Error(checkError)
    } finally {
      checking = false
    }
  }
  async function scheduled() {
    if (!auto || busy) return
    busy = true
    try {
      await check()
      if (latest && status().newer && notified !== latest.version && Notification.isSupported()) {
        const alert = new Notification({
          title: '星渡远程 ' + latest.version + ' 可用',
          body: '在设置的「设备与更新」中查看，安装前会请你确认。',
        })
        alert.on('click', () => {
          const w = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.isMinimizable())
          if (w) {
            if (w.isMinimized()) w.restore()
            w.show()
            w.focus()
          }
        })
        alert.show()
        notified = latest.version
        writeFileSync(config, JSON.stringify({ origin, auto, notified }), { mode: 0o600 })
      }
    } catch {
    } finally {
      busy = false
    }
  }
  function start() {
    if (process.platform !== 'win32') return
    if (app.isPackaged) void collectUpdates().catch(() => {})
    setTimeout(scheduled, 30000).unref()
    setInterval(scheduled, 24 * 3600_000).unref()
  }
  async function request(value: unknown) {
    const a = action.parse(value)
    if (a.type === 'status') return status()
    if (a.type === 'sync-stop') {
      endSync()
      return status()
    }
    if (!idle() || process.platform !== 'win32') throw Error('请在本机关闭共享和连接后操作')
    if (busy) throw Error('正在处理，请稍候')
    busy = true
    try {
      switch (a.type) {
        case 'sync-start':
        case 'sync-poll': {
          try {
            if (a.type === 'sync-start') {
              endSync()
              const win = BrowserWindow.getFocusedWindow(),
                id = revision
              if (!win || a.password.trim().length < 12) throw Error('需要在本机输入至少 12 位口令')
              const choice = await dialog.showOpenDialog(win, {
                title: '选择个人同步盘中的收藏目录',
                properties: ['openDirectory'],
              })
              if (choice.canceled || !choice.filePaths[0] || revision !== id) return status()
              const answer = await dialog.showMessageBox(win, {
                type: 'question',
                buttons: ['取消', '同步新增收藏'],
                defaultId: 0,
                cancelId: 0,
                message: '在这个目录合并并保存加密收藏？',
                detail:
                  choice.filePaths[0] +
                  '\n仅含设备名称、地址、分组和设备码。关闭管理页后停止。仅选择自己信任的目录。',
              })
              if (answer.response !== 1 || revision !== id) return status()
              folderSession = { path: choice.filePaths[0], password: a.password, at: Date.now() }
            }
            const session = folderSession
            if (!session || !idle()) throw Error('请在本机重新开始同步')
            renew()
            const synced = await exchange(
              session.path,
              session.password,
              devices(),
              () => session === folderSession && idle(),
              a.type === 'sync-poll',
            )
            if (session !== folderSession || !idle()) throw Error('同步已停止')
            renew()
            return { ...status(), synced }
          } catch (e) {
            endSync()
            throw Error(
              (e as Error).message.startsWith('E')
                ? '同步目录无法读写，请检查权限'
                : (e as Error).message,
            )
          }
        }
        case 'wake-inspect': {
          const adapters = await inspectWake()
          if (!idle()) throw Error('当前状态已变化，请在电脑上重新检测')
          return { ...status(), adapters }
        }
        case 'viewer': {
          const args = viewerArgs(a)
          const file = {
            RDP: join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'mstsc.exe'),
            TigerVNC: join(home, 'TigerVNC', 'vncviewer.exe'),
            RustDesk: join(home, 'RustDesk', 'rustdesk.exe'),
          }[a.client]
          if (!existsSync(file)) throw Error('默认目录未找到 ' + a.client + ' 客户端')
          await new Promise<void>((resolve, reject) => {
            const child = spawn(file, args, { shell: false, stdio: 'ignore' })
            child.once('error', () => reject(Error('无法启动客户端')))
            child.once('spawn', () => {
              child.unref()
              resolve()
            })
          })
          return status('已打开 ' + a.client + '，请在该窗口核对身份并连接')
        }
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
          installer = undefined
          checkError = notified = ''
          latest = undefined
          delta = undefined
          checked = undefined
          return status('更新设置已保存')
        }
        case 'check':
          await check()
          return status()
        case 'install': {
          if (
            origin !== officialUpdates ||
            !installer ||
            !status().newer ||
            installer.version !== a.version
          )
            throw Error('请重新检查官方更新')
          const selected = installer
          await check()
          if (
            !installer ||
            installer.version !== selected.version ||
            installer.sha !== selected.sha ||
            !idle()
          )
            throw Error('更新信息或连接状态已改变，请重新检查')
          return status(await installUpdate(origin, installer, idle))
        }
        case 'download': {
          if (!latest || !status().newer) throw Error('请先检查新版')
          const chosen = a.delta ? delta : latest
          if (!chosen) throw Error('没有适用于本机版本的升级包，请下载完整版')
          const file = join(app.getPath('downloads'), chosen.file)
          if (existsSync(file)) throw Error('下载目录已有同名文件，请先检查')
          const res = await fetch(
            origin === officialUpdates ? releasePath(origin, chosen) : origin + '/' + chosen.file,
            {
              redirect: 'error',
              signal: AbortSignal.timeout(600000),
            },
          )
          await verifiedFile(res, chosen, file)
          if (idle()) shell.showItemInFolder(file)
          return status(
            a.delta
              ? '升级包已下载并核对 SHA-256。核实来源后手动打开，旧版目录会保留。'
              : 'SHA-256 校验通过。请退出旧版后将 ZIP 解压到新目录。',
          )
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
  return { request, start, endSync }
}
