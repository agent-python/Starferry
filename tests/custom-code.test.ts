import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { setImmediate } from 'node:timers/promises'
import { PairingRoom, type Channel } from '../src/service/room'
import type { ServerMessage } from '../src/shared/protocol'

function create(route: 'lan' | 'relay' = 'lan') {
  const queries: string[] = []
  let resolve!: (ok: boolean) => void
  const completion = new Promise<boolean>((done) => {
    resolve = done
  })
  const room = new PairingRoom({
    deviceId: '123456789',
    name: '演示',
    route,
    ice: [],
    onChange() {},
    onEvent() {},
    onEnded() {},
    verifyCode: async (code) => {
      queries.push(code)
      return completion
    },
  })
  function channel(source = '127.0.0.1') {
    const out: ServerMessage[] = []
    const client: Channel = { source, send: (m) => out.push(m), close() {} }
    return {
      out,
      client,
      request: (
        code = room.credentials.pin === '70362851' ? '21053892' : '70362851',
        target = '123456789',
      ) =>
        room.receive(
          client,
          JSON.stringify({ type: 'join', version: 1, code, target, name: '已知设备', mode: 'watch' }),
        ),
    }
  }
  return {
    room,
    queries,
    channel,
    finish: async (ok: boolean) => {
      resolve(ok)
      await setImmediate()
    },
  }
}
test('自定义验证码仅用于局域网，正确时仍须弹窗授权', async () => {
  const { room, queries, channel, finish } = create()
  const one = channel()
  one.request()
  assert.equal(one.out.length, 0)
  await finish(true)
  assert.equal(queries.length, 1)
  assert.equal(room.pending?.customCode, true)
  assert.equal(room.active, undefined)
  assert.equal(one.out[0].type, 'waiting')
  assert.equal(JSON.stringify(room.pending).includes(queries[0]), false)
  room.dispose()
  const remote = create('relay'),
    peer = remote.channel()
  peer.request()
  await remote.finish(true)
  assert.deepEqual(remote.queries, [])
  assert.equal(remote.room.pending, undefined)
  assert.equal(peer.out[0].type, 'end')
  remote.room.dispose()
})
test('无效目标、断开、重复请求、刷新和关闭共享均不能留下迟到的确认弹窗', async () => {
  for (const variant of ['id', 'detach', 'twice', 'rotate', 'dispose', 'invalid']) {
    const { room, channel, finish } = create()
    const one = channel()
    if (variant === 'id') one.request(undefined, '789456123')
    else one.request()
    if (variant === 'detach') room.detach(one.client)
    if (variant === 'rotate') room.rotate()
    if (variant === 'twice') one.request(room.credentials.pin)
    if (variant === 'dispose') room.dispose()
    await finish(variant !== 'invalid')
    assert.equal(room.pending, undefined, variant)
    assert.equal(
      one.out.some((m) => m.type === 'waiting'),
      false,
      variant,
    )
    room.dispose()
  }
})
test('只允许两个并行校验，同一时间仍只有一位申请者', async () => {
  const { room, channel, queries, finish } = create()
  const a = channel(),
    b = channel(),
    c = channel()
  for (const current of [a, b, c]) current.request()
  assert.equal(c.out[0].type, 'end')
  await finish(true)
  assert.equal(queries.length, 2)
  assert.equal([...a.out, ...b.out].filter((m) => m.type === 'waiting').length, 1)
  assert.equal([...a.out, ...b.out].filter((m) => m.type === 'end').length, 1)
  assert.equal(room.active, undefined)
  room.dispose()
})
test('一次性邀请优先，临时凭证轮换后忽略未结束的旧校验', async () => {
  const { room, channel, finish } = create()
  const a = channel('127.0.0.1'),
    b = channel('127.0.0.2')
  a.request()
  b.request(room.credentials.secret)
  assert.equal(b.out[0].type, 'waiting')
  assert.equal(room.pending?.customCode, undefined)
  room.command({ type: 'decline', id: room.pending!.id })
  await finish(true)
  assert.equal(a.out[0].type, 'end')
  assert.equal(room.pending, undefined)
  room.dispose()
})
