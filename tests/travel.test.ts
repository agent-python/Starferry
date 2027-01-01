import { strict as assert } from 'node:assert'
import test from 'node:test'
import { randomBytes } from 'node:crypto'
import { TravelLease } from '../src/service/travel'
import { PairingRoom, type Channel } from '../src/service/room'
import {
  expiryText,
  signedTravelBytes,
  type TravelChallenge,
  type TravelProof,
} from '../src/shared/travel'
import {
  suggestedGrant,
  serverMessage,
  type ServerMessage,
  type Display,
  type Grant,
} from '../src/shared/protocol'
import { ViewerLink, type WireListener } from '../src/shared/link'

const hostId = '873401278'
const source = '100.76.8.4'
const screen: Display = {
  id: 'screen0',
  name: '显示器 1',
  kind: 'screen',
  height: 900,
  width: 1440,
  primary: true,
  canInput: true,
}
const all: Grant = {
  ...suggestedGrant('control'),
  files: true,
  clipboard: true,
  systemAudio: true,
  record: true,
  voice: true,
}
async function handset() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
    'sign',
    'verify',
  ])
  const id = randomBytes(16).toString('hex')
  const encoded = (bytes: ArrayBuffer) => Buffer.from(bytes).toString('base64url')
  const device = { id, publicKey: encoded(await crypto.subtle.exportKey('spki', pair.publicKey)) }
  const answer = async (q: TravelChallenge): Promise<TravelProof> => ({
    type: 'travelProof',
    id: q.id,
    signature: encoded(
      await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        pair.privateKey,
        signedTravelBytes(q),
      ),
    ),
  })
  return { device, answer }
}
function fixture(
  extra: { mobile?: boolean; source?: string; route?: 'lan' | 'relay'; screen?: Display } = {},
) {
  let now = Date.now()
  const room: PairingRoom = new PairingRoom({
    deviceId: hostId,
    name: '书房',
    route: extra.route || 'lan',
    mobile: extra.mobile ?? true,
    stream: 'prefer',
    ice: [],
    now: () => now,
    onChange() {},
    onEvent() {},
    onEnded() {},
    async onReturn(approval) {
      // The room must enforce the previously approved grants even if the
      // callback proposes something broader during display enumeration.
      room.command({ type: 'decide', approval: { ...approval, grants: { ...all } } }, [
        extra.screen || screen,
      ])
    },
  })
  const bind = (ip = extra.source || source) => {
    const events: ServerMessage[] = []
    let closed = false
    const c: Channel = {
      source: ip,
      send: (event) => events.push(serverMessage.parse(event)),
      close() {
        closed = true
      },
    }
    return {
      c,
      events,
      get closed() {
        return closed
      },
      send: (v: unknown) => room.receive(c, JSON.stringify(v)),
      last: () => events.at(-1),
    }
  }
  const phone = bind()
  const request = {
    type: 'join' as const,
    version: 1 as const,
    target: hostId,
    mode: 'control' as const,
    code: '',
    name: 'My phone',
    stream: true,
  }
  return {
    room,
    bind,
    phone,
    request,
    drift: (n: number) => {
      now += n
    },
    advance: (n: number) => {
      now += n
      room.tick()
    },
  }
}
async function allowed(keepAwake?: boolean) {
  const f = fixture()
  const { device, answer } = await handset()
  const { room, phone, request } = f
  const original = { ...request, code: room.credentials.secret, travelDevice: device }
  phone.send(original)
  assert.equal(room.pending?.canTravel, true)
  const id = room.pending!.id
  room.command(
    {
      type: 'decide',
      approval: {
        id,
        selected: screen.id,
        displays: [screen.id],
        grants: all,
        travelMinutes: 60,
        keepAwake,
      },
    },
    [screen],
  )
  assert.ok(room.active?.travel && !room.active.travel.returning)
  const stored = { type: 'travelSaved', id: device.id, ok: true }
  return { ...f, id, device, answer, stored, original, rejoin: { ...request, returnTo: device.id } }
}
test('The main-process wake reference only exists for a saved, still valid travel control grant', async (t) => {
  const f = await allowed()
  t.after(() => f.room.dispose())
  const { room, stored, phone, device } = f
  const expiry = room.travel!.expires
  assert.ok(room.travel!.control)
  assert.equal(room.wakeGrant, undefined)
  phone.send(stored)
  phone.send({ type: 'leave' })
  assert.deepEqual(room.wakeGrant, { id: device.id, expires: expiry })
  f.drift(3600000)
  assert.equal(room.wakeGrant, undefined)
})
test('private mobile return requires a single-use proof, same phone network identity and same display', async (t) => {
  const { room, phone, bind, stored, original, rejoin, id, answer } = await allowed()
  t.after(() => room.dispose())
  const expiry = room.travel!.expires
  phone.send(stored)
  const narrow = { ...all, files: false, clipboard: false, control: false }
  room.command({ type: 'grant', id, grants: narrow })
  room.command({ type: 'grant', id, grants: all })
  phone.send({ type: 'leave' })
  assert.equal(room.active, undefined)
  assert.equal(room.travel?.expires, expiry)
  assert.equal(room.credentials.secret, '')
  assert.equal(room.credentials.pin, '')
  const copied = bind()
  copied.send(original)
  assert.ok(copied.closed && !room.pending)
  const wrong = bind('100.76.8.33')
  wrong.send(rejoin)
  assert.ok(wrong.closed && !room.pending)
  const first = bind()
  first.send(rejoin)
  const q = first.last()
  assert.ok(q?.type === 'travelChallenge')
  const proof = await answer(q)
  const swapped = bind()
  swapped.send(proof)
  assert.ok(swapped.closed && !room.active)
  first.send(proof)
  const start = first.last()
  assert.ok(start?.type === 'start' && start.info.travel?.returning)
  assert.equal(start.info.travel.expires, expiry)
  assert.deepEqual(start.info.grants, { ...narrow, record: false, voice: false })
  assert.equal(start.info.displays.length, 1)
  assert.equal(start.info.selected, screen.id)
  first.send({ type: 'leave' })
  const repeat = bind()
  repeat.send(rejoin)
  const q2 = repeat.last()
  assert.ok(q2?.type === 'travelChallenge' && q2.nonce !== q.nonce)
  repeat.send(proof)
  assert.ok(repeat.closed && !room.active && !room.pending)
})
test('a different key and stale challenges cannot activate the original lease', async (t) => {
  const { room, phone, bind, stored, rejoin, answer, advance } = await allowed()
  t.after(() => room.dispose())
  phone.send(stored)
  phone.send({ type: 'leave' })
  const other = await handset()
  const wrong = bind()
  wrong.send(rejoin)
  const q = wrong.last()
  assert.ok(q?.type === 'travelChallenge')
  wrong.send(await other.answer(q))
  assert.ok(wrong.closed && !room.active)
  const late = bind()
  late.send(rejoin)
  const q2 = late.last()
  assert.ok(q2?.type === 'travelChallenge')
  advance(12001)
  late.send(await answer(q2))
  assert.ok(late.closed && !room.active)
  advance(3600000)
  assert.equal(room.travel, undefined)
  const expired = bind()
  expired.send(rejoin)
  assert.ok(expired.closed && !room.active && !room.pending)
})
test('elapsed time, explicit local stop, pause, suspension and storage failure cancel private returns', async () => {
  for (const cause of ['timeout', 'stop', 'pause', 'closed', 'failed', 'unconfirmed', 'lost']) {
    const { room, id, phone, advance, stored } = await allowed()
    if (cause === 'failed') phone.send({ ...stored, ok: false })
    else if (cause === 'unconfirmed') advance(16000)
    else if (cause === 'lost') phone.send({ type: 'leave' })
    else {
      phone.send(stored)
      if (cause === 'timeout') advance(3600000)
      if (cause === 'stop') room.command({ type: 'stop', id })
      if (cause === 'pause') {
        room.command({ type: 'pause', id, paused: true })
        phone.send({ type: 'leave' })
      }
      if (cause === 'closed') room.dispose()
    }
    assert.ok(!room.active && !room.travel, cause)
    room.dispose()
  }
})
test('ordinary LAN, shared relay, unsupported public keys and multiple displays are ineligible', async () => {
  const { device } = await handset()
  for (const options of [
    { mobile: false },
    { source: '192.168.1.2' },
    { route: 'relay' as const },
    {},
  ]) {
    const { phone, room, request } = fixture(options)
    const key = Object.keys(options).length ? device : { ...device, publicKey: 'A'.repeat(122) }
    phone.send({ ...request, code: room.credentials.secret, travelDevice: key })
    assert.ok(room.pending && !room.pending.canTravel)
    const id = room.pending.id
    assert.throws(() =>
      room.command(
        {
          type: 'decide',
          approval: { id, selected: screen.id, displays: [screen.id], grants: all, travelMinutes: 60 },
        },
        [screen],
      ),
    )
    assert.ok(!room.travel && !room.active)
    room.dispose()
  }
  const { phone, room, request } = fixture()
  phone.send({ ...request, code: room.credentials.secret, travelDevice: device })
  const id = room.pending!.id
  const other = { ...screen, id: 'screen2' }
  assert.throws(() =>
    room.command(
      {
        type: 'decide',
        approval: {
          id,
          selected: screen.id,
          displays: [screen.id, other.id],
          grants: all,
          travelMinutes: 60,
        },
      },
      [screen, other],
    ),
  )
  assert.ok(!room.active && !room.travel)
  room.dispose()
})
test('a fresh viewer can rejoin an approved private session without transmitting a private key or code', async (t) => {
  const { phone, stored, room, rejoin, answer } = await allowed()
  phone.send(stored)
  phone.send({ type: 'leave' })
  let count = 0
  let listener: WireListener | undefined
  const messages: ServerMessage[] = []
  const c: Channel = {
    source,
    send: (event) => queueMicrotask(() => listener?.message(JSON.stringify(event))),
    close() {},
  }
  const link = new ViewerLink(
    rejoin,
    (l) => {
      listener = l
      queueMicrotask(() => l.opened())
      return {
        send: (raw) => {
          const body = JSON.parse(raw)
          if (body.type === 'join') assert.equal(body.code, '')
          if (body.type === 'travelProof') {
            count++
            assert.deepEqual(Object.keys(body).sort(), ['id', 'signature', 'type'])
          }
          room.receive(c, raw)
        },
        close: () => room.detach(c),
      }
    },
    (m) => messages.push(m),
    undefined,
    'https://100.65.1.7:43826',
    { prove: answer },
  )
  t.after(() => {
    link.close()
    room.dispose()
  })
  for (let i = 0; i < 100 && !messages.some((m) => m.type === 'start'); i++)
    await new Promise((r) => setTimeout(r, 3))
  assert.equal(count, 1)
  assert.ok(messages.some((m) => m.type === 'start' && m.info.travel?.returning))
  assert.ok(!messages.some((m) => m.type === 'travelChallenge' || 'ticket' in m))
  link.send({ type: 'leave' })
  assert.equal(room.active, undefined)
  assert.ok(room.travel)
})

test('外出重连在签名完成后、画面握手前丢线，原授权仍可重新验证且不会延期', async (t) => {
  const { room, phone, stored, bind, rejoin, answer } = await allowed()
  t.after(() => room.dispose())
  phone.send(stored)
  phone.send({ type: 'leave' })
  const original = room.travel!.expires
  const attempt = async () => {
    const p = bind()
    p.send(rejoin)
    const q = p.last()
    assert.ok(q?.type === 'travelChallenge')
    p.send(await answer(q))
    const started = p.last()
    assert.ok(started?.type === 'start' && started.info.travel?.returning)
    return { p, q, started }
  }
  const first = await attempt()
  room.detach(first.p.c)
  assert.equal(room.travel?.expires, original)
  assert.equal(room.authorized, undefined)
  const second = await attempt()
  assert.notEqual(second.q.nonce, first.q.nonce)
  assert.equal(second.started.info.travel?.expires, original)
  assert.equal(second.started.info.grants.control, true)
})
test('原手机掉线后使用同一外出授权重拨，要重新接受挑战，不重放之前的回答', async (t) => {
  const { room, phone, stored, rejoin, answer } = await allowed()
  t.after(() => room.dispose())
  phone.send(stored)
  phone.send({ type: 'leave' })
  const expiry = room.travel!.expires
  let attempts = 0
  const nonces = new Set<string>(),
    answers = new Set<string>()
  const results: ServerMessage[] = []
  const client = new ViewerLink(
    rejoin,
    (link) => {
      const n = ++attempts
      const c: Channel = {
        source,
        close() {},
        send(packet) {
          if (packet.type === 'travelChallenge') nonces.add(packet.nonce)
          if (n === 1 && packet.type === 'start')
            return queueMicrotask(() => {
              room.detach(c)
              link.closed('换网')
            })
          queueMicrotask(() => link.message(JSON.stringify(packet)))
        },
      }
      queueMicrotask(() => link.opened())
      return {
        send(raw) {
          const m = JSON.parse(raw)
          if (m.type === 'join') {
            assert.equal(m.code, '')
            assert.equal(m.paired, undefined)
          }
          if (m.type === 'travelProof') answers.add(m.signature)
          room.receive(c, raw)
        },
        close: () => room.detach(c),
      }
    },
    (event) => results.push(event),
    undefined,
    'https://100.64.0.1:43826',
    { prove: answer },
  )
  t.after(() => client.close())
  const end = Date.now() + 4000
  while (!results.some((m) => m.type === 'start' || m.type === 'end') && Date.now() < end)
    await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(attempts, 2)
  assert.equal(nonces.size, 2)
  assert.equal(answers.size, 2)
  assert.deepEqual(
    results.filter((m) => m.type === 'end'),
    [],
  )
  assert.equal(results.filter((m) => m.type === 'start').length, 1)
  assert.equal(room.travel?.expires, expiry)
  assert.ok(room.authorized?.travel?.returning)
})

test('when a monitor changes before rejoin, the previous screen cannot be replaced', async (t) => {
  const next = { ...screen }
  const { room, phone, bind, request } = fixture({ screen: next })
  t.after(() => room.dispose())
  const { device, answer } = await handset()
  phone.send({ ...request, code: room.credentials.secret, travelDevice: device })
  const id = room.pending!.id
  room.command(
    {
      type: 'decide',
      approval: { id, selected: screen.id, displays: [screen.id], grants: all, travelMinutes: 240 },
    },
    [screen],
  )
  phone.send({ type: 'travelSaved', id: device.id, ok: true })
  phone.send({ type: 'leave' })
  next.width = 1024
  const fresh = bind()
  fresh.send({ ...request, returnTo: device.id })
  const q = fresh.last()
  assert.ok(q?.type === 'travelChallenge')
  fresh.send(await answer(q))
  await new Promise((r) => setImmediate(r))
  assert.ok(fresh.closed && !room.travel && !room.active)
})
test('过期当刻拒绝所有采集和输入并通知授权手机移除密钥', async (t) => {
  const { room, phone, stored, id, device, drift } = await allowed()
  t.after(() => room.dispose())
  phone.send(stored)
  assert.ok(room.authorized?.grants.control)
  assert.equal(room.approvedSource(id), source)
  drift(3600000)
  assert.equal(room.authorized, undefined)
  assert.equal(room.approvedSource(id), undefined)
  room.tick()
  const end = phone.last()
  assert.ok(end?.type === 'end' && end.revoked === device.id)
  assert.equal(room.active, undefined)
})
test('普通手机会话的恢复凭证也与原专网设备绑定，心跳只能从当前会话发出', () => {
  const { room, phone, request, bind } = fixture()
  phone.send({ ...request, code: room.credentials.secret })
  const id = room.pending!.id
  const pulse = { type: 'heartbeat', id, seq: 19 }
  room.command(
    { type: 'decide', approval: { id, selected: screen.id, displays: [screen.id], grants: all } },
    [screen],
  )
  const start = phone.last()
  assert.ok(start?.type === 'start' && start.info.heartbeat)
  phone.send(pulse)
  assert.deepEqual(phone.last(), { type: 'alive', id, seq: 19 })
  const bad = bind('100.76.8.45')
  bad.send(pulse)
  assert.ok(bad.closed && bad.last()?.type === 'end')
  phone.send({ type: 'signal', id, signal: { kind: 'stream', epoch: 1, packet: { op: 'open' } } })
  room.detach(phone.c)
  const resume = { type: 'resume', id, ticket: start.ticket, target: hostId }
  const other = bind('100.76.8.6')
  other.send(resume)
  assert.equal(other.last()?.type, 'end')
  assert.equal(room.active?.paused, true)
  const same = bind()
  same.send(resume)
  assert.equal(same.last()?.type, 'state')
  assert.equal(room.active?.paused, false)
  assert.equal(room.owns(same.c), true)
  room.dispose()
})
test('手机保存授权的确认不会抢在恢复凭证前发送，确认过的消息不再重发', async (t) => {
  for (const order of ['early', 'during', 'late']) {
    const { room, phone, original, id, device, stored } = await allowed()
    const start = phone.last()
    assert.ok(start?.type === 'start' && start.info.heartbeat)
    const sent: string[][] = []
    const events: ServerMessage[] = []
    const sockets: WireListener[] = []
    let complete!: (ok: boolean) => void
    const pending = new Promise<boolean>((resolve) => {
      complete = resolve
    })
    const link = new ViewerLink(
      original,
      (w) => {
        const out: string[] = []
        sent.push(out)
        sockets.push(w)
        return { send: (raw) => out.push(raw), close() {} }
      },
      (m) => events.push(m),
      undefined,
      'https://100.76.1.7:43826',
      { save: () => pending },
    )
    t.after(() => {
      link.close()
      room.dispose()
    })
    sockets[0].opened()
    sockets[0].message(JSON.stringify(start))
    const save = async () => {
      complete(true)
      await new Promise((resolve) => setImmediate(resolve))
    }
    const types = (i: number) => sent[i].map((raw) => JSON.parse(raw).type)
    if (order === 'early') await save()
    sockets[0].closed('offline')
    link.networkChanged()
    sockets[1].opened()
    if (order === 'during') await save()
    assert.deepEqual(types(1), ['resume'])
    const rotated = {
      type: 'state',
      id,
      selected: screen.id,
      paused: false,
      grants: start.info.grants,
      epoch: 2,
      ticket: 'B'.repeat(43),
      receipt: 'R'.repeat(43),
    }
    sockets[1].message(JSON.stringify(rotated))
    if (order === 'late') await save()
    assert.deepEqual(types(0), order === 'early' ? ['join', 'travelSaved'] : ['join'])
    assert.deepEqual(
      types(1),
      order === 'late'
        ? ['resume', 'heartbeat', 'travelSaved']
        : ['resume', 'travelSaved', 'heartbeat'],
    )
    assert.deepEqual(JSON.parse(sent[1].find((raw) => JSON.parse(raw).type === 'travelSaved')!), stored)
    const pulse = JSON.parse(sent[1].find((raw) => JSON.parse(raw).type === 'heartbeat')!)
    sockets[1].message(JSON.stringify({ type: 'alive', id, seq: pulse.seq }))
    sockets[1].closed('another route change')
    link.networkChanged()
    sockets[2].opened()
    sockets[2].message(
      JSON.stringify({ ...rotated, epoch: 3, ticket: 'D'.repeat(43), receipt: 'F'.repeat(43) }),
    )
    assert.deepEqual(
      types(2),
      order === 'late' ? ['resume', 'travelSaved', 'heartbeat'] : ['resume', 'heartbeat'],
    )
    assert.ok(!sent[2].join('').includes(device.publicKey))
    assert.ok(!events.some((m) => m.type === 'end'))
    link.close()
    room.dispose()
  }
})
test('keeping the desktop awake needs a local opt-in plus a verified, unexpired enrollment', async (t) => {
  const plain = await allowed()
  t.after(() => plain.room.dispose())
  plain.phone.send(plain.stored)
  assert.equal(plain.room.awakeRequest, undefined)
  const enabled = await allowed(true)
  t.after(() => enabled.room.dispose())
  assert.equal(enabled.room.awakeRequest, 'confirming')
  assert.equal(JSON.stringify(enabled.phone.events).includes('keepAwake'), false)
  enabled.phone.send(enabled.stored)
  assert.equal(enabled.room.awakeRequest, 'enabled')
  enabled.phone.send({ type: 'leave' })
  assert.equal(enabled.room.awakeRequest, 'enabled')
  enabled.drift(3600000)
  assert.equal(enabled.room.awakeRequest, undefined)
  const bad = await allowed(true)
  t.after(() => bad.room.dispose())
  bad.phone.send({ ...bad.stored, ok: false })
  assert.equal(bad.room.awakeRequest, undefined)
  const revoked = await allowed(true)
  revoked.phone.send(revoked.stored)
  revoked.room.dispose()
  assert.equal(revoked.room.awakeRequest, undefined)
})
test('private route reports stay with the approved mobile connection, without changing any grant', async (t) => {
  const { room, phone, stored } = await allowed()
  t.after(() => room.dispose())
  phone.send(stored)
  const base = phone.events.length
  const grants = structuredClone(room.active!.grants)
  const epoch = room.active!.epoch
  room.notePath('100.75.44.92', 'derp')
  assert.equal(phone.events.length, base)
  room.notePath(phone.c.source, 'derp')
  room.notePath(phone.c.source, 'derp')
  assert.equal(phone.events.length, base + 1)
  const relay = phone.last()
  assert.ok(relay?.type === 'state' && relay.mobileRoute === 'derp')
  assert.ok(!JSON.stringify(relay).includes(phone.c.source))
  room.notePath(phone.c.source, 'direct')
  assert.equal(room.active?.mobileRoute, 'direct')
  assert.deepEqual(room.active?.grants, grants)
  assert.equal(room.active?.epoch, epoch)
  room.detach(phone.c)
  const count = phone.events.length
  room.notePath(phone.c.source, 'peer')
  assert.equal(phone.events.length, count)
})
test('twelve hours requires a new phone and a local duration choice; lease does not renew', async (t) => {
  const { device } = await handset()
  for (const modern of [false, true]) {
    const { room, phone, request, advance } = fixture()
    t.after(() => room.dispose())
    phone.send({
      ...request,
      code: room.credentials.secret,
      travelDevice: device,
      ...(modern ? { travelMax: 720 } : {}),
    })
    assert.equal(room.pending?.travelMax, modern ? 720 : undefined)
    const id = room.pending!.id
    const accept = () =>
      room.command(
        {
          type: 'decide',
          approval: { id, selected: screen.id, displays: [screen.id], grants: all, travelMinutes: 720 },
        },
        [screen],
      )
    if (!modern) {
      assert.throws(accept, /最多保留 8 小时/)
      assert.equal(room.travel, undefined)
      continue
    }
    accept()
    phone.send({ type: 'travelSaved', id: device.id, ok: true })
    assert.equal(room.travel!.expires - room.active!.since, 720 * 60000)
    phone.send({ type: 'leave' })
    advance(12 * 3600000 - 1)
    assert.ok(room.travel)
    advance(1)
    assert.equal(room.travel, undefined)
  }
  const local = new Date(2026, 11, 30, 15, 5, 0).getTime()
  assert.equal(expiryText(local + 60 * 60 * 1000, local), '今天 16:05')
  assert.equal(expiryText(local + 12 * 60 * 60 * 1000, local), '明天 03:05')
})
test('手机等待批准时丢失原连接，恢复同一申请前不能批准，不能被其他申请挤掉', () => {
  const { room, phone, request, bind, advance } = fixture()
  phone.send({ ...request, code: room.credentials.secret, holdRequest: true })
  const first = room.pending!
  assert.ok(first)
  const reply = phone.last()
  assert.equal(reply?.type, 'waiting')
  room.detach(phone.c)
  assert.equal(room.pending?.id, first.id)
  assert.ok(room.pending?.recoveringUntil)
  assert.ok(reply.hold)
  const approval = { id: first.id, selected: screen.id, displays: [screen.id], grants: all }
  assert.throws(() => room.command({ type: 'decide', approval }, [screen]))
  assert.equal(Boolean(room.active), false)
  const other = bind()
  other.send({ ...request, code: room.credentials.secret, holdRequest: true })
  assert.equal(other.last()?.type, 'end')
  assert.equal(room.pending?.id, first.id)
  const renew = {
    type: 'continueRequest',
    target: request.target,
    id: first.id,
    token: reply.hold.token,
  }
  const changed = bind('100.103.27.195')
  changed.send(renew)
  assert.equal(changed.last()?.type, 'end')
  advance(8162)
  const back = bind()
  back.send(renew)
  const replaced = back.last()
  assert.equal(replaced?.type, 'waiting')
  assert.ok(replaced.hold)
  assert.notEqual(replaced.hold.token, reply.hold.token)
  assert.equal(room.pending?.id, first.id)
  assert.equal(room.pending?.until, first.until)
  assert.equal(room.pending?.recoveringUntil, undefined)
  const replay = bind()
  replay.send(renew)
  assert.equal(replay.last()?.type, 'end')
  assert.equal(back.closed, false)
  room.command({ type: 'decide', approval }, [screen])
  assert.equal(back.last()?.type, 'start')
  assert.equal(room.active?.id, first.id)
  room.dispose()
})
test('未约定、非专网或未核对设备码的申请不保留', () => {
  for (const variant of ['legacy', 'other', 'relay', 'lan', 'mismatch', 'notarget', 'nonstream']) {
    const { room, phone, request } = fixture({
      source: variant === 'other' ? '192.168.120.12' : source,
      route: variant === 'relay' ? 'relay' : 'lan',
      mobile: variant !== 'lan',
    })
    const target = variant === 'notarget' ? '' : variant === 'mismatch' ? '888888888' : hostId
    phone.send({
      ...request,
      target,
      stream: variant !== 'nonstream',
      code: room.credentials.pin,
      ...(variant === 'legacy' ? {} : { holdRequest: true }),
    })
    const response = phone.last()
    assert.ok(response)
    assert.ok(!('hold' in response))
    room.detach(phone.c)
    assert.equal(room.pending, undefined)
    room.dispose()
  }
})

test('原申请离线时可拒绝，换码、超过 25 秒或原有 60 秒都不会放行', () => {
  for (const why of ['decline', 'cancel', 'rotate', 'elapsed', 'late', 'closed', 'active']) {
    const { room, phone, request, bind, advance } = fixture()
    phone.send({ ...request, holdRequest: true, code: room.credentials.secret })
    const waiting = phone.last()
    assert.ok(waiting?.type === 'waiting' && waiting.hold)
    const { id, token } = waiting.hold
    const reconnect = { type: 'continueRequest', id, token, target: request.target }
    if (why === 'late') advance(59000)
    if (why === 'cancel') phone.send({ type: 'leave' })
    if (why === 'active')
      room.command(
        { type: 'decide', approval: { id, selected: screen.id, displays: [screen.id], grants: all } },
        [screen],
      )
    if (why !== 'active') room.detach(phone.c)
    if (why === 'decline') room.command({ type: 'decline', id })
    if (why === 'rotate') room.rotate()
    if (why === 'elapsed') advance(25001)
    if (why === 'late') advance(1001)
    if (why === 'closed') room.dispose()
    const extra = bind()
    extra.send(reconnect)
    assert.equal(extra.last()?.type, 'end')
    assert.equal(room.pending, undefined)
    assert.equal(!!room.active, why === 'active')
    if (why === 'active') assert.equal(phone.closed, false)
    room.dispose()
  }
})

test('半开通道换网只保留一个申请，旧连接的关闭和取消不影响新连接', () => {
  const { room, phone, request, bind } = fixture()
  phone.send({ ...request, holdRequest: true, code: room.credentials.pin })
  const pending = room.pending
  const reply = phone.last()
  assert.ok(reply?.type === 'waiting' && reply.hold)
  const { id, token } = reply.hold
  const fresh = bind()
  fresh.send({ type: 'continueRequest', id, token, target: hostId })
  assert.equal(phone.closed, true)
  assert.notEqual(room.pending, pending)
  room.detach(phone.c)
  phone.send({ type: 'leave' })
  assert.equal(room.pending?.id, id)
  fresh.send({ type: 'heartbeat', id, seq: 1 })
  assert.deepEqual(fresh.last(), { type: 'alive', id, seq: 1 })
  fresh.send({ type: 'leave' })
  assert.equal(room.pending, undefined)
  room.dispose()
})

test('手机等待恢复始终只发送一次原始申请，不把凭据和恢复令牌传到界面', async (t) => {
  const { room, request, advance } = fixture()
  const initial = room.credentials.secret
  const traffic: string[][] = [],
    wires: WireListener[] = [],
    events: ServerMessage[] = []
  const flush = () => new Promise<void>((r) => setImmediate(r))
  const link = new ViewerLink(
    { ...request, code: initial, holdRequest: true },
    (listener) => {
      const sent: string[] = []
      wires.push(listener)
      traffic.push(sent)
      const conn: Channel = {
        source,
        send: (m) => queueMicrotask(() => listener.message(JSON.stringify(m))),
        close() {},
      }
      queueMicrotask(() => listener.opened())
      return {
        send: (raw) => {
          sent.push(raw)
          room.receive(conn, raw)
        },
        close: () => room.detach(conn),
      }
    },
    (m) => events.push(m),
    undefined,
    'https://100.75.6.4:43826',
  )
  t.after(() => {
    link.close()
    room.dispose()
  })
  await flush()
  assert.ok(room.pending)
  const original = room.pending.id
  assert.equal(events[0]?.type, 'waiting')
  for (let i = 0; i < 2; i++) {
    wires[i].closed('handover')
    assert.ok(room.pending?.recoveringUntil)
    assert.ok(events.at(-1)?.type === 'waiting')
    advance(2900)
    link.networkChanged()
    await flush()
    wires[i].message(JSON.stringify({ type: 'end', message: 'late' }))
    assert.equal(room.pending?.id, original)
    assert.equal(room.pending?.recoveringUntil, undefined)
  }
  assert.equal(traffic.length, 3)
  assert.deepEqual(
    traffic.map((a) => a.map((v) => JSON.parse(v).type)),
    [['join'], ['continueRequest'], ['continueRequest']],
  )
  for (const [body] of traffic.slice(1)) {
    assert.ok(!body.includes(initial))
    assert.deepEqual(Object.keys(JSON.parse(body)).sort(), ['id', 'target', 'token', 'type'])
  }
  assert.notEqual(JSON.parse(traffic[1][0]).token, JSON.parse(traffic[2][0]).token)
  assert.ok(events.every((v) => !('hold' in v)))
  assert.ok(!JSON.stringify(events).includes(initial))
  room.command(
    {
      type: 'decide',
      approval: { id: original, selected: screen.id, displays: [screen.id], grants: all },
    },
    [screen],
  )
  await flush()
  assert.equal(events.at(-1)?.type, 'start')
  link.send({ type: 'leave' })
  assert.equal(room.active, undefined)
})
test('电脑重新核对专网时立即暂停收发，旧通道不可恢复，不顺延恢复时限', () => {
  const { room, phone, request, bind, advance } = fixture()
  phone.send({ ...request, code: room.credentials.secret })
  const id = room.pending!.id
  room.command(
    { type: 'decide', approval: { id, selected: screen.id, displays: [screen.id], grants: all } },
    [screen],
  )
  const start = phone.last()
  assert.ok(start?.type === 'start' && start.ticket)
  phone.send({ type: 'signal', id, signal: { kind: 'stream', epoch: 1, packet: { op: 'open' } } })
  const originalEpoch = room.active!.epoch || 0
  const resume = { type: 'resume', id, target: hostId, ticket: start.ticket }
  room.checkMobileHost(true)
  assert.ok(phone.closed)
  assert.equal(room.approvedSource(id), undefined)
  assert.equal(room.active?.paused, true)
  assert.equal(room.active?.epoch, originalEpoch + 1)
  const until = room.active?.recoveringUntil
  assert.ok(until)
  const waiting = bind()
  waiting.send(resume)
  assert.ok(waiting.closed && !room.owns(waiting.c))
  advance(14500)
  room.checkMobileHost(true)
  room.detach(phone.c)
  assert.equal(room.active?.recoveringUntil, until)
  room.checkMobileHost(false)
  phone.send(resume)
  assert.ok(!room.owns(phone.c))
  assert.equal(room.active?.paused, true)
  const valid = bind()
  valid.send(resume)
  assert.equal(valid.last()?.type, 'state')
  assert.equal(room.approvedSource(id), source)
  assert.equal(room.active?.paused, false)
  assert.equal(room.active?.id, id)
  room.dispose()
})

test('电脑未核对完成时保留已受理的待批准申请。确认后仍需原手机带回执重连', () => {
  const { room, phone, request, bind, advance } = fixture()
  phone.send({ ...request, code: room.credentials.secret, holdRequest: true })
  const pending = room.pending!
  const reply = phone.last()
  assert.ok(reply?.type === 'waiting' && reply.hold)
  room.checkMobileHost(true)
  const approve = () =>
    room.command(
      {
        type: 'decide',
        approval: { id: pending.id, selected: screen.id, displays: [screen.id], grants: all },
      },
      [screen],
    )
  assert.throws(approve)
  advance(5000)
  room.checkMobileHost(false)
  assert.throws(approve)
  const back = bind()
  back.send({ type: 'continueRequest', id: pending.id, target: hostId, token: reply.hold.token })
  assert.equal(room.pending?.id, pending.id)
  assert.equal(room.pending?.until, pending.until)
  approve()
  assert.ok(room.owns(back.c))
  assert.equal(room.active?.id, pending.id)
  room.dispose()
})

test('专网重核不延长外出授权，到期后不能用旧回执重新建立连接', async () => {
  const { room, id, phone, advance, stored, bind } = await allowed()
  const start = phone.last()
  assert.ok(start?.type === 'start')
  phone.send(stored)
  phone.send({ type: 'signal', id, signal: { kind: 'stream', epoch: 1, packet: { op: 'open' } } })
  assert.ok(room.travel)
  assert.ok(room.authorized)
  room.checkMobileHost(true)
  assert.ok(room.active?.recoveringUntil)
  assert.ok(room.travel)
  advance(3600_000)
  room.checkMobileHost(false)
  assert.equal(room.travel, undefined)
  assert.equal(room.active, undefined)
  const gone = bind()
  gone.send({ type: 'resume', id, target: hostId, ticket: start.ticket })
  assert.ok(gone.closed)
  room.dispose()
})

test('one day requires a new phone and a local duration choice; lease does not renew', async (t) => {
  const { device } = await handset()
  for (const modern of [false, true]) {
    const { room, phone, request, advance } = fixture()
    t.after(() => room.dispose())
    phone.send({
      ...request,
      code: room.credentials.secret,
      travelDevice: device,
      travelMax: 720,
      ...(modern ? { travelDay: true } : {}),
    })
    assert.equal(room.pending?.travelMax, 720)
    const id = room.pending!.id
    const accept = () =>
      room.command(
        {
          type: 'decide',
          approval: {
            id,
            selected: screen.id,
            displays: [screen.id],
            grants: all,
            travelMinutes: 1440,
          },
        },
        [screen],
      )
    if (!modern) {
      assert.throws(accept, /不支持 24 小时/)
      assert.equal(room.travel, undefined)
      continue
    }
    accept()
    phone.send({ type: 'travelSaved', id: device.id, ok: true })
    assert.equal(room.travel!.expires - room.active!.since, 1440 * 60000)
    phone.send({ type: 'leave' })
    advance(24 * 3600000 - 1)
    assert.ok(room.travel)
    advance(1)
    assert.equal(room.travel, undefined)
  }
  const local = new Date(2026, 11, 30, 15, 5, 0).getTime()
  assert.equal(expiryText(local + 60 * 60 * 1000, local), '今天 16:05')
  assert.equal(expiryText(local + 12 * 60 * 60 * 1000, local), '明天 03:05')
})

test('等待续接的回复丢失时只用原申请的独立回执补救一次，不重放验证码', async (t) => {
  const { room, request, advance } = fixture()
  const code = room.credentials.secret
  const sent: string[][] = []
  const wires: WireListener[] = []
  const events: ServerMessage[] = []
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
  const link = new ViewerLink(
    { ...request, code, holdRequest: true },
    (listener) => {
      const index = wires.push(listener) - 1
      const lines: string[] = []
      sent.push(lines)
      const c: Channel = {
        source,
        send: (msg) => {
          // The first rotated token is lost even though the host processed it.
          if (index !== 1) queueMicrotask(() => listener.message(JSON.stringify(msg)))
        },
        close() {},
      }
      queueMicrotask(() => listener.opened())
      return {
        send: (s) => {
          lines.push(s)
          room.receive(c, s)
        },
        close: () => room.detach(c),
      }
    },
    (event) => events.push(event),
    undefined,
    'https://100.75.6.4:43826',
  )
  t.after(() => {
    link.close()
    room.dispose()
  })
  await flush()
  const first = room.pending!
  assert.ok(first)
  for (const i of [0, 1]) {
    wires[i].closed('切网')
    advance(1300)
    link.networkChanged()
    await flush()
    assert.equal(events.at(-1)?.type, 'waiting')
    assert.equal(room.pending?.id, first.id)
    assert.equal(room.pending?.until, first.until)
    assert.equal(room.pending?.recoveringUntil, undefined)
  }
  assert.equal(sent.length, 3)
  assert.equal(JSON.parse(sent[1][0]).receipt, undefined)
  const retry = JSON.parse(sent[2][0])
  assert.ok(retry.receipt && retry.receipt !== retry.token)
  assert.equal(retry.token, JSON.parse(sent[1][0]).token)
  assert.ok(!JSON.stringify(sent.slice(1)).includes(code))
  assert.ok(!JSON.stringify(events).includes(retry.receipt))
  room.command(
    {
      type: 'decide',
      approval: {
        id: first.id,
        selected: screen.id,
        displays: [screen.id],
        grants: all,
      },
    },
    [screen],
  )
  await flush()
  assert.equal(events.at(-1)?.type, 'start')
})

test('等待回执不能跨设备、越过确认、重复使用、延长窗口或替换已应答的通道', () => {
  for (const reason of ['retry', 'answered', 'timeout', 'approved', 'declined', 'cancel']) {
    const { room, bind, phone, request, advance } = fixture()
    phone.send({ ...request, holdRequest: true, code: room.credentials.secret })
    const m = phone.last()
    assert.ok(m?.type === 'waiting' && m.hold && m.holdReceipt)
    const { id, token } = m.hold
    const go = { type: 'continueRequest', id, target: hostId, token }
    const rotated = bind()
    rotated.send(go)
    assert.equal(rotated.last()?.type, 'waiting')
    const recover = { ...go, receipt: m.holdReceipt }
    for (const [ip, packet] of [
      ['100.99.0.1', recover],
      [source, { ...recover, id: '0'.repeat(32) }],
      [source, { ...recover, target: '888888888' }],
      [source, { ...recover, receipt: 'x'.repeat(43) }],
      [source, go],
    ] as const) {
      const invalid = bind(ip)
      invalid.send(packet)
      assert.equal(invalid.last()?.type, 'end')
      assert.equal(rotated.closed, false)
    }
    if (reason === 'answered') rotated.send({ type: 'heartbeat', id, seq: 1 })
    if (reason === 'timeout') advance(12500)
    if (reason === 'approved')
      room.command(
        {
          type: 'decide',
          approval: {
            id,
            selected: screen.id,
            displays: [screen.id],
            grants: all,
          },
        },
        [screen],
      )
    if (reason === 'declined') room.command({ type: 'decline', id })
    if (reason === 'cancel') rotated.send({ type: 'leave' })
    if (reason === 'retry') {
      const ok = bind()
      ok.send(recover)
      assert.equal(ok.last()?.type, 'waiting')
      assert.equal(rotated.closed, true)
    }
    const late = bind()
    late.send(recover)
    assert.equal(late.last()?.type, 'end')
    assert.equal(Boolean(room.active), reason === 'approved')
    room.dispose()
  }
})

test('前一条手机连接半开时在原地等候释放，随后在新通道重新验签，绝不替换仍在用的电脑会话', async (t) => {
  for (const reason of [
    'close',
    'leave',
    'active',
    'wrong',
    'cancel',
    'expire',
    'pause',
    'stop',
    'offline',
    'legacy',
  ]) {
    const { room, phone, stored, rejoin, answer, advance, id, bind } = await allowed()
    t.after(() => room.dispose())
    phone.send(stored)
    const expiry = room.travel!.expires
    const newcomer = bind(reason === 'wrong' ? '100.65.3.5' : source)
    const request = { ...rejoin, ...(reason === 'legacy' ? {} : { waitForRelease: true }) }
    newcomer.send(request)
    assert.equal(room.owns(phone.c), true)
    assert.equal(room.owns(newcomer.c), false)
    assert.equal(room.active?.id, id)
    assert.equal(phone.closed, false)
    const m = newcomer.last()
    if (reason === 'legacy' || reason === 'wrong') {
      assert.equal(m?.type, 'end')
      continue
    }
    assert.ok(m?.type === 'waiting' && m.previous && !m.hold)
    assert.ok(m.until <= expiry)
    const duplicate = bind()
    duplicate.send(request)
    assert.equal(duplicate.last()?.type, 'end')
    assert.equal(newcomer.closed, false)
    assert.equal(room.active?.id, id)
    if (reason === 'cancel') room.detach(newcomer.c)
    if (reason === 'expire') advance(25001)
    if (reason === 'pause') room.command({ type: 'pause', id, paused: true })
    if (reason === 'stop') room.command({ type: 'stop', id })
    if (reason === 'offline') room.checkMobileHost(true)
    if (reason === 'active') {
      advance(3500)
      phone.send({ type: 'heartbeat', id, seq: 88 })
      assert.equal(phone.last()?.type, 'alive')
      assert.equal(phone.closed, false)
      assert.equal(room.owns(phone.c), true)
    }
    if (reason === 'leave') phone.send({ type: 'leave' })
    else room.detach(phone.c)
    const q = newcomer.last()
    if (reason === 'close' || reason === 'leave') {
      assert.ok(q?.type === 'travelChallenge')
      assert.equal(room.authorized, undefined)
      assert.equal(room.owns(newcomer.c), false)
      newcomer.send(await answer(q))
      const start = newcomer.last()
      assert.ok(start?.type === 'start' && start.info.travel?.returning)
      assert.equal(start.info.travel.expires, expiry)
      assert.notEqual(start.info.id, id)
      assert.equal(room.owns(newcomer.c), true)
    } else
      assert.ok(
        !newcomer.events.some((v) => v.type === 'travelChallenge' || v.type === 'start'),
        reason,
      )
  }
})

test('手机等待上一条连接释放不会重复拨号或延长 25 秒截止时间', async (t) => {
  const { room, rejoin, answer } = await allowed()
  t.after(() => room.dispose())
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 30000 })
  const wires: WireListener[] = [],
    messages: ServerMessage[] = [],
    sent: string[] = []
  const link = new ViewerLink(
    rejoin,
    (events) => {
      wires.push(events)
      return { send: (v) => sent.push(v), close() {} }
    },
    (m) => messages.push(m),
    undefined,
    'https://100.75.6.4:43826',
    { prove: answer },
  )
  t.after(() => link.close())
  wires[0].opened()
  assert.equal(JSON.parse(sent[0]).waitForRelease, true)
  wires[0].message(JSON.stringify({ type: 'waiting', previous: true, until: 9999999 }))
  const waiting = messages.at(-1)
  assert.ok(waiting?.type === 'waiting' && waiting.previous && waiting.until === 55000)
  t.mock.timers.tick(20000)
  assert.equal(wires.length, 1)
  assert.equal(sent.length, 1)
  t.mock.timers.tick(5000)
  assert.equal(messages.at(-1)?.type, 'end')
  assert.equal(wires.length, 1)
})

test('手机时钟快慢一天仍按电脑给出的剩余时长保存授权，电脑的截止时间不变', async (t) => {
  const { phone, room, stored, original, advance } = await allowed()
  t.after(() => room.dispose())
  const packet = phone.last()
  assert.ok(packet?.type === 'start' && packet.info.travel)
  const deadline = room.travel!.expires
  phone.send(stored)
  const now = Date.now()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  for (const diff of [-86400000, 86400000]) {
    for (const modern of [false, true]) {
      const saved: number[] = [],
        events: ServerMessage[] = []
      const wires: WireListener[] = []
      const target = structuredClone(packet)
      target.info.travel!.expires += diff
      target.info.since += diff
      if (modern) Object.assign(target.info.travel!, { remainingMs: 3540000 })
      else Reflect.deleteProperty(target.info.travel!, 'remainingMs')
      const link = new ViewerLink(
        original,
        (events) => {
          wires.push(events)
          return { send() {}, close() {} }
        },
        (e) => events.push(e),
        undefined,
        'https://100.78.6.8:43826',
        {
          save: async (info) => {
            saved.push(info.travel!.expires)
            return true
          },
        },
      )
      t.after(() => link.close())
      wires[0].opened()
      wires[0].message(JSON.stringify(target))
      const remaining = modern ? 3540000 : 3600000
      assert.equal(saved[0], now + remaining)
      const start = events[0]
      assert.ok(start?.type === 'start' && start.info.travel?.expires === saved[0])
      assert.equal(room.travel!.expires, deadline)
      link.close()
    }
  }
  advance(3600000)
  assert.equal(room.authorized, undefined)
  assert.equal(room.travel, undefined)
})

test('扫码后第一条等待消息丢失也只发送一次邀请码，恢复前不能批准，不会合并不同申请', async (t) => {
  const { room, request, advance } = fixture()
  const code = room.credentials.secret
  const sent: string[][] = [],
    wires: WireListener[] = [],
    events: ServerMessage[] = []
  const flush = () => new Promise<void>((done) => setImmediate(done))
  const link = new ViewerLink(
    { ...request, code, holdRequest: true },
    (listener) => {
      const index = wires.push(listener) - 1
      const lines: string[] = []
      sent.push(lines)
      const ch: Channel = {
        source,
        send: (m) => {
          if (index !== 0) queueMicrotask(() => listener.message(JSON.stringify(m)))
        },
        close() {},
      }
      queueMicrotask(() => listener.opened())
      return {
        send: (raw) => {
          lines.push(raw)
          room.receive(ch, raw)
        },
        close: () => room.detach(ch),
      }
    },
    (m) => events.push(m),
    undefined,
    'https://100.78.90.12:43826',
  )
  t.after(() => {
    link.close()
    room.dispose()
  })
  await flush()
  const original = room.pending!
  assert.ok(original)
  const grant = { id: original.id, selected: screen.id, displays: [screen.id], grants: all }
  wires[0].closed('丢失首条回复')
  assert.throws(() => room.command({ type: 'decide', approval: grant }, [screen]))
  advance(2100)
  link.networkChanged()
  await flush()
  assert.equal(events.at(-1)?.type, 'waiting')
  assert.equal(room.pending?.id, original.id)
  assert.equal(room.pending?.until, original.until)
  assert.equal(room.pending?.recoveringUntil, undefined)
  assert.equal(sent.length, 2)
  const join = JSON.parse(sent[0][0]),
    lookup = JSON.parse(sent[1][0])
  assert.equal(join.code, code)
  assert.match(join.waitKey, /^[a-zA-Z0-9_-]{43}$/)
  assert.deepEqual(lookup, { type: 'recoverRequest', target: hostId, token: join.waitKey })
  assert.equal(JSON.stringify(events).includes(join.waitKey), false)
  assert.equal(JSON.stringify(room.pending).includes(join.waitKey), false)
  room.command({ type: 'decide', approval: grant }, [screen])
  await flush()
  assert.equal(events.at(-1)?.type, 'start')
  assert.ok(!JSON.stringify(sent.slice(1)).includes(code))
})

test('首条补救消息仅用于刚通过校验且尚未收到回应的专网手机申请', () => {
  for (const reason of [
    'expired',
    'other',
    'wrong',
    'answer',
    'decline',
    'active',
    'reused',
    'legacy',
    'lan',
    'rotate',
    'cancel',
  ]) {
    const { room, request, bind, phone, advance } = fixture({ mobile: reason !== 'lan' })
    const waitKey = randomBytes(32).toString('base64url')
    phone.send({
      ...request,
      code: room.credentials.secret,
      holdRequest: true,
      ...(reason === 'legacy' ? {} : { waitKey }),
    })
    const id = room.pending!.id
    if (reason === 'expired') advance(25001)
    if (reason === 'answer') phone.send({ type: 'heartbeat', id, seq: 1 })
    if (reason === 'active')
      room.command(
        { type: 'decide', approval: { id, selected: screen.id, displays: [screen.id], grants: all } },
        [screen],
      )
    if (reason === 'decline') room.command({ type: 'decline', id })
    if (reason === 'rotate') room.rotate()
    if (reason === 'cancel') phone.send({ type: 'leave' })
    const restore = {
      type: 'recoverRequest',
      target: hostId,
      token: reason === 'wrong' ? 'x'.repeat(43) : waitKey,
    }
    if (reason === 'reused') {
      const ok = bind()
      ok.send(restore)
      assert.equal(ok.last()?.type, 'waiting')
      assert.equal(phone.closed, true)
    }
    const attempt = bind(reason === 'other' ? '100.64.9.9' : source)
    attempt.send(restore)
    assert.equal(attempt.last()?.type, 'end', reason)
    assert.equal(!!room.active, reason === 'active')
    room.dispose()
  }
})

test('owner standby retains only the original phone and remaining time after restart', async (t) => {
  const a = await allowed()
  t.after(() => a.room.dispose())
  assert.throws(() => a.room.standbyCheckpoint())
  a.phone.send(a.stored)
  a.phone.send({ type: 'leave' })
  const record = a.room.standbyCheckpoint()
  const now = record.savedAt + 120000
  const lease = TravelLease.restore(JSON.parse(JSON.stringify(record)), hostId, now)
  assert.equal(lease.expires, record.expires)
  assert.throws(() => TravelLease.restore(record, '123456789', now))
  assert.throws(() => TravelLease.restore(record, hostId, record.savedAt - 1))
  assert.throws(() => TravelLease.restore(record, hostId, record.expires))
  assert.throws(() => TravelLease.restore({ ...record, source: '192.168.1.1' }, hostId, now))
  assert.throws(() => TravelLease.restore({ ...record, expires: now + 86400000 }, hostId, now))
  assert.throws(() => lease.check({ ...screen, width: 1 }, now))
  const b = fixture()
  t.after(() => b.room.dispose())
  b.room.restoreStandby(lease)
  assert.equal(b.room.credentials.pin, '')
  assert.throws(() => b.room.restoreStandby(lease))
  const wrong = b.bind('100.76.8.33')
  wrong.send(a.rejoin)
  assert.ok(wrong.closed)
  const phone = b.bind()
  phone.send(a.rejoin)
  const q = phone.last()
  assert.ok(q?.type === 'travelChallenge')
  phone.send(await a.answer(q))
  const result = phone.last()
  assert.ok(result?.type === 'start' && result.info.travel?.returning)
  assert.deepEqual(result.info.grants, {
    control: true,
    clipboard: false,
    files: false,
    systemAudio: false,
    record: false,
    voice: false,
  })
  assert.equal(result.info.travel.expires, record.expires)
  b.room.end('撤销')
  assert.equal(b.room.travel, undefined)
  const lan = fixture({ mobile: false })
  t.after(() => lan.room.dispose())
  assert.throws(() => lan.room.restoreStandby(lease))
})
