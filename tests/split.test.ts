import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { tileRegion } from '../src/client/detach'
import { coverOptions } from '../src/shared/config'

test('合并预览仅允许分出已存在的格子，拒绝过渡中的单屏和异常参数', () => {
  assert.deepEqual(tileRegion(1920, 540, 2, 0), { left: 0, top: 0, width: 960, height: 540 })
  assert.deepEqual(tileRegion(1920, 1080, 3, 2), { left: 0, top: 540, width: 960, height: 540 })
  assert.deepEqual(tileRegion(1280, 720, 4, 3), { left: 640, top: 360, width: 640, height: 360 })
  for (const [w, h, n, k] of [
    [1920, 1080, 3, 3],
    [1920, 1080, 2, 1],
    [1920, 540, 4, 1],
    [1920, 540, 2, -1],
    [0, 0, 2, 1],
    [640, 180, 2, NaN],
    [1920, 1080, 5, 2],
  ]) {
    assert.equal(tileRegion(w, h, n, k), undefined)
  }
})
test('本机留言限制长度、方向控制符和计时范围，禁止改写固定状态文字', () => {
  assert.deepEqual(coverOptions.parse({ note: ' 本机协作中 ', minutes: 1 }), {
    note: '本机协作中',
    minutes: 1,
  })
  for (const change of [
    { minutes: 2 },
    { minutes: -1 },
    { minutes: 500 },
    { note: 'a'.repeat(49) },
    { note: 'a\u202eb' },
    { note: 'a\nb' },
    { title: 'xxx' },
    { hidden: true },
  ]) {
    assert.ok(!coverOptions.safeParse({ note: '', minutes: 0, ...change }).success)
  }
})
