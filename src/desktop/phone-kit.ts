import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { join, relative } from 'node:path'

export type Edition = 'private' | 'standard'
type Entry = { name: string; bytes: number; sha256: string }
export type PhoneKit = Partial<Record<Edition, Entry>>
const editions: Edition[] = ['private', 'standard']

/** The Windows package ships a small integrity manifest inside app.asar.
 * Never accept a file name from IPC or use a path from the external folder. */
export function phoneKit(resources: string, version: string): PhoneKit {
  const entries: PhoneKit = {}
  try {
    if (!/^\d+\.\d+\.\d+$/.test(version)) return entries
    const data = JSON.parse(readFileSync(join(resources, 'phone-kit.json'), 'utf8'))
    if (!data || typeof data !== 'object') return entries
    for (const edition of editions) {
      const item = data[edition]
      // The pinned ASAR manifest selects the preview revision. Rebuild the
      // entire name from the desktop version, edition and a numeric revision.
      if (typeof item?.name !== 'string') continue
      const revision = /-preview\.([1-9]\d{0,4})\.apk$/.exec(item.name)?.[1]
      if (!revision) continue
      const prefix = edition === 'private' ? 'Starferry-Android-Private-' : 'Starferry-Android-'
      const name = prefix + version + '-preview.' + revision + '.apk'
      if (
        item.name === name &&
        Number.isSafeInteger(item.bytes) &&
        item.bytes > 0 &&
        item.bytes <= 80 * 1024 * 1024 &&
        typeof item.sha256 === 'string' &&
        /^[0-9a-f]{64}$/.test(item.sha256)
      ) {
        entries[edition] = { name, bytes: item.bytes, sha256: item.sha256 }
      }
    }
  } catch {
    // Packages built without the Android clients have no local assets.
  }
  return entries
}

export async function verifiedApk(appDirectory: string, kit: PhoneKit, edition: unknown) {
  if (edition !== 'private' && edition !== 'standard') throw Error('请选择安卓应用版本')
  const item = kit[edition]
  if (!item) throw Error('这个电脑版本没有随附相应安装包')
  const invalid = '未找到对应安装包或校验不通过，请重新完整解压电脑端压缩包'
  try {
    const base = await realpath(appDirectory)
    const folder = join(base, '安卓手机')
    const path = join(folder, item.name)
    if (relative(folder, await realpath(folder)) !== '' || !(await lstat(folder)).isDirectory())
      throw Error()
    if (relative(path, await realpath(path)) !== '' || !(await lstat(path)).isFile()) throw Error()
    const file = await open(path, 'r')
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size !== item.bytes) throw Error()
      const hasher = createHash('sha256')
      const block = Buffer.alloc(128 * 1024)
      let offset = 0
      while (offset < item.bytes) {
        const n = (await file.read(block, 0, Math.min(block.length, item.bytes - offset), offset))
          .bytesRead
        if (n < 1) throw Error()
        hasher.update(block.subarray(0, n))
        offset += n
      }
      if (hasher.digest('hex') !== item.sha256 || (await file.stat()).size !== item.bytes) throw Error()
      return path
    } finally {
      await file.close()
    }
  } catch {
    throw Error(invalid)
  }
}
