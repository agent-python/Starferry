import { clamped } from './control'
import type { Position, Size } from './viewport'
export type Region = Position & Size

export function pixelAt(size: Size, position: Position) {
  const at = (extent: number, n: number) => Math.floor(clamped(n * extent, 0, extent - 1))
  return { x: at(size.width, position.x), y: at(size.height, position.y) }
}
export function selectRegion(first: Position, last: Position): Region {
  return {
    x: Math.min(first.x, last.x),
    y: Math.min(first.y, last.y),
    width: Math.abs(first.x - last.x) + 1,
    height: Math.abs(first.y - last.y) + 1,
  }
}
export function rgbText(bytes: Uint8ClampedArray) {
  const rgb = Array.from(bytes.slice(0, 3))
  return {
    hex:
      '#' +
      rgb
        .map((n) => n.toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase(),
    rgb: rgb.join(', '),
  }
}
export async function regionPng(img: HTMLImageElement, rect: Region) {
  const { x, y, width, height } = rect
  if (
    ![x, y, width, height].every(Number.isSafeInteger) ||
    x < 0 ||
    y < 0 ||
    width < 1 ||
    height < 1 ||
    x + width > img.naturalWidth ||
    y + height > img.naturalHeight ||
    width * height > 34_000_000
  )
    throw Error('请重新选择截图区域')
  const canvas = document.createElement('canvas')
  try {
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) throw Error('无法创建截图')
    ctx.drawImage(img, x, y, width, height, 0, 0, width, height)
    return await new Promise<Blob>((ok, fail) =>
      canvas.toBlob((b) => (b ? ok(b) : fail(Error('无法保存该区域'))), 'image/png'),
    )
  } finally {
    canvas.width = canvas.height = 1
  }
}
