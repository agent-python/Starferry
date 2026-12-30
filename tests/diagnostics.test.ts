import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { initialMetrics, Meter, type Reading } from '../src/client/stats'
import { summarize, diagnosticReport, advice } from '../src/client/diagnostics'
import { dataMessage, profiles } from '../src/shared/protocol'
const readings = (n: number, overrides: Partial<Reading> = {}) =>
  Array.from({ length: n }, (_, i) => ({
    ...initialMetrics,
    at: i * 1000,
    latency: i + 1,
    playing: true,
    packets: 200,
    ...overrides,
  }))
test('接收端优先读取正在使用的候选对，按采样增量计算解码和缓冲时间', async () => {
  const meter = new Meter()
  let index = 0,
    id = 'v1'
  const peer = {
    async getStats() {
      const entries = [
        {
          id: 'old',
          type: 'candidate-pair',
          state: 'succeeded',
          nominated: true,
          localCandidateId: 'old-local',
        },
        {
          id: 'current',
          type: 'candidate-pair',
          state: 'succeeded',
          nominated: true,
          localCandidateId: 'client',
          currentRoundTripTime: 0.021,
          availableOutgoingBitrate: 3600000,
        },
        { id: 'client', type: 'local-candidate', candidateType: 'relay', protocol: 'udp' },
        { id: 'transport', type: 'transport', selectedCandidatePairId: 'current' },
        {
          id,
          kind: 'video',
          type: 'inbound-rtp',
          timestamp: 100 + 1000 * index,
          frameWidth: 1280,
          frameHeight: 720,
          bytesReceived: 100000 * index,
          framesDecoded: 20 * index,
          packetsReceived: 99 * index,
          packetsLost: index,
          jitterBufferDelay: 1.2 * index,
          jitterBufferEmittedCount: 20 * index,
          jitterBufferMinimumDelay: 0.76 * index,
          jitterBufferTargetDelay: 1.7 * index,
          totalDecodeTime: 0.042 * index,
          jitter: 0.005,
        },
        { id: 'a', kind: 'audio', type: 'inbound-rtp', bytesReceived: 4000 * index, jitter: 0.008 },
      ]
      return new Map(entries.map((item) => [item.id, item]))
    },
  } as unknown as RTCPeerConnection
  await meter.sample(peer, false, -1)
  index = 1
  const r = await meter.sample(peer, false, -1)
  assert.equal(r.fps, 20)
  assert.equal(r.mbps, 0.8)
  assert.equal(r.audioKbps, 32)
  assert.equal(r.audioJitter, 8)
  assert.equal(r.processing, 2.1)
  assert.equal(r.buffer, 60)
  assert.equal(r.bufferMinimum, 38)
  assert.equal(r.bufferTarget, 85)
  assert.equal(r.network, 'TURN 中继 · UDP')
  assert.equal(r.latency, 21)
  assert.equal(r.available, 3.6)
  assert.equal(r.loss, 1)
  id = 'v2'
  index = 2
  const switched = await meter.sample(peer, false, 7)
  assert.equal(switched.processing, undefined)
  assert.equal(switched.mbps, 0)
  assert.equal(switched.bufferMinimum, undefined)
  assert.equal(switched.bufferTarget, undefined)
  for (index = 3; index < 150; index++) await meter.sample(peer, false, 9)
  assert.equal(meter.samples.length, 120)
})
test('近期统计排除暂停，丢包率按包数加权，建议需连续样本且只向下调整', () => {
  const list = readings(20)
  list[0].missing = 20
  list.push(...readings(10, { playing: false, missing: 180, latency: 950 }))
  const aggregate = summarize(list)
  assert.equal(aggregate.availableSamples, 20)
  assert.equal(aggregate.p95RttMs, 19)
  assert.equal(aggregate.packetLossPercent, 0.5)
  assert.equal(advice(list, profiles.game, 'control').target, undefined)
  const unstable = readings(18, { missing: 19 })
  assert.equal(advice(unstable.slice(-3), profiles.game, 'control').target, undefined)
  assert.equal(advice(unstable, profiles.game, 'files').target, undefined)
  const q = advice(unstable, profiles.game, 'control').target!
  assert.ok(q.mbps < profiles.game.mbps && q.height < profiles.game.height && q.fps < profiles.game.fps)
  const cpu = readings(19, { processing: 18 })
  assert.equal(advice(cpu, profiles.ultra, 'watch').target?.fps, 60)
})
test('单次抖动、静止时重复的旧抖动值和一次丢包不会给出持续网络告警', () => {
  const ok = readings(6)
  const spike = { ...ok[5], jitter: 217, latency: 741, missing: 80 }
  assert.equal(advice([...ok.slice(0, 5), spike], profiles.game, 'watch').title, '近期链路平稳')
  assert.equal(
    advice(readings(12, { jitter: 81, packets: 0 }), profiles.game, 'control').title,
    '近期链路平稳',
  )
  const congestion = readings(12, { jitter: 63 })
  assert.equal(advice(congestion, profiles.game, 'control').title, '近期网络有波动')
  const clear = readings(5).map((m) => ({ ...m, at: 12000 + m.at }))
  assert.equal(advice([...congestion, ...clear], profiles.game, 'watch').title, '近期链路平稳')
  assert.equal(
    advice(
      [...congestion, ...clear.map((m) => ({ ...m, at: m.at + 6000 }))].slice(0, -1),
      profiles.game,
      'watch',
    ).title,
    '正在采样',
  )
  assert.equal(
    advice([...congestion, ...clear.map((m) => ({ ...m, network: 'WSS' }))], profiles.game, 'watch')
      .title,
    '近期链路平稳',
  )
})
test('编码持续过载但未丢包时，优先建议减轻电脑压力，有实际丢包时优先报告网络', () => {
  const cpu = readings(9, { jitter: 68, qualityReason: 'cpu' })
  assert.equal(advice(cpu, profiles.ultra, 'watch').title, '视频处理耗时偏高')
  assert.equal(
    advice(
      cpu.map((m) => ({ ...m, missing: 17 })),
      profiles.ultra,
      'watch',
    ).title,
    '近期网络有波动',
  )
  assert.equal(advice(readings(10, { latency: 262 }), profiles.office, 'watch').title, '往返时间偏长')
})
test('诊断 JSON 采用字段白名单，不收集端点、标识符、编解码器设备名或聊天内容', () => {
  const list = readings(135, { network: 'TURN 中继 · PRIVATE', decoder: 'PRIVATE', codec: 'PRIVATE' })
  Object.assign(list.at(-1)!, { ip: 'PRIVATE', secret: 'PRIVATE', messages: [{ text: 'PRIVATE' }] })
  const data = diagnosticReport(list, 'viewer', 'lan', 'watch', {
    ...profiles.office,
    ...{ token: 'PRIVATE' },
  })
  assert.equal(data.samples.length, 120)
  assert.equal(data.samples[0].elapsedMs, 0)
  assert.ok(!JSON.stringify(data).includes('PRIVATE'))
})
test('兼容通道区分发送积压、自动限速和编码耗时，切回直连不显示过期提示', () => {
  const q = profiles.game
  const busy = readings(9, {
    network: '手机专网 · WSS',
    hostQueueMs: 267,
    hostFlowStep: 3,
    hostEncodeHeight: 540,
  })
  const limited = readings(9, {
    network: '手机专网 · WSS',
    hostQueueMs: 14,
    hostFlowStep: 3,
    hostEncodeHeight: 540,
  })
  const cpu = readings(9, {
    network: '手机专网 · WSS',
    hostQueueMs: 14,
    hostFlowStep: 0,
    hostEncodeHeight: 540,
  })
  assert.equal(advice(busy, q, 'watch').title, '发送数据正在排队')
  assert.equal(advice(limited, q, 'control').title, '兼容通道已自动限速')
  assert.equal(advice(cpu, q, 'control').title, '电脑编码速度偏慢')
  assert.equal(advice([...busy, ...readings(1, { network: '点对点' })], q, 'watch').title, '正在采样')
  const report = diagnosticReport(busy, 'viewer', 'lan', 'control', q)
  const last = report.samples.at(-1)!
  assert.equal(last.path, 'websocket')
  assert.equal(last.hostQueueMs, 267)
  assert.equal(last.hostFlowStep, 3)
  assert.equal(last.hostEncodeHeight, 540)
})
test('对端限速和编码反馈允许旧版本空字段并限制数值范围', () => {
  const pong = { t: 'pong', when: 100 }
  assert.ok(dataMessage.safeParse(pong).success)
  const valid = { step: 5, queue: 6000, encodingHeight: 1080 }
  const check = (value: unknown) => dataMessage.safeParse({ ...pong, delivery: value }).success
  assert.ok(check(valid) && check({ step: 0 }))
  for (const v of [
    { step: -1 },
    { step: 2.1 },
    { step: 6 },
    { queue: 6001 },
    { queue: -1 },
    { encodingHeight: 8192 },
  ]) {
    assert.ok(!check({ ...valid, ...v }))
  }
})
