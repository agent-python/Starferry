import { test } from 'node:test'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { WebSocket } from 'ws'
import { createHmac } from 'node:crypto'
import { iceUri, serverMessage, suggestedGrant, type ServerMessage } from '../src/shared/protocol'
import { identity } from '../src/service/certificate'
import { connectHost, listen } from '../src/service/gateway'
import { turnIssuer, TURN_SECONDS } from '../src/service/turn'
import { PairingRoom } from '../src/service/room'

const valid = [
  'stun:stun.test:3478',
  'turn:127.0.0.1:3478?transport=udp',
  'turn:turn.test?transport=tcp',
  'turns:secure.test:5349',
  'turns:[2001:db8::1]:5349?transport=tcp',
]
const invalid = [
  'turn:',
  'turns://relay.local',
  'stun:127.0.0.1:0',
  'turn:user@host',
  'turn:host:65536',
  'stun:host?transport=udp',
  'turns:host?transport=udp',
  'turn:in.valid/path',
  'turn:[1:2:3]',
  'turn:.',
  'turn:a..b',
  'turn:bad-.local',
  'turn:host:abc',
  'turn:host#secret',
  'stun:host:3478:20',
  'turn:1.2.3.400',
]
const secret = 'private-'.repeat(5),
  token = 'operator-'.repeat(5)
const bind = '127.0.0.1',
  deviceId = '234567890'
test('ICE 地址仅接受合法协议、主机、端口和传输参数', () => {
  for (const s of valid) assert.equal(iceUri.safeParse(s).success, true, s)
  for (const s of invalid) assert.equal(iceUri.safeParse(s).success, false, s)
})
test('临时 TURN 账号使用一次性随机标识和期限，不泄露静态共享密钥', () => {
  assert.equal(turnIssuer(), undefined)
  assert.throws(() => turnIssuer(valid[1]), /SECRET/)
  assert.throws(() => turnIssuer(valid[0], secret), /地址/)
  assert.throws(() => turnIssuer(valid[1], 'x'), /SECRET/)
  const issue = turnIssuer(valid.slice(1).join(', '), secret, () => 1700000000345)!
  const ice = issue(),
    second = issue()
  assert.equal(ice.length, 4)
  assert.notEqual(ice[0].username, second[0].username)
  assert.equal(ice[0].username?.split(':')[0], String(1700000000 + TURN_SECONDS))
  assert.equal(createHmac('sha1', secret).update(ice[0].username!).digest('base64'), ice[0].credential)
  assert.ok(ice.every((s) => s.username === ice[0].username && s.credential === ice[0].credential))
  assert.ok(!JSON.stringify(ice).includes(secret))
})
test(
  '本机确认前无 TURN 账号，切到仅中继模式过滤 STUN，服务可更新已授权会话',
  { timeout: 12000 },
  async (t) => {
    const tls = await identity(bind),
      events: ServerMessage[] = []
    const issueTurn = turnIssuer(valid[1], secret)!
    const room = new PairingRoom({
      route: 'relay',
      deviceId,
      name: '测试端',
      ice: [{ urls: valid[0] }],
      managedTurn: true,
      relayOnly: true,
      onChange() {},
      onEvent: (e) => events.push(e),
      onEnded() {},
    })
    const service = await listen({
      root: 'build/web',
      bind,
      port: 0,
      tls,
      relayToken: token,
      issueTurn,
    })
    t.after(() => service.close())
    const h = await connectHost({
      origin: service.origin,
      deviceId,
      token,
      room,
      onClose() {},
      ca: tls.cert,
    })
    t.after(() => h.close())
    const ws = new WebSocket(service.origin.replace('https', 'wss') + '/v1/peer', {
      origin: service.origin,
      ca: tls.cert,
    })
    t.after(() => ws.terminate())
    await once(ws, 'open')
    const receive = async () =>
      serverMessage.parse(JSON.parse((await once(ws, 'message'))[0].toString()))
    ws.send(
      JSON.stringify({
        type: 'join',
        target: deviceId,
        name: '浏览器',
        code: room.credentials.pin,
        mode: 'files',
        version: 1,
      }),
    )
    const pending = await receive()
    assert.equal(pending.type, 'waiting')
    assert.deepEqual(Object.keys(pending).sort(), ['type', 'until'])
    const id = room.pending!.id
    room.command({
      type: 'decide',
      approval: { id, selected: '', grants: suggestedGrant('files'), displays: [] },
    })
    const first = await receive()
    assert.ok(first.type === 'start')
    assert.equal(first.info.relayOnly, true)
    assert.equal(first.info.ice.length, 1)
    assert.equal(first.info.ice[0].urls, valid[1])
    assert.ok(first.info.ice[0].credential)
    assert.ok(!JSON.stringify(first).includes(secret))
    const next = issueTurn()
    room.useTurn(next)
    const second = await receive()
    assert.ok(second.type === 'state')
    assert.deepEqual(second.ice, next)
    assert.notDeepEqual(second.ice, first.info.ice)
    assert.equal(events.at(-1)?.type, 'state')
    ws.send(JSON.stringify({ type: 'leave' }))
    assert.equal((await receive()).type, 'end')
  },
)
test('未配置时禁止将仅 TURN 降级成点对点', () => {
  for (const managedTurn of [false, true]) {
    const room = new PairingRoom({
      route: 'relay',
      deviceId,
      name: '测试端',
      ice: [{ urls: valid[0] }],
      managedTurn,
      relayOnly: true,
      onChange() {},
      onEvent() {},
      onEnded() {},
    })
    assert.throws(() => room.useTurn([]), /TURN/)
  }
})
