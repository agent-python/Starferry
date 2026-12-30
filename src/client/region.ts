import { z } from 'zod'
import type { Position } from './viewport'

// Coordinates are relative to the full transmitted image. Stream resolution can
// change between selection and capture, especially under network protection.
const units = 10_000
const edge = z.number().int().min(0).max(units)
export const sourceRegion = z
  .object({
    left: edge,
    top: edge,
    right: edge,
    bottom: edge,
    aspect: z.number().positive().max(8192),
  })
  .strict()
  .refine((r) => r.left < r.right && r.top < r.bottom)
export type SourceRegion = z.infer<typeof sourceRegion>
const limit = (n: number, low = 0, high = units) => Math.min(high, Math.max(low, n))
export const centerRegion = (aspect: number): SourceRegion => ({
  left: 2500,
  right: 7500,
  top: 2500,
  bottom: 7500,
  aspect,
})
export const compatibleShape = (a: number, b: number) =>
  a > 0 && b > 0 && Math.max(a / b, b / a) <= 1.03

export function markRegion(a: Position, b: Position, aspect: number): SourceRegion {
  const edge = (n: number) => limit(Math.round(n * units))
  const left = limit(edge(Math.min(a.x, b.x)), 0, units - 1)
  const top = limit(edge(Math.min(a.y, b.y)), 0, units - 1)
  const right = Math.max(left + 1, edge(Math.max(a.x, b.x)))
  const bottom = Math.max(top + 1, edge(Math.max(a.y, b.y)))
  return { left, top, right, bottom, aspect }
}
export function shiftRegion(r: SourceRegion, dx: number, dy: number, resize = false): SourceRegion {
  if (resize)
    return { ...r, right: limit(r.right + dx, r.left + 1), bottom: limit(r.bottom + dy, r.top + 1) }
  dx = limit(dx, -r.left, units - r.right)
  dy = limit(dy, -r.top, units - r.bottom)
  return { ...r, left: r.left + dx, top: r.top + dy, right: r.right + dx, bottom: r.bottom + dy }
}
export function regionBounds(width: number, height: number, selection?: SourceRegion) {
  if (
    !Number.isInteger(width) ||
    width < 1 ||
    width > 8192 ||
    !Number.isInteger(height) ||
    height < 1 ||
    height > 8192 ||
    width * height > 34_000_000
  )
    throw Error('采集画面尺寸超出截图范围')
  if (!selection) return { x: 0, y: 0, width, height }
  const r = sourceRegion.parse(selection)
  if (!compatibleShape(width / height, r.aspect)) throw Error('画面比例已变化，请重新框选')
  // Round outwards at native resolution to preserve the selected edges.
  const x = Math.floor((r.left * width) / units)
  const y = Math.floor((r.top * height) / units)
  return {
    x,
    y,
    width: Math.ceil((r.right * width) / units) - x,
    height: Math.ceil((r.bottom * height) / units) - y,
  }
}
