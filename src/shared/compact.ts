type Rect = { x: number; y: number; width: number; height: number }
export const compactMin = [360, 232] as const
export const compactHeader = 40
const between = (n: number, lower: number, upper: number) => Math.max(lower, Math.min(n, upper))
export function visibleBounds(bounds: Rect, area: Rect) {
  const width = Math.min(area.width, bounds.width),
    height = Math.min(area.height, bounds.height)
  return {
    x: between(bounds.x, area.x, area.x + area.width - width),
    y: between(bounds.y, area.y, area.y + area.height - height),
    width,
    height,
  }
}
export function compactBounds(area: Rect, ratio: number) {
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 32) throw Error('无法读取当前画面大小')
  const aspect = between(ratio, 0.52, 2.5)
  const maxHeight = Math.max(compactMin[1], Math.min(area.height - 32, Math.round(area.height * 0.76)))
  const span = between(Math.round(area.width * 0.31), 402, 592)
  const width = between(
    Math.round(Math.min(span, (maxHeight - compactHeader) * aspect)),
    compactMin[0],
    area.width - 32,
  )
  const height = between(Math.round(width / aspect) + compactHeader, compactMin[1], maxHeight)
  return visibleBounds(
    { width, height, x: area.x + area.width - width - 16, y: area.y + area.height - height - 16 },
    area,
  )
}
