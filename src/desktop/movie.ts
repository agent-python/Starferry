import { open, statfs, lstat, type FileHandle } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { dirname, extname } from 'node:path'

type Output = {
  session: string
  key: string
  path: string
  file?: FileHandle
  offset: number
  writing?: Promise<void>
  nextSpaceCheck: number
}
const reserve = 256 * 1024 * 1024

/** A single explicitly chosen output. Only initial WebM data and in-order chunks
 * are accepted. The renderer never receives a writeable path or file handle. */
export class MovieWriter {
  private open?: Output
  get busy() {
    return !!this.open
  }
  async prepare(session: string, path: string) {
    if (this.open) throw Error('正在保存另一段录制')
    if (extname(path).toLowerCase() !== '.webm') throw Error('请选择新的 .webm 文件')
    try {
      await lstat(path)
      throw Error('文件已存在，请选择新文件名')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
    await this.checkSpace(path)
    if (this.open) throw Error('正在保存另一段录制')
    const key = randomBytes(16).toString('hex')
    this.open = { session, key, path, offset: 0, nextSpaceCheck: 64 * 1024 * 1024 }
    return key
  }
  private async checkSpace(path: string) {
    const stats = await statfs(dirname(path))
    if (stats.bavail * stats.bsize < reserve) throw Error('剩余空间不足 256 MiB，录制已停止')
  }
  private async write(job: Output, bytes: Uint8Array) {
    if (job.offset === 0) {
      if (
        bytes.length < 4 ||
        bytes[0] !== 26 ||
        bytes[1] !== 69 ||
        bytes[2] !== 223 ||
        bytes[3] !== 163
      )
        throw Error('录制格式无效')
      job.file = await open(job.path, 'wx', 0o600)
    }
    if (job.offset >= job.nextSpaceCheck) {
      await this.checkSpace(job.path)
      job.nextSpaceCheck = job.offset + 64 * 1024 * 1024
    }
    let done = 0
    while (done < bytes.length) {
      const result = await job.file!.write(bytes, done, bytes.length - done, job.offset)
      if (!result.bytesWritten) throw Error('录制文件写入失败')
      done += result.bytesWritten
      job.offset += result.bytesWritten
    }
  }
  async append(session: string, key: string, offset: number, bytes: Uint8Array) {
    const task = this.open
    if (
      !task ||
      task.writing ||
      task.session !== session ||
      key !== task.key ||
      task.offset !== offset ||
      !(bytes instanceof Uint8Array) ||
      bytes.byteLength < 1 ||
      bytes.byteLength > 512 * 1024
    )
      throw Error('录制已关闭或数据顺序错误')
    const writing = this.write(task, bytes)
    task.writing = writing
    try {
      await writing
      return task.offset
    } finally {
      task.writing = undefined
    }
  }
  async finish(key?: string) {
    const task = this.open
    if (!task || (key !== undefined && key !== task.key)) return 0
    this.open = undefined
    try {
      await task.writing
      await task.file?.sync()
    } finally {
      await task.file?.close()
    }
    return task.offset
  }
}
