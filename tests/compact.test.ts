import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { compactBounds, compactHeader, visibleBounds } from '../src/shared/compact'
test('compact mode fits the active monitor excluding taskbars and handles negative monitor positions', () => {
  for (const area of [
    { x: 0, y: 0, width: 1920, height: 1040 },
    { x: -2560, y: -400, width: 2560, height: 1390 },
    { x: 900, y: 150, width: 800, height: 603 },
    { x: 0, y: 0, width: 361, height: 240 },
  ]) {
    for (const ratio of [1, 16 / 9, 32 / 9, 9 / 16, 4 / 3, 21 / 9]) {
      const rect = compactBounds(area, ratio)
      assert.ok(rect.width >= 360 && rect.height >= 232 && rect.width <= 592)
      assert.deepEqual(visibleBounds(rect, area), rect)
    }
  }
  const b = compactBounds({ x: 0, y: 40, width: 1500, height: 920 }, 16 / 9)
  assert.ok(Math.abs(b.width / (b.height - compactHeader) - 16 / 9) < 0.01)
})
test('restoring after a monitor disappears remains on the destination screen', () => {
  const area = { x: 500, y: 60, width: 1024, height: 700 }
  const moved = visibleBounds({ x: -1000, y: 49, width: 1160, height: 790 }, area)
  assert.deepEqual(moved, area)
  for (const invalid of [NaN, Infinity, 0, -2, 1000]) assert.throws(() => compactBounds(area, invalid))
})
