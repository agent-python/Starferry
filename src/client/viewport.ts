import { clamped } from './control'

export type Size = { width: number; height: number }
export type Position = { x: number; y: number }
export type Offset = { dx: number; dy: number }
export type DualLayout = 'auto' | 'row' | 'column'

// The wire always carries a 2 × 1 grid. Choose a more legible local layout
// only after a new video frame has actually adopted the two-tile aspect.
export function stackPair(layout: DualLayout, area: Size, source: Size) {
  if (!source.height || !area.height || Math.abs(source.width / source.height - 32 / 9) > 0.1)
    return false
  return layout === 'column' || (layout === 'auto' && area.width / area.height < 1.5)
}
export function pairPoint(point: Position, second = point.y >= 0.5): Position {
  return { x: (clamped(point.x) + Number(second)) / 2, y: clamped(point.y * 2 - Number(second)) }
}

/** Keep each edge inside the viewport when the image overflows. Letterboxed axes stay centered. */
export function boundedOffset(area: Size, image: Size, offset: Offset): Offset {
  const x = Math.max(0, (image.width - area.width) / 2),
    y = Math.max(0, (image.height - area.height) / 2)
  return { dx: clamped(offset.dx, -x, x) || 0, dy: clamped(offset.dy, -y, y) || 0 }
}

/** Preserve a normalized point under the gesture, even if a component render skips some moves. */
export function anchoredOffset(area: Size, image: Size, origin: Position, at: Position) {
  return boundedOffset(area, image, {
    dx: at.x - area.width / 2 + (0.5 - origin.x) * image.width,
    dy: at.y - area.height / 2 + (0.5 - origin.y) * image.height,
  })
}

export function sourcePoint(area: Size, image: Size, offset: Offset, at: Position) {
  return {
    x: clamped(0.5 + (at.x - area.width / 2 - offset.dx) / Math.max(1, image.width)),
    y: clamped(0.5 + (at.y - area.height / 2 - offset.dy) / Math.max(1, image.height)),
  }
}
