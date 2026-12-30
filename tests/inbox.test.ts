import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { DownloadInbox, InboxFull, inbox, inboxCount } from '../src/client/inbox'
import { safeName, riskyFile } from '../src/shared/files'
import { byteSize } from '../src/shared/protocol'
import { Transfers, encodeChunk, type Row } from '../src/client/transfer'

const meta = (size: number, name = '接收📓.txt', index = 0) => ({
  id: index.toString(16).padStart(32, '0'),
  name,
  size,
  modified: 0,
})
const data = Uint8Array.of(4, 7, 8, 20)
const hash = (d: Uint8Array) => createHash('sha256').update(d).digest('hex')

test('文件显示使用二进制单位，在极小速率下没有负数单位', () => {
  assert.equal(byteSize(0), '0 B')
  assert.equal(byteSize(0.23), '0 B')
  assert.equal(byteSize(1024), '1.0 KiB')
  assert.equal(byteSize(1536 * 1024), '1.5 MiB')
  assert.equal(byteSize(2 ** 31), '2.0 GiB')
  assert.equal(byteSize(2 ** 44), '16.0 TiB')
})
test('缓存后端在断开时保留完成项，撤销、迟到响应和批量清空均会释放', () => {
  const box = new DownloadInbox(18, 4)
  let stopped = 0,
    released = 0
  const stop = () => {
      stopped++
    },
    release = () => {
      released++
    }
  const a = box.reserve(meta(10), stop)
  const b = box.reserve(meta(6), stop)
  const key = 'private-file-key'
  assert.equal(a.commit(key, 'a'.repeat(64), release), key)
  a.cancel()
  assert.equal(stopped, 0)
  box.remove(key)
  box.remove(key)
  assert.equal(released, 1)
  assert.equal(box.snapshot().bytes, 6)
  box.reset()
  assert.equal(stopped, 1)
  assert.throws(() => b.commit(key, 'b'.repeat(64), release))
  assert.equal(released, 2)
  const c = box.reserve(meta(4), stop)
  const d = box.reserve(meta(7), stop)
  c.commit('local-3', '3'.repeat(64), release)
  d.commit('local-4', '4'.repeat(64), release)
  assert.equal(box.snapshot().pending, 0)
  box.clear()
  box.clear()
  assert.equal(released, 4)
  assert.equal(stopped, 1)
})
test('网页暂存同时预留容量和数量，拒绝超额请求，取消即释放', async () => {
  const box = new DownloadInbox(7, 2)
  const notices: number[] = []
  const off = box.subscribe(() => notices.push(box.snapshot().bytes))
  const a = box.accept(meta(4))
  assert.throws(() => box.accept(meta(4)), InboxFull)
  const b = box.accept(meta(3))
  assert.throws(() => box.accept(meta(0)), InboxFull)
  assert.equal(box.snapshot().pending, 2)
  await b.close(false)
  assert.deepEqual(notices, [4, 7, 4])
  off()
  await a.write(0, data)
  const url = await a.close(true, hash(data))
  assert.ok(url)
  assert.equal(box.snapshot().pending, 0)
  assert.equal(box.snapshot().files[0].hash, hash(data))
  assert.deepEqual(new Uint8Array(await (await fetch(url)).arrayBuffer()), data)
  assert.equal(box.snapshot().files[0].downloaded, false)
  box.mark(url)
  assert.equal(box.snapshot().files[0].downloaded, true)
  assert.equal(box.holds(url), true)
  const c = box.accept(meta(2))
  box.remove(url)
  assert.equal(box.snapshot().bytes, 2)
  assert.equal(box.holds(url), false)
  await assert.rejects(fetch(url))
  await c.close(false)
  assert.deepEqual(notices, [4, 7, 4])
  assert.equal(box.snapshot().bytes, 0)
})
test('清除暂存时保留接收中的预留，页面退出时废止迟到的数据', async () => {
  const box = new DownloadInbox(12, 3)
  const a = box.accept(meta(4))
  const b = box.accept(meta(0))
  const url = await b.close(true, hash(new Uint8Array()))
  assert.ok(url)
  assert.equal(box.snapshot().files[0].size, 0)
  box.clear()
  assert.deepEqual(box.snapshot(), { bytes: 4, pending: 1, files: [] })
  await assert.rejects(fetch(url))
  box.reset()
  await assert.rejects(a.write(0, data))
  assert.equal(await a.close(true, hash(data)), undefined)
  assert.deepEqual(box.snapshot(), { bytes: 0, pending: 0, files: [] })
})
test('未收完、无摘要、异常数据和超大文件无法进入暂存列表', async () => {
  const box = new DownloadInbox(4, 2)
  for (const size of [5, -1, Infinity, 0.3, NaN]) assert.throws(() => box.accept(meta(size)))
  const a = box.accept(meta(4))
  await assert.rejects(a.write(1, data))
  await assert.rejects(a.write(0, new Uint8Array(5)))
  await assert.rejects(a.close(true, hash(data)))
  const b = box.accept(meta(4))
  await b.write(0, data)
  await assert.rejects(b.close(true))
  assert.deepEqual(box.snapshot(), { bytes: 0, pending: 0, files: [] })
})
test('多字节名称在 ZIP 与 Windows 上保留末尾扩展名，危险类型提示仍然有效', () => {
  for (const stem of [
    '字'.repeat(200),
    'a'.repeat(179) + '🌐',
    '👩‍🚀'.repeat(55),
    'note.txt'.repeat(34),
  ]) {
    const name = safeName(stem + '.exe')
    assert.ok(name.length <= 180 && Buffer.byteLength(name) <= 232)
    assert.equal(name.endsWith('.exe'), true)
    assert.ok(riskyFile(name))
    assert.equal(safeName(name), name)
    assert.equal(Buffer.from(name).toString(), name)
  }
  assert.equal(safeName('LPT².jpg'), '_LPT².jpg')
  assert.equal(safeName('com¹.dat'), '_com¹.dat')
  assert.equal(safeName('CONOUT$.log'), '_CONOUT$.log')
  assert.equal(safeName('弹窗\ud801.txt'), '弹窗_.txt')
  assert.equal(safeName('图🏞️.json'), '图🏞️.json')
  assert.equal(safeName('图.   '), '图')
})
test('传输队列清理旧记录和断开会话不会收回已校验的网页文件，暂存满后可重试', async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { value: {}, configurable: true })
  t.after(() => {
    inbox.reset()
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  const warnings: string[] = []
  let rows: Row[] = []
  const peer = new Transfers({
    change: (next) => {
      rows = next
    },
    send: () => {},
    wire: () => undefined,
    notify: (s) => warnings.push(s),
  })
  const offer = meta(4)
  peer.incoming(offer)
  const slots = Array.from({ length: inboxCount }, () => inbox.accept(meta(0)))
  await peer.accept(offer.id, true)
  assert.equal(rows[0].phase, 'offered')
  assert.match(warnings.at(-1)!, /暂存空间不足/)
  await slots[0].close(false)
  await peer.accept(offer.id, true)
  peer.receive(encodeChunk(offer.id, 0, data.buffer))
  await new Promise((resolve) => setTimeout(resolve, 0))
  await peer.handle({ t: 'transfer', id: offer.id, action: 'done', hash: hash(data), offset: 4 })
  const url = rows[0].url
  assert.ok(url)
  for (let i = 1; i <= 50; i++) {
    const file = meta(0, '空文件.txt', i)
    peer.incoming(file)
    peer.action(file.id, 'deny')
  }
  assert.equal(rows.length, 48)
  assert.ok(!rows.some((row) => row.id === offer.id))
  peer.dispose()
  assert.ok(inbox.holds(url))
  assert.deepEqual(new Uint8Array(await (await fetch(url)).arrayBuffer()), data)
})
