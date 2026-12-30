import {
  open,
  link,
  unlink,
  copyFile,
  constants,
  mkdir,
  readdir,
  lstat,
  type FileHandle,
} from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { randomBytes, createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { ID, FINGERPRINT } from '../shared/protocol'
import type { SaveChoice } from '../shared/config'

interface Writer {
  handle: FileHandle
  dest: string
  tmp: string
  size: number
  offset: number
  writing: boolean
  retained: boolean
}
const partial = /^[a-f0-9]{64}\.part$/
const RETENTION = 7 * 24 * 3600 * 1000
async function regularSize(path: string) {
  try {
    const st = await lstat(path)
    if (!st.isFile() || st.nlink !== 1 || st.isSymbolicLink()) throw Error('缓存文件类型异常')
    return st
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
    throw e
  }
}
async function digest(path: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024 })) hash.update(chunk)
  return hash.digest('hex')
}
/** Resumable data stays in an application-owned folder. The remote party never
 * supplies or learns an OS path. Every new session needs a fresh local file picker. */
export class Receivers {
  private entries = new Map<string, Writer>()
  private busy = new Set<string>()
  private starting = new Set<string>()
  constructor(private cache?: string) {}
  private partialPath(file?: SaveChoice) {
    if (!this.cache || !file?.sample || !FINGERPRINT.test(file.sample)) return
    const key = createHash('sha256')
      .update(JSON.stringify([file.name, file.size, file.sample]))
      .digest('hex')
    return join(this.cache, key + '.part')
  }
  async inspect(file: SaveChoice) {
    const path = this.partialPath(file)
    if (!path || this.busy.has(path)) return 0
    const st = await regularSize(path)
    return st && st.size > 0 && st.size <= file.size ? st.size : 0
  }
  async cacheSummary(action: 'count' | 'clear' | 'expire') {
    const summary = { count: 0, bytes: 0 }
    if (!this.cache) return summary
    await mkdir(this.cache, { recursive: true, mode: 0o700 })
    for (const name of await readdir(this.cache)) {
      if (!partial.test(name)) continue
      const path = join(this.cache, name)
      if (this.busy.has(path)) continue
      const st = await regularSize(path).catch(() => undefined)
      if (!st || this.busy.has(path)) continue
      if (action === 'clear' || (action === 'expire' && Date.now() - st.mtimeMs > RETENTION))
        await unlink(path).catch(() => {})
      else {
        summary.count++
        summary.bytes += st.size
      }
    }
    return summary
  }
  async create(id: string, dest: string, size: number, file?: SaveChoice, resume = false) {
    if (
      this.entries.size + this.starting.size >= 8 ||
      this.entries.has(id) ||
      this.starting.has(id) ||
      !ID.safeParse(id).success
    )
      throw Error('接收队列已满或文件重复')
    if (!Number.isSafeInteger(size) || size < 0 || size > 2 ** 44) throw Error('文件大小无效')
    const target = this.partialPath(file)
    const tmp = target || join(dirname(dest), '.starferry-' + randomBytes(16).toString('hex') + '.part')
    if (this.busy.has(tmp)) throw Error('此文件已在接收中')
    this.busy.add(tmp)
    this.starting.add(id)
    try {
      if (target) await mkdir(dirname(target), { recursive: true, mode: 0o700 })
      const st = target ? await regularSize(target) : undefined
      if (st && !resume) await unlink(tmp)
      const offset = resume && st ? st.size : 0
      if (offset > size) throw Error('本地进度与源文件不一致')
      const handle = await open(tmp, st && resume ? 'r+' : 'wx', 0o600)
      this.entries.set(id, { handle, dest, tmp, size, offset, writing: false, retained: !!target })
      return offset
    } catch (e) {
      this.busy.delete(tmp)
      throw e
    } finally {
      this.starting.delete(id)
    }
  }
  async append(id: string, offset: number, bytes: Uint8Array) {
    const w = this.entries.get(id)
    if (
      !w ||
      w.writing ||
      !(bytes instanceof Uint8Array) ||
      bytes.length > 256 * 1024 ||
      offset !== w.offset ||
      offset + bytes.length > w.size
    )
      throw Error('接收偏移量或长度不匹配')
    w.writing = true
    try {
      let total = 0
      while (total < bytes.length) {
        const { bytesWritten } = await w.handle.write(
          bytes,
          total,
          bytes.length - total,
          offset + total,
        )
        if (!bytesWritten) throw Error('本地磁盘写入中断')
        total += bytesWritten
      }
      w.offset += total
    } finally {
      w.writing = false
    }
  }
  async finish(id: string, commit: boolean, hash?: string, interrupted = false) {
    const w = this.entries.get(id)
    if (!w) {
      if (commit) throw Error('文件接收已结束')
      return
    }
    this.entries.delete(id)
    let keep = w.retained && interrupted && !commit && w.offset > 0
    try {
      await w.handle.close()
      if (commit) {
        if (w.writing || w.offset !== w.size || (await regularSize(w.tmp))?.size !== w.size)
          throw Error('文件尚未接收完整')
        if (w.retained || hash) {
          if (!hash || !FINGERPRINT.test(hash) || (await digest(w.tmp)) !== hash)
            throw Error('文件校验失败，请重新发送')
        }
        try {
          await link(w.tmp, w.dest)
        } catch (err) {
          keep = w.retained
          if ((err as NodeJS.ErrnoException).code === 'EEXIST')
            throw Error('已有同名文件，请换名后重试')
          await copyFile(w.tmp, w.dest, constants.COPYFILE_EXCL)
          keep = false
        }
      }
    } finally {
      if (!keep) await unlink(w.tmp).catch(() => {})
      this.busy.delete(w.tmp)
    }
  }
  async cancelAll(interrupted = false) {
    await Promise.allSettled(
      [...this.entries.keys()].map((id) => this.finish(id, false, undefined, interrupted)),
    )
  }
}
