import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { Catalog } from '../src/client/catalog'
import { catalogAction, catalogEntry, type CatalogAction } from '../src/shared/protocol'
import { selection } from '../src/client/bundle'
const fixture = () => {
  const output: CatalogAction[] = [],
    offers: File[][] = []
  let granted = true
  const catalog = new Catalog({
    enabled: () => granted,
    send: (m) => {
      output.push(m)
      return true
    },
    change() {},
    notify() {},
    offer: (files) => offers.push(files),
  })
  return {
    catalog,
    output,
    offers,
    revoke() {
      granted = false
      catalog.reset()
    },
  }
}
const files = (n: number) =>
  selection(
    Array.from({ length: n }, (_, index) => new File([String(index)], '条目-' + index + '.txt')),
  )
test('清单元数据拒绝绝对路径、跳出目录、双向文本控制符和显式凭证文件', () => {
  for (const path of [
    'Z:/data',
    '//server/file',
    'data/../name',
    'a\\b',
    'a/\u202e.txt',
    '/root',
    'a/./b',
    'folder//b',
  ]) {
    assert.equal(catalogEntry.safeParse({ path, size: 4 }).success, false)
  }
  const { catalog, output } = fixture()
  assert.throws(() => catalog.publish(selection([new File(['fixture'], '.env.local')])), /凭证/)
  assert.throws(() => catalog.publish(files(257)), /256/)
  assert.equal(output.length, 0)
  assert.equal(
    catalogAction.safeParse({ op: 'ask', indexes: [0, 0], id: 'a'.repeat(32), req: 'b'.repeat(32) })
      .success,
    false,
  )
})
test('256 项清单拆分为小包，只有双方确认才能将本机已选择的文件加入队列', () => {
  const sender = fixture(),
    receiver = fixture()
  const entries = files(256)
  sender.catalog.publish(entries)
  assert.equal(sender.output.length, 32)
  for (const action of sender.output) {
    assert.ok(JSON.stringify(action).length < 16384)
    receiver.catalog.receive(action)
  }
  assert.equal(receiver.catalog.value.remote?.items.length, 256)
  const id = receiver.catalog.value.remote!.id
  assert.ok(!receiver.catalog.ask(id, [257]))
  assert.ok(receiver.catalog.ask(id, [211, 3]))
  sender.catalog.receive(receiver.output.at(-1)!)
  assert.equal(sender.offers.length, 0)
  sender.catalog.answer('stale', true)
  assert.equal(sender.offers.length, 0)
  sender.catalog.answer(sender.catalog.value.incoming!.req, true)
  assert.deepEqual(sender.offers[0], [entries[211].file, entries[3].file])
  receiver.catalog.receive(sender.output.at(-1)!)
  assert.ok(!receiver.catalog.value.outgoing)
  receiver.catalog.ask(id, [1])
  sender.catalog.receive(receiver.output.at(-1)!)
  const old = sender.catalog.value.incoming!.req
  sender.catalog.withdraw()
  sender.catalog.answer(old, true)
  assert.equal(sender.offers.length, 1)
  receiver.catalog.receive(sender.output.at(-1)!)
  assert.ok(!receiver.catalog.value.remote)
})
test('清单中断、乱序或撤权后不保留可用清单，过期申请无法操作新选择', () => {
  const sender = fixture(),
    peer = fixture()
  sender.catalog.publish(files(21))
  peer.catalog.receive(sender.output[0])
  peer.catalog.receive(sender.output[2])
  assert.equal(peer.catalog.value.remote, undefined)
  for (const m of sender.output) peer.catalog.receive(m)
  peer.catalog.ask(peer.catalog.value.remote!.id, [0])
  sender.catalog.receive(peer.output[0])
  const request = sender.catalog.value.incoming!.req
  sender.revoke()
  sender.catalog.answer(request, true)
  peer.revoke()
  assert.deepEqual(sender.catalog.value, {})
  assert.deepEqual(peer.catalog.value, {})
  assert.equal(sender.offers.length, 0)
})
