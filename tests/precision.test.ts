import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { aimAt, aimPosition, precisionTarget, lensPosition } from '../src/client/precision'

const area = { left: 40, top: 60, width: 360, height: 450 }
test('精细指针限制到可见画面，保留亚像素移动，覆盖缩放和留边', () => {
  const full = { left: -140, top: -165, width: 720, height: 900 }
  assert.deepEqual(aimAt(full, area, { x: -900, y: 2e3 }), { x: 0.25, y: 0.75 })
  const small = { left: 40, top: 160, width: 360, height: 250 }
  assert.deepEqual(aimAt(small, area, { x: -20, y: 900 }), { x: 0, y: 1 })
  const mid = { x: 0.5, y: 0.5 }
  assert.deepEqual(aimPosition(small, area, mid), { x: 180, y: 225 })
  assert.deepEqual(precisionTarget(small, area, mid, { x: 120, y: 340 }, { x: 124, y: 342 }, 0.25), {
    x: 181 / 360,
    y: 125.5 / 250,
  })
  assert.equal(aimAt(full, { ...area, left: 1200 }, mid), undefined)
  assert.equal(aimAt({ ...small, width: 0 }, area, mid), undefined)
  assert.equal(aimAt(full, area, { x: NaN, y: 50 }), undefined)
})
test('指尖放大镜在移动横屏、窄屏和四角均留在可见范围内', () => {
  for (const [width, height] of [
    [320, 180],
    [210, 98],
    [390, 620],
    [864, 258],
  ]) {
    for (const x of [0, width * 0.5, width])
      for (const y of [0, height * 0.5, height])
        for (const top of [true, false]) {
          const r = lensPosition({ left: 20, top: 50, width, height }, { x: x + 20, y: y + 50 }, top)!
          assert.ok(
            r.left >= 0 && r.top >= 0 && r.left + r.width <= width && r.top + r.height <= height,
          )
          if (height >= 180) assert.ok(top ? r.top >= 60 : r.top + r.height <= height - 60)
        }
  }
  assert.equal(lensPosition({ ...area, height: 26 }, { x: 120, y: 145 }, false), undefined)
})
