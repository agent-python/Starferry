import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { Receivers } from '../src/desktop/receiver'
import { safeName, riskyFile } from '../src/shared/files'
import { Transfers, encodeChunk, decodeChunk } from '../src/client/transfer'
import type { Row } from '../src/client/transfer'
import type { DataMessage } from '../src/shared/protocol'

test('文件名规避路径、系统保留名和文字方向覆盖', () => {
  assert.equal(safeName('../a.txt'), '_a.txt')
  assert.equal(safeName('NUL.txt'), '_NUL.txt')
  assert.equal(safeName('..'), '星渡文件')
  assert.equal(riskyFile('画面\u202e.jpg.scr'), true)
  const good = encodeChunk('d'.repeat(32), 17402375251, new Uint8Array([1, 2, 3]).buffer)
  assert.equal(decodeChunk(good)?.offset, 17402375251)
  assert.equal(decodeChunk(new ArrayBuffer(12)), undefined)
})
test('桌面接收按偏移量写入，出错清理临时文件，不覆盖已有文件', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'star-fixture-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const writer = new Receivers()
  const id = 'a'.repeat(32),
    path = join(dir, 'a.txt')
  await writer.create(id, path, 3)
  await assert.rejects(writer.append(id, 1, new Uint8Array(3)))
  await writer.append(id, 0, new Uint8Array([1, 2, 3]))
  await writer.finish(id, true)
  assert.deepEqual(await readFile(path), Buffer.from([1, 2, 3]))
  await writeFile(path, 'original')
  await writer.create(id, path, 3)
  await writer.append(id, 0, new Uint8Array([1, 2, 3]))
  await assert.rejects(writer.finish(id, true), /同名/)
  assert.equal(await readFile(path, 'utf8'), 'original')
  await writer.create(id, path, 3)
  await assert.rejects(writer.finish(id, true), /完整/)
  assert.deepEqual(await readdir(dir), ['a.txt'])
})
for (const size of [0, 1, 128 * 1024, 8 * 1024 * 1024 + 5]) {
  test('文件数据通道校验并完成接收 ' + size + ' 字节', { timeout: 12000 }, async () => {
    const bytes = new Uint8Array(size)
    for (let i = 0; i < size; i++) bytes[i] = i % 251
    let a: Row[] = []
    let b: Row[] = []
    let final = false,
      paused = false
    const buffers: Uint8Array[] = []
    const pass = (peer: Transfers, m: DataMessage) =>
      queueMicrotask(() => {
        if (m.t === 'file') peer.incoming(m.file)
        if (m.t === 'transfer') void peer.handle(m)
      })
    const tx = new Transfers({
      send: (m) => pass(rx, m),
      change: (rows) => (a = rows),
      notify: assert.fail,
      wire: () =>
        ({
          readyState: 'open',
          bufferedAmount: 0,
          send: (frame: ArrayBuffer) => queueMicrotask(() => rx.receive(frame)),
        }) as RTCDataChannel,
    })
    const rx = new Transfers({
      send: (m) => pass(tx, m),
      change: (rows) => (b = rows),
      notify() {},
      wire: () => undefined,
      destination: async () => ({
        write: async (offset, chunk) => {
          buffers.push(chunk)
          if (size > 1024 * 1024 && offset > 500000 && !paused) {
            paused = true
            rx.action(b[0].id, 'pause')
            assert.equal(b[0].phase, 'paused')
            setTimeout(() => rx.action(b[0].id, 'resume'), 10)
          }
        },
        close: async (ok) => {
          final = ok
          return undefined
        },
      }),
    })
    await tx.offer(new File([bytes], 'test.bin'))
    await new Promise<void>((r) => setImmediate(r))
    assert.equal(b[0].phase, 'offered')
    await rx.accept(b[0].id)
    for (let i = 0; i < 400 && a[0].phase !== 'completed'; i++)
      await new Promise<void>((r) => setTimeout(r, 5))
    assert.ok(final, JSON.stringify([a, b]))
    assert.equal(a[0].phase, 'completed')
    assert.equal(b[0].phase, 'completed')
    assert.equal(a[0].hash, createHash('sha256').update(bytes).digest('hex'))
    assert.deepEqual(Buffer.concat(buffers), Buffer.from(bytes))
    tx.dispose()
    rx.dispose()
  })
}
test('接收端发现内容与摘要不符时取消保存', async () => {
  const id = 'b'.repeat(32)
  let result: Row | undefined, committed: boolean | undefined
  const receiver = new Transfers({
    notify() {},
    wire: () => undefined,
    change: (rows) => (result = rows[0]),
    send() {},
    destination: async () => ({
      write: async () => {},
      close: async (ok) => {
        committed = ok
        return undefined
      },
    }),
  })
  receiver.incoming({ name: '星渡.txt', id, modified: 0, size: 0 })
  await receiver.accept(id)
  await receiver.handle({ t: 'transfer', id, action: 'done', hash: 'f'.repeat(64) })
  assert.equal(committed, false)
  assert.equal(result?.phase, 'failed')
  receiver.dispose()
})
for (const fault of ['payload', 'confirm', 'revoke'] as const) {
  test('文件恢复会先等待接收端写入，且不会重放已提交的数据块 · ' + fault, async () => {
    const bytes = new Uint8Array(3 * 1024 * 1024 + 597)
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + 197) % 251
    let a: Row[] = [],
      b: Row[] = [],
      lost = false,
      paused = false,
      requests = 0
    let committed = 0,
      saved = false,
      observed = 0
    const later = (peer: Transfers, m: DataMessage) =>
      queueMicrotask(() => {
        if (m.t === 'file') peer.incoming(m.file)
        if (m.t === 'transfer') void peer.handle(m)
      })
    const reconnect = () => {
      paused = true
      tx.suspend(true)
      rx.suspend(true)
      setTimeout(() => {
        paused = false
        if (fault === 'revoke') {
          tx.revoke()
          rx.revoke()
        }
        tx.suspend(false)
        tx.resynchronize()
        rx.suspend(false)
        rx.resynchronize()
      }, 12)
    }
    const tx = new Transfers({
      send: (m) => {
        if (m.t === 'transfer' && m.action === 'cursor') requests++
        later(rx, m)
      },
      change: (r) => (a = r),
      notify: assert.fail,
      wire: () =>
        ({
          readyState: 'open',
          bufferedAmount: 0,
          send: (packet: ArrayBuffer) => {
            observed++
            if (!lost && fault !== 'confirm' && observed === 35) {
              lost = true
              reconnect()
              return
            }
            assert.ok(!paused)
            queueMicrotask(() => rx.receive(packet))
          },
        }) as RTCDataChannel,
    })
    const rx = new Transfers({
      send: (m) => {
        if (!lost && fault === 'confirm' && m.t === 'transfer' && m.action === 'done') {
          lost = true
          reconnect()
          return
        }
        later(tx, m)
      },
      change: (r) => (b = r),
      notify: (message) => assert.equal(message, '收到文件 · rejoin-data.bin'),
      wire: () => undefined,
      destination: async () => ({
        write: async (offset, chunk) => {
          if (!offset) await new Promise((r) => setTimeout(r, 3))
          assert.equal(offset, committed)
          assert.deepEqual(bytes.subarray(offset, offset + chunk.length), chunk)
          committed += chunk.length
        },
        close: async (ok) => {
          saved = ok
          return undefined
        },
      }),
    })
    await tx.offer(new File([bytes], 'rejoin-data.bin'))
    await new Promise((r) => setImmediate(r))
    await rx.accept(b[0].id)
    for (let i = 0; i < 500 && !['completed', 'cancelled', 'failed'].includes(a[0].phase); i++)
      await new Promise((r) => setTimeout(r, 5))
    assert.equal(lost, true)
    if (fault === 'revoke') {
      assert.equal(requests, 0)
      assert.ok(!saved && committed < bytes.length)
      assert.equal(a[0].phase, 'cancelled')
      assert.equal(b[0].phase, 'cancelled')
    } else {
      assert.equal(requests, 1)
      assert.equal(a[0].phase, 'completed')
      assert.equal(b[0].phase, 'completed')
      assert.ok(saved)
      assert.equal(committed, bytes.length)
      assert.equal(a[0].hash, createHash('sha256').update(bytes).digest('hex'))
      assert.equal(b[0].hash, a[0].hash)
    }
    tx.dispose()
    rx.dispose()
  })
}
