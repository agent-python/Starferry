import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { RecordSignal } from '../src/client/record-signal'
import { dataMessage, type ChannelMessage } from '../src/shared/protocol'

type Signal = ChannelMessage<'record' | 'recordAck'>
const setup = () => {
  const log: string[] = [],
    up: Signal[] = [],
    down: Signal[] = []
  const env = { host: true, viewer: true, epoch: 1, time: 0, blocked: false }
  const common = { now: () => env.time, indicator: (on: boolean) => log.push(on ? 'show' : 'hide') }
  const check = (m: Signal) => {
    assert.ok(dataMessage.safeParse(m).success)
  }
  const host = new RecordSignal({
    ...common,
    host: true,
    allowed: () => env.host,
    epoch: () => env.epoch,
    send: (m) => {
      check(m)
      down.push(m)
      log.push('ack')
      return true
    },
  })
  const viewer = new RecordSignal({
    ...common,
    host: false,
    allowed: () => env.viewer,
    epoch: () => 1,
    send: (m) => {
      check(m)
      if (env.blocked) return false
      up.push(m)
      return true
    },
  })
  const start = () => viewer.open(() => log.push('interrupt'))
  const flush = () => {
    while (up.length) host.receive(up.shift()!)
    while (down.length) viewer.receive(down.shift()!)
  }
  return { env, host, viewer, up, down, log, flush, start }
}
test('录制前先显示共享端提示，等待对应确认后再开始，结束后尽快清除', async () => {
  const { start, viewer, host, log, up, flush } = setup()
  const pending = start()
  assert.equal(viewer.active, false)
  host.receive(up.shift()!)
  assert.deepEqual(log, ['show', 'ack'])
  assert.equal(viewer.active, false)
  flush()
  assert.ok(await pending)
  assert.ok(viewer.active)
  viewer.end()
  flush()
  assert.deepEqual(log, ['show', 'ack', 'hide'])
  assert.equal(viewer.active, false)
})
test('录制请求发送失败、共享状态改变或未授权都不得创建录像', async () => {
  const { env, start, viewer, log, up, flush } = setup()
  env.blocked = true
  assert.equal(await start(), false)
  assert.equal(up.length, 0)
  env.blocked = false
  env.host = false
  const p = start()
  flush()
  assert.equal(await p, false)
  flush()
  env.host = true
  env.epoch++
  const q = start()
  flush()
  assert.equal(await q, false)
  flush()
  env.viewer = false
  assert.equal(await start(), false)
  assert.deepEqual(log, ['ack', 'ack'])
  assert.equal(viewer.active, false)
})
test('首个回执丢失后自动取消，旧回执和重复回执都不延长录制', async () => {
  const { env, start, viewer, host, log, up, down, flush } = setup()
  const p = start()
  host.receive(up.shift()!)
  const old = down.shift()!
  env.time = 5001
  viewer.tick()
  assert.equal(await p, false)
  flush()
  const q = start()
  viewer.receive(old)
  assert.equal(viewer.active, false)
  host.receive(up.shift()!)
  const fresh = down.shift()!
  viewer.receive(fresh)
  assert.ok(await q)
  env.time += 8000
  viewer.receive(fresh)
  env.time += 1100
  viewer.tick()
  flush()
  assert.equal(viewer.active, false)
  assert.deepEqual(log, ['show', 'ack', 'hide', 'show', 'ack', 'interrupt', 'hide'])
})
test('定期回执可维持长录制，结束提示拥堵时重发且禁止下一段提前开始', async () => {
  const { env, start, viewer, log, flush } = setup()
  const p = start()
  flush()
  assert.ok(await p)
  for (let i = 0; i < 100; i++) {
    env.time += 3000
    viewer.tick()
    flush()
    assert.ok(viewer.active)
  }
  env.blocked = true
  viewer.end()
  flush()
  assert.equal(log.at(-1), 'ack')
  assert.equal(await start(), false)
  env.blocked = false
  viewer.tick()
  flush()
  assert.equal(log.at(-1), 'hide')
  assert.equal(log.filter((m) => m === 'show').length, 1)
})
test('授权撤回时立刻中断，重复停止不会重复触发回调', async () => {
  const { env, start, viewer, host, log, flush } = setup()
  const pending = start()
  flush()
  assert.ok(await pending)
  env.host = false
  host.end(true)
  env.time += 3000
  viewer.tick()
  flush()
  viewer.end(true)
  viewer.end(true)
  flush()
  assert.equal(viewer.active, false)
  assert.deepEqual(log, ['show', 'ack', 'hide', 'ack', 'interrupt'])
})
