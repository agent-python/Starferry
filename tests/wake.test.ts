import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { WakeExchange, type WakeState } from '../src/client/wake'
import { dataMessage, wakeAction, type WakeAction } from '../src/shared/protocol'

const device = {
  id: '123456789',
  label: '工作室设备',
  origin: 'https://192.168.2.79',
  mac: '12:23:34:45:56:67',
  broadcast: '192.168.2.255',
}
function setup() {
  const messages: WakeAction[] = []
  const notices: string[] = []
  let now = 500000,
    enabled = true,
    requests = 0
  let hostState: WakeState | undefined, viewerState: WakeState | undefined
  let resolve!: (value: 'sent' | 'declined') => void
  const waiting = new Promise<'sent' | 'declined'>((done) => {
    resolve = done
  })
  const common = {
    allowed: () => enabled,
    now: () => now,
    notify: (text: string) => notices.push(text),
    send: (value: WakeAction) => {
      messages.push(value)
      return true
    },
  }
  const host = new WakeExchange({
    ...common,
    host: true,
    confirm: async (value) => {
      assert.deepEqual(Object.keys(value).sort(), ['id', 'label', 'origin'])
      assert.equal(value.id, device.id)
      requests++
      return waiting
    },
    change: (next) => {
      hostState = next
    },
  })
  const viewer = new WakeExchange({
    ...common,
    host: false,
    change: (next) => {
      viewerState = next
    },
  })
  return {
    host,
    viewer,
    notices,
    messages,
    requests: () => requests,
    resolve,
    enable: (v: boolean) => {
      enabled = v
    },
    advance: (m: number) => {
      now += m
    },
    hostPhase: () => hostState?.phase,
    viewerPhase: () => viewerState?.phase,
    close: () => {
      host.reset()
      viewer.reset()
    },
  }
}
test('协助唤醒仅交换一次性编号和显示名称，需要发送端明确批准', async (t) => {
  const f = setup()
  t.after(f.close)
  assert.equal(f.viewer.offer(device), false)
  assert.equal(f.host.offer(device), true)
  const first = f.messages.shift()!
  assert.ok(wakeAction.safeParse(first).success)
  assert.deepEqual(Object.keys(first).sort(), ['label', 'op', 'token'])
  assert.ok(!JSON.stringify(first).includes(device.id))
  assert.ok(!JSON.stringify(first).includes(device.mac))
  assert.equal(f.host.offer(device), false)
  f.viewer.receive(first)
  f.viewer.request()
  f.viewer.request()
  assert.equal(f.messages.length, 1)
  const ask = f.messages.shift()!
  f.host.receive({ ...ask, token: 'e'.repeat(32) })
  assert.equal(f.hostPhase(), 'offered')
  await f.host.confirm()
  assert.equal(f.requests(), 0)
  f.host.receive(ask)
  f.host.receive(ask)
  assert.equal(f.requests(), 0)
  assert.equal(f.hostPhase(), 'requested')
  const approved = f.host.confirm()
  await f.host.confirm()
  assert.equal(f.requests(), 1)
  f.resolve('sent')
  await approved
  f.viewer.receive(f.messages.shift()!)
  assert.equal(f.hostPhase(), undefined)
  assert.equal(f.viewerPhase(), undefined)
  f.host.receive(ask)
  await f.host.confirm()
  assert.equal(f.requests(), 1)
})
test('协助唤醒拒绝越权、失效、已撤回和跨会话申请', async (t) => {
  const f = setup()
  t.after(f.close)
  f.enable(false)
  assert.equal(f.host.offer(device), false)
  f.enable(true)
  f.host.offer(device)
  const old = f.messages.shift()!
  f.host.dismiss()
  f.host.offer(device)
  f.host.receive({ token: old.token, op: 'ask' })
  assert.equal(f.hostPhase(), 'offered')
  const latest = f.messages.at(-1)!
  f.advance(121000)
  f.host.receive({ token: latest.token, op: 'ask' })
  assert.equal(f.hostPhase(), undefined)
  f.host.offer(device)
  f.host.receive({ token: f.messages.at(-1)!.token, op: 'ask' })
  assert.equal(f.hostPhase(), 'requested')
  f.advance(45001)
  await f.host.confirm()
  assert.equal(f.requests(), 0)
  assert.equal(f.hostPhase(), undefined)
  f.host.offer(device)
  f.host.receive({ token: f.messages.at(-1)!.token, op: 'ask' })
  const late = f.host.confirm()
  const sent = f.messages.length
  f.host.reset()
  f.resolve('sent')
  await late
  assert.equal(f.messages.length, sent)
})
test('协助唤醒协议拒绝目标地址、网卡、任意状态和注入换行的设备名', () => {
  const token = '3'.repeat(32)
  const message = (action: object) =>
    dataMessage.safeParse({ t: 'wake', action: { token, ...action } }).success
  assert.ok(message({ op: 'ask' }))
  assert.ok(!message({ op: 'ask', ip: '192.168.0.1' }))
  assert.ok(!message({ op: 'ask', mac: device.mac }))
  assert.ok(!message({ op: 'ask', broadcast: device.broadcast }))
  assert.ok(!message({ op: 'offer', label: '设备\n已批准' }))
  assert.ok(!message({ op: 'close', result: 'accepted' }))
  assert.ok(!message({ op: 'execute' }))
})
