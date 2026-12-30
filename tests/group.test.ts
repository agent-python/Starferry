import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { mkdtemp, writeFile, readFile, unlink, rmdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Receivers } from '../src/desktop/receiver'
import { reserveGroup, validateGroup } from '../src/desktop/group-receive'
import { Transfers, type Sink, type Row } from '../src/client/transfer'
import type { DataMessage, FileMeta } from '../src/shared/protocol'
import { groupNames, permitGroup, sameOffer } from '../src/shared/receive'

const meta = (letter: string, name = '共享材料.bin'): FileMeta => ({
  id: letter.repeat(32),
  name,
  size: 4,
  modified: 111,
})
const a = meta('a'),
  b = meta('b')
const sha = (bytes: string) => createHash('sha256').update(bytes).digest('hex')
test('group selection creates flat, collision-free, case-insensitive names', () => {
  const files = ['../目录/x.txt', 'A.TXT', 'a.txt', '2-a.txt'].map((name) => ({ name }))
  assert.deepEqual(groupNames(files), ['_目录_x.txt', 'A.TXT', '2-a.txt', '2-2-a.txt'])
  const unicode = '汉'.repeat(200) + '.txt'
  const long = groupNames([{ name: unicode }, { name: unicode }])
  assert.notEqual(long[0], long[1])
  assert.ok(long.every((file) => Buffer.byteLength(file) <= 232 && file.endsWith('.txt')))
  for (const bad of [
    '桌面.ini',
    '注意.exe',
    '启动.ps1',
    '启动\u202e.lnk',
    'demo.iso',
    '软件.appx',
    'demo.VbS',
    '宏.docm',
  ]) {
    assert.equal(permitGroup(bad), false)
    assert.throws(() => validateGroup([meta('a', bad)]))
  }
  assert.throws(() => validateGroup([a, a]))
  assert.throws(() => validateGroup([{ ...a, path: 'C:/x' }]))
  assert.throws(() => validateGroup([...Array.from('abcde', (s) => meta(s))]))
  assert.equal(sameOffer(a, { ...a, modified: a.modified + 1 }), false)
})
test('group reservation rolls back on permission loss and leaves unrelated files untouched', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'star-group-'))
  const readers = new Receivers()
  const old = join(dir, 'pre-existing.txt')
  await writeFile(old, 'existing')
  let checks = 0
  try {
    await assert.rejects(
      reserveGroup(readers, dir, [a, b], false, () => ++checks < 4),
      /变化/,
    )
    assert.deepEqual(await readdir(dir), ['pre-existing.txt'])
    await assert.rejects(readers.append(a.id, 0, new Uint8Array([1])))
    assert.equal(await readFile(old, 'utf8'), 'existing')
  } finally {
    await unlink(old)
    await rmdir(dir)
  }
})
test('a resumable and a duplicate file get independent destinations and full disk verification', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'star-reserve-'))
  const cache = join(dir, 'parts')
  const first = { ...a, sample: sha('test') },
    other = { ...b, sample: first.sample }
  const readers = new Receivers(cache)
  await readers.create(a.id, join(dir, 'old'), 4, first, false)
  await readers.append(a.id, 0, Buffer.from('te'))
  await readers.finish(a.id, false, undefined, true)
  const result = await reserveGroup(readers, dir, [first, other], true, () => true)
  const folder = join(dir, result.directory)
  assert.deepEqual(
    result.items.map((s) => s.offset),
    [2, 0],
  )
  for (const item of result.items) {
    await readers.append(item.id, item.offset, Buffer.from('test'.slice(item.offset)))
    await readers.finish(item.id, true, sha('test'))
    assert.equal(await readFile(join(folder, item.name), 'utf8'), 'test')
  }
  assert.deepEqual(await readers.cacheSummary('count'), { count: 0, bytes: 0 })
  for (const item of result.items) await unlink(join(folder, item.name))
  await rmdir(folder)
  await rmdir(cache)
  await rmdir(dir)
})
test('parallel requests cannot open a second writer under the same transfer identity', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'star-parallel-'))
  const readers = new Receivers()
  const result = await Promise.allSettled(
    ['1', '2'].map((name) => readers.create(a.id, join(dir, name), 4)),
  )
  assert.equal(result.filter((item) => item.status === 'fulfilled').length, 1)
  await readers.cancelAll()
  assert.deepEqual(await readdir(dir), [])
  await rmdir(dir)
})
for (const action of ['revoke', 'pause', 'cancel', 'decline', 'dispose', 'ok']) {
  test(
    'group reservation either accepts the exact set or releases every prepared writer · ' + action,
    async () => {
      const events: DataMessage[] = []
      let rows: Row[] = []
      let ready!: (r?: Sink) => void,
        release = 0
      const sink: Sink = {
        write: async () => {},
        close: async () => {
          release++
          return undefined
        },
      }
      const transfers = new Transfers({
        send: (m) => events.push(m),
        wire: () => undefined,
        change: (next) => {
          rows = next
        },
        notify: () => {},
        destination: async (file) =>
          file.id === a.id
            ? sink
            : new Promise((resolve) => {
                ready = resolve
              }),
      })
      transfers.incoming(a)
      transfers.incoming(b)
      assert.equal(await transfers.acceptGroup([a, { ...b, size: 299 }], false), false)
      const pending = transfers.acceptGroup([a, b], true)
      await new Promise<void>((done) => setImmediate(done))
      assert.equal(rows.filter((r) => r.phase === 'selecting').length, 2)
      assert.equal(events.length, 0)
      if (action === 'dispose') transfers.dispose()
      if (action === 'revoke') transfers.revoke()
      if (action === 'pause') transfers.suspend(true)
      if (action === 'cancel') transfers.action(a.id, 'cancel')
      ready(action === 'decline' ? undefined : sink)
      assert.equal(await pending, action === 'ok')
      assert.equal(
        events.filter((e) => e.t === 'transfer' && e.action === 'accept').length,
        action === 'ok' ? 2 : 0,
      )
      if (action === 'ok') assert.equal(rows.filter((r) => r.phase === 'receiving').length, 2)
      else assert.equal(release, action === 'decline' ? 1 : 2)
      transfers.dispose()
    },
  )
}
