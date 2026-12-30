import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdtemp, readFile, rm, writeFile, readdir, link } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash, randomBytes } from 'node:crypto'
import { Receivers } from '../src/desktop/receiver'
import { Transfers, decodeChunk } from '../src/client/transfer'
import type { Row } from '../src/client/transfer'
import type { DataMessage } from '../src/shared/protocol'
const id = 'a'.repeat(32)
const sample = 'b'.repeat(64)
const bytes = Buffer.from('hello, world')
const file = { id, sample, size: bytes.length, name: 'resume.txt' }
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')

test('缓存断点在重开客户端后仍可继续，完整校验后才发布到用户目录', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'sf-checkpoint-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'cache'),
    target = join(root, file.name)
  const a = new Receivers(dir)
  await a.create(id, target, bytes.length, file)
  await a.append(id, 0, bytes.subarray(0, 5))
  assert.equal(await a.inspect(file), 0)
  await a.cancelAll(true)
  const b = new Receivers(dir)
  assert.equal(await b.inspect(file), 5)
  assert.deepEqual(await b.cacheSummary('count'), { count: 1, bytes: 5 })
  assert.equal(await b.inspect({ ...file, name: 'other.txt' }), 0)
  assert.equal(await b.inspect({ ...file, sample: 'c'.repeat(64) }), 0)
  const offset = await b.create(id, target, bytes.length, file, true)
  assert.equal(offset, 5)
  await b.append(id, offset, bytes.subarray(offset))
  await b.finish(id, true, digest(bytes))
  assert.deepEqual(await readFile(target), bytes)
  assert.equal(await b.inspect(file), 0)
})
test('写入进度失配、文件校验不一致和显式取消均不留下成品', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'sf-error-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'cache'),
    target = join(root, file.name)
  const store = new Receivers(dir)
  await store.create(id, target, bytes.length, file)
  await store.append(id, 0, bytes)
  await store.cancelAll(true)
  await store.create(id, target, bytes.length, file, true)
  await assert.rejects(store.finish(id, true, '0'.repeat(64)), /校验/)
  assert.deepEqual(await readdir(root), ['cache'])
  await store.create(id, target, bytes.length, file)
  await store.append(id, 0, bytes.subarray(0, 3))
  await store.cancelAll()
  assert.equal(await store.inspect(file), 0)
})
test('断点管理不会读取链接目标或清理非本应用的文件', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'sf-cache-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'cache'),
    target = join(root, file.name)
  const store = new Receivers(dir)
  await store.create(id, target, bytes.length, file)
  await store.append(id, 0, bytes)
  await store.cancelAll(true)
  const name = (await readdir(dir))[0]
  await link(join(dir, name), target)
  await writeFile(join(dir, 'other.txt'), 'outside')
  await assert.rejects(store.inspect(file), /缓存文件类型异常/)
  await store.cacheSummary('clear')
  assert.deepEqual(await readFile(target), bytes)
  assert.equal(await readFile(join(dir, 'other.txt'), 'utf8'), 'outside')
})
test('重连后首个数据块从断点而非零开始，发送方仍计算完整文件摘要', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'sf-end-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const cache = join(root, 'cache'),
    target = join(root, 'result.bin')
  const data = randomBytes(4 * 1024 * 1024 + 2459),
    source = new File([data], 'large.bin')
  const checkpoint = 1107091
  let firstByte: number | undefined
  const disk = new Receivers(cache)
  let rows: Row[] = []
  const pass = (peer: Transfers, m: DataMessage) =>
    queueMicrotask(() => {
      if (m.t === 'file') peer.incoming(m.file)
      if (m.t === 'transfer') void peer.handle(m)
    })
  const tx: Transfers = new Transfers({
    send: (m) => pass(rx, m),
    notify: assert.fail,
    change: (r) => (rows = r),
    wire: () =>
      ({
        readyState: 'open',
        bufferedAmount: 0,
        send: (buf: ArrayBuffer) => {
          firstByte ??= decodeChunk(buf)!.offset
          queueMicrotask(() => rx.receive(buf))
        },
      }) as RTCDataChannel,
  })
  const rx: Transfers = new Transfers({
    send: (m) => pass(tx, m),
    notify() {},
    change() {},
    wire: () => undefined,
    destination: async (meta) => {
      const offset = await disk.create(meta.id, target, meta.size, meta, true)
      return {
        offset,
        write: (offset, buf) => disk.append(meta.id, offset, buf),
        close: async (ok, hash) => {
          await disk.finish(meta.id, ok, hash)
          return undefined
        },
      }
    },
  })
  await tx.offer(source)
  const meta = rows[0]
  assert.ok(meta.sample)
  await disk.create(id, target, meta.size, meta)
  for (let offset = 0; offset < checkpoint; offset += 65536)
    await disk.append(id, offset, data.subarray(offset, Math.min(checkpoint, offset + 65536)))
  await disk.cancelAll(true)
  await rx.accept(meta.id)
  for (let i = 0; i < 500 && rows[0].phase !== 'completed'; i++)
    await new Promise<void>((r) => setTimeout(r, 10))
  assert.equal(rows[0].phase, 'completed')
  assert.equal(firstByte, checkpoint)
  assert.equal(rows[0].hash, digest(data))
  assert.deepEqual(await readFile(target), data)
  tx.dispose()
  rx.dispose()
})
