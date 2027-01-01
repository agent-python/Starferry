import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { TravelWake, selectWakeTarget } from '../src/desktop/travel-wake'
import { WakeExchange, type WakeState } from '../src/client/wake'
import { suggestedGrant, wakeAction, type StartInfo, type WakeAction } from '../src/shared/protocol'
import type { Device, NetworkDevice } from '../src/shared/config'
import type { TravelWakeCommand } from '../src/shared/away-wake'

const computer: Device = {
  id: '132475689',
  label: '书房电脑',
  last: 15,
  favorite: true,
  origin: 'https://192.168.3.45:43826',
  mac: '02:22:33:44:55:66',
  broadcast: '192.168.3.255',
  fingerprint: 'a'.repeat(64),
}
const adapter: NetworkDevice = {
  name: 'Ethernet',
  mac: '02:00:00:11:22:33',
  address: '192.168.3.6',
  netmask: '255.255.255.0',
  broadcast: '192.168.3.255',
}
const offer = { op: 'allow' as const, id: computer.id, origin: computer.origin }
function fixture() {
  const lease = { id: 'b'.repeat(32), expires: Date.now() + 3600000 }
  const info: StartInfo = {
    id: 'session_34567890',
    epoch: 1,
    displays: [
      {
        id: 's',
        name: '屏幕',
        kind: 'screen',
        primary: true,
        width: 1920,
        height: 1080,
        canInput: true,
      },
    ],
    selected: 's',
    mode: 'control',
    mobile: true,
    grants: suggestedGrant('control'),
    ice: [],
    paused: false,
    route: 'lan',
    remoteName: '手机',
    hostId: '153846723',
    since: Date.now(),
    travel: { ...lease, returning: true },
  }
  const env = {
    grant: { ...lease } as typeof lease | undefined,
    active: undefined as StartInfo | undefined,
    ready: true,
    book: [{ ...computer }],
    links: [{ ...adapter }],
    decide: async (_signal: AbortSignal) => true,
    fail: false,
  }
  const notices: unknown[] = [],
    calls: unknown[] = [],
    prompts: AbortSignal[] = []
  const api = new TravelWake({
    grant: () => env.grant,
    current: () => env.active,
    available: () => env.ready,
    idle: () => !env.active,
    devices: () => env.book,
    adapters: () => env.links,
    release: () => {},
    notify: () => notices.push(api.sync()),
    confirm: async (label, mac, link, until, signal) => {
      assert.deepEqual(
        [label, mac, link, until],
        [computer.label, computer.mac, adapter, lease.expires],
      )
      prompts.push(signal)
      return env.decide(signal)
    },
    deliver: async (mac, link) => {
      calls.push([mac, link])
      if (env.fail) throw Error('fixture')
      return 'simulated'
    },
  })
  const enable = async () => {
    assert.equal(await api.run(offer), 'allowed')
    const data = api.sync()
    assert.ok(data)
    assert.deepEqual(Object.keys(data).sort(), ['label', 'receipt'])
    assert.equal(data.label, computer.label)
    assert.ok(!JSON.stringify(data).includes(computer.mac!))
    env.active = info
    return { op: 'use' as const, receipt: data.receipt, epoch: 1, session: info.id }
  }
  return { env, info, api, enable, calls, prompts, notices }
}

test('Helper wake only uses a unique private adapter and an exact saved LAN destination', () => {
  const select = (d: Device = computer, a: NetworkDevice[] = [adapter]) =>
    selectWakeTarget([d], a, d.id, d.origin)
  assert.ok(select())
  assert.ok(!select(computer, [adapter, adapter]))
  assert.ok(!selectWakeTarget([computer, computer], [adapter], computer.id, computer.origin))
  for (const patch of [
    { broadcast: '255.255.255.255' },
    { broadcast: '192.168.1.255' },
    { mac: 'bad' },
    { mac: adapter.mac },
    { mac: '01:00:00:00:00:00' },
    { label: 'x\ny' },
    { origin: 'https://192.168.2.11' },
    { origin: 'https://192.168.3.6' },
    { origin: 'https://192.168.3.0' },
  ]) {
    assert.equal(select({ ...computer, ...patch }), undefined)
  }
  for (const patch of [
    { address: '100.80.1.6' },
    { mac: '00:00:00:00:00:00' },
    { address: '127.0.0.1' },
    { netmask: '255.0.255.0' },
    { netmask: '255.255.255.254' },
    { address: '203.0.113.20' },
  ]) {
    assert.equal(select(computer, [{ ...adapter, ...patch }]), undefined)
  }
  const alt = { ...adapter, address: '10.12.0.22', broadcast: '10.12.0.63', netmask: '255.255.255.192' }
  assert.ok(select({ ...computer, broadcast: alt.broadcast, origin: 'https://10.12.0.62' }, [alt]))
})

test('Owner must confirm at the idle helper, and any connection or revocation cancels the native prompt', async () => {
  const f = fixture()
  f.env.active = f.info
  assert.equal(await f.api.run(offer), 'unavailable')
  f.env.active = undefined
  f.env.decide = async () => false
  assert.equal(await f.api.run(offer), 'cancelled')
  let done!: (allowed: boolean) => void
  f.env.decide = () =>
    new Promise<boolean>((resolve) => {
      done = resolve
    })
  for (const cause of ['connection', 'revoke', 'changed']) {
    const pending = f.api.run(offer)
    assert.ok(f.api.busy)
    assert.equal(await f.api.run(offer), 'unavailable')
    if (cause === 'connection') {
      f.env.active = f.info
      f.api.sync()
      f.env.active = undefined
    }
    if (cause === 'revoke') await f.api.run({ op: 'revoke' })
    if (cause === 'changed') f.env.book[0].label = '不同的电脑'
    assert.equal(f.prompts.at(-1)?.aborted, cause !== 'changed')
    done(true)
    assert.equal(await pending, cause === 'changed' ? 'changed' : 'cancelled')
    assert.equal(f.api.sync(), undefined)
  }
  assert.deepEqual(f.calls, [])
})

test('Travel wake is scoped to the matching return, current control grant, session and epoch', async () => {
  const f = fixture(),
    use = await f.enable()
  const { info, env } = f
  for (const extra of [
    { receipt: 'unknown_12345' },
    { session: 'other_12345' },
    { epoch: 2 },
    { mac: computer.mac },
    { broadcast: '127.0.0.255' },
  ]) {
    assert.equal(await f.api.run({ ...use, ...extra } as TravelWakeCommand), 'unavailable')
  }
  for (const patch of [
    { paused: true },
    { recoveringUntil: Date.now() + 5000 },
    { mobile: false },
    { grants: suggestedGrant('watch') },
    { travel: undefined },
    { travel: { ...info.travel!, id: 'e'.repeat(32) } },
    { travel: { ...info.travel!, returning: false } },
    { travel: { ...info.travel!, expires: info.travel!.expires + 1 } },
  ]) {
    env.active = { ...info, ...patch }
    assert.equal(await f.api.run(use), 'unavailable')
  }
  env.active = info
  env.ready = false
  assert.equal(await f.api.run(use), 'unavailable')
  env.ready = true
  assert.equal(f.calls.length, 0)
  const results = await Promise.all([f.api.run(use), f.api.run(use), f.api.run(use)])
  assert.deepEqual(results, ['simulated', 'unavailable', 'unavailable'])
  assert.deepEqual(f.calls, [[computer.mac, adapter]])
  assert.equal(f.api.sync(), undefined)
})

test('Changed device, network, lease, expiry, lock, revoke and possible send errors never reuse approval', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['Date'], now: 100000 })
  for (const cause of ['device', 'network', 'grant', 'expired', 'revoke', 'lock', 'failed']) {
    const f = fixture(),
      use = await f.enable()
    if (cause === 'device') f.env.book[0].mac = '02:00:00:00:99:99'
    if (cause === 'network') f.env.links[0].mac = '02:00:00:00:11:11'
    if (cause === 'grant') f.env.grant = undefined
    if (cause === 'expired') ctx.mock.timers.tick(3600000)
    if (cause === 'revoke') await f.api.run({ op: 'revoke' })
    if (cause === 'lock') f.api.reset()
    if (cause === 'failed') f.env.fail = true
    assert.notEqual(await f.api.run(use), 'simulated', cause)
    assert.equal(await f.api.run(use), 'unavailable', cause)
    assert.equal(f.calls.length, cause === 'failed' ? 1 : 0)
    assert.equal(f.api.sync(), undefined)
  }
})

test('A closing or unseen ordinary wake cannot consume a pre-approval. One travel claim carries no computer details', async (ctx) => {
  const f = fixture()
  const use = await f.enable(),
    permit = f.api.sync()!
  const outgoing: WakeAction[] = [],
    incoming: WakeAction[] = []
  let enabled = true
  const viewerState: { current?: WakeState } = {}
  const common = { allowed: () => true, onceAllowed: () => enabled, notify: () => {} }
  const host = new WakeExchange({
    ...common,
    host: true,
    send: (m) => {
      incoming.push(m)
      return true
    },
    change: () => {},
    consume: async (receipt) =>
      (await f.api.run({ ...use, receipt })) === 'simulated' ? 'simulated' : 'failed',
  })
  const viewer = new WakeExchange({
    ...common,
    host: false,
    send: (m) => {
      outgoing.push(m)
      return true
    },
    change: (state) => {
      viewerState.current = state
    },
  })
  ctx.after(() => {
    host.reset()
    viewer.reset()
  })
  host.standby(permit, f.info.travel!.expires)
  const message = incoming.shift()!
  assert.equal(message.op, 'once')
  assert.ok(wakeAction.safeParse(message).success)
  for (const value of [
    permit.receipt,
    computer.id,
    computer.origin,
    computer.mac!,
    computer.broadcast!,
  ])
    assert.ok(!JSON.stringify(message).includes(value))
  viewer.receive(message)
  assert.ok(viewerState.current?.once)
  viewer.request()
  assert.equal(outgoing.length, 0)
  host.receive({ op: 'ask', token: message.token })
  host.receive({ op: 'take', token: 'wrong_token_1' })
  enabled = false
  assert.equal(viewer.take(), false)
  host.receive({ op: 'take', token: message.token })
  assert.equal(f.calls.length, 0)
  enabled = true
  assert.equal(viewer.take(), true)
  assert.equal(viewer.take(), false)
  const claim = outgoing.shift()!
  assert.ok(wakeAction.safeParse(claim).success)
  assert.deepEqual(Object.keys(claim).sort(), ['op', 'token'])
  assert.ok(!wakeAction.safeParse({ ...claim, mac: computer.mac }).success)
  host.receive(claim)
  host.receive(claim)
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(f.calls.length, 1)
  const reply = incoming.shift()!
  assert.ok(reply.op === 'close' && reply.result === 'simulated')
  viewer.receive(reply)
  assert.equal(viewerState.current, undefined)
})
