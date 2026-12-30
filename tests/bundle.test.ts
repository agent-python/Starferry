import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { unzipSync } from 'fflate'
import {
  archiveEntries,
  bundle,
  sensitivePath,
  batchTitle,
  type SelectedFile,
} from '../src/client/bundle'
import { Transfers, finished, type Row } from '../src/client/transfer'
import type { DataMessage } from '../src/shared/protocol'

const from = (path: string, value = '原始文字'): SelectedFile => ({
  file: new File([value], path.split('/').at(-1)!, { lastModified: 1700000000000 }),
  path,
})
test('ZIP 支持目录结构、零字节文件、中文、保留名及区分重名', async () => {
  const items = [
    from('项目.1/素材/图标🌊.svg'),
    from('项目.1/文档/空白', ''),
    from('项目.1/文档/空白', '再次'),
    from('项目.1/文档/NUL.txt'),
    from('项目.1/文档/Name.txt'),
    from('项目.1/文档/name.txt'),
  ]
  const progress: number[] = []
  assert.equal(batchTitle(items), '项目.1.zip')
  const zip = await bundle(items, new AbortController().signal, (value) => progress.push(value))
  assert.equal(zip.type, 'application/zip')
  const unpacked = unzipSync(new Uint8Array(await zip.arrayBuffer()))
  assert.deepEqual(Object.keys(unpacked), [
    '项目.1/素材/图标🌊.svg',
    '项目.1/文档/空白',
    '项目.1/文档/空白 (2)',
    '项目.1/文档/_NUL.txt',
    '项目.1/文档/Name.txt',
    '项目.1/文档/name (2).txt',
  ])
  assert.equal(unpacked['项目.1/文档/空白'].byteLength, 0)
  assert.equal(new TextDecoder().decode(unpacked['项目.1/文档/空白 (2)']), '再次')
  assert.equal(progress.at(-1), 1)
})
test('路径逃逸、绝对路径和目录截断不进入 ZIP，敏感文件可预先排除', async () => {
  for (const p of [
    'C:/Windows/a',
    './foo',
    '../foo',
    '../',
    'A//b',
    'A\\..\\b',
    '/absolute',
    'x/'.repeat(160) + 'a',
  ])
    assert.throws(() => archiveEntries([from(p)]), /无效路径/)
  const paths = [
    'a/.env',
    'a/.env.prod',
    'a/.git/config',
    'a/.ssh/a',
    'a/key.pem',
    'a/p.key',
    'a/ID_RSA',
    'a/pass.kdbx',
  ]
  for (const p of paths) assert.equal(sensitivePath(from(p)), true, p)
  assert.equal(sensitivePath(from('a/environment.txt')), false)
  const ac = new AbortController()
  ac.abort()
  await assert.rejects(
    bundle([from('a')], ac.signal, () => {}),
    { name: 'AbortError' },
  )
})
test('双向 60 件同时排队，每端不超过 8 个活跃项目且逐个完成校验', { timeout: 12000 }, async () => {
  let seen = 0,
    maximum = 0
  const devices: Transfers[] = []
  const rows: Row[][] = [[], []]
  function relay(peer: Transfers, m: DataMessage) {
    queueMicrotask(() => {
      if (m.t === 'file') {
        peer.incoming(m.file)
        void peer.accept(m.file.id)
      }
      if (m.t === 'transfer') void peer.handle(m)
    })
  }
  for (let i = 0; i < 2; i++)
    devices.push(
      new Transfers({
        wire: () =>
          ({
            readyState: 'open',
            bufferedAmount: 0,
            send: (v: ArrayBuffer) => queueMicrotask(() => devices[1 - i].receive(v)),
          }) as RTCDataChannel,
        change: (state) => {
          rows[i] = state
          maximum = Math.max(maximum, state.filter((r) => !finished(r.phase)).length)
        },
        notify: (msg) => {
          assert.doesNotMatch(msg, /队列已满|稍后再试/)
        },
        send: (m) => relay(devices[1 - i], m),
        complete: (row) => {
          assert.ok(row.hash?.length === 64)
          seen++
        },
        destination: async () => ({ write: async () => {}, close: async () => undefined }),
      }),
    )
  const files = Array.from(
    { length: 30 },
    (_, i) => new File([new Uint8Array(i * 256 + 1)], '文档-' + i + '.txt'),
  )
  await Promise.all(devices.map((tx) => tx.offerAll(files)))
  for (let i = 0; i < 200 && seen < 120; i++) await delay(10)
  assert.equal(seen, 120)
  assert.ok(maximum <= 8 && maximum > 1)
  assert.equal(rows.flat().filter((r) => r.phase !== 'completed').length, 0)
  for (const tx of devices) {
    assert.equal(tx.queued, 0)
    tx.dispose()
  }
})
test('取消排队只移除未发出的选择，撤权后不再启动新任务', async () => {
  let offers = 0
  const tx = new Transfers({
    wire: () => undefined,
    change() {},
    notify() {},
    send: (m) => {
      if (m.t === 'file') offers++
    },
  })
  const files = Array.from({ length: 10 }, (_, i) => new File(['file'], 'f' + i + '.bin'))
  await tx.offerAll(files)
  assert.equal(offers, 4)
  assert.equal(tx.queued, 6)
  tx.cancelQueued()
  assert.equal(tx.queued, 0)
  await tx.offerAll(files)
  tx.revoke()
  await delay(10)
  assert.equal(offers, 4)
  assert.equal(tx.queued, 0)
  tx.dispose()
})
