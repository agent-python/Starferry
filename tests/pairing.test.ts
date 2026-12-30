import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import {
  issuePass,
  acceptPass,
  verifyPass,
  resolvePair,
  mergePair,
  publicPairs,
} from '../src/desktop/pairing'
import { PairingRoom } from '../src/service/room'
import { PAIR_DURATION, suggestedGrant, type ServerMessage } from '../src/shared/protocol'

const now = Date.now(),
  id = '123456789',
  origin = 'https://192.168.4.2:43826',
  fingerprint = 'f'.repeat(64)
test('30 天配对。只有同一台已核对证书的局域网被控电脑能收到已保存的凭证', () => {
  const { pass, record } = issuePass('我的主控', now)
  const client = acceptPass(pass, origin, id, fingerprint, '电脑', now)
  const dest = { origin, id, pin: '', fingerprint, pairId: client.id }
  assert.equal(resolvePair([client], dest, now), pass.key)
  assert.equal(verifyPass([record], pass.key, now)?.name, '我的主控')
  for (const change of [
    { origin: 'https://192.168.4.1' },
    { id: '123456782' },
    { fingerprint: '1'.repeat(64) },
    { pairId: 'invalid' },
  ]) {
    assert.throws(() => resolvePair([client], { ...dest, ...change }, now))
  }
  assert.throws(() => acceptPass(pass, 'https://example.org', id, fingerprint, '电脑', now))
  assert.equal(verifyPass([record], pass.key, now + PAIR_DURATION), undefined)
  assert.throws(() => resolvePair([client], dest, now + PAIR_DURATION))
  const list = mergePair([client, record], client, now)
  assert.equal(list.length, 2)
  const safe = JSON.stringify(publicPairs(list, now))
  assert.ok(!safe.includes(pass.key) && !safe.includes(record.digest))
  assert.deepEqual(publicPairs(list, now + PAIR_DURATION), [])
})
test('配对只能请求人工确认。跨网、主动吊销和设备码变更都不能使用已保存配对', () => {
  let allowed = true
  const { record, pass } = issuePass('上次的名称', now)
  const messages: ServerMessage[] = []
  const socket = { source: '127.0.0.1', send: (e: ServerMessage) => messages.push(e), close() {} }
  function create(route: 'relay' | 'lan') {
    return new PairingRoom({
      deviceId: id,
      name: '电脑',
      route,
      ice: [],
      now: () => now,
      onChange() {},
      onEvent() {},
      onEnded() {},
      paired: (key) => (allowed ? verifyPass([record], key, now) : undefined),
    })
  }
  const ask = (room: PairingRoom, target = id) =>
    room.receive(
      socket,
      JSON.stringify({
        type: 'join',
        version: 1,
        name: '新的名称',
        target,
        mode: 'files',
        code: '',
        paired: pass.key,
      }),
    )
  const room = create('lan')
  ask(room)
  assert.equal(room.pending?.pairedName, '上次的名称')
  assert.equal(room.pending?.name, '新的名称')
  assert.equal(room.active, undefined)
  assert.equal(messages.at(-1)?.type, 'waiting')
  room.command({ type: 'decline', id: room.pending!.id })
  assert.equal(room.active, undefined)
  const relay = create('relay')
  ask(relay)
  assert.equal(relay.pending, undefined)
  ask(room, '')
  assert.equal(room.pending, undefined)
  ask(room, '999999999')
  assert.equal(room.pending, undefined)
  allowed = false
  ask(room)
  assert.equal(room.pending, undefined)
})
test('初次申请须双方选择配对，返回凭证不会进入被控端渲染进程', () => {
  for (const choose of [false, true]) {
    for (const approve of [false, true]) {
      const host: ServerMessage[] = [],
        viewer: ServerMessage[] = []
      const room = new PairingRoom({
        deviceId: id,
        name: '电脑',
        route: 'lan',
        ice: [],
        now: () => now,
        onChange() {},
        onEvent: (e) => host.push(e),
        onEnded() {},
      })
      const socket = { source: '127.0.0.1', send: (e: ServerMessage) => viewer.push(e), close() {} }
      const { pass } = issuePass('主控', now)
      room.receive(
        socket,
        JSON.stringify({
          type: 'join',
          version: 1,
          name: '主控',
          target: id,
          mode: 'files',
          code: room.credentials.pin,
          remember: choose,
        }),
      )
      room.command(
        {
          type: 'decide',
          approval: {
            id: room.pending!.id,
            selected: '',
            displays: [],
            grants: suggestedGrant('files'),
            remember: approve,
          },
        },
        [],
        pass,
      )
      assert.equal(JSON.stringify(viewer).includes(pass.key), choose && approve)
      assert.equal(JSON.stringify(host).includes(pass.key), false)
      assert.equal(JSON.stringify(room.active).includes(pass.key), false)
    }
  }
})
