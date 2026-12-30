import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { exportBook, importBook, rememberDevice, bookSchema } from '../src/shared/book'
import type { Device } from '../src/shared/config'

const d: Device = {
  id: '123456789',
  label: '书房',
  group: '家用',
  origin: 'https://192.168.1.5:43826',
  fingerprint: 'c'.repeat(64),
  favorite: true,
  last: 42,
  mac: '01:02:03:04:05:06',
  broadcast: '192.168.1.255',
}
test('地址簿备份不导出历史、硬件信息、信任指纹或凭证', () => {
  const text = exportBook([d])
  assert.equal(text.includes(d.fingerprint), false)
  for (const key of ['last', 'mac', 'broadcast', 'token', 'pin', 'secret', 'fingerprint'])
    assert.ok(!(key in JSON.parse(text).devices[0]))
  const restored = importBook(text, [])
  assert.deepEqual(restored.fresh, [
    {
      label: d.label,
      id: d.id,
      group: d.group,
      origin: d.origin,
      favorite: true,
      last: 0,
      fingerprint: '',
    },
  ])
  assert.deepEqual(importBook(text, [d]), { fresh: [], skipped: 1 })
  assert.ok(bookSchema.safeParse({ devices: [d], activity: [] }).success)
})
test('拒绝含邀请凭证、外来信任指纹、明文链接和额外配置的地址簿', () => {
  const trial = JSON.parse(exportBook([d]))
  for (const extra of [
    { origin: d.origin + '/#key=12345678' },
    { pin: '12345678' },
    { fingerprint: d.fingerprint },
    { origin: 'http://test.invalid' },
    { label: 'A\u202eB' },
    { mac: 'a' },
    { origin: 'https://user@example.com' },
  ]) {
    const raw = JSON.stringify({ ...trial, devices: [{ ...trial.devices[0], ...extra }] })
    assert.throws(() => importBook(raw, []), /格式错误/)
  }
})
test('保存最近记录时保留用户的名字与分组，换证后接纳新核对的指纹', () => {
  const remote = { ...d, id: '987654321', fingerprint: 'e'.repeat(64), last: 252, label: '远程名称' }
  const saved = rememberDevice([{ ...d, id: '' }], remote)
  assert.equal(saved.length, 1)
  assert.equal(saved[0].label, d.label)
  assert.equal(saved[0].last, 252)
  assert.equal(saved[0].fingerprint, remote.fingerprint)
  assert.equal(saved[0].id, remote.id)
})
