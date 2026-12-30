import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { FrameTiming, timeline } from '../src/client/frame-timing'
test('只保留有效的采集和接收耗时，按窗口取中位并在读取后清空', () => {
  const clock = new FrameTiming()
  for (const d of [101, 102, 103, 800])
    clock.add({ captureTime: 2000 - d, receiveTime: 1980, expectedDisplayTime: 2000 })
  assert.deepEqual(clock.take(), { captureToDisplay: 102.5, receiveToDisplay: 20, timedFrames: 4 })
  assert.equal(clock.take().captureToDisplay, undefined)
  for (const captureTime of [0, NaN, Infinity, -1, 1, 10005, 9999, undefined])
    clock.add({ captureTime, receiveTime: 9995, expectedDisplayTime: 10000 })
  const data = clock.take()
  assert.equal(data.captureToDisplay, undefined)
  assert.equal(data.receiveToDisplay, 5)
  assert.equal(data.timedFrames, undefined)
  for (let i = 0; i < 2000; i++) clock.add({ captureTime: 100, expectedDisplayTime: 499 })
  assert.equal(clock.take().timedFrames, 32)
  clock.add({ captureTime: 100, expectedDisplayTime: 200 })
  assert.equal(clock.take().captureToDisplay, undefined)
})
test('折线图跳过缺测区间，不把暂停和无效值画成零耗时', () => {
  const a = timeline([1000, ...new Array(35).fill(undefined), 52, 22, NaN, -1, 0])
  assert.equal(a.points, 3)
  assert.equal(a.ceiling, 60)
  assert.equal(a.line.match(/M/g)?.length, 2)
  assert.equal(a.line.match(/L/g)?.length, 1)
  assert.equal(timeline([]).ceiling, 50)
})
