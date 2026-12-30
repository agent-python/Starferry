import test from 'node:test'
import { strict as assert } from 'node:assert'
import { PlaybackWatch } from '../src/client/playback-watch'

test('a stuck player needs advancing pictures over multiple timer samples', () => {
  const monitor = new PlaybackWatch()
  for (let i = 0; i <= 4; i++) assert.equal(monitor.stalled(i * 750, 100 + i, 88), false)
  assert.equal(monitor.stalled(3750, 105, 88), true)
  assert.equal(monitor.stalled(4500, 106, 89), false)
  monitor.reset()
  assert.equal(monitor.stalled(9000, 142, 89), false)
})
test('normal presentation, static content and decoder silence never trigger display fallback', () => {
  const m = new PlaybackWatch()
  for (let i = 0; i < 200; i++) assert.equal(m.stalled(i * 650, i * 4, Math.floor(i / 3)), false)
  for (let i = 200; i < 260; i++) assert.equal(m.stalled(i * 650, 814, 66), false)
  for (let i = 260; i < 360; i++) assert.equal(m.stalled(i * 650, 814 + Math.floor(i / 5), 66), false)
})
test('a throttled task, a reset playback clock or invalid data restarts observations', () => {
  const m = new PlaybackWatch()
  for (const [start, count] of [
    [0, 8],
    [18000, 15],
    [0, 5],
    [2000, 1],
    [3000, 200],
  ]) {
    for (let i = 0; i < 4; i++) assert.equal(m.stalled(start + i * 750, count + i, 2), false)
  }
  for (const n of [NaN, Infinity, -1]) assert.equal(m.stalled(9200, n, 2), false)
  assert.equal(m.stalled(64000, 210, 2), false)
})
