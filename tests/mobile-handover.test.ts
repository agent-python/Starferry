import { strict as assert } from 'node:assert'
import test from 'node:test'
import type { WireListener } from '../src/shared/link'
type Packet = {
  type: string
  id?: string
  raw?: string
  internal?: boolean
  pair?: string
  message?: string
}
const page = Object.assign(new EventTarget(), { top: undefined as unknown })
page.top = page
const document = Object.assign(new EventTarget(), { hidden: false, querySelector: () => ({}) })
Object.assign(globalThis, {
  window: page,
  document,
  location: { href: 'https://appassets.androidplatform.net/site/index.html' },
})
const commands: Packet[] = []
const port = {
  onmessage: undefined as ((m: { data: string }) => void) | undefined,
  postMessage(raw: string) {
    commands.push(JSON.parse(raw))
  },
  close() {},
}
const tell = (packet: Packet) => port.onmessage!({ data: JSON.stringify(packet) })
const scope = '8a'.repeat(16)
const state = (raw: string, id = scope) => tell({ type: 'private-state', id, raw })
const dest = { origin: 'https://100.96.40.11:43826', fingerprint: '1'.repeat(64), id: '123456789' }
const advance = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}
async function setup() {
  const { pocketDialer, pocketReady } = await import('../src/client/pocket')
  if (!pocketReady())
    page.dispatchEvent(
      Object.assign(new Event('message'), { ports: [port], data: 'starferry-pocket-v1' }),
    )
  assert.equal(pocketReady(), true)
  commands.length = 0
  document.hidden = false
  state('online')
  tell({ type: 'visible' })
  const events: string[] = []
  const viewer: WireListener = {
    opened() {
      events.push('open')
    },
    message(s) {
      events.push('message:' + s)
    },
    closed(s) {
      events.push('closed:' + s)
    },
    fail(s) {
      events.push('fail:' + s)
    },
  }
  const dial = pocketDialer(dest, 'none', Date.now() + 25000, (n) => events.push('attempt:' + n))
  const opens = () => commands.filter((m) => m.type === 'open')
  const first = dial(viewer)
  await advance()
  assert.equal(opens().length, 1)
  const id = opens()[0].id!
  return { viewer, events, dial, first, id, opens }
}
test('内置专网短暂转为启动中时，使用原身份等待网络就绪再恢复', async (t) => {
  const { viewer, events, dial, first, id, opens } = await setup()
  t.after(() => first.close())
  tell({ type: 'open', id })
  tell({ type: 'closed', id, message: 'handover' })
  state('starting')
  const retry = dial(viewer)
  t.after(() => retry.close())
  await advance()
  assert.deepEqual(events, ['open', 'closed:handover'])
  assert.equal(opens().length, 1)
  state('online')
  await advance()
  assert.equal(opens().length, 2)
  assert.equal(opens()[1].internal, true)
  assert.equal(opens()[1].pair, 'none')
  tell({ type: 'open', id: opens()[1].id })
  retry.send('resume')
  assert.deepEqual(events, ['open', 'closed:handover', 'open'])
  assert.deepEqual(
    commands.filter((m) => m.type === 'send').map((m) => m.raw),
    ['resume'],
  )
})
test('不在后台拨号，回到前台后只打开一次原专网通道', async (t) => {
  const { viewer, events, dial, first, id, opens } = await setup()
  t.after(() => first.close())
  tell({ type: 'open', id })
  tell({ type: 'hidden' })
  document.hidden = true
  tell({ type: 'closed', id, message: 'handover' })
  const retry = dial(viewer)
  t.after(() => retry.close())
  await advance()
  assert.equal(opens().length, 1)
  tell({ type: 'visible' })
  assert.equal(opens().length, 1)
  document.hidden = false
  document.dispatchEvent(new Event('visibilitychange'))
  tell({ type: 'visible' })
  assert.equal(opens().length, 2)
  assert.equal(opens()[1].internal, true)
  assert.deepEqual(events, ['open', 'closed:handover'])
})
test('正在等待网络时取消，随后迟到的就绪通知不会拨号', async (t) => {
  const { viewer, events, dial, first, id, opens } = await setup()
  t.after(() => first.close())
  tell({ type: 'open', id })
  tell({ type: 'closed', id, message: 'handover' })
  state('starting')
  const retry = dial(viewer)
  await advance()
  retry.close()
  state('online')
  await advance()
  assert.equal(opens().length, 1)
  assert.deepEqual(events, ['open', 'closed:handover'])
})
test('切换账号、退出、撤销、不同身份及恢复期间途经登录页都不再发送', async () => {
  for (const raw of [
    'login',
    'approval',
    'ending',
    'stopping',
    'saved',
    'revoked',
    'cleared',
    'failed',
    'online',
    'starting',
  ]) {
    const { viewer, events, dial, first, id, opens } = await setup()
    tell({ type: 'open', id })
    tell({ type: 'closed', id, message: 'handover' })
    state(raw, raw === 'online' || raw === 'starting' ? '1c'.repeat(16) : scope)
    state('online')
    const retry = dial(viewer)
    await advance()
    retry.send('sensitive')
    assert.equal(opens().length, 1)
    assert.equal(
      commands.some((m) => m.type === 'send'),
      false,
    )
    assert.match(events.at(-1)!, /^fail:/)
    first.close()
    retry.close()
  }
})
test('会话中真实切换专网身份会关闭原通道并丢弃迟到数据', async (t) => {
  const { events, first, id, opens } = await setup()
  t.after(() => first.close())
  tell({ type: 'open', id })
  state('starting')
  state('online')
  assert.deepEqual(events, ['open'])
  state('online', '2b'.repeat(16))
  tell({ type: 'data', id, raw: 'old' })
  first.send('stale')
  assert.ok(commands.some((m) => m.id === id && m.type === 'close'))
  assert.equal(
    commands.some((m) => m.type === 'send'),
    false,
  )
  assert.equal(events.length, 2)
  assert.match(events[1], /^fail:/)
  assert.equal(opens().length, 1)
})
test('首次连接遇到同一身份的重启时只在恢复后重试，绝不重复发送首次申请', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 150000 })
  const { events, first, id, opens } = await setup()
  t.after(() => first.close())
  state('starting')
  tell({ type: 'closed', id, message: 'handover' })
  t.mock.timers.tick(810)
  await advance()
  assert.equal(opens().length, 1)
  state('online')
  await advance()
  assert.equal(opens().length, 2)
  tell({ type: 'open', id })
  tell({ type: 'open', id: opens()[1].id })
  first.send('join')
  assert.deepEqual(events, ['attempt:2', 'open'])
  assert.deepEqual(
    commands.filter((m) => m.type === 'send').map((m) => m.raw),
    ['join'],
  )
})
