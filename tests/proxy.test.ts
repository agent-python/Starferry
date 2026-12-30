import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { identity } from '../src/service/certificate'
import { connectHost, listen } from '../src/service/gateway'
import { PairingRoom } from '../src/service/room'
import { checkRelay, proxyOrigin, proxyFor } from '../src/desktop/relay-network'
import { fixedProxy } from './fixed-proxy'

test('信令代理仅用于已配置的信令服务，不接受密码、路径和非 HTTP(S) 代理', () => {
  assert.equal(proxyOrigin('  '), '')
  assert.equal(proxyOrigin('https://proxy.example.org/'), 'https://proxy.example.org')
  for (const value of [
    'http://a:b@x',
    'http://x/#key',
    'http://x?key=1',
    'ftp://host',
    'http://host/route',
    'http://host:0',
    'http://host:70001',
    'file:///tmp',
  ]) {
    assert.throws(() => proxyOrigin(value))
  }
  const proxy = 'http://127.0.0.1:8801',
    target = 'https://relay.example.org'
  assert.equal(proxyFor(target, 'https://other.example.org', proxy), undefined)
  assert.equal(proxyFor('https://127.0.0.1', 'https://127.0.0.1', proxy), undefined)
  const use = proxyFor(target, target, proxy)
  assert.ok(use)
  use.destroy()
  assert.throws(() => proxyFor(target, target, proxy, true))
})
test('隔离回环代理转交 HTTPS 与双向 WSS，代理请求头不包含信令密钥', { timeout: 20000 }, async (t) => {
  const bind = '127.0.0.1',
    id = '123456789',
    token = 'A'.repeat(36)
  const tls = await identity(bind)
  const server = await listen({ bind, tls, root: 'build/web', port: 0, relayToken: token })
  const proxy = await fixedProxy(server.port)
  t.after(async () => {
    await server.close()
    await proxy.close()
  })
  const origin = server.origin
  const ok = await checkRelay(origin, proxy.origin, true, tls.cert)
  assert.ok(ok.viaProxy)
  const direct = await checkRelay(origin, '', true, tls.cert)
  assert.equal(direct.viaProxy, false)
  const room = new PairingRoom({
    deviceId: id,
    name: '测试',
    route: 'relay',
    ice: [],
    onChange() {},
    onEvent() {},
    onEnded() {},
  })
  const agent = proxyFor(origin, origin, proxy.origin, true)
  const host = await connectHost({
    origin,
    deviceId: id,
    token,
    room,
    ca: tls.cert,
    agent,
    onClose() {},
  })
  t.after(() => host.close())
  const client = new WebSocket(origin.replace('https', 'wss') + '/v1/peer', {
    origin,
    agent,
    ca: tls.cert,
  })
  t.after(() => {
    client.terminate()
    agent?.destroy()
  })
  await once(client, 'open')
  client.send(
    JSON.stringify({
      type: 'join',
      target: id,
      name: '主控',
      code: room.credentials.pin,
      mode: 'watch',
      version: 1,
    }),
  )
  assert.equal(JSON.parse((await once(client, 'message'))[0].toString()).type, 'waiting')
  assert.equal(proxy.seen.length, 3)
  assert.equal(proxy.seen.filter((row) => row.auth).length, 0)
  assert.ok(proxy.seen.every((row) => row.destination === bind + ':' + server.port))
  room.dispose()
})
