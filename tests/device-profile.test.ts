import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  applyProfile,
  defaults,
  deviceProfile,
  profileDefaults,
  type Device,
} from '../src/shared/config'
import { bookSchema, exportBook, findDevice, importBook, rememberDevice } from '../src/shared/book'
import { profiles } from '../src/shared/protocol'

const original = defaults('测试客户端')
const target: Device = {
  origin: 'https://192.168.8.15:43826',
  id: '138712346',
  fingerprint: 'e'.repeat(64),
  last: 12,
  favorite: true,
  label: '测试电脑',
  profile: {
    ...profileDefaults(original),
    quality: { ...profiles.game },
    fit: 'cover',
    protectVideo: false,
    codec: 'AV1',
    cursorSpeed: 1.2,
    mode: 'watch',
  },
}
test('独立连接设置只影响白名单中的媒体和交互参数', () => {
  const profile = target.profile!
  const settings = applyProfile(original, profile)
  assert.deepEqual(settings.quality, profiles.game)
  assert.equal(settings.codec, 'AV1')
  assert.equal(settings.cursorSpeed, 1.2)
  assert.equal(settings.network, original.network)
  assert.equal(settings.name, original.name)
  assert.ok(!('mode' in settings))
  assert.deepEqual(original, defaults('测试客户端'))
  assert.ok(deviceProfile.safeParse(profile).success)
  assert.ok(!deviceProfile.safeParse({ ...profile, network: { token: 'unsafe' } }).success)
  assert.ok(!deviceProfile.safeParse({ ...profile, quality: { ...profile.quality, fps: 800 } }).success)
  assert.ok(!deviceProfile.safeParse({ ...profile, cursorSpeed: 4 }).success)
  assert.ok(!deviceProfile.safeParse({ ...profile, recordHistory: true }).success)
})
test('设备独立设置兼容旧书签，不随地址簿导入导出', () => {
  const copy = bookSchema.parse({
    devices: [target, { ...target, id: '', profile: undefined }],
    activity: [],
  })
  assert.deepEqual(copy.devices[0].profile, target.profile)
  const raw = exportBook([target])
  for (const key of ['profile', 'mode', 'quality', 'codec', 'cursorSpeed', 'fingerprint'])
    assert.ok(!raw.includes(key))
  assert.ok(!importBook(raw, []).fresh[0].profile)
  assert.deepEqual(findDevice([target], target), target)
  assert.equal(findDevice([target], { ...target, id: '799912321' }), undefined)
  assert.equal(findDevice([target], { ...target, origin: 'https://192.168.8.15:43827' }), undefined)
  assert.equal(findDevice([target], { ...target, fingerprint: 'f'.repeat(64) }), undefined)
  assert.equal(findDevice([{ ...target, id: '' }], target)?.label, target.label)
})
test('最近使用记录保留设备设置，证书变化时停止复用旧设置', () => {
  const recent = rememberDevice([target], { ...target, last: 238, profile: undefined, favorite: false })
  assert.deepEqual(recent[0].profile, target.profile)
  assert.equal(recent[0].last, 238)
  assert.equal(recent[0].favorite, true)
  const changed = rememberDevice([target], { ...target, fingerprint: 'd'.repeat(64), last: 345 })
  assert.equal(changed[0].profile, undefined)
  assert.equal(changed[0].last, 345)
})
