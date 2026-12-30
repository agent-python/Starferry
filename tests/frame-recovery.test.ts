import { strict as assert } from 'node:assert'
import test from 'node:test'
import { FrameRecovery } from '../src/client/frame-recovery'

test('foreground requires a new ordered pong before accepting a decoded picture', () => {
  const r = new FrameRecovery()
  r.painted(20)
  assert.ok(r.request(100, 'foreground'))
  assert.ok(!r.request(200, 'manual'))
  r.key()
  r.painted(400)
  assert.ok(!r.acknowledged(99, 2000) && !r.acknowledged(Number.NaN, 2020))
  assert.equal(r.overdue(8000), false)
  assert.ok(r.acknowledged(102, 8010))
  assert.ok(!r.acknowledged(102, 8020))
  assert.ok(!r.overdue(9500))
  r.painted(9700)
  assert.ok(!r.overdue(12000))
  assert.ok(r.overdue(13000))
})
test('silence on a slow path never changes the codec and retries back off', () => {
  const r = new FrameRecovery()
  assert.equal(r.overdue(0), false)
  for (let i = 1; i <= 4; i++) {
    const now = i * 6600
    assert.ok(r.overdue(now))
    assert.deepEqual(r.request(now, 'stalled'), { fallback: false })
    assert.ok(r.acknowledged(now, now + 10))
  }
  assert.ok(!r.overdue(34000))
  assert.ok(r.overdue(39000))
  r.painted(40000)
  assert.ok(r.overdue(43300))
})
test('no VP8 output for multiple keyframes selects photos after one reinitialization', () => {
  const r = new FrameRecovery()
  r.painted(400)
  r.key()
  assert.deepEqual(r.request(3800, 'stalled'), { fallback: false })
  assert.ok(r.acknowledged(3800, 3900))
  r.key()
  assert.deepEqual(r.request(7300, 'stalled'), { fallback: true })
  assert.ok(r.acknowledged(7300, 7400))
  assert.deepEqual(r.request(14000, 'stalled'), { fallback: false })
  r.reset()
  assert.ok(!r.acknowledged(14000, 14500))
  assert.ok(!r.overdue(30000))
})
test('a fresh image clears the silent decoder count', () => {
  const r = new FrameRecovery()
  r.key()
  r.key()
  r.request(3300, 'stalled')
  assert.ok(r.acknowledged(3300, 3500))
  r.painted(3600)
  r.key()
  r.key()
  assert.deepEqual(r.request(7000, 'stalled'), { fallback: false })
})
