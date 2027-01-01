import { createHash } from 'node:crypto'
import { open, unlink } from 'node:fs/promises'
import { release, type Status } from '../shared/companion'
import type { z } from 'zod'
export type Item = z.infer<typeof release>
export async function manifest(origin: Status['origin']) {
  return release.parse(await readIndex(origin, 'updates.json'))
}
export async function readIndex(
  origin: string,
  name: 'updates.json' | 'updates-delta.json' | 'updates-v2.json',
) {
  const r = await fetch(origin + '/' + name, {
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
  })
  if (!r.ok || !r.body) throw Error('下载站尚未提供更新清单')
  const reader = r.body.getReader()
  let bytes = Buffer.alloc(0)
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (bytes.length + value.length > 8192) throw Error('更新清单过大')
      bytes = Buffer.concat([bytes, value])
    }
  } finally {
    await reader.cancel()
  }
  return JSON.parse(bytes.toString('utf8')) as unknown
}
export async function verifiedFile(response: Response, item: Item, path: string) {
  if (!response.ok || !response.body) throw Error('下载失败')
  const file = await open(path, 'wx')
  const reader = response.body.getReader()
  let size = 0,
    ok = false
  try {
    const digest = createHash('sha256')
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > item.size) throw Error('文件长度异常')
      digest.update(value)
      await file.writeFile(value)
    }
    if (size !== item.size || digest.digest('hex') !== item.sha) throw Error('校验失败，请重新检查版本')
    await file.sync()
    ok = true
  } finally {
    await file.close()
    if (!ok) {
      await reader.cancel().catch(() => {})
      await unlink(path)
    }
  }
}
