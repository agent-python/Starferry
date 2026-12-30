import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { pixelAt, regionPng, rgbText, selectRegion } from '../src/client/crop'

test('截图选点限定在图片有效像素内，取色保留前导零', () => {
  const screen = { width: 1440, height: 900 }
  assert.deepEqual(pixelAt(screen, { x: -0.1, y: 1 }), { x: 0, y: 899 })
  assert.deepEqual(pixelAt(screen, { x: 1, y: 0 }), { x: 1439, y: 0 })
  assert.deepEqual(pixelAt(screen, { x: 0.32, y: 0.75 }), { x: 460, y: 675 })
  assert.deepEqual(rgbText(new Uint8ClampedArray([0, 7, 253, 255])), {
    hex: '#0007FD',
    rgb: '0, 7, 253',
  })
})
test('矩形包含首尾像素，允许倒选和单个像素，拒绝不合法区域', async () => {
  const a = { x: 10, y: 5 },
    b = { x: 2, y: 7 }
  assert.deepEqual(selectRegion(a, b), { x: 2, y: 5, width: 9, height: 3 })
  assert.deepEqual(selectRegion(a, b), selectRegion(b, a))
  assert.deepEqual(selectRegion(b, b), { ...b, width: 1, height: 1 })
  const image = { naturalWidth: 30, naturalHeight: 40 } as HTMLImageElement
  for (const part of [
    { x: -1 },
    { x: 30 },
    { x: NaN },
    { x: 1.1 },
    { y: 40 },
    { height: 0 },
    { width: 31 },
    { height: 42 },
  ]) {
    await assert.rejects(regionPng(image, { x: 0, y: 0, width: 2, height: 2, ...part }), /请重新选择/)
  }
})
