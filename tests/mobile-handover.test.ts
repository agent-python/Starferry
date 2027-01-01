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

test('切网时原线路仍在连接，迟到的打开通知不能触发申请，新线路就绪后接续', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 93000 })
  tell({ type: 'private-route', raw: '41' })
  const { first, id, events, opens } = await setup()
  t.after(() => first.close())
  tell({ type: 'private-route', raw: '0' })
  tell({ type: 'open', id })
  first.send('obsolete')
  assert.deepEqual(
    commands.filter((m) => m.type === 'send'),
    [],
  )
  assert.equal(commands.filter((m) => m.type === 'close' && m.id === id).length, 1)
  t.mock.timers.tick(900)
  await advance()
  assert.equal(opens().length, 1)
  tell({ type: 'private-route', raw: '53' })
  await advance()
  assert.equal(opens().length, 2)
  tell({ type: 'open', id })
  tell({ type: 'closed', id })
  tell({ type: 'open', id: opens()[1].id })
  first.send('join')
  t.mock.timers.tick(25000)
  assert.deepEqual(events, ['attempt:2', 'open'])
  assert.deepEqual(
    commands.filter((m) => m.type === 'send').map((m) => m.raw),
    ['join'],
  )
})

test('切网丢失底层网络后，保留剩余拨号机会给蜂窝网络，不跟随无关系统 VPN', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 150000 })
  const { events, first, id, opens } = await setup()
  t.after(() => first.close())
  tell({ type: 'private-route', raw: '41' })
  tell({ type: 'private-route', raw: '0' })
  tell({ type: 'closed', id, message: 'handover' })
  t.mock.timers.tick(800)
  await advance()
  assert.equal(opens().length, 1, 'lost route must not burn a retry')
  tell({ type: 'route', raw: '39' })
  t.mock.timers.tick(5600)
  await advance()
  assert.equal(opens().length, 1)
  tell({ type: 'private-route', raw: '21' })
  assert.equal(opens().length, 1)
  tell({ type: 'private-route', raw: '53' })
  await advance()
  assert.equal(opens().length, 2)
  tell({ type: 'open', id: opens()[1].id })
  first.send('join')
  t.mock.timers.tick(30000)
  assert.deepEqual(events, ['attempt:2', 'open'])
  assert.deepEqual(
    commands.filter((m) => m.type === 'send').map((m) => m.raw),
    ['join'],
  )
})
test('手机缺少换网完成通知时有界回退，取消、换号和后台不会触发迟到拨号', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 40000 })
  for (const cause of ['cancel', 'changed', 'hidden', 'missing']) {
    tell({ type: 'private-route', raw: '53' })
    const { first, id, opens, events } = await setup()
    t.after(() => first.close())
    tell({ type: 'private-route', raw: '0' })
    tell({ type: 'closed', id })
    t.mock.timers.tick(800)
    await advance()
    assert.equal(opens().length, 1)
    if (cause === 'cancel') first.close()
    if (cause === 'changed') state('online', 'dc'.repeat(16))
    if (cause === 'hidden') {
      document.hidden = true
      document.dispatchEvent(new Event('visibilitychange'))
    }
    t.mock.timers.tick(7800)
    tell({ type: 'private-route', raw: '0' })
    t.mock.timers.tick(500)
    await advance()
    assert.equal(opens().length, cause === 'missing' ? 2 : 1)
    if (cause === 'hidden' || cause === 'changed') assert.match(events.at(-1)!, /^fail:/)
    first.close()
    tell({ type: 'private-route', raw: '41' })
    await advance()
    assert.equal(opens().length, cause === 'missing' ? 2 : 1)
  }
})

test('从已保存的内置专网恢复时，只启动一次并等同一身份在线；后台、取消、重登、换号均终止', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 30000 })
  const { first } = await setup()
  first.close()
  const { connectForReturn } = await import('../src/client/pocket')
  for (const mode of [
    'ready',
    'cancel',
    'background',
    'identity',
    'login',
    'timeout',
    'failed',
    'hidden',
    'late',
  ]) {
    state('saved')
    commands.length = 0
    const events = new AbortController()
    if (mode === 'hidden') document.hidden = true
    if (mode === 'late') events.abort()
    const action = connectForReturn(events.signal).then(
      () => true,
      () => false,
    )
    const starts = commands.filter((m) => m.type === 'private-action')
    assert.equal(starts.length, mode === 'hidden' || mode === 'late' ? 0 : 1)
    state('starting')
    if (mode === 'cancel') events.abort()
    if (mode === 'background') {
      document.hidden = true
      document.dispatchEvent(new Event('visibilitychange'))
    }
    if (mode === 'identity') state('online', 'fe'.repeat(16))
    if (mode === 'login') state('login')
    if (mode === 'timeout') t.mock.timers.tick(25001)
    if (mode === 'failed') state('failed')
    document.hidden = false
    state('online')
    assert.equal(await action, mode === 'ready', mode)
    assert.equal(commands.filter((m) => m.type === 'open').length, 0)
  }
})

test('内置专网按真实承载网络触发切网，系统 VPN 的变化不冒充切换', async (t) => {
  const { first, id } = await setup()
  t.after(() => first.close())
  tell({ type: 'open', id })
  const { pocketListen, pocketRoute, observeRoute } = await import('../src/client/pocket')
  let switched = 0,
    samples = 0
  t.after(
    pocketListen((e) => {
      if (e.type === 'route' && e.handover) switched++
    }),
  )
  t.after(observeRoute(() => samples++, true))
  tell({ type: 'private-route', raw: '41' })
  switched = 0
  tell({ type: 'route', raw: '43' })
  tell({ type: 'route', raw: '55' })
  assert.equal(switched, 0)
  assert.ok(pocketRoute(true)?.wifi && pocketRoute()?.cell)
  tell({ type: 'private-route', raw: '21' })
  assert.equal(switched, 0)
  tell({ type: 'private-route', raw: '53' })
  assert.equal(switched, 1)
  tell({ type: 'private-route', raw: '53' })
  assert.equal(switched, 1)
  tell({ type: 'private-route', raw: '55' })
  assert.equal(pocketRoute(true), undefined)
  assert.equal(samples, 5)
})

test('保存状态不变时也能感知身份被替换，迟到的旧身份不会恢复授权', async () => {
  const { first } = await setup()
  first.close()
  const { scopeRetired, privateVisitRevision } = await import('../src/client/pocket')
  const a = '2f'.repeat(16),
    b = '3a'.repeat(16)
  state('online', a)
  const initial = privateVisitRevision()
  state('starting', '')
  state('online', a)
  state('saved', a)
  assert.equal(privateVisitRevision(), initial)
  assert.equal(scopeRetired(a), false)
  state('saved', b)
  assert.equal(privateVisitRevision(), initial + 1)
  assert.equal(scopeRetired(a), true)
  state('saved', a)
  assert.equal(scopeRetired(a), true)
  assert.equal(scopeRetired(b), false)
  state('saved', b)
  state('cleared', '')
  assert.equal(scopeRetired(b), true)
  state('saved', b)
  assert.equal(scopeRetired(b), true)
})

test('专网在外出验证时启动中，只等同一身份，不在后台、取消、超时或切换账户后继续验证', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 })
  const { first } = await setup()
  first.close()
  const { waitForPrivateProof } = await import('../src/client/pocket')
  for (const reason of ['ready', 'abort', 'hidden', 'login', 'other', 'timeout', 'missing', 'off']) {
    state('starting')
    const ctrl = new AbortController()
    let finished = false
    const ok = waitForPrivateProof(scope, ctrl.signal, 5000)
      .then(
        () => true,
        () => false,
      )
      .finally(() => {
        finished = true
      })
    await advance()
    assert.equal(finished, false)
    if (reason === 'abort') ctrl.abort()
    if (reason === 'hidden') {
      document.hidden = true
      document.dispatchEvent(new Event('visibilitychange'))
    }
    if (reason === 'login') state('login')
    if (reason === 'other') state('online', 'cd'.repeat(16))
    if (reason === 'timeout') t.mock.timers.tick(5100)
    if (reason === 'missing') state('starting', '')
    if (reason === 'off') state('saved')
    document.hidden = false
    state('online')
    assert.equal(await ok, reason === 'ready', reason)
  }
  assert.equal(commands.filter((e) => e.type === 'send' || e.type === 'private-action').length, 0)
})
