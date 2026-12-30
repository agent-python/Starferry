import { test } from 'node:test'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { WebSocket } from 'ws'
import { identity, fingerprint } from '../src/service/certificate'
import { connectHost, listen } from '../src/service/gateway'
import { PairingRoom } from '../src/service/room'
import { suggestedGrant } from '../src/shared/protocol'
import type { ServerMessage } from '../src/shared/protocol'
const bind = '127.0.0.1',
  deviceId = '123456789',
  token = 'x'.repeat(40)
const tls = await identity(bind)
test('本机证书仅在地址仍匹配时复用', async () => {
  assert.equal(fingerprint(tls.cert), fingerprint((await identity(bind, tls)).cert))
  assert.notEqual(fingerprint(tls.cert), fingerprint((await identity('127.0.0.2', tls)).cert))
})
test('拒绝无 TLS 的对外监听', async () => {
  await assert.rejects(
    listen({ bind: '0.0.0.0', port: 0, root: 'build/web', relayToken: token }),
    /回环/,
  )
})
for (const route of ['lan', 'relay'] as const) {
  test(route + ' WSS 从申请到批准、信令交换、结束和资源释放', { timeout: 15000 }, async (t) => {
    const events: ServerMessage[] = []
    const room = new PairingRoom({
      deviceId,
      name: '主机',
      route,
      ice: [],
      onChange() {},
      onEvent: (e) => events.push(e),
      onEnded() {},
    })
    const server = await listen({
      root: 'build/web',
      bind,
      port: 0,
      tls,
      ...(route === 'relay' ? { relayToken: token } : { room }),
    })
    t.after(() => server.close())
    if (route === 'relay') {
      const host = await connectHost({
        origin: server.origin,
        deviceId,
        token,
        room,
        onClose() {},
        ca: tls.cert,
      })
      t.after(() => host.close())
    }
    const socket = new WebSocket(server.origin.replace('https', 'wss') + '/v1/peer', {
      origin: server.origin,
      ca: tls.cert,
    })
    t.after(() => socket.terminate())
    await once(socket, 'open')
    const receive = async () => JSON.parse((await once(socket, 'message'))[0].toString())
    socket.send(
      JSON.stringify({
        type: 'join',
        target: deviceId,
        name: '主控',
        code: room.credentials.secret,
        mode: 'files',
        version: 1,
      }),
    )
    assert.equal((await receive()).type, 'waiting')
    const id = room.pending!.id
    room.command({
      type: 'decide',
      approval: { id, selected: '', displays: [], grants: suggestedGrant('files') },
    })
    const start = await receive()
    assert.equal(start.info.remoteName, '主机')
    assert.equal(start.info.mode, 'files')
    assert.equal(events[0].type, 'start')
    const signal = { kind: 'description' as const, type: 'offer' as const, sdp: 'v=0' }
    room.command({ type: 'signal', id, signal })
    assert.deepEqual((await receive()).signal, signal)
    socket.send(JSON.stringify({ type: 'signal', id, signal: { ...signal, type: 'answer' } }))
    socket.send(JSON.stringify({ type: 'leave' }))
    assert.equal((await receive()).type, 'end')
    assert.equal(events[1].type, 'signal')
    assert.equal(events[2].type, 'end')
    assert.equal(room.active, undefined)
    await once(socket, 'close')
    room.dispose()
  })
}
