import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { profiles } from '../src/shared/protocol'
import { EncoderStart, MotionRate, streamFrameLimit } from '../src/client/motion-rate'

test('capture changes with 720p60, bandwidth and fallback codecs but never exceeds the requested rate', () => {
  const high = { ...profiles.economy, fps: 60, mbps: 6 }
  assert.equal(streamFrameLimit(high, 'H264'), 60)
  assert.equal(streamFrameLimit(profiles.economy, 'H264'), 30)
  assert.equal(streamFrameLimit({ ...high, mbps: 2 }, 'H264'), 30)
  assert.equal(streamFrameLimit({ ...high, height: 1080 }, 'H264'), 30)
  assert.equal(streamFrameLimit(high, 'VP8'), 30)
  assert.equal(streamFrameLimit(high, 'JPEG'), 12)
  assert.equal(streamFrameLimit({ ...high, fps: 10 }, 'JPEG'), 10)
  assert.equal(streamFrameLimit({ ...high, fps: 144 }, 'H264'), 60)
})

test('编码器刚启动时只排入一个关键帧，冷启动不误判成连续超载', () => {
  const setup = new EncoderStart(900)
  for (const at of [915, 936, 949, 997]) assert.equal(setup.hold(at), true)
  assert.equal(setup.measure(1017), false)
  assert.equal(setup.hold(1018), false)
  assert.equal(setup.measure(1030), true)
  const buffered = new EncoderStart(0)
  assert.equal(buffered.hold(189), true)
  assert.equal(buffered.hold(190), false)
  assert.equal(buffered.measure(290), true)
  assert.equal(buffered.measure(318), true)
})

function feed(rate: MotionRate, start = 0, amount = 58, encode = 10, queue = 4) {
  let t = start
  while (amount--) {
    rate.allow(true, t, queue)
    rate.sample(encode, t, queue)
    t += 34
  }
  return t
}
test('motion mode needs many healthy samples and a stable time window', () => {
  const r = new MotionRate()
  assert.ok(!r.allow(true, 0))
  const first = feed(r, 0, 35)
  assert.ok(!r.allow(true, first, 1))
  const last = feed(r, first, 24)
  assert.ok(r.allow(true, last, 1))
  assert.ok(!r.allow(false, last + 70, 1))
  assert.ok(!r.allow(true, last + 120, 1))
})
test('motion does not increase after sporadic frames, nonfinite clocks or a missing delivery baseline', () => {
  const r = new MotionRate()
  for (let i = 1; i < 50; i++) {
    r.allow(true, i * 2400, 1)
    r.sample(7, i * 2400, 1)
    assert.equal(r.allow(true, i * 2400 + 5, 1), false)
  }
  r.reset()
  for (let i = 1; i < 100; i++) {
    r.allow(true, i * 34, 5)
    r.sample(i % 2 ? NaN : 56, i * 34)
  }
  assert.ok(!r.allow(true, 4000, 5))
})
test('return to 30 FPS after pressure and avoid immediate reconfiguration', () => {
  const r = new MotionRate()
  let t = feed(r)
  assert.ok(r.allow(true, t, 3))
  t = feed(r, t, 2, 44, 10)
  assert.ok(r.allow(true, t, 3))
  t = feed(r, t, 2, 44, 10)
  assert.ok(!r.allow(true, t, 3))
  t = feed(r, t, 180)
  assert.ok(!r.allow(true, t, 3))
  t = feed(r, t, 169)
  assert.ok(r.allow(true, t, 3))
  assert.ok(!r.allow(true, t + 30, 280))
})
test('when higher frame rate fails, the original 30 FPS profile wins for this stream', () => {
  const r = new MotionRate()
  const t = feed(r)
  assert.ok(r.allow(true, t, 3))
  r.disable()
  r.reset()
  assert.ok(!r.allow(true, feed(r, t, 800), 3))
})
