import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  PictureHistory,
  RtcPictureWatch,
  pictureTime,
  type PictureIncident,
} from '../src/client/picture-health'
import { Meter } from '../src/client/stats'
import { diagnosticReport } from '../src/client/diagnostics'
import { dataMessage, profiles } from '../src/shared/protocol'

test('视频丢失判定需要独立的发送进度与持续停滞的解码计数', () => {
  const watcher = new RtcPictureWatch()
  const samples = [0, 28, 28, 61, 90, 124].map((sent, i) =>
    watcher.observe({ sent, epoch: 1, at: 1000 * i, decoded: 20 }),
  )
  assert.deepEqual(samples, [false, false, false, false, false, true])
  assert.equal(watcher.observe({ at: 6000, epoch: 1, sent: 200, decoded: 21 }), false)
})
test('静止画面、缺失字段、长期后台、计数重置、切屏与解码已恢复时不切换', () => {
  for (const make of [
    () => ({ sent: 0 }),
    (i: number) => ({ sent: i }),
    (i: number) => ({ sent: 120 - i }),
    (i: number) => ({ decoded: Math.floor(i / 3) }),
    (i: number) => ({ epoch: Math.floor(i / 3) + 2 }),
    (i: number) => ({ at: i * 2700 }),
    () => ({ at: 10 }),
    (i: number) => ({ sent: i * 2.5 }),
    (i: number) => ({ sent: i % 4 === 0 ? Number.NaN : i * 5 }),
    (i: number) => ({ sent: i % 4 === 0 ? 0 : i * 5 }),
    (i: number) => ({ sent: i % 4 === 0 ? -1 : i * 5 }),
    (i: number) => ({ sent: i % 4 === 0 ? Number.POSITIVE_INFINITY : i * 5 }),
  ]) {
    const w = new RtcPictureWatch()
    for (let i = 0; i < 7; i++)
      assert.equal(w.observe({ at: i * 1000, sent: i * 15, decoded: 32, epoch: 1, ...make(i) }), false)
  }
  const w = new RtcPictureWatch()
  for (let i = 0; i < 25; i++) {
    if (i % 4 === 0) w.observe()
    assert.equal(w.observe({ at: i * 1000, sent: i * 50, decoded: 32, epoch: 1 }), false)
  }
})
test('控制回复兼容旧版且只传当前画面标记和计数，拒绝无效计数', () => {
  const pong = { t: 'pong', when: 3490 }
  assert.equal(dataMessage.safeParse(pong).success, true)
  const picture = { epoch: 2, sent: 98 }
  assert.deepEqual(dataMessage.parse({ ...pong, picture: { ...picture, location: 'PRIVATE' } }), {
    ...pong,
    picture,
  })
  for (const sent of [NaN, Infinity, -1, 3.1, Number.MAX_SAFE_INTEGER + 1])
    assert.equal(dataMessage.safeParse({ ...pong, picture: { ...picture, sent } }).success, false)
  assert.equal(dataMessage.safeParse({ ...pong, picture: { ...picture, epoch: 0 } }).success, false)
})
test('分别提取 WebRTC 发送帧与成功解码帧，不使用编码或收包次数代替', async () => {
  const peer = (data: Record<string, unknown>) =>
    ({
      getStats: async () => new Map([['video', { kind: 'video', id: 'video', ...data }]]),
    }) as unknown as RTCPeerConnection
  const m = new Meter()
  const a = await m.sample(peer({ type: 'outbound-rtp', framesSent: 30, framesEncoded: 31 }), true, 2)
  assert.equal(a.rtpSent, 30)
  assert.equal(a.rtpDecoded, undefined)
  const b = await m.sample(
    peer({ type: 'inbound-rtp', framesReceived: 70, framesDecoded: 54 }),
    false,
    3,
  )
  assert.equal(b.rtpDecoded, 54)
  assert.equal(b.rtpSent, undefined)
  assert.equal(
    (await m.sample(peer({ type: 'inbound-rtp', framesReceived: 99 }), false, 3)).rtpDecoded,
    undefined,
  )
  assert.equal(
    (await m.sample(peer({ type: 'outbound-rtp', framesEncoded: 32 }), true, 2)).rtpSent,
    undefined,
  )
})
test('恢复记录合并重复提醒，记录真正恢复的画面，只保存最后 24 个事件', () => {
  let now = 32000
  const history = new PictureHistory(() => now)
  history.note('rtc-video')
  now += 230
  history.note('rtc-video')
  history.note('refresh')
  history.painted()
  history.painted()
  assert.deepEqual(history.list, [
    { event: 'rtc-video', elapsedMs: 0 },
    { event: 'refresh', elapsedMs: 230 },
    { event: 'path-ready', elapsedMs: 230 },
  ])
  history.note('rtc-player')
  history.note('path-failed')
  history.painted()
  assert.equal(history.list.at(-1)?.event, 'path-failed')
  for (let i = 0; i < 60; i++) {
    now += 1080
    history.note('player')
    history.painted()
  }
  assert.equal(history.list.length, 24)
  assert.equal(history.list.at(-1)?.event, 'fresh')
  assert.equal(pictureTime(history.list.at(-1)!.elapsedMs), '1:05')
})
test('导出事件重新筛选名称、时间和允许字段，不带访问凭据或用户文本', () => {
  const rows = [
    { event: 'vp8', elapsedMs: 25, secret: 'PRIVATE' },
    { event: 'PRIVATE', elapsedMs: 42 },
    { event: 'toString', elapsedMs: 30 },
    { event: 'jpeg', elapsedMs: -4 },
  ] as unknown as PictureIncident[]
  const result = diagnosticReport([], 'viewer', 'lan', 'control', profiles.game, rows)
  assert.deepEqual(result.pictureEvents, [{ event: 'vp8', elapsedMs: 25 }])
  assert.ok(!JSON.stringify(result).includes('PRIVATE'))
})
