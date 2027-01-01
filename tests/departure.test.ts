import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { InputCheck } from '../src/client/input-check'
import { checkLines, waitForPicture, canMeasure } from '../src/client/departure'
import { parsePhoneRoute } from '../src/client/network-route'
import {
  dataMessage,
  GRID,
  suggestedGrant,
  type DataMessage,
  type StartInfo,
} from '../src/shared/protocol'
import type { PeerSnapshot } from '../src/client/peer'
import { PairingRoom } from '../src/service/room'

type Message = Extract<DataMessage, { t: 'inputStatus' | 'inputProbe' }>
const probe = { t: 'inputProbe', nonce: 1, epoch: 7 } as const
const response = { ...probe, t: 'inputStatus', ready: true } as const
test('只读检查仅接受有代次和序号的两种固定数据包', () => {
  assert.deepEqual(dataMessage.parse(probe), probe)
  assert.deepEqual(dataMessage.parse(response), response)
  for (const packet of [probe, response]) {
    for (const extra of [
      { epoch: undefined },
      { nonce: undefined },
      { epoch: -1 },
      { epoch: 1.2 },
      { epoch: 0 },
      { nonce: 0 },
      { nonce: 2 ** 31 },
      { nonce: '2' },
      { value: 'a' },
      { args: [] },
      { event: { t: 'pulse' } },
    ])
      assert.equal(dataMessage.safeParse({ ...packet, ...extra }).success, false)
  }
  assert.equal(dataMessage.safeParse({ ...response, ready: 'true' }).success, false)
  assert.equal(dataMessage.safeParse({ ...probe, ready: true }).success, false)
})
test('手机只接收当前检查的配对回复，断开、过期和撤销均无效', async () => {
  const sent: Message[] = []
  let epoch: number | undefined = 7,
    now = 100
  const c = new InputCheck({
    host: false,
    epoch: () => epoch,
    now: () => now,
    send: (m) => !!sent.push(m),
  })
  const f = c.run()
  assert.deepEqual(sent, [probe])
  assert.equal(await c.run(), 'busy')
  await c.receive(probe)
  await c.receive({ ...response, ready: false, epoch: 8 })
  await c.receive({ ...response, ready: false, nonce: 5 })
  await c.receive(response)
  assert.equal(await f, 'ready')
  assert.equal(await c.run(), 'busy')
  now += 2000
  const fail = c.run()
  await c.receive(response)
  await c.receive({ ...response, nonce: 2, ready: false })
  assert.equal(await fail, 'blocked')
  now += 2000
  const late = c.run()
  now += 5600
  await c.receive({ ...response, nonce: 3 })
  assert.equal(await late, 'timeout')
  const revoke = c.run()
  epoch = undefined
  await c.receive({ ...response, nonce: 4 })
  assert.equal(await revoke, 'cancelled')
  assert.equal(await c.run(), 'cancelled')
  epoch = 8
  now += 2000
  const reset = c.run()
  c.reset()
  assert.equal(await reset, 'cancelled')
  assert.equal(sent.length, 5)
})
test('电脑只有当前权限才转发检查，单次在途、限频并丢弃权限变化前的回执', async () => {
  let epoch: number | undefined = 7,
    now = 10,
    called = 0
  const sent: Message[] = []
  let release!: (ok: boolean) => void
  const c = new InputCheck({
    host: true,
    epoch: () => epoch,
    now: () => now,
    send: (m) => !!sent.push(m),
    check: async (e) => {
      called++
      assert.equal(e, 7)
      return new Promise<boolean>((done) => {
        release = done
      })
    },
  })
  assert.equal(await c.run(), 'cancelled')
  await c.receive(response)
  await c.receive({ ...probe, epoch: 8 })
  assert.equal(called, 0)
  const first = c.receive(probe)
  await c.receive(probe)
  assert.equal(called, 1)
  epoch = undefined
  release(true)
  await first
  epoch = 7
  await c.receive(probe)
  assert.equal(called, 1)
  now += 2000
  const closed = c.receive(probe)
  c.reset()
  release(true)
  await closed
  assert.deepEqual(sent, [])
  now += 2000
  const success = c.receive(probe)
  release(true)
  await success
  assert.deepEqual(sent, [response])
})
test('本地异常不包含在检查回复中，发送失败会立即结束', async () => {
  const epoch = () => 7
  const sent: Message[] = []
  const host = new InputCheck({
    host: true,
    epoch,
    send: (m) => !!sent.push(m),
    check: async () => {
      throw Error('local-only')
    },
  })
  await host.receive(probe)
  assert.deepEqual(sent, [{ ...response, ready: false }])
  for (const send of [
    () => false,
    () => {
      throw Error('closed')
    },
  ]) {
    const c = new InputCheck({ host: false, epoch, send })
    assert.equal(await c.run(), 'blocked')
  }
})
const screen = {
  kind: 'screen' as const,
  id: 'screen:0',
  name: '显示器',
  primary: true,
  canInput: true,
  width: 1920,
  height: 1080,
}
test('会话只在支持检查且申请屏幕控制时声明能力', () => {
  for (const mobile of [true, false])
    for (const mode of ['control', 'watch'] as const)
      for (const inputCheck of [true, false])
        for (const canInput of [true, false]) {
          const room = new PairingRoom({
            deviceId: '123456789',
            name: '负责人',
            route: 'lan',
            ice: [],
            inputCheck,
            mobile,
            stream: 'prefer',
            onChange() {},
            onEnded() {},
            onEvent() {},
          })
          room.receive(
            { source: mobile ? '100.77.2.39' : '127.0.0.1', send() {}, close() {} },
            JSON.stringify({
              type: 'join',
              version: 1,
              code: room.credentials.pin,
              target: '',
              name: '手机',
              stream: true,
              mode,
            }),
          )
          const id = room.pending!.id
          room.command(
            {
              type: 'decide',
              approval: {
                id,
                grants: suggestedGrant(mode),
                displays: [screen.id],
                selected: screen.id,
              },
            },
            [{ ...screen, canInput }],
          )
          assert.equal(
            !!room.active?.inputCheck,
            mobile && inputCheck && canInput && mode === 'control',
          )
          room.dispose()
        }
})

const info: StartInfo = {
  id: 'session',
  mode: 'control',
  hostId: '123456789',
  remoteName: '家里',
  displays: [screen],
  selected: screen.id,
  grants: suggestedGrant('control'),
  ice: [],
  route: 'lan',
  mobile: true,
  epoch: 1,
  travel: { id: 'a'.repeat(32), expires: 7200000, returning: true },
  inputCheck: true,
  since: 1000,
  paused: false,
}
test('出门检查不把 VPN、Wi-Fi 或未知连接当成已验证的流量，不把保存当成重新连接', () => {
  const sample = {
    route: parsePhoneRoute('53'),
    saved: true,
    fresh: true,
    input: 'ready' as const,
    at: 10000,
    latency: 20,
  }
  const rows = checkLines(info, sample, 10000)
  assert.equal(rows.length, 4)
  assert.ok(rows.every((v) => v.ok))
  for (const n of [undefined, '0', '1', '3', '17', '21', '41', '45', '47']) {
    assert.equal(checkLines(info, { ...sample, route: parsePhoneRoute(n) }, 10000)[0].ok, false)
  }
  assert.equal(checkLines(info, { ...sample, fresh: false }, 10000)[1].ok, false)
  assert.equal(checkLines(info, { ...sample, input: 'timeout' }, 10000)[2].ok, false)
  for (const patch of [
    { inputCheck: undefined },
    { selected: GRID },
    { grants: suggestedGrant('watch') },
  ]) {
    assert.equal(checkLines({ ...info, ...patch }, sample, 10000)[2].ok, false)
  }
  for (const travel of [
    undefined,
    { ...info.travel!, returning: false },
    { ...info.travel!, expires: 12000 },
    { ...info.travel!, expires: 500 },
  ]) {
    assert.equal(checkLines({ ...info, travel }, sample, 10000)[3].ok, false)
  }
  assert.equal(checkLines(info, { ...sample, saved: false }, 10000)[3].ok, false)
  assert.equal(checkLines({ ...info, mobile: false }, sample, 10000).length, 2)
})
const playback = () => {
  let state = { info, phase: 'ready', stats: { frames: 20, width: 1000, height: 500 } } as PeerSnapshot
  const listeners = new Set<() => void>()
  const peer = {
    displaySamples: 0,
    snapshot: () => state,
    subscribe: (fn: () => void) => {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
  }
  const update = (patch: Partial<PeerSnapshot> = {}) => {
    state = { ...state, stats: { ...state.stats, frames: state.stats.frames + 1 }, ...patch }
    listeners.forEach((fn) => fn())
  }
  const video = { currentTime: 5, paused: false, ended: false, readyState: 4 } as HTMLVideoElement
  const request = new AbortController()
  return {
    request,
    update,
    listeners,
    peer,
    video,
    measure: (ms = 100) => waitForPicture(peer, video, request.signal, ms),
  }
}
test('出门检查拒绝冻结的最后一帧、仅解码未展示和暂停的画面', async () => {
  for (const kind of ['idle', 'decodeOnly', 'paused', 'valid']) {
    const { measure, video, listeners, update } = playback()
    const p = measure(25)
    if (kind === 'valid' || kind === 'paused') video.currentTime = 6
    if (kind === 'paused') Object.defineProperty(video, 'paused', { value: true })
    if (kind !== 'idle') update()
    assert.equal(await p, kind === 'valid')
    assert.equal(listeners.size, 0)
  }
})
test('切屏、改代次、暂停、切换路径及取消时清理检查，播放回调和统计均进展才通过', async () => {
  for (const patch of [
    { info: { ...info, epoch: 2 } },
    { info: { ...info, selected: 'another' } },
    { info: { ...info, paused: true } },
    { switchingPath: true },
    { waitingFrame: true },
    { phase: 'recovering' as const },
    'abort' as const,
    'valid' as const,
  ]) {
    const { measure, video, listeners, request, update, peer } = playback()
    assert.equal(canMeasure(peer.snapshot()), true)
    let callback: (() => void) | undefined,
      cancelled = false
    video.requestVideoFrameCallback = (cb) => {
      callback = () => cb(0, {} as VideoFrameCallbackMetadata)
      return 1
    }
    video.cancelVideoFrameCallback = () => {
      cancelled = true
    }
    const p = measure()
    if (patch === 'abort') request.abort()
    else if (patch === 'valid') {
      update()
      callback?.()
    } else update(patch)
    assert.equal(await p, patch === 'valid')
    assert.equal(cancelled, patch !== 'valid')
    assert.equal(listeners.size, 0)
  }
})
test('直接绘制模式独立检查画布进度，不读取画面内容', async () => {
  const { peer, request, update } = playback()
  const surface = { canvas: {} as HTMLCanvasElement, width: 100, height: 100 }
  update({ surface })
  const frozen = waitForPicture(peer, null, request.signal, 25)
  update()
  assert.equal(await frozen, false)
  const p = waitForPicture(peer, null, request.signal, 100)
  peer.displaySamples++
  update({ stats: peer.snapshot().stats })
  assert.equal(await p, true)
  const old = waitForPicture(peer, null, request.signal, 100)
  update({ surface: { ...surface, canvas: {} as HTMLCanvasElement } })
  assert.equal(await old, false)
})
