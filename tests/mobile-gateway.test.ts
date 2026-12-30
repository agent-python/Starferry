import { strict as assert } from 'node:assert'
import { createServer, type Socket } from 'node:net'
import { checkServerIdentity, connect as secure } from 'node:tls'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { WebSocket } from 'ws'
import { isMeshIp, isLocalIp, parseDestination } from '../src/shared/config'
import { suggestedGrant, type ServerMessage } from '../src/shared/protocol'
import { identity } from '../src/service/certificate'
import { listen } from '../src/service/gateway'
import { loginURL, mobileEvent, receiveMobileSocket } from '../src/service/mobile'
import { PairingRoom } from '../src/service/room'
import type { MediaHandler } from '../src/service/single-port'

test('private network addresses and sign-in links are narrow', () => {
  for (const address of ['100.64.0.1', '100.127.1.255', '100.79.97.42']) {
    assert.ok(isMeshIp(address) && isLocalIp(address))
    assert.equal(parseDestination(address).origin, 'https://' + address + ':43826')
  }
  for (const address of [
    '100.128.0.2',
    '100.063.0.0',
    '100.64.256.0',
    '127.0.0.1',
    '100.90.1.0:80',
    '::1',
    '192.168.0.2',
  ])
    assert.equal(isMeshIp(address), false)
  const login = 'https://login.tailscale.com/a/Abcd_123-efg'
  assert.ok(loginURL.safeParse(login).success)
  for (const link of [
    'http://login.tailscale.com/a/test',
    'https://login.tailscale.com.example/a/test',
    'https://login.tailscale.com@site.invalid/a/test',
    login + '?q=data',
    login + '#code',
    login + '/more',
  ]) {
    assert.equal(loginURL.safeParse(link).success, false)
  }
  const valid = {
    type: 'client',
    address: '100.80.6.5',
    port: 3261,
    ticket: randomBytes(32).toString('base64'),
  }
  assert.ok(mobileEvent.safeParse(valid).success)
  for (const delta of [
    { address: '127.0.0.1' },
    { port: 1 },
    { port: 65536 },
    { ticket: 'abc' },
    { host: '10.0.0.2' },
  ]) {
    assert.equal(mobileEvent.safeParse({ ...valid, ...delta }).success, false)
  }
})
// A loopback offer models one accepted private socket. The 32-byte proof is
// consumed before any TLS/TURN data and is never forwarded to the other device.
async function offer(source: string, accept: MediaHandler) {
  const token = randomBytes(32)
  const box = createServer()
  box.listen(0, '127.0.0.1')
  await once(box, 'listening')
  const addr = box.address()
  assert.ok(addr && typeof addr !== 'string' && addr.address === '127.0.0.1')
  const accepted = once(box, 'connection') as Promise<[Socket]>
  const incoming = receiveMobileSocket(
    { type: 'client', address: source, port: addr.port, ticket: token.toString('base64') },
    accept,
  )
  const [socket] = await accepted
  box.close()
  const proof = (await once(socket, 'data')) as [Buffer]
  assert.ok(proof[0].equals(token))
  socket.pause()
  return { socket, incoming }
}
test(
  'only authenticated virtual sockets reach the private HTTPS entry and the matching approved session',
  { timeout: 17000 },
  async (t) => {
    const home = '100.72.4.6',
      source = '100.72.4.255',
      deviceId = '123456789'
    const tls = await identity(home)
    const room = new PairingRoom({
      deviceId,
      name: 'Home',
      route: 'lan',
      ice: [],
      onChange() {},
      onEvent() {},
      onEnded() {},
    })
    const media: string[] = []
    const gateway = await listen({
      bind: '127.0.0.1',
      port: 43826,
      root: 'build/web',
      tls,
      room,
      publicOrigin: 'https://' + home + ':43826',
      privateEntry: true,
      media: (socket, remote) => {
        media.push(remote)
        socket.end('turn')
      },
    })
    const sockets: Socket[] = []
    t.after(async () => {
      for (const socket of sockets) socket.destroy()
      room.dispose()
      await gateway.close()
    })
    const route = await offer(source, gateway.acceptPrivate)
    sockets.push(route.socket, route.incoming)
    const ws = new WebSocket('wss://127.0.0.1:' + route.socket.localPort + '/v1/peer', {
      origin: gateway.origin,
      createConnection: () =>
        secure({
          socket: route.socket,
          ca: tls.cert,
          allowPartialTrustChain: true,
          checkServerIdentity: (_, c) => checkServerIdentity(home, c),
        }),
      handshakeTimeout: 4500,
    })
    t.after(() => ws.terminate())
    await once(ws, 'open')
    const reply = once(ws, 'message')
    ws.send(
      JSON.stringify({
        type: 'join',
        target: deviceId,
        version: 1,
        mode: 'files',
        name: 'Phone',
        code: room.credentials.secret,
      }),
    )
    assert.equal(JSON.parse(String((await reply)[0])).type, 'waiting')
    assert.equal(room.pending?.source, source)
    assert.equal(room.approvedSource(room.pending!.id), undefined)
    const next = once(ws, 'message')
    room.command(
      {
        type: 'decide',
        approval: { id: room.pending!.id, grants: suggestedGrant('files'), selected: '', displays: [] },
      },
      [],
      undefined,
      {
        force: true,
        host: { urls: 'turn:127.0.0.1:32145?transport=tcp', username: 'one', credential: 'host-only' },
        viewer: {
          urls: 'turn:' + home + ':43826?transport=tcp',
          username: 'two',
          credential: 'viewer-only',
        },
      },
    )
    const packet = String((await next)[0])
    const start: ServerMessage = JSON.parse(packet)
    assert.equal(start.type, 'start')
    assert.equal(start.info.pair?.username, 'two')
    assert.equal(start.info.relayOnly, true)
    assert.ok(!packet.includes('host-only'))
    assert.equal(room.active?.pair?.username, 'one')
    assert.ok(!JSON.stringify(room.active).includes('viewer-only'))
    assert.equal(room.approvedSource(room.active!.id), source)
    assert.equal(room.approvedSource('other'), undefined)
    const m = await offer(source, gateway.acceptPrivate)
    sockets.push(m.socket, m.incoming)
    const out = once(m.socket, 'data')
    m.socket.resume()
    m.socket.write(Buffer.from([0]))
    await delay(25)
    assert.equal(media.length, 0)
    m.socket.write(Buffer.from([3, 0, 0, 0x21, 0x12, 0xa4, 0x42]))
    assert.equal(String((await out)[0]), 'turn')
    assert.deepEqual(media, [source])
    for (const initial of [
      Buffer.from('GET / HTTP/1.0\r\n\r\n'),
      Buffer.from([0, 2, 0, 0, 0x21, 0x12, 0xa4, 0x42]),
      Buffer.alloc(8),
    ]) {
      const m = await offer(source, gateway.acceptPrivate)
      sockets.push(m.socket, m.incoming)
      const closed = once(m.socket, 'close')
      m.socket.resume()
      m.socket.end(initial)
      await closed
    }
    assert.deepEqual(media, [source])
    // Lock can arrive while a private route is still sending data. End
    // authorization synchronously and let the final notice cross the wire
    // before shutting down the accepted private connection.
    ws.pause()
    const last = once(ws, 'message')
    const close = once(ws, 'close')
    room.dispose()
    const shutdown = gateway.close()
    let released = false
    void shutdown.then(() => {
      released = true
    })
    assert.equal(room.approvedSource(start.info.id), undefined)
    assert.equal(room.authorized, undefined)
    await delay(80)
    assert.equal(released, false)
    ws.resume()
    assert.equal(JSON.parse(String((await last)[0])).type, 'end')
    await close
    await shutdown
    assert.ok(released)
    assert.equal(gateway.counts().open, 0)
  },
)
test(
  'a private browser entry serves only its assigned HTTPS authority, including upgrades',
  { timeout: 15000 },
  async (t) => {
    const home = '100.65.4.11',
      source = '100.65.4.44',
      host = 'starferry.citrus.ts.net:43826'
    const tls = await identity(home)
    const room = new PairingRoom({
      deviceId: '123456789',
      name: 'test',
      route: 'lan',
      ice: [],
      mobile: true,
      browserSite: true,
      onChange() {},
      onEvent() {},
      onEnded() {},
    })
    const entry = await listen({
      bind: '127.0.0.1',
      port: 43826,
      root: 'build/web',
      tls,
      room,
      publicOrigin: 'https://' + host,
      privateEntry: true,
      media: (s) => s.destroy(),
    })
    const sockets: Socket[] = []
    t.after(async () => {
      for (const s of sockets) s.destroy()
      room.dispose()
      await entry.close()
    })
    async function get(authority: string, upgrade = false) {
      const route = await offer(source, entry.acceptPrivate)
      sockets.push(route.socket, route.incoming)
      const sock = secure({
        socket: route.socket,
        ca: tls.cert,
        allowPartialTrustChain: true,
        checkServerIdentity: (_, c) => checkServerIdentity(home, c),
      })
      sockets.push(sock)
      await once(sock, 'secureConnect')
      const result = once(sock, 'data')
      const heads = upgrade
        ? [
            'GET /v1/peer HTTP/1.1',
            'Upgrade: websocket',
            'Connection: Upgrade',
            'Sec-WebSocket-Version: 13',
            'Sec-WebSocket-Key: ' + randomBytes(16).toString('base64'),
            'Origin: ' + entry.origin,
          ]
        : ['GET /healthz HTTP/1.1', 'Connection: close']
      sock.write([...heads, 'Host: ' + authority, '', ''].join('\r\n'))
      const [response] = await result
      sock.destroy()
      return String(response).slice(0, 12)
    }
    assert.equal(await get(host), 'HTTP/1.1 200')
    assert.equal(await get(host + '.example.org'), 'HTTP/1.1 421')
    assert.equal(await get('starferry.citrus.ts.net', true), 'HTTP/1.1 403')
    assert.equal(await get(host, true), 'HTTP/1.1 101')
  },
)
test('mobile helper reports only an enum for a private peer', () => {
  const address = '100.70.1.82'
  const ok = { type: 'path', path: 'direct', address }
  for (const path of ['direct', 'derp', 'peer', 'unknown'])
    assert.ok(mobileEvent.safeParse({ ...ok, path }).success)
  for (const bad of [
    { ...ok, address: '127.0.0.1' },
    { ...ok, ip: '192.0.2.78' },
    { ...ok, path: 'name' },
    { ...ok, account: 'string' },
  ]) {
    assert.ok(!mobileEvent.safeParse(bad).success)
  }
})
test('电脑专网复核事件只有有限种状态，不携带地址、原始错误、证书和凭据', () => {
  for (const e of [
    { type: 'rechecking' },
    { type: 'confirmed' },
    { type: 'rejected', issue: 'identity' },
    { type: 'rejected', issue: 'timeout' },
  ]) {
    assert.ok(mobileEvent.safeParse(e).success)
    for (const other of [{ ticket: 'abc' }, { address: '100.84.77.4' }, { raw: 'private' }]) {
      assert.ok(!mobileEvent.safeParse({ ...e, ...other }).success)
    }
  }
  assert.ok(!mobileEvent.safeParse({ type: 'rejected', issue: 'other' }).success)
  assert.ok(!mobileEvent.safeParse({ type: 'confirmed', issue: 'identity' }).success)
})
