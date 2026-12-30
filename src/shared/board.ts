import { z } from 'zod'
import type { Display } from './protocol'

export const boardPixels = 3840 * 2160
const page = z
  .strictObject({
    id: z.string().regex(/^board:[0-9a-f]{32}$/),
    width: z.number().int().min(32).max(3840),
    height: z.number().int().min(32).max(3840),
  })
  .refine(
    (p) => p.width * p.height <= boardPixels && Math.max(p.width / p.height, p.height / p.width) <= 4,
  )
const pages = page
  .array()
  .min(1)
  .max(4)
  .refine((arr) => new Set(arr.map((p) => p.id)).size === arr.length)
export type BoardPage = z.infer<typeof page>
export function boardDisplays(items: unknown): Display[] {
  const checked = pages.safeParse(items)
  if (!checked.success) throw Error('请重新核对要共享的资料页')
  return checked.data.map((item, i) => ({
    ...item,
    name: '资料页 ' + (i + 1),
    primary: i === 0,
    canInput: false,
    kind: 'board',
  }))
}
export function boardSize(width: number, height: number) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 32 ||
    height < 32 ||
    width > 10000 ||
    height > 10000 ||
    width * height > 25_165_824 ||
    Math.max(width / height, height / width) > 4
  )
    throw Error('图片尺寸不合适。请使用约 2500 万像素以内、长宽比不超过 4 比 1 的图片')
  const scale = Math.min(1, 3840 / Math.max(width, height), Math.sqrt(boardPixels / (width * height)))
  const even = (n: number) => Math.floor((n * scale) / 2) * 2
  const w = even(width),
    h = even(height)
  return { width: Math.min(w, 4 * h), height: Math.min(h, 4 * w) }
}
// Inspect dimensions before decoding a locally selected image. Keep the original
// file (including EXIF and path details) out of the presentation and the network.
export function imageShape(bytes: Uint8Array) {
  if (bytes.length < 24) throw Error('无法识别图片')
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (
    data.getUint32(0) === 0x89504e47 &&
    data.getUint32(4) === 0x0d0a1a0a &&
    data.getUint32(8) === 13 &&
    data.getUint32(12) === 0x49484452
  ) {
    const width = data.getUint32(16),
      height = data.getUint32(20)
    boardSize(width, height)
    return { width, height, mime: 'image/png' }
  }
  if (data.getUint16(0) === 0xffd8) {
    let at = 2
    for (let count = 0; count < 256 && at + 4 <= data.byteLength; count++) {
      if (bytes[at++] !== 255) break
      while (bytes[at] === 255) at++
      if (at + 3 > data.byteLength) break
      const segment = bytes[at++]
      if (segment === 0xd9 || segment === 0xda) break
      const length = data.getUint16(at)
      if (length < 2 || at + length > data.byteLength) break
      if ([0xc0, 0xc1, 0xc2].includes(segment) && length >= 8) {
        const height = data.getUint16(at + 3),
          width = data.getUint16(at + 5)
        boardSize(width, height)
        return { width, height, mime: 'image/jpeg' }
      }
      at += length
    }
  }
  throw Error('请选择常规 PNG 或 JPEG 图片')
}
