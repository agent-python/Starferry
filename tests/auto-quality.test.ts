import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { AutoQuality, qualitySteps } from '../src/client/auto-quality'
import { profiles, quality, type Quality } from '../src/shared/protocol'
import { initialMetrics, type Reading } from '../src/client/stats'

const sample = (second: number, values: Partial<Reading> = {}): Reading => ({
  ...initialMetrics,
  playing: true,
  at: second * 1000,
  width: 1920,
  height: 1080,
  fps: 60,
  packets: 300,
  latency: 72,
  jitter: 6,
  buffer: 21,
  processing: 4,
  ...values,
})
const failed = { loss: 6, missing: 18 }
test('所有画质档位逐步降低且不突破手动设置的上限', () => {
  const variants: Quality[] = [
    ...Object.values(profiles),
    { ...profiles.game, mbps: 1, height: 540, fps: 10 },
  ]
  for (const selected of variants) {
    const levels = qualitySteps(selected)
    assert.deepEqual(levels[0], selected)
    for (let i = 1; i < levels.length; i++) {
      const current = levels[i],
        previous = levels[i - 1]
      assert.ok(quality.safeParse(current).success)
      assert.ok(
        current.fps <= previous.fps &&
          current.height <= previous.height &&
          current.mbps <= previous.mbps,
      )
      assert.notDeepEqual(current, previous)
    }
  }
})
test('不因长距离、静止画面、一次丢包和少量数据而误降档', () => {
  const auto = new AutoQuality(profiles.balanced)
  for (let i = 0; i < 100; i++)
    assert.equal(auto.sample(sample(i, { latency: 320, ...(i === 11 ? failed : {}) })), undefined)
  for (let i = 100; i < 200; i++)
    assert.equal(auto.sample(sample(i, { fps: 0, packets: 1, loss: 100, missing: 1 })), undefined)
  assert.equal(auto.info.step, 0)
})
test('连续弱网才会降档，保护期间有冷却间隔，足够稳定后逐档恢复', () => {
  const auto = new AutoQuality(profiles.balanced)
  for (let i = 1; i < 6; i++) assert.equal(auto.sample(sample(i, failed)), undefined)
  const reduced = auto.sample(sample(6, failed))
  assert.equal(reduced?.mbps, 11)
  assert.equal(reduced?.fps, 45)
  for (let i = 7; i < 18; i++) assert.equal(auto.sample(sample(i, failed)), undefined)
  assert.ok(auto.sample(sample(18, failed)))
  assert.equal(auto.info.step, 2)
  for (let i = 19; i < 44; i++) assert.equal(auto.sample(sample(i)), undefined)
  assert.deepEqual(auto.sample(sample(44)), reduced)
  assert.equal(auto.info.step, 1)
  for (let i = 45; i < 70; i++) assert.equal(auto.sample(sample(i)), undefined)
  assert.deepEqual(auto.sample(sample(70)), profiles.balanced)
  assert.equal(auto.info.step, 0)
})
test('切到后台、暂停或采样间断后重新观察', () => {
  const auto = new AutoQuality(profiles.ultra)
  for (let i = 1; i < 6; i++) auto.sample(sample(i, failed))
  auto.sample(sample(6, failed), false)
  for (let i = 7; i < 12; i++) auto.sample(sample(i, failed))
  auto.sample(sample(12, { ...failed, playing: false }))
  for (let i = 13; i < 18; i++) auto.sample(sample(i, failed))
  auto.sample(sample(47, failed))
  assert.equal(auto.info.step, 0)
})
test('区分解码瓶颈和缓冲抖动', () => {
  const slow = new AutoQuality(profiles.game),
    lag = new AutoQuality(profiles.game)
  for (let i = 0; i < 6; i++) {
    slow.sample(sample(i, { processing: 22, fps: 38 }))
    lag.sample(sample(i, { buffer: 130, jitter: 60 }))
  }
  assert.equal(slow.info.cause, 'decode')
  assert.equal(lag.info.cause, 'network')
})
test('长播放缓冲和少数孤立抖动不阻止恢复，持续异常仍重置观察窗口', () => {
  const a = new AutoQuality(profiles.balanced)
  for (let i = 1; i <= 6; i++) a.sample(sample(i, failed))
  for (let i = 7; i <= 32; i++) {
    a.sample(sample(i, { buffer: 158, jitter: i === 14 || i === 24 ? 35 : 11 }), true, 150)
  }
  assert.equal(a.info.step, 0)
  const b = new AutoQuality(profiles.balanced)
  for (let i = 1; i <= 6; i++) b.sample(sample(i, failed))
  for (let i = 7; i <= 32; i++) b.sample(sample(i, { buffer: i === 18 || i === 19 ? 151 : 12 }))
  assert.equal(b.info.step, 1)
  for (let i = 33; i <= 45; i++) b.sample(sample(i))
  assert.equal(b.info.step, 0)
})
test('恢复期间遇到明显丢包或画面持续静止，等待稳定后才升档', () => {
  const a = new AutoQuality(profiles.game)
  for (let i = 1; i <= 6; i++) a.sample(sample(i, failed))
  for (let i = 7; i <= 32; i++) a.sample(sample(i, i === 24 ? failed : {}))
  assert.equal(a.info.step, 1)
  for (let i = 33; i <= 60; i++) a.sample(sample(i, { fps: 0, packets: 0 }))
  assert.equal(a.info.step, 1)
  for (let i = 61; i <= 86; i++) a.sample(sample(i))
  assert.equal(a.info.step, 0)
})
