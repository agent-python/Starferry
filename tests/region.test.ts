import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { centerRegion, markRegion, regionBounds, shiftRegion, sourceRegion } from '../src/client/region'
import { SnapshotPipe, type Snapshot } from '../src/client/snapshot'

test('源端选区由视频比例映射到采集分辨率，在非整数边缘向外取整', () => {
  const center = centerRegion(1152 / 720)
  assert.deepEqual(regionBounds(1440, 900, center), { x: 360, y: 225, width: 720, height: 450 })
  assert.deepEqual(regionBounds(1441, 901, center), { x: 360, y: 225, width: 721, height: 451 })
  assert.deepEqual(regionBounds(3840, 2160), { x: 0, y: 0, width: 3840, height: 2160 })
  assert.deepEqual(regionBounds(3840, 2160, centerRegion(1278 / 720)), {
    x: 960,
    y: 540,
    width: 1920,
    height: 1080,
  })
  assert.throws(() => regionBounds(900, 1440, center))
  assert.throws(() => regionBounds(8192, 8192, center))
  assert.throws(() => regionBounds(0, 900, center))
})
test('反向拖选、角落、移动、键盘缩放不会越界或产生零面积', () => {
  const r = markRegion({ x: 0.75, y: 0.75 }, { x: 0.25, y: 0.25 }, 16 / 9)
  assert.deepEqual(r, centerRegion(16 / 9))
  const bottom = shiftRegion(r, 5000, 9900)
  assert.deepEqual(regionBounds(1920, 1080, bottom), { x: 960, y: 540, width: 960, height: 540 })
  const single = shiftRegion(bottom, -1e5, -1e5, true)
  assert.deepEqual(regionBounds(1920, 1080, single), { x: 960, y: 540, width: 1, height: 1 })
  const corner = markRegion({ x: 1, y: 1 }, { x: 2, y: 3 }, 16 / 9)
  assert.deepEqual(regionBounds(1920, 1080, corner), { x: 1919, y: 1079, width: 1, height: 1 })
  for (const bad of [
    { right: 0 },
    { aspect: 0 },
    { left: -1 },
    { top: 0.5 },
    { bottom: 10001 },
    { right: 2499 },
    { region: r },
    { aspect: Infinity },
  ]) {
    assert.equal(sourceRegion.safeParse({ ...r, ...bad }).success, false)
  }
})
function setup(host: boolean) {
  const sent: Record<string, unknown>[] = [],
    notices: string[] = []
  const state: { shot?: Snapshot; reads: number } = { reads: 0 }
  const wire = {
    readyState: 'open',
    ordered: true,
    maxRetransmits: null,
    maxPacketLifeTime: null,
    send: (raw: string) => sent.push(JSON.parse(raw)),
    close: () => {},
  } as unknown as RTCDataChannel
  const pipe = new SnapshotPipe({
    host,
    epoch: () => 9,
    allowed: () => true,
    source: () => {
      state.reads++
      return undefined
    },
    notify: (text) => notices.push(text),
    change: (shot) => (state.shot = shot),
  })
  pipe.attach(wire)
  const receive = (packet: object) =>
    wire.onmessage!.call(wire, { data: JSON.stringify(packet) } as MessageEvent)
  return { pipe, state, notices, sent, receive }
}
test('切屏后拒绝旧截图请求，非法范围不降级为全屏截图', () => {
  const { pipe, receive, sent, notices, state } = setup(true)
  const id = 'a'.repeat(32),
    region = centerRegion(1)
  receive({ t: 'request', id, epoch: 8 })
  receive({ t: 'region', id, epoch: 7, region })
  receive({ t: 'request', id, epoch: 9, region })
  receive({ t: 'region', id, epoch: 9, region: { ...region, top: -1 } })
  assert.deepEqual(sent, [
    { t: 'failure', id },
    { t: 'failure', id },
  ])
  assert.equal(state.reads, 0)
  assert.deepEqual(notices, [])
  pipe.close()
})
test('区域请求只接受明确确认过区域裁切的响应，收到完整图片头立刻中止', () => {
  const { pipe, sent, notices, state, receive } = setup(false)
  const region = centerRegion(16 / 9)
  pipe.request(region)
  const id = sent[0].id
  assert.deepEqual(sent[0], { t: 'region', id, region, epoch: 9 })
  assert.equal(state.shot?.state, 'waiting')
  receive({ t: 'begin', id, size: 128 })
  assert.equal(state.shot, undefined)
  assert.equal(notices.length, 1)
  assert.deepEqual(sent.at(-1), { t: 'cancel', id })
  pipe.close()
})
