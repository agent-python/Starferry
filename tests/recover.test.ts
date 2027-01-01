import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { PairingRoom, type Channel } from '../src/service/room'
import { RECOVER_MS, suggestedGrant, type ServerMessage } from '../src/shared/protocol'
import { ViewerLink, type WireListener } from '../src/shared/link'
const target = '123456789'
function start(stream = false) {
  let now = 5000
  const events: ServerMessage[] = []
  const room = new PairingRoom({
    deviceId: target,
    name: '本机',
    route: 'lan',
    ...(stream ? { stream: 'prefer' as const } : {}),
    ice: [],
    now: () => now,
    onChange() {},
    onEvent: (e) => events.push(e),
    onEnded() {},
  })
  function channel() {
    const messages: ServerMessage[] = []
    const c: Channel = {
      source: '127.0.0.1',
      send: (m) => messages.push(structuredClone(m)),
      close() {},
    }
    return { c, messages }
  }
  const { c, messages } = channel()
  room.receive(
    c,
    JSON.stringify({
      type: 'join',
      target,
      name: '手机',
      mode: 'control',
      version: 1,
      stream,
      code: room.credentials.pin,
    }),
  )
  const id = room.pending!.id
  room.command(
    {
      type: 'decide',
      approval: { id, grants: suggestedGrant('control'), displays: ['d'], selected: 'd' },
    },
    [{ id: 'd', name: '本机', primary: true, width: 100, height: 100, canInput: true, kind: 'screen' }],
  )
  const authorized = messages.at(-1) as Extract<ServerMessage, { type: 'start' }>
  const ticket = authorized.ticket!
  assert.ok(ticket)
  room.receive(
    c,
    JSON.stringify({ type: 'signal', id, signal: { kind: 'description', type: 'answer', sdp: 'v=0' } }),
  )
  const resume = (to: Channel, key = ticket) =>
    room.receive(to, JSON.stringify({ type: 'resume', ticket: key, id, target }))
  return {
    room,
    c,
    resume,
    ticket,
    channel,
    advance: (ms: number) => {
      now += ms
      room.tick()
    },
    events,
    id,
    authorized,
  }
}
test('断网冻结控制，仅原会话的单次恢复凭证有效', () => {
  const { room, c, resume, channel, advance, id } = start()
  room.detach(c)
  assert.equal(room.active?.paused, true)
  const other = channel()
  resume(other.c, 'A'.repeat(43))
  assert.equal(other.messages.at(-1)?.type, 'end')
  assert.equal(room.active?.paused, true)
  // Revocations while offline also remain effective when the peer returns.
  room.command({ type: 'grant', id, grants: suggestedGrant('watch') })
  const next = channel()
  resume(next.c)
  assert.equal(next.messages.at(-1)?.type, 'state')
  assert.equal(room.active?.paused, false)
  assert.equal(room.active?.grants.control, false)
  assert.ok(room.owns(next.c))
  const replay = channel()
  resume(replay.c)
  assert.equal(replay.messages.at(-1)?.type, 'end')
  assert.ok(room.owns(next.c))
  room.detach(next.c)
  const key = (next.messages.at(-1) as Extract<ServerMessage, { type: 'state' }>).ticket
  assert.ok(key)
  advance(RECOVER_MS + 1)
  assert.equal(room.active, undefined)
  const after = channel()
  resume(after.c, key)
  assert.equal(after.messages[0].type, 'end')
})
test('重连保留主动暂停，网络中断时本地仍能终止共享', () => {
  const { room, c, resume, channel, id } = start()
  room.command({ type: 'pause', id, paused: true })
  room.detach(c)
  const next = channel()
  resume(next.c)
  assert.equal(room.active?.paused, true)
  room.detach(next.c)
  room.command({ type: 'stop', id })
  assert.equal(room.active, undefined)
})
test('观看端只在内存中保留恢复令牌，链路恢复不会重复发出验证码', async () => {
  const { authorized, id } = start()
  const wires: WireListener[] = [],
    sent: string[] = [],
    notices: ServerMessage[] = []
  const link = new ViewerLink(
    { type: 'join', target, mode: 'control', version: 1, name: '手机', code: '12345678' },
    (events) => {
      wires.push(events)
      return { send: (s) => sent.push(s), close() {} }
    },
    (e) => notices.push(e),
  )
  try {
    wires[0].opened()
    wires[0].message(JSON.stringify(authorized))
    wires[0].closed('connection lost')
    await new Promise<void>((resolve) => setTimeout(resolve, 500))
    wires[1].opened()
    assert.equal(JSON.parse(sent[1]).type, 'resume')
    assert.equal(JSON.parse(sent[1]).ticket, authorized.ticket)
    assert.equal('code' in JSON.parse(sent[1]), false)
    assert.ok(!JSON.stringify(notices).includes(authorized.ticket!))
    const status = {
      type: 'state',
      ticket: 'X'.repeat(43),
      id,
      selected: 'd',
      grants: suggestedGrant('control'),
      paused: false,
    }
    wires[1].message(JSON.stringify(status))
    assert.ok(!JSON.stringify(notices).includes(status.ticket))
    assert.equal((notices.at(-1) as any).paused, false)
    wires[0].closed('old connection')
    assert.equal(notices.length, 3)
  } finally {
    link.close()
  }
})
test('单向静默中断在十秒内冻结并只发送一次恢复请求，旧消息不会使已取消的权限生效', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 50000 })
  const { authorized, id } = start()
  const wires: WireListener[] = [],
    sent: string[] = [],
    notices: ServerMessage[] = []
  const link = new ViewerLink(
    { type: 'join', target, mode: 'control', version: 1, name: '手机', stream: true, code: '12345678' },
    (e) => {
      wires.push(e)
      return { send: (s) => sent.push(s), close() {} }
    },
    (m) => notices.push(m),
    undefined,
    'https://127.0.0.1:4000',
  )
  t.after(() => link.close())
  wires[0].opened()
  wires[0].message(
    JSON.stringify({ ...authorized, info: { ...authorized.info, stream: 'prefer', heartbeat: true } }),
  )
  assert.equal(notices[0].type, 'start')
  for (let i = 0; i < 6; i++) {
    t.mock.timers.tick(2000)
    const beat = JSON.parse(sent.at(-1)!)
    assert.equal(beat.type, 'heartbeat')
    assert.equal(beat.id, id)
    wires[0].message(JSON.stringify({ type: 'alive', id, seq: beat.seq }))
  }
  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(2000)
    // A stale downstream heartbeat never proves the upstream works.
    wires[0].message(JSON.stringify({ type: 'alive', id, seq: 1 }))
  }
  const freeze = notices.at(-1)
  assert.ok(freeze?.type === 'state' && freeze.paused && freeze.recoveringUntil)
  link.send({ type: 'signal', id, signal: { kind: 'stream', epoch: 1, packet: { op: 'open' } } })
  link.networkChanged()
  link.networkChanged()
  assert.equal(wires.length, 2)
  wires[1].opened()
  assert.equal(JSON.parse(sent.at(-1)!).type, 'resume')
  const next = {
    type: 'state',
    id,
    selected: 'd',
    paused: false,
    epoch: 3,
    ticket: 'N'.repeat(43),
    grants: suggestedGrant('watch'),
  }
  wires[1].message(JSON.stringify(next))
  wires[0].message(JSON.stringify({ ...next, grants: suggestedGrant('control') }))
  wires[0].closed('stale')
  const restored = notices.at(-1)
  assert.ok(restored?.type === 'state' && !restored.grants.control && !restored.paused)
  t.mock.timers.tick(2000)
  assert.equal(JSON.parse(sent.at(-1)!).type, 'heartbeat')
  const types = sent.map((s) => JSON.parse(s).type)
  assert.deepEqual(
    types.filter((v) => v !== 'heartbeat'),
    ['join', 'resume'],
  )
  assert.equal(notices.length, 3)
  link.close()
  t.mock.timers.tick(40000)
  assert.equal(notices.length, 3)
  assert.equal(wires.length, 2)
})

test('专网恢复回执仅在确认丢失的短窗口内有效，来自当前来源且只能使用一次', () => {
  const { room, c, channel, authorized, events, id, resume } = start(true)
  const { ticket, receipt } = authorized
  assert.ok(receipt && ticket && receipt !== ticket)
  assert.ok(!JSON.stringify(events).includes(receipt))
  room.detach(c)
  const first = channel()
  resume(first.c)
  const next = first.messages[0]
  assert.ok(next.type === 'state' && next.ticket && next.receipt && next.receipt !== receipt)
  room.detach(first.c)
  const again = (to: Channel, token = receipt) =>
    room.receive(to, JSON.stringify({ type: 'resume', ticket, receipt: token, id, target }))
  const old = channel()
  resume(old.c)
  assert.equal(old.messages[0].type, 'end')
  const wrong = channel()
  again(wrong.c, 'x'.repeat(43))
  assert.equal(wrong.messages[0].type, 'end')
  const other = channel()
  again({ ...other.c, source: '127.0.0.2' })
  assert.equal(other.messages[0].type, 'end')
  const restored = channel()
  again(restored.c)
  assert.equal(restored.messages[0].type, 'state')
  assert.ok(room.owns(restored.c))
  const replay = channel()
  again(replay.c)
  assert.equal(replay.messages[0].type, 'end')
  assert.ok(room.owns(restored.c))
  const duplicate = channel()
  resume(duplicate.c, next.ticket)
  assert.equal(duplicate.messages[0].type, 'end')
  assert.ok(!JSON.stringify(events).includes(next.receipt))
  assert.ok(!JSON.stringify(events).includes(next.ticket))
})
test('收到新通道回包、回执超时或电脑结束后，回执立即作废', () => {
  for (const event of ['alive', 'expired', 'end', 'revoked']) {
    const { room, channel, authorized, id, resume, advance } = start(true)
    const first = channel()
    resume(first.c)
    assert.ok(room.owns(first.c))
    if (event === 'alive') room.receive(first.c, JSON.stringify({ type: 'heartbeat', id, seq: 1 }))
    if (event === 'expired') advance(12501)
    if (event === 'end') room.command({ type: 'stop', id })
    if (event === 'revoked') room.command({ type: 'pause', id, paused: true })
    const other = channel()
    room.receive(
      other.c,
      JSON.stringify({
        type: 'resume',
        ticket: authorized.ticket,
        receipt: authorized.receipt,
        id,
        target,
      }),
    )
    if (event === 'revoked') {
      assert.equal(other.messages[0].type, 'state')
      assert.equal(room.active?.paused, true)
    } else assert.equal(other.messages[0].type, 'end')
  }
  assert.equal(start().authorized.receipt, undefined)
})
test('渲染线程从长任务或休眠恢复后，先核实连通性，不能无期限推迟重连', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 60000 })
  const { authorized, id } = start(true)
  const wires: WireListener[] = [],
    sent: string[] = [],
    events: ServerMessage[] = []
  const link = new ViewerLink(
    {
      type: 'join',
      target,
      mode: 'control',
      name: '测试手机',
      version: 1,
      code: '12345678',
      stream: true,
    },
    (w) => {
      wires.push(w)
      return { send: (v) => sent.push(v), close() {} }
    },
    (e) => events.push(e),
    undefined,
    'https://127.0.0.1:4000',
  )
  t.after(() => link.close())
  wires[0].opened()
  wires[0].message(JSON.stringify(authorized))
  assert.ok(!JSON.stringify(events).includes(authorized.receipt!))
  t.mock.timers.tick(10000)
  const fresh = JSON.parse(sent.at(-1)!)
  assert.equal(fresh.type, 'heartbeat')
  wires[0].message(JSON.stringify({ type: 'alive', id, seq: fresh.seq }))
  t.mock.timers.tick(15000)
  assert.equal(events.length, 1)
  t.mock.timers.tick(10000)
  const event = events.at(-1)
  assert.ok(event?.type === 'state' && event.paused && event.recoveringUntil)
  link.networkChanged()
  assert.equal(wires.length, 2)
  wires[1].opened()
  const normal = JSON.parse(sent.at(-1)!)
  assert.equal(normal.type, 'resume')
  assert.equal(normal.receipt, undefined)
  wires[1].closed('interrupted after sending')
  link.networkChanged()
  wires[2].opened()
  const again = JSON.parse(sent.at(-1)!)
  assert.equal(again.receipt, authorized.receipt)
  assert.ok(!again.code && !again.paired)
  const rotated = {
    type: 'state',
    id,
    ticket: 'N'.repeat(43),
    receipt: 'M'.repeat(43),
    grants: suggestedGrant('watch'),
    selected: 'd',
    paused: true,
    epoch: 4,
  }
  wires[2].message(JSON.stringify(rotated))
  assert.equal(JSON.parse(sent.at(-1)!).type, 'heartbeat')
  wires[1].message(JSON.stringify({ ...rotated, paused: false }))
  const restored = events.at(-1)
  assert.ok(restored?.type === 'state' && restored.paused && !restored.grants.control)
  assert.ok(!JSON.stringify(events).includes(rotated.receipt))
  assert.ok(!JSON.stringify(events).includes(rotated.ticket))
  wires[2].closed('new break')
  link.networkChanged()
  wires[3].opened()
  const later = JSON.parse(sent.at(-1)!)
  assert.equal(later.ticket, rotated.ticket)
  assert.equal(later.receipt, undefined)
})

test('换网后允许拨号完成，再单独计算恢复确认时间，不会重复使用初次验证码', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 50000 })
  const { authorized, id } = start(true)
  const wires: WireListener[] = [],
    sent: string[] = [],
    messages: ServerMessage[] = []
  const viewer = new ViewerLink(
    { type: 'join', version: 1, mode: 'control', name: '手机', target, stream: true, code: '12345678' },
    (wire) => {
      wires.push(wire)
      return { send: (raw) => sent.push(raw), close() {} }
    },
    (step) => messages.push(step),
    undefined,
    'https://100.65.222.4:43826',
  )
  t.after(() => viewer.close())
  wires[0].opened()
  wires[0].message(JSON.stringify({ ...authorized, info: { ...authorized.info, mobile: true } }))
  wires[0].closed('handover')
  t.mock.timers.tick(401)
  assert.equal(wires.length, 2)
  t.mock.timers.tick(11000)
  assert.equal(wires.length, 2)
  wires[1].opened()
  assert.equal(JSON.parse(sent.at(-1)!).type, 'resume')
  t.mock.timers.tick(5400)
  assert.equal(sent.filter((s) => s.includes('12345678"')).length, 1)
  assert.equal(wires.length, 2)
  wires[1].message(
    JSON.stringify({
      type: 'state',
      id,
      selected: 'd',
      paused: false,
      epoch: 3,
      ticket: 'u'.repeat(43),
      receipt: 'w'.repeat(43),
      grants: suggestedGrant('watch'),
    }),
  )
  const state = messages.at(-1)
  assert.ok(state?.type === 'state' && !state.paused && !state.grants.control)
  assert.ok(!('ticket' in state) && !('receipt' in state))
})
test('拨号和等待回复不会延长总恢复期限，超时后到达的连接不会发送凭证', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 50000 })
  const { authorized } = start(true)
  const wires: WireListener[] = [],
    sent: string[] = [],
    messages: ServerMessage[] = []
  const viewer = new ViewerLink(
    { type: 'join', version: 1, mode: 'control', name: '手机', target, stream: true, code: '12345678' },
    (wire) => {
      wires.push(wire)
      return { send: (raw) => sent.push(raw), close() {} }
    },
    (step) => messages.push(step),
    undefined,
    'https://100.65.222.4:43826',
  )
  t.after(() => viewer.close())
  wires[0].opened()
  wires[0].message(JSON.stringify({ ...authorized, info: { ...authorized.info, mobile: true } }))
  wires[0].closed('handover')
  t.mock.timers.tick(400)
  t.mock.timers.tick(10500)
  wires[1].opened()
  t.mock.timers.tick(6501)
  t.mock.timers.tick(805)
  assert.equal(wires.length, 3)
  t.mock.timers.tick(RECOVER_MS - 18205)
  assert.equal(messages.at(-1)?.type, 'end')
  wires[2].opened()
  assert.deepEqual(
    sent.map((s) => JSON.parse(s).type),
    ['join', 'resume'],
  )
})
test('模拟安卓换网先探测旧通道，较早收到的回执不能冒充新网络，新回执可免重连', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 50000 })
  const { authorized, id, room } = start()
  t.after(() => room.dispose())
  for (const ok of [false, true]) {
    const wires: WireListener[] = [],
      messages: ServerMessage[] = [],
      sent: string[] = []
    const link = new ViewerLink(
      {
        type: 'join',
        target,
        mode: 'control',
        version: 1,
        name: '手机',
        stream: true,
        code: '12345678',
      },
      (e) => {
        wires.push(e)
        return { send: (s) => sent.push(s), close() {} }
      },
      (m) => messages.push(m),
      undefined,
      'https://100.78.66.11:43826',
    )
    t.after(() => link.close())
    wires[0].opened()
    wires[0].message(
      JSON.stringify({
        ...authorized,
        info: { ...authorized.info, stream: 'prefer', heartbeat: true, mobile: true },
      }),
    )
    t.mock.timers.tick(1200)
    const previous = JSON.parse(sent.at(-1)!)
    assert.equal(previous.type, 'heartbeat')
    link.networkChanged(true)
    const fresh = JSON.parse(sent.at(-1)!)
    assert.equal(fresh.seq, previous.seq + 1)
    link.networkChanged(true)
    assert.equal(JSON.parse(sent.at(-1)!).seq, fresh.seq)
    t.mock.timers.tick(1900)
    wires[0].message(JSON.stringify({ type: 'alive', id, seq: ok ? fresh.seq : previous.seq }))
    t.mock.timers.tick(899)
    assert.equal(messages.length, 1)
    t.mock.timers.tick(1)
    if (ok) {
      t.mock.timers.tick(900)
      assert.equal(wires.length, 1)
      assert.equal(messages.length, 1)
    } else {
      const event = messages.at(-1)
      assert.ok(event?.type === 'state' && event.paused && event.recoveringUntil)
      t.mock.timers.tick(400)
      assert.equal(wires.length, 2)
      wires[1].opened()
      assert.equal(JSON.parse(sent.at(-1)!).type, 'resume')
    }
    link.close()
    t.mock.timers.tick(6000)
    assert.equal(sent.filter((s) => JSON.parse(s).type === 'join').length, 1)
  }
})

test('浏览器挂起或用户主动取消时不按换网加速的定时器错误触发重连', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 50000 })
  const { authorized, id, room } = start()
  t.after(() => room.dispose())
  const wires: WireListener[] = [],
    messages: ServerMessage[] = [],
    sent: string[] = []
  const link = new ViewerLink(
    { type: 'join', target, mode: 'control', version: 1, name: '手机', stream: true, code: '12345678' },
    (e) => {
      wires.push(e)
      return { send: (s) => sent.push(s), close() {} }
    },
    (m) => messages.push(m),
    undefined,
    'https://100.78.66.11:43826',
  )
  t.after(() => link.close())
  wires[0].opened()
  link.networkChanged(true)
  assert.equal(sent.length, 1)
  wires[0].message(
    JSON.stringify({
      ...authorized,
      info: { ...authorized.info, stream: 'prefer', heartbeat: true, mobile: true },
    }),
  )
  link.networkChanged(true)
  t.mock.timers.tick(11800)
  assert.equal(messages.length, 1)
  const seq = JSON.parse(sent.at(-1)!).seq
  wires[0].message(JSON.stringify({ type: 'alive', id, seq }))
  link.networkChanged(true)
  link.close()
  t.mock.timers.tick(26000)
  assert.equal(messages.length, 1)
  assert.equal(wires.length, 1)
})
