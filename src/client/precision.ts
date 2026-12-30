import type { Position } from './viewport'

export type Box = { left: number; top: number; width: number; height: number }
const edge = (v: number, max = 1) => Math.max(0, Math.min(max, v))

// Bounds of the actually visible desktop, in normalized coordinates.
// An enlarged desktop may extend beyond all four edges of the viewport.
export function aimAt(frame: Box, area: Box, point: Position) {
  if (frame.width <= 0 || frame.height <= 0 || area.width <= 0 || area.height <= 0) return
  const x1 = Math.max(frame.left, area.left),
    x2 = Math.min(frame.left + frame.width, area.left + area.width)
  const y1 = Math.max(frame.top, area.top),
    y2 = Math.min(frame.top + frame.height, area.top + area.height)
  if (x2 <= x1 || y2 <= y1) return
  const x = edge((Math.max(x1, Math.min(x2, point.x)) - frame.left) / frame.width)
  const y = edge((Math.max(y1, Math.min(y2, point.y)) - frame.top) / frame.height)
  if (!Number.isFinite(x) || !Number.isFinite(y)) return
  return { x, y }
}
export function aimPosition(frame: Box, area: Box, target: Position) {
  return {
    x: frame.left - area.left + target.x * frame.width,
    y: frame.top - area.top + target.y * frame.height,
  }
}
export function precisionTarget(
  frame: Box,
  area: Box,
  origin: Position,
  start: Position,
  current: Position,
  gain: number,
) {
  const deltaX = (current.x - start.x) * gain,
    deltaY = (current.y - start.y) * gain
  return aimAt(frame, area, {
    x: frame.left + origin.x * frame.width + deltaX,
    y: frame.top + origin.y * frame.height + deltaY,
  })
}
export function lensPosition(area: Box, finger: Position, top: boolean, mark?: Position) {
  const width = Math.min(area.width - 12, 170),
    height = Math.min(area.height - 14, 110, width * 0.68)
  if (width < 72 || height < 48) return
  const p = { x: finger.x - area.left, y: finger.y - area.top }
  const clearance = area.height >= height + 70 ? 62 : 6
  const low = top ? clearance : 6,
    high = area.height - height - (top ? 6 : clearance)
  const x = (n: number) => 6 + edge(n - 6, area.width - width - 12)
  const y = (n: number) => low + edge(n - low, high - low)
  const locations = [
    [p.x - width / 2, p.y - height - 58],
    [p.x - width / 2, p.y + 52],
    [p.x - width - 72, p.y - height / 2],
    [p.x + 72, p.y - height / 2],
    [0, low],
    [area.width, low],
    [0, high],
    [area.width, high],
  ]
  let best: Box | undefined,
    cost = Infinity
  for (const [left, up] of locations) {
    const a = x(left),
      b = y(up)
    const gap = (v: Position) =>
      Math.hypot(Math.max(a - v.x, v.x - a - width, 0), Math.max(b - v.y, v.y - b - height, 0))
    const next = Math.max(0, 48 - gap(p)) * 10 + (mark ? Math.max(0, 24 - gap(mark)) * 10 : 0)
    if (next < cost) {
      best = { left: a, top: b, width, height }
      cost = next
    }
    if (!next) break
  }
  return best
}
