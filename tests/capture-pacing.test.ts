import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { CapturePacing } from '../src/client/capture-pacing'
import { parseScreen, estimateScreen } from '../src/shared/screen-pixels'

test('Native display modes and fallback pixels are bounded and omit unknown refresh rates', () => {
  assert.deepEqual(parseScreen('1920 1080 60'), { width: 1920, height: 1080, refreshHz: 60 })
  assert.deepEqual(parseScreen('1440 3200 120'), { width: 1440, height: 3200, refreshHz: 120 })
  assert.deepEqual(estimateScreen(390, 844, 2.75), { width: 1073, height: 2321 })
  assert.equal(estimateScreen(1, 100, 1), undefined)
  assert.equal(estimateScreen(800, 600, Infinity), undefined)
  for (const bad of [
    null,
    '',
    '-1 1080 60',
    '800 600',
    '800 600 60 garbage',
    '800 600 1001',
    '65537 4320 60',
    '0 0 60',
  ])
    assert.equal(parseScreen(bad), undefined)
})

test('Capture pacing keeps fractional deadlines on a jittered 60 Hz source without long-term drift', () => {
  for (const fps of [12, 15, 30, 60]) {
    const clock = new CapturePacing()
    const frames: number[] = []
    for (let i = 0; i < 3600; i++) {
      const t = (i * 1000) / 60 + [0, 1, -0.7, 0.9, -1.1, 0.8][i % 6]
      if (clock.eligible(t, fps)) {
        clock.mark(t, fps)
        frames.push(t)
      }
    }
    assert.ok(Math.abs(frames.length - fps * 60) <= 1, [fps, frames.length].join('/'))
    for (let i = 1; i < frames.length; i++) assert.ok(frames[i] - frames[i - 1] > (1000 / fps) * 0.55)
  }
})

test('Dropped frames, rate changes and clock jumps never result in a backlog burst', () => {
  const clock = new CapturePacing()
  clock.mark(100, 60)
  assert.equal(clock.eligible(101, 60), false)
  assert.equal(clock.eligible(101, 30), true)
  clock.mark(101, 30)
  clock.mark(5000, 30)
  assert.equal(clock.eligible(5001, 30), false)
  assert.equal(clock.eligible(5034, 30), true)
  assert.equal(clock.eligible(NaN, 30), false)
  assert.equal(clock.eligible(6000, 0), false)
  assert.equal(clock.eligible(3, 30), true)
  clock.reset()
  assert.ok(clock.eligible(0, 60))
})

test('Timer fallback covers detached sources and reset retires stale callbacks', (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout'] })
  const pacing = new CapturePacing()
  const callbacks: Array<() => void> = []
  let calls = 0,
    cancelled = 0
  const source = {
    requestVideoFrameCallback: (fn: () => void) => callbacks.push(fn),
    cancelVideoFrameCallback: (n: number) => {
      cancelled = n
    },
  } as unknown as HTMLVideoElement
  const run = () => {
    calls++
    pacing.watch(source, 30, run)
  }
  pacing.watch(source, 30, run)
  ctx.mock.timers.tick(34)
  assert.equal(calls, 1)
  assert.equal(callbacks.length, 1)
  callbacks[0]()
  assert.equal(calls, 2)
  ctx.mock.timers.tick(32)
  assert.equal(calls, 2)
  pacing.reset()
  assert.equal(cancelled, 2)
  callbacks[1]()
  ctx.mock.timers.tick(200)
  assert.equal(calls, 2)
  pacing.watch({} as HTMLVideoElement, 30, () => {
    calls++
  })
  ctx.mock.timers.tick(40)
  assert.equal(calls, 3)
  pacing.reset()
})
