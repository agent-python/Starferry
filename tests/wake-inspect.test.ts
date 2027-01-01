import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseAdapters } from '../src/desktop/wake-inspect'
import { action } from '../src/shared/companion'
test('网卡向导区分开关和未报告，过滤无效网卡', () => {
  const nic = { name: '有线连接', mac: '02-00-00-00-00-01', online: true }
  const rows = parseAdapters(
    JSON.stringify([
      { ...nic, s5: '1', magic: 'Disabled', armed: true },
      { ...nic, s5: 'unknown', magic: 'Enabled', armed: false },
      nic,
      { ...nic, mac: '' },
    ]),
  )
  assert.deepEqual(
    rows.map((r) => [r.s5, r.magic, r.armed]),
    [
      [true, false, true],
      [null, true, false],
      [null, null, null],
    ],
  )
  assert(!action.safeParse({ type: 'wake-inspect', command: 'custom' }).success)
  assert.deepEqual(parseAdapters('[]'), [])
})
