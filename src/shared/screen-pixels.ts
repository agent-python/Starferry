export type ScreenPixels = { width: number; height: number; refreshHz?: number }

// Android returns the physical mode, in the display's natural orientation.
// Desktop uses the monitor containing the largest part of this window.
export function parseScreen(value: unknown): ScreenPixels | undefined {
  if (typeof value !== 'string' || !/^\d{1,5} \d{1,5} \d{1,4}$/.test(value)) return
  const [width, height, hz] = value.split(' ').map(Number)
  if (width < 2 || height < 2 || width > 65536 || height > 65536 || hz > 1000) return
  return { width, height, ...(hz ? { refreshHz: hz } : {}) }
}
export function estimateScreen(
  width: number,
  height: number,
  density: number,
): ScreenPixels | undefined {
  if (!Number.isFinite(density) || density <= 0) return
  return parseScreen([Math.round(width * density), Math.round(height * density), 0].join(' '))
}
