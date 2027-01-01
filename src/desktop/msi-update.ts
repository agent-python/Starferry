import { app, BrowserWindow, dialog, shell } from 'electron'
import { join } from 'node:path'
import { mkdtemp, rm, writeFile, readdir, lstat, realpath, rename } from 'node:fs/promises'
import { verifiedFile, type Item } from './download'
import { releasePath } from './signed-release'

function updateRoot() {
  return app.getPath('userData')
}
// Only a previous, app-created, fully matched installer can be collected on the next launch.
export async function collectUpdates() {
  const root = updateRoot()
  if ((await realpath(root)) !== root) return
  for (const d of await readdir(root, { withFileTypes: true })) {
    if (!d.isDirectory() || !/^update-msi-[a-zA-Z0-9]{6}$/.test(d.name)) continue
    const dir = join(root, d.name)
    if ((await realpath(dir)) !== dir || Date.now() - (await lstat(dir)).mtimeMs < 86400000) continue
    const list = await readdir(dir, { withFileTypes: true })
    if (
      list.every(
        (f) => f.isFile() && /^Starferry-Windows-x64-\d+\.\d+\.\d+\.msi(\.part)?$/.test(f.name),
      )
    )
      await rm(dir, { recursive: true, force: true })
  }
}
export async function installUpdate(origin: string, item: Item, idle: () => boolean) {
  if (
    !app.isPackaged ||
    process.platform !== 'win32' ||
    item.file !== 'Starferry-Windows-x64-' + item.version + '.msi'
  )
    throw Error('请在 Windows 安装版中操作')
  const url = releasePath(origin, item)
  const dir = await mkdtemp(join(updateRoot(), 'update-msi-'))
  const file = join(dir, item.file)
  let launched = false
  try {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(600000) })
    await verifiedFile(response, item, file + '.part')
    // Carry Internet origin forward to Windows for its normal reputation and security checks.
    await writeFile(
      file + '.part:Zone.Identifier',
      '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=' + url + '\r\n',
      { flag: 'w' },
    )
    await rename(file + '.part', file)
    const win = BrowserWindow.getFocusedWindow()
    if (!win || !idle()) throw Error('状态已改变。请在本机停止共享并重新检查更新')
    const choice = await dialog.showMessageBox(win, {
      type: 'question',
      title: '星渡远程更新',
      message: '退出星渡并打开 ' + item.version + ' 的 Windows 安装程序？',
      detail:
        '已核对发布清单签名、文件大小和 SHA-256。此 MSI 没有 Windows 发布者签名，系统仍可能提示未知发布者。安装完成后从开始菜单打开星渡。\n\n来源 ' +
        origin,
      buttons: ['暂不安装', '退出并安装'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    if (choice.response !== 1) return '已取消更新，当前版本保持不变'
    if (!idle()) throw Error('共享或连接状态已改变，已取消安装')
    const reason = await shell.openPath(file)
    if (reason) throw Error('未能启动系统安装程序，请稍后重试')
    launched = true
    app.quit()
    return '已交给 Windows 安装程序'
  } finally {
    if (!launched) await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}
