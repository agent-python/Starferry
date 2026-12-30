import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { Traffic, reachedNotice, trafficText } from '../src/client/traffic'
import { Meter, initialMetrics } from '../src/client/stats'
import { diagnosticReport, advice } from '../src/client/diagnostics'
import { profiles } from '../src/shared/protocol'

test('会话收发累计穿越 ICE 候选切换、重新选中和计数归零', () => {
  const t = new Traffic()
  const read = (at: number, id: string, received?: number, sent?: number) =>
    t.read(at, { id, received, sent }).sessionBytes
  assert.deepEqual(t.read(0), {})
  assert.equal(read(1, 'a', 100, 30), 130)
  assert.equal(read(2, 'a', 120), 150)
  assert.equal(read(3, 'b', 50, 10), 210)
  assert.equal(read(4, 'a', 125, 41), 226)
  assert.equal(read(5, 'a', 10, 45), 240)
  assert.equal(read(6, 'a', NaN, -1), 240)
  assert.equal(read(7, 'b', undefined, Infinity), 240)
  assert.equal(read(8, 'b', 110, 15), 305)
  assert.equal(read(6, 'b', 1e9, 1e9), 305)
  assert.equal(read(9, 'socket', 100, 150), 555)
  assert.equal(read(10, 'socket', 100, 150), 555)
  assert.equal(read(11, 'socket', 1200, 190), 1695)
  assert.equal(read(12, 'socket', Number.MAX_SAFE_INTEGER + 10, 0.5), 1695)
  assert.equal(t.read(13).sessionBytes, 1695)
})

test('频繁换网限制内存，已淘汰通道再次出现不会重复计量', () => {
  const t = new Traffic()
  for (let n = 0; n < 30; n++) t.read(n, { id: String(n), received: 40000 })
  const prior = t.read(31).sessionBytes!
  assert.ok(prior > 0)
  assert.equal(t.read(32, { id: '0', received: 40000 }).sessionBytes, prior)
  assert.equal(t.read(33, { id: '0', received: 40100 }).sessionBytes, prior + 100)
})

test('用量预测基于近期斜率，前五秒和待机后不显示过期值', () => {
  const t = new Traffic()
  const sample = (i: number, bytes: number) => t.read(i * 1000, { id: 'socket', received: bytes })
  for (let i = 0; i < 5; i++) assert.equal(sample(i, i * 5000).hourBytes, undefined)
  for (let i = 5; i <= 22; i++) assert.equal(sample(i, i * 5000).hourBytes, 18000000)
  for (let i = 23; i <= 37; i++) sample(i, 110000)
  assert.equal(sample(38, 110000).hourBytes, 0)
  assert.equal(sample(56, 120000).hourBytes, undefined)
  assert.equal(sample(58, 138000).hourBytes, undefined)
  assert.equal(sample(61, 165000).hourBytes, 32400000)
})

test('提醒使用十进制 MB，关闭和未采样时不提醒', () => {
  assert.equal(trafficText(undefined), '—')
  assert.equal(trafficText(18000), '< 0.1 MB')
  assert.equal(trafficText(12900000), '12.9 MB')
  assert.equal(trafficText(1450000000), '1.45 GB')
  assert.ok(reachedNotice(500e6, 500))
  assert.ok(!reachedNotice(499999999, 500))
  assert.ok(!reachedNotice(500e6, 0))
  assert.ok(!reachedNotice(undefined, 100))
  assert.ok(!reachedNotice(Infinity, 100))
})

test('从 WebRTC 切到 WSS 保留累计，诊断仅导出数值和固定格式名称', async () => {
  const m = new Meter()
  const stats = new Map([
    [
      'a',
      {
        type: 'candidate-pair',
        state: 'succeeded',
        nominated: true,
        id: 'PRIVATE',
        bytesReceived: 2048,
        bytesSent: 1,
      },
    ],
  ])
  const r = await m.sample({ getStats: async () => stats } as unknown as RTCPeerConnection, false, 2)
  assert.equal(r.sessionBytes, 2049)
  const s = {
    ...initialMetrics,
    network: '加密连接 · WSS',
    codec: 'JPEG',
    queueMs: 212,
    flowStep: 3,
    receivedMB: 1,
    sentMB: 2,
  }
  for (let i = 0; i < 8; i++)
    assert.equal(m.record({ ...s }, true, true).sessionBytes, 3 * 1048576 + 2049)
  const file = diagnosticReport(m.samples, 'viewer', 'lan', 'control', profiles.economy)
  assert.ok(!JSON.stringify(file).includes('PRIVATE'))
  assert.equal(file.samples.at(-1)?.codec, 'JPEG')
  assert.equal(file.samples.at(-1)?.queueMs, 212)
  assert.equal(file.unit.sessionBytes, 'bytes')
  assert.equal(advice(m.samples, profiles.office, 'control').title, '发送数据正在排队')
})
