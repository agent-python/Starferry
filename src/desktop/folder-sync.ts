import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { lstat, readFile, realpath, open, rename, unlink, link } from 'node:fs/promises'
import { exportBook, importBook } from '../shared/book'
import type { Device } from '../shared/config'
import { openBook, sealBook } from '../client/book-vault'

const max = 1024 * 1024
export const syncFile = 'Starferry-Favorites.sfbook'
async function safeRead(file: string) {
  const stat = await lstat(file).catch((err) => {
    if (err.code === 'ENOENT') return
    throw err
  })
  if (!stat) return
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.nlink !== 1 ||
    stat.size > max + 128 ||
    (await realpath(file)) !== file
  )
    throw Error('同步文件异常，请核对大小和路径')
  return readFile(file)
}
// The shared catalogue only grows. No remote deletion or replacement of local trust.
export async function exchange(
  folder: string,
  secret: string,
  devices: Device[],
  valid: () => boolean,
  existing = false,
) {
  const dir = resolve(folder)
  const ensure = async () => {
    if (!valid() || (await realpath(dir)) !== dir || !valid()) throw Error('同步已停止或目录发生变化')
  }
  await ensure()
  const file = join(dir, syncFile),
    mutex = file + '.lock'
  const lock = await open(mutex, 'wx', 0o600).catch(() => {
    throw Error('同步目录不可写或正在被另一台设备使用')
  })
  try {
    const prior = await safeRead(file)
    if (existing && !prior) throw Error('原同步文件已被移走，请重新选择目录')
    const shared = prior
      ? importBook(await openBook(new Blob([new Uint8Array(prior)]), secret), []).fresh
      : []
    if (shared.some((v) => !v.favorite)) throw Error('此目录中不是专用收藏文件')
    const fresh = importBook(exportBook(shared), devices).fresh
    const add = importBook(exportBook(devices.filter((v) => v.favorite)), shared).fresh
    if (add.length || !prior) {
      const body = await sealBook(exportBook([...shared, ...add]), secret)
      if (body.size > max) throw Error('同步文件超过 1 MiB')
      const temp = join(dir, '.sf-' + randomUUID() + '.tmp')
      await ensure()
      const out = await open(temp, 'wx', 0o600)
      try {
        try {
          await out.writeFile(new Uint8Array(await body.arrayBuffer()))
          await out.sync()
        } finally {
          await out.close()
        }
        await ensure()
        const current = await safeRead(file)
        if (prior ? !current?.equals(prior) : current !== undefined)
          throw Error('同步文件发生变化，请稍后重试')
        if (!valid()) throw Error('同步状态已变化')
        if (prior) await rename(temp, file)
        else await link(temp, file)
      } finally {
        await unlink(temp).catch(() => {})
      }
    }
    await ensure()
    return { fresh, added: add.length }
  } finally {
    await lock.close()
    await unlink(mutex).catch(() => {})
  }
}
