import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { clipPackets, ClipReader, drawingPackets } from '../src/client/packets'
import { dataMessage, maxText, type Point } from '../src/shared/protocol'
import { Transfers, type Row, encodeChunk } from '../src/client/transfer'
import { setImmediate as flush } from 'node:timers/promises'

test('剪贴板分段保持中文、控制符和跨段表情，单个数据包小于 16 KiB', () => {
  for (const payload of [
    '好',
    '\x00'.repeat(maxText),
    '中'.repeat(2047) + '🌊' + '文'.repeat(63487),
    '😀'.repeat(maxText / 2),
  ]) {
    const reader = new ClipReader(),
      messages = clipPackets(payload)
    assert.ok(messages.length > 0)
    let complete
    for (const part of messages) {
      const raw = JSON.stringify(part)
      assert.ok(Buffer.byteLength(raw) < 16384)
      assert.ok(dataMessage.safeParse(JSON.parse(raw)).success)
      complete = reader.read(JSON.parse(raw))
    }
    assert.equal(complete, payload)
  }
  assert.equal(clipPackets('1'.repeat(maxText + 1)).length, 0)
})
test('拒绝缺段、乱序、超时与撤权后残留的剪贴板内容', () => {
  const reader = new ClipReader(),
    parts = clipPackets('文'.repeat(4800))
  assert.equal(reader.read(parts[1]), undefined)
  assert.equal(reader.read(parts[0]), undefined)
  assert.equal(reader.read(parts[2]), undefined)
  reader.read(parts[0], 0)
  reader.read(parts[1], 17000)
  assert.equal(reader.read(parts[2], 17000), undefined)
  reader.read(parts[0])
  reader.read(parts[1])
  reader.reset()
  assert.equal(reader.read(parts[2]), undefined)
})
test('长标注在分段边缘保留连续点，末端坐标保真', () => {
  const points = Array.from({ length: 2048 }, (_, i) => [i / 2047, (2047 - i) / 2047] as Point)
  const segments = drawingPackets({ t: 'draw', color: '#10c7a0', width: 3, points })
  for (const [i, part] of segments.entries()) {
    assert.ok(Buffer.byteLength(JSON.stringify(part)) < 16384)
    if (i > 0) assert.deepEqual(part.points[0], segments[i - 1].points.at(-1))
  }
  assert.deepEqual(segments.at(-1)?.points.at(-1), [1, 0])
})
test('会话暂停期间在途文件块不写盘，恢复后不改变用户自己的单文件暂停', async () => {
  let row: Row | undefined,
    writes = 0
  const id = '0'.repeat(32)
  const rx = new Transfers({
    send() {},
    change: (rows) => (row = rows[0]),
    notify() {},
    wire: () => undefined,
    destination: async () => ({
      write: async () => {
        writes++
      },
      close: async () => undefined,
    }),
  })
  rx.incoming({ name: '测试', size: 100, id, modified: 0 })
  await rx.accept(id)
  rx.action(id, 'pause')
  rx.suspend(true)
  rx.receive(encodeChunk(id, 0, new Uint8Array(40).buffer))
  await flush()
  assert.equal(writes, 0)
  rx.suspend(false)
  await flush()
  assert.equal(writes, 1)
  assert.equal(row?.phase, 'paused')
  rx.suspend(true)
  rx.receive(encodeChunk(id, 40, new Uint8Array(50).buffer))
  rx.revoke()
  await flush()
  assert.equal(writes, 1)
  assert.equal(row?.phase, 'cancelled')
  rx.dispose()
})
