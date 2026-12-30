import { strict as assert } from 'node:assert'
import test from 'node:test'
import { randomBytes } from 'node:crypto'
import { ConnectionCheck } from '../src/client/connection-check'
import { PacketReader, SLICE, StreamMux } from '../src/client/stream-channel'
import { voicePCM, readPCM } from '../src/client/stream-sound'
import { EncodeBudget, isScreenFrame, validDimensions } from '../src/client/stream-video'
import { permitsPacket, streamPacket, type StreamData, type StreamPacket } from '../src/shared/stream'
import { suggestedGrant, type StartInfo, type ServerMessage } from '../src/shared/protocol'
import { validMediaEndpoint } from '../src/shared/link'
import { PairingRoom, type Channel } from '../src/service/room'

const data = (over: Partial<StreamData> = {}): StreamData => ({
  op: 'data',
  lane: 'control',
  format: 'text',
  n: 1,
  part: 0,
  last: true,
  data: 'YQ==',
  ...over,
})
test('a failed adapter only accelerates fallback after all relay candidates are exhausted', () => {
  const c = new ConnectionCheck()
  c.candidateError(401)
  assert.ok(!c.relayUnavailable('complete', 900))
  c.candidateError(701)
  assert.ok(!c.relayUnavailable('gathering', 10000))
  assert.ok(!c.relayUnavailable('complete', 200))
  assert.ok(c.relayUnavailable('complete', 1200))
  c.note(
    {
      kind: 'ice',
      candidate: 'candidate:1 1 UDP 1 127.0.0.1 32123 typ relay',
      sdpMid: '0',
      sdpMLineIndex: 0,
    },
    true,
  )
  assert.ok(!c.relayUnavailable('complete', 11000))
})

test('ordered bounded messages survive base64 fragments without corruption or duplicate delivery', () => {
  const route: StreamPacket[] = []
  const mux = new StreamMux(
    (p) => route.push(p),
    () => assert.fail(),
  )
  const text = '写入测试 🌊 '.repeat(7200)
  const lane = mux.create('control')
  assert.throws(() => lane.send(text))
  mux.open()
  lane.send(text)
  assert.ok(route.length >= 4)
  const reader = new PacketReader()
  const expected = new TextEncoder().encode(text)
  assert.equal(lane.bufferedAmount, expected.byteLength)
  for (const p of route) {
    assert.ok(p.op === 'data' && streamPacket.safeParse(p).success && p.data.length <= 32768)
    const result = reader.read(p)
    if (!p.last) assert.equal(result, undefined)
    else {
      assert.deepEqual(result, expected)
      assert.equal(reader.read(p), undefined)
      mux.receive({ op: 'ack', n: p.n + 2 })
      assert.ok(lane.bufferedAmount)
      mux.receive({ op: 'ack', n: p.n })
    }
  }
  assert.equal(lane.bufferedAmount, 0)
  assert.throws(() => lane.send('X'.repeat(145 * 1024)))
  mux.close()
  assert.throws(() => lane.send('done'))
})
test('fragment assembly rejects mixing lanes, sequence gaps and impossible packet shapes', () => {
  const full = Buffer.alloc(SLICE).toString('base64')
  const packet = data({ last: false, data: full })
  assert.ok(!streamPacket.safeParse({ ...packet, part: 24 }).success)
  assert.ok(!streamPacket.safeParse({ ...packet, data: full + 'aaa' }).success)
  assert.ok(!streamPacket.safeParse({ ...packet, data: 'not%64' }).success)
  for (const bad of [
    data(),
    data({ part: 1, lane: 'sound' }),
    data({ part: 2 }),
    data({ part: 1, format: 'binary' }),
    data({ part: 1, n: 99 }),
  ]) {
    const reader = new PacketReader()
    reader.read(packet)
    assert.throws(() => reader.read(bad))
  }
  for (const bad of [
    data({ part: 1 }),
    data({ last: false }),
    data({ data: full, lane: 'sound' }),
    data({ data: full, lane: 'motion' }),
  ])
    assert.throws(() => new PacketReader().read(bad))
})
test('bounded WSS media credit is released on acknowledgement and cleared on loss', () => {
  const route: StreamPacket[] = []
  const mux = new StreamMux(
    (p) => route.push(p),
    () => assert.fail(),
  )
  const source = randomBytes(SLICE * 23 + 3)
  assert.ok(mux.transmit('screen', 'key', source))
  assert.equal(route.length, 24)
  assert.equal(mux.transmit('screen', 'delta', source), false)
  let bytes = 0
  const target = new StreamMux(
    (p) => {
      if (p.op === 'ack') mux.receive(p)
    },
    (k, t, b) => {
      assert.equal(k, 'screen')
      assert.equal(t, 'key')
      assert.ok(source.equals(b))
      bytes += b.length
    },
  )
  for (const packet of route) if (packet.op === 'data') target.receive(packet)
  assert.equal(bytes, source.byteLength)
  assert.equal(mux.backlog(), 0)
  assert.ok(mux.transmit('screen', 'key', source))
  mux.reset()
  assert.equal(mux.backlog(), 0)
  assert.ok(mux.transmit('screen', 'key', source))
  mux.close()
  target.close()
})
test('video and sound decoders accept only bounded units with valid dimensions and byte order', () => {
  const key = Uint8Array.of(0, 0, 0, 0x9d, 1, 42, 128, 7, 56, 4, 0)
  const jpeg = Uint8Array.of(255, 216, 255, 192, 0, 8, 8, 2, 208, 5, 0, 3, 255, 217)
  assert.ok(isScreenFrame(key, 'key') && isScreenFrame(jpeg, 'jpeg'))
  key[7] = 26
  jpeg[7] = 99
  assert.ok(!isScreenFrame(key, 'key') && !isScreenFrame(jpeg, 'jpeg'))
  assert.ok(!validDimensions(1920, 1081) && validDimensions(1920, 1080))
  assert.ok(!isScreenFrame(new Uint8Array(0), 'jpeg'))
  const audio = new Float32Array(1920).fill(0.5)
  audio.fill(4, 0, 6)
  audio.fill(-4, 6, 12)
  const pcm = voicePCM(audio)
  assert.equal(pcm.length, 640)
  assert.deepEqual([...pcm.slice(0, 4)], [255, 127, 1, 128])
  const decoded = readPCM(pcm)
  assert.ok(decoded[0] > 0.99 && decoded[1] < -0.99 && decoded[2] === 0.5)
  assert.throws(() => readPCM(pcm.subarray(0, 638)))
})
test('a slow encoder steps down and waits for stable output before recovering', () => {
  const cost = new EncodeBudget()
  const limit = () => cost.caps.height
  cost.sample(850, 2000)
  assert.equal(limit(), 1080)
  cost.sample(400, 2900)
  assert.equal(limit(), 540)
  cost.sample(155, 3100)
  cost.sample(150, 3350)
  cost.sample(150, 3600)
  assert.equal(limit(), 360)
  cost.sample(10, 4100)
  cost.sample(19, 11000)
  assert.equal(limit(), 360)
  cost.sample(13, 23000)
  assert.equal(limit(), 540)
})
test('a queued frame cannot count twice and sustained fast output recovers one step at a time', () => {
  const b = new EncodeBudget()
  const height = () => b.caps.height
  b.sample(855, 1000)
  b.sample(500, 1800)
  assert.equal(height(), 540)
  for (let i = 1; i <= 3; i++) b.sample(505, 1800 + i * 10)
  assert.equal(height(), 540)
  for (let i = 1; i <= 56; i++) b.sample(i === 17 ? 68 : 12, 1800 + i * 100)
  assert.equal(height(), 720)
  for (let i = 1; i <= 89; i++) b.sample(9, 7400 + i * 100)
  assert.equal(height(), 720)
  for (let i = 90; i <= 92; i++) b.sample(9, 7400 + i * 100)
  assert.equal(height(), 1080)
})
test('repeated overload at the same size backs off the next recovery attempt', () => {
  const b = new EncodeBudget(),
    height = () => b.caps.height
  const slow = (t: number) => {
    for (let i = 1; i <= 3; i++) b.sample(230, t + i * 250)
  }
  slow(0)
  assert.equal(height(), 720)
  for (let t = 1000; t <= 10500; t += 100) b.sample(12, t)
  assert.equal(height(), 1080)
  slow(11000)
  for (let t = 12000; t <= 31000; t += 100) b.sample(12, t)
  assert.equal(height(), 720)
  for (let t = 31100; t <= 32000; t += 100) b.sample(12, t)
  assert.equal(height(), 1080)
})
test('screen, voice, file and pointer lanes respect approval, direction and pause', () => {
  const state = { mode: 'control', grants: suggestedGrant('control'), paused: false }
  const packet = (lane: StreamData['lane'], format: StreamData['format'], owner = true) =>
    permitsPacket(data({ lane, format }), owner, state)
  assert.ok(packet('screen', 'key') && !packet('screen', 'key', false))
  assert.ok(!packet('sound', 'opus') && !packet('files', 'binary') && !packet('snapshot', 'text'))
  assert.ok(!packet('motion', 'text') && packet('motion', 'text', false))
  state.grants.systemAudio = true
  assert.ok(packet('sound', 'opus') && !packet('sound', 'opus', false))
  state.grants.voice = true
  state.grants.record = true
  state.grants.files = true
  assert.ok(packet('sound', 'opus', false) && packet('files', 'binary') && packet('snapshot', 'binary'))
  assert.ok(!packet('snapshot', 'binary', false))
  state.paused = true
  assert.ok(
    !packet('screen', 'key') &&
      !packet('files', 'binary') &&
      !packet('sound', 'pcm') &&
      !packet('motion', 'text', false),
  )
  assert.ok(packet('control', 'text'))
  state.paused = false
  state.mode = 'files'
  assert.ok(!packet('screen', 'jpeg') && !packet('sound', 'pcm'))
})

test('mobile WSS fallback is restricted to the same authenticated private origin', () => {
  const info: StartInfo = {
    id: 'a'.repeat(32),
    mode: 'files',
    remoteName: 'Phone',
    hostId: '123456789',
    grants: suggestedGrant('files'),
    displays: [],
    selected: '',
    paused: false,
    epoch: 1,
    ice: [],
    since: 1,
    route: 'lan',
    stream: 'prefer',
    mobile: true,
  }
  const origin = 'https://100.74.65.10:43826'
  assert.ok(validMediaEndpoint(info, origin))
  for (const invalid of [
    undefined,
    'http://100.74.65.10:43826',
    'https://name@100.74.65.10:43826',
    origin + '/path',
    'https://192.168.1.1:43826',
    'https://example.org',
  ])
    assert.ok(!validMediaEndpoint(info, invalid))
  assert.ok(!validMediaEndpoint({ ...info, route: 'relay' }, origin))
  assert.ok(!validMediaEndpoint({ ...info, ice: [{ urls: 'stun:example.org' }] }, origin))
  assert.ok(!validMediaEndpoint({ ...info, stream: 'allowed' }, origin))
})

test('a WSS session requires explicit capability at both ends and a fresh approval epoch', (t) => {
  for (const route of ['lan', 'relay'] as const)
    for (const request of [true, false]) {
      const host: ServerMessage[] = []
      const phone: ServerMessage[] = []
      const room = new PairingRoom({
        name: 'home',
        deviceId: '123456789',
        route,
        stream: 'allowed',
        ice: [],
        onChange() {},
        onEvent: (e) => host.push(e),
        onEnded() {},
      })
      t.after(() => room.dispose())
      const channel: Channel = { source: '100.70.2.15', send: (p) => phone.push(p), close() {} }
      const submit = (p: unknown) => room.receive(channel, JSON.stringify(p))
      submit({
        type: 'join',
        code: room.credentials.secret,
        target: '123456789',
        version: 1,
        mode: 'control',
        name: 'phone',
        stream: request,
      })
      const id = room.pending!.id
      const incoming = (epoch: number, packet: StreamPacket) =>
        submit({ type: 'signal', id, signal: { kind: 'stream', epoch, packet } })
      const outgoing = (epoch: number, packet: StreamPacket) =>
        room.command({ type: 'signal', id, signal: { kind: 'stream', epoch, packet } })
      const grants = suggestedGrant('control')
      room.command(
        { type: 'decide', approval: { id, selected: 'a', displays: ['a'], grants } },
        [
          {
            id: 'a',
            name: 'Desk',
            width: 800,
            height: 600,
            primary: true,
            canInput: true,
            kind: 'screen',
          },
        ],
        undefined,
        'stream',
      )
      const eligible = route === 'lan' && request
      assert.equal(room.active?.stream, eligible ? 'prefer' : undefined)
      const received = () => host.filter((m) => m.type === 'signal').length
      const delivered = () => phone.filter((m) => m.type === 'signal').length
      incoming(1, { op: 'probe' })
      incoming(2, { op: 'open' })
      incoming(1, data({ lane: 'screen', format: 'key' }))
      incoming(1, data({ lane: 'files', format: 'binary' }))
      outgoing(1, { op: 'open' })
      assert.equal(received() + delivered(), 0)
      incoming(1, { op: 'open' })
      outgoing(1, { op: 'begin', vp8: true, opus: false })
      assert.equal(received(), Number(eligible))
      assert.equal(delivered(), Number(eligible))
      room.command({ type: 'pause', id, paused: true })
      incoming(2, data({ lane: 'motion' }))
      incoming(1, data())
      outgoing(2, data({ lane: 'screen', format: 'jpeg' }))
      assert.equal(received() + delivered(), eligible ? 2 : 0)
      room.command({ type: 'pause', id, paused: false })
      incoming(1, data({ lane: 'motion' }))
      assert.equal(received(), Number(eligible))
      incoming(3, data({ lane: 'motion' }))
      assert.equal(received(), eligible ? 2 : 0)
    }
})
