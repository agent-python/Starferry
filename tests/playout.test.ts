import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  applyProfile,
  defaults,
  mobileSessionSettings,
  deviceProfile,
  settings,
  webPrefs,
  profileDefaults,
} from '../src/shared/config'
import { setReceiverDelay } from '../src/client/playout'

test('兼容已有配置，0 表示低延迟请求，独立偏好不应覆盖安全或权限项', () => {
  const {
    playout: _ignore,
    mobileNotice: _notice,
    mobileQuality: _quality,
    network,
    ...other
  } = defaults()
  const { mediaPath: _path, ...prior } = network
  const old = { ...other, network: prior }
  const migrated = settings.parse(old)
  assert.equal(migrated.network.mediaPath, 'auto')
  assert.equal(migrated.mobileNotice, 500)
  assert.equal(webPrefs({ ...old, mobileNotice: 0 }).mobileNotice, 0)
  assert.equal(settings.safeParse({ ...old, mobileNotice: -50 }).success, false)
  assert.equal(migrated.mobileQuality, 'economy')
  assert.equal(webPrefs({ ...migrated, mobileQuality: 'low' }).mobileQuality, 'low')
  assert.equal('network' in webPrefs({ ...migrated, network: { ...network, mediaPath: 'web' } }), false)
  assert.equal(migrated.playout, null)
  assert.equal(deviceProfile.parse({ ...profileDefaults(migrated), playout: undefined }).playout, null)
  for (const mode of [null, 0, 30, 75, 150] as const) {
    const hit = applyProfile(migrated, { ...profileDefaults(migrated), playout: mode })
    assert.equal(hit.playout, mode)
    assert.equal(migrated.playout, null)
    assert.deepEqual(webPrefs({ ...hit }), {
      name: hit.name,
      theme: hit.theme,
      quality: hit.quality,
      mobileQuality: hit.mobileQuality,
      mobileNotice: hit.mobileNotice,
      codec: hit.codec,
      playout: mode,
      protectVideo: hit.protectVideo,
      computerSound: hit.computerSound,
      fit: hit.fit,
      cursorSpeed: hit.cursorSpeed,
    })
  }
  for (const mode of [true, 15, 300, 1.5, '0', -5, Infinity])
    assert.equal(settings.safeParse({ ...old, playout: mode }).success, false)
})

test('专网跟手档保留码率上限，旧版和省流设置保持不变，设备单独设置优先', () => {
  const old = defaults()
  const smooth = settings.parse({ ...old, ...webPrefs({ mobileQuality: 'smooth' }) })
  const baseline = mobileSessionSettings(old, true).quality
  assert.equal(baseline.fps, 30)
  assert.deepEqual(mobileSessionSettings(smooth, false).quality, baseline)
  const active = mobileSessionSettings(smooth, true)
  assert.deepEqual(active.quality, { ...baseline, fps: 60, mbps: 4 })
  assert.equal(mobileSessionSettings({ ...smooth, mobileQuality: 'low' }, true).quality.fps, 15)
  assert.deepEqual(
    mobileSessionSettings({ ...smooth, mobileQuality: 'custom' }, true).quality,
    old.quality,
  )
  assert.deepEqual(applyProfile(active, profileDefaults(old)).quality, old.quality)
})

test('同一接收器只设置一次，同时支持音视频和恢复自动', () => {
  let state: number | null = null,
    writes = 0
  const r = {
    get jitterBufferTarget() {
      return state
    },
    set jitterBufferTarget(v: number | null) {
      state = v
      writes++
    },
  }
  const s = { jitterBufferTarget: null as number | null }
  assert.equal(setReceiverDelay([r, r, s], 0), true)
  assert.deepEqual([r.jitterBufferTarget, s.jitterBufferTarget, writes], [0, 0, 1])
  assert.equal(setReceiverDelay([r, s], null), true)
  assert.deepEqual([r.jitterBufferTarget, s.jitterBufferTarget, writes], [null, null, 2])
})

test('接收器不支持或拒绝请求时回滚，避免音频视频偏好不一致', () => {
  for (const late of [
    {},
    {
      get jitterBufferTarget() {
        return null
      },
    },
    {
      get jitterBufferTarget() {
        return null
      },
      set jitterBufferTarget(_v: number | null) {},
    },
    {
      get jitterBufferTarget() {
        return null
      },
      set jitterBufferTarget(_v: number | null) {
        throw Error('rejected')
      },
    },
  ]) {
    const early = { jitterBufferTarget: 75 }
    assert.equal(
      setReceiverDelay([early, late as Pick<RTCRtpReceiver, 'jitterBufferTarget'>], 150),
      false,
    )
    assert.equal(early.jitterBufferTarget, 75)
    assert.equal(setReceiverDelay([early], null), true)
  }
  assert.equal(setReceiverDelay([], 0), false)
  assert.equal(setReceiverDelay([], null), true)
})
