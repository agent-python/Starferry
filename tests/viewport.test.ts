import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import {
  anchoredOffset,
  boundedOffset,
  sourcePoint,
  pairPoint,
  stackPair,
} from '../src/client/viewport'
import { fitSize } from '../src/client/control'
const area = { width: 900, height: 600 }
test('双画面只在双屏输入已就绪时改排，触点映射回线上左右两幅图', () => {
  const narrow = { width: 390, height: 680 },
    wide = { width: 1600, height: 740 }
  const pair = { width: 1920, height: 540 }
  assert.equal(stackPair('auto', narrow, pair), true)
  assert.equal(stackPair('auto', wide, pair), false)
  assert.equal(stackPair('column', wide, pair), true)
  assert.equal(stackPair('column', narrow, { width: 1440, height: 900 }), false)
  assert.equal(stackPair('row', narrow, pair), false)
  assert.deepEqual(pairPoint({ x: 0.5, y: 0.25 }), { x: 0.25, y: 0.5 })
  assert.deepEqual(pairPoint({ x: 0.5, y: 0.75 }), { x: 0.75, y: 0.5 })
  assert.deepEqual(pairPoint({ x: 0.5, y: 0.75 }, false), { x: 0.25, y: 1 })
  assert.deepEqual(pairPoint({ x: 0.5, y: 0.25 }, true), { x: 0.75, y: 0 })
})
test('高倍缩放锁定指针位置，移动后仍保持同一画面像素', () => {
  const frame = fitSize(1440, 960, 900, 600, 'contain', 1)
  const left = { x: 261, y: 318 }
  const anchor = sourcePoint(area, frame, { dx: 0, dy: 0 }, left)
  const final = { x: 310, y: 268 }
  for (const zoom of [1.8, 2, 3.35, 4]) {
    const size = fitSize(1440, 960, 900, 600, 'contain', zoom)
    const offset = anchoredOffset(area, size, anchor, final)
    const current = sourcePoint(area, size, offset, final)
    assert.ok(Math.abs(current.x - anchor.x) + Math.abs(current.y - anchor.y) < 1e-9)
  }
})
test('拖动受图像边界限制，横向或纵向不足时居中，避免空白', () => {
  assert.deepEqual(boundedOffset(area, { width: 700, height: 900 }, { dx: -30, dy: 190 }), {
    dx: 0,
    dy: 150,
  })
  assert.deepEqual(
    anchoredOffset(area, { width: 1100, height: 340 }, { x: 1, y: 0 }, { x: -400, y: 760 }),
    { dx: -100, dy: 0 },
  )
  assert.deepEqual(boundedOffset(area, { width: 800, height: 598 }, { dx: 34, dy: -500 }), {
    dx: 0,
    dy: 0,
  })
})
test('任意视口和图片比例缩放到边界时都不超出可见范围', () => {
  for (const w of [390, 844, 1920, 2560]) {
    for (const fit of ['contain', 'cover', 'native'] as const)
      for (const z of [0.5, 1, 1.25, 2, 4]) {
        const area = { width: w, height: 768 }
        const frame = fitSize(1440, 900, w, 768, fit, z)
        for (const x of [0, 0.3, 0.8, 1])
          for (const y of [0, 0.25, 0.91, 1]) {
            const at = { x: Math.round(w * (1 - x)), y: Math.round(768 * (1 - y)) }
            const d = anchoredOffset(area, frame, { x, y }, at)
            assert.ok(2 * Math.abs(d.dx) <= Math.max(0, frame.width - w))
            assert.ok(2 * Math.abs(d.dy) <= Math.max(0, frame.height - 768))
          }
      }
  }
})
