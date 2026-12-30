import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { PairingRoom, normalizedGrant } from '../src/service/room'
import {
  PIN_MS,
  REQUEST_MS,
  SHORT_CODE,
  SECRET,
  suggestedGrant,
  canCombine,
  GRID,
} from '../src/shared/protocol'
import type { ServerMessage, Display, Intent } from '../src/shared/protocol'
import { magicPacket } from '../src/service/network'
import { parseDestination, inviteUrl, validateOrigin } from '../src/shared/config'
const screen: Display = {
  id: 'screen:0',
  name: '屏幕 1',
  width: 1440,
  height: 900,
  kind: 'screen',
  canInput: true,
  primary: true,
}
const win: Display = { ...screen, id: 'window:22', kind: 'window', canInput: false }
function create() {
  let now = 1_000_000,
    stops = 0
  const events: ServerMessage[] = [],
    viewer: ServerMessage[] = []
  const room = new PairingRoom({
    deviceId: '123456789',
    name: '本机',
    route: 'lan',
    ice: [],
    now: () => now,
    onChange() {},
    onEnded() {
      stops++
    },
    onEvent: (e) => events.push(structuredClone(e)),
  })
  const channel = {
    source: '127.0.0.1',
    send: (e: ServerMessage) => viewer.push(structuredClone(e)),
    close() {},
  }
  const ask = (code = room.credentials.pin, mode: Intent = 'control') =>
    room.receive(
      channel,
      JSON.stringify({ type: 'join', version: 1, code, target: '', name: '我', mode }),
    )
  const accept = () => {
    const id = room.pending!.id
    room.command(
      {
        type: 'decide',
        approval: { id, grants: suggestedGrant('control'), displays: [screen.id], selected: screen.id },
      },
      [screen],
    )
    return id
  }
  return {
    room,
    channel,
    ask,
    accept,
    advance(ms: number) {
      now += ms
      room.tick()
    },
    events,
    viewer,
    stops: () => stops,
  }
}
test('验证码和邀请密钥均短期有效，刷新、拒接、超时均使旧凭证失效', () => {
  const { room, ask, advance, viewer } = create()
  assert.match(room.credentials.pin, SHORT_CODE)
  assert.match(room.credentials.secret, SECRET)
  const secret = room.credentials.secret
  advance(PIN_MS + 10)
  ask(secret)
  assert.equal(viewer.at(-1)?.type, 'end')
  ask()
  const id = room.pending!.id
  assert.equal(room.active, undefined)
  assert.equal(viewer.at(-1)?.type, 'waiting')
  room.command({ type: 'decline', id })
  assert.equal(room.pending, undefined)
  ask()
  advance(REQUEST_MS)
  assert.equal(room.pending, undefined)
  assert.equal(viewer.at(-1)?.type, 'end')
})
test('同一时刻只有一位来访者，旧会话不能改变新会话', () => {
  const { room, ask, accept, channel, events, viewer, stops } = create()
  ask()
  const id = accept()
  assert.equal(events[0].type, 'start')
  assert.equal(room.credentials.secret, '')
  room.receive(
    { ...channel },
    JSON.stringify({ type: 'join', version: 1, code: '', target: '', name: '来访', mode: 'control' }),
  )
  assert.equal(viewer.at(-1)?.type, 'end')
  room.command({ type: 'grant', id, grants: suggestedGrant('watch') })
  assert.equal(room.active?.grants.control, false)
  assert.deepEqual(viewer.at(-1), {
    type: 'state',
    id,
    selected: screen.id,
    paused: false,
    recoveringUntil: undefined,
    grants: suggestedGrant('watch'),
    epoch: 2,
  })
  room.command({ type: 'pause', id, paused: true })
  assert.equal(room.active?.paused, true)
  assert.throws(() => room.command({ type: 'screen', id, selected: '未知屏幕' }))
  room.detach(channel)
  assert.equal(stops(), 1)
  ask()
  accept()
  assert.throws(() => room.command({ type: 'stop', id }))
  assert.ok(room.active)
  room.dispose()
  assert.equal(stops(), 2)
})
test('输入序号阻止切屏、暂停与重新授权前的事件混入新状态', () => {
  const { room, ask } = create()
  ask()
  const id = room.pending!.id
  const second = { ...screen, id: 'screen:1' }
  room.command(
    {
      type: 'decide',
      approval: {
        id,
        grants: suggestedGrant('control'),
        displays: [screen.id, second.id],
        selected: screen.id,
      },
    },
    [screen, second],
  )
  assert.equal(room.active?.epoch, 1)
  room.command({ type: 'screen', id, selected: second.id })
  assert.equal(room.active?.epoch, 2)
  room.command({ type: 'pause', id, paused: true })
  room.command({ type: 'pause', id, paused: false })
  assert.equal(room.active?.epoch, 4)
  room.command({ type: 'grant', id, grants: suggestedGrant('watch') })
  room.command({ type: 'grant', id, grants: suggestedGrant('control') })
  assert.equal(room.active?.epoch, 6)
  room.command({ type: 'grant', id, grants: { ...suggestedGrant('control'), files: true } })
  assert.equal(room.active?.epoch, 6)
})
test('只读多窗口按勾选顺序共享，远端看不到标题或未选项目，切换后拒绝提升键鼠和音频', () => {
  const { room, ask, viewer } = create()
  const windows = Array.from({ length: 5 }, (_, i) => ({
    ...win,
    id: 'app-' + i,
    name: '文档标题 ' + i,
  }))
  const order = [windows[3], windows[1], windows[0]]
  const grants = { ...suggestedGrant('control'), systemAudio: true, record: true }
  ask()
  const id = room.pending!.id
  const approve = (items: Display[]) =>
    room.command(
      {
        type: 'decide',
        approval: { id, grants, displays: items.map((d) => d.id), selected: items[0].id, grid: true },
      },
      [...windows, screen],
    )
  assert.throws(() => approve(windows))
  assert.throws(() => approve([windows[0], screen]))
  assert.throws(() => approve([windows[0], windows[0]]))
  assert.throws(() => approve([windows[0], win]))
  assert.equal(canCombine([windows[0], screen]), false)
  assert.equal(canCombine([windows[1], windows[1]]), false)
  assert.equal(canCombine(order), true)
  approve(order)
  assert.equal(room.active?.grid, true)
  assert.deepEqual(room.active?.displays, order)
  const message = viewer.at(-1)!
  if (message.type !== 'start') throw new Error('连接未建立')
  assert.deepEqual(
    message.info.displays.map((d) => d.name),
    ['窗口 1', '窗口 2', '窗口 3'],
  )
  assert.deepEqual(
    message.info.displays.map((d) => d.id),
    order.map((d) => d.id),
  )
  assert.equal(JSON.stringify(message).includes('文档标题'), false)
  assert.throws(() => room.command({ type: 'screen', id, selected: windows[2].id }))
  assert.throws(() => room.command({ type: 'screen', id, selected: screen.id }))
  room.command({ type: 'screen', id, selected: GRID })
  room.command({ type: 'grant', id, grants })
  assert.equal(room.active?.grants.control, false)
  assert.equal(room.active?.grants.systemAudio, false)
  assert.equal(room.active?.grants.record, true)
  room.command({ type: 'screen', id, selected: order[1].id })
  assert.equal(room.active?.epoch, 3)
})
test('权限上限由请求类型、窗口和操作系统能力决定', () => {
  const all = { ...suggestedGrant('control'), systemAudio: true, files: true, clipboard: true }
  assert.equal(normalizedGrant('watch', all, [screen]).control, false)
  assert.equal(normalizedGrant('control', { ...all, control: false }, [screen]).control, false)
  assert.equal(normalizedGrant('control', all, [screen, win]).control, false)
  assert.equal(normalizedGrant('control', all, [win]).systemAudio, false)
  assert.deepEqual(normalizedGrant('files', all, [screen]), suggestedGrant('files'))
  const { room, ask, accept } = create()
  ask(undefined, 'files')
  accept()
  assert.deepEqual(room.active?.displays, [])
  assert.deepEqual(room.active?.grants, suggestedGrant('files'))
})
test('限制无效请求，冷却后恢复', () => {
  const { room, ask, viewer, advance } = create()
  for (let i = 0; i < 5; i++) ask('bad')
  ask()
  assert.match((viewer.at(-1) as { message: string }).message, /过多/)
  assert.equal(room.pending, undefined)
  advance(61000)
  ask()
  assert.ok(room.pending)
})
test('邀请只把凭证放在 URL 片段，地址禁止账号、脚本和明文服务', () => {
  const fp = 'ab'.repeat(32)
  const url = inviteUrl('https://192.168.0.1:43826', '123456789', 'Z'.repeat(32), fp)
  const dest = parseDestination(url)
  assert.equal(dest.fingerprint, fp)
  assert.equal(dest.origin, 'https://192.168.0.1:43826')
  assert.equal(parseDestination('192.168.0.1').origin, dest.origin)
  assert.equal(parseDestination('123 456 789', 'https://relay.example').id, '123456789')
  for (const bad of [
    'http://example.com',
    'https://user@target',
    'javascript:alert(1)',
    'https://host/?test',
    'file:///path',
    'https://host/a',
  ])
    assert.throws(() => validateOrigin(bad))
})
test('唤醒包包含 6 个前导字节和重复 16 次的目标物理地址', () => {
  const pkt = magicPacket('A0:22:33:44:55:66')
  assert.equal(pkt.length, 102)
  assert.equal(pkt.toString('hex'), 'ff'.repeat(6) + 'a02233445566'.repeat(16))
  assert.throws(() => magicPacket('ff:ff:ff:ff:ff:ff'))
})
