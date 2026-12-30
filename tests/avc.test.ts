import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { avcEncoder, isAvcFrame, supportsAvc, AvcPreflight } from '../src/client/avc'
import { isScreenFrame } from '../src/client/stream-video'
import { permitsPacket, streamPacket } from '../src/shared/stream'

const hex = (s: string) => Buffer.from(s, 'hex')
const join = (...buf: Uint8Array[]) => Buffer.concat(buf)
const pps = hex('00000168ce3c80')
const idr = hex('0000000165b8000411fffff87a28')
const predicted = hex('00000161e0007e411e0160')
const header = hex('000000016742c01f8c6805005ba6e021a020f08846a0')
const hardware = hex('000000010910000000016742c02995a014016ec04400000fa00003a9803c70aa80')
const ue = (value: number) => {
  const b = (value + 1).toString(2)
  return '0'.repeat(b.length - 1) + b
}
function size(w = 120, h = 68, crop = 4, refs = 4, progressive = true) {
  const bits =
    '010000101100000000101000' +
    ue(0) +
    ue(0) +
    ue(2) +
    ue(refs) +
    '0' +
    ue(w - 1) +
    ue(h - 1) +
    (progressive ? '1' : '0') +
    '11' +
    ue(0) +
    ue(0) +
    ue(0) +
    ue(crop) +
    '01'
  const bytes = Buffer.from((bits + '0000000').match(/.{8}/g)!.map((b) => parseInt(b, 2)))
  return join(hex('0000000167'), bytes, pps, idr)
}
test('AVC accepts bounded Annex B with parameter sets, a complete key header or predicted slices', () => {
  for (const sps of [header, hardware]) {
    assert.ok(isScreenFrame(join(sps, pps, idr), 'avc-key'))
    assert.ok(isAvcFrame(join(sps, pps, idr, idr), true))
    assert.ok(!isAvcFrame(join(sps, pps, idr), false))
  }
  assert.ok(isScreenFrame(predicted, 'avc-delta'))
  assert.ok(isAvcFrame(join(hex('000000010930'), predicted, predicted), false))
  assert.ok(!isScreenFrame(predicted, 'avc-key'))
  assert.ok(!isScreenFrame(predicted, 'delta'))
  assert.ok(!isScreenFrame(join(header, pps, idr), 'key'))
})
test('AVC sequence parser limits coded size, cropped dimensions, reference count and progressive frames', () => {
  for (const sample of [size(), size(80, 45, 0), size(60, 34, 2), size(1, 1, 7)])
    assert.ok(isAvcFrame(sample, true))
  for (const sample of [
    size(121),
    size(120, 69, 20),
    size(120, 68, 0),
    size(120, 68, 545),
    size(120, 68, 4, 5),
    size(8, 6, 0, 17),
    size(80, 45, 0, 1, false),
    size(1024, 1024, 0),
  ])
    assert.ok(!isAvcFrame(sample, true))
})
test('AVC disallows parameter changes in delta, missing sets, late headers, and unrecognized NAL types', () => {
  for (const sample of [
    Buffer.alloc(0),
    header,
    pps,
    idr,
    join(pps, header, idr),
    join(header, pps),
    join(header, header, pps, idr),
    join(header, pps, predicted),
    join(header, pps, idr, hardware),
    join(header, pps, idr, hex('0000018001')),
    join(header, pps, idr, hex('0000010d55')),
    join(hex('00000167420028'), pps, idr),
    join(hex('0000016742002900000306ff'), pps, idr),
    join(header, pps, idr, Buffer.alloc(589824)),
  ]) {
    assert.equal(isAvcFrame(sample, true), false)
  }
  assert.equal(isAvcFrame(join(predicted, hardware), false), false)
  assert.equal(isAvcFrame(join(...Array(193).fill(predicted)), false), false)
  assert.equal(isAvcFrame(join(predicted, idr), false), false)
  for (let i = 0; i < header.length; i++)
    assert.doesNotThrow(() => isAvcFrame(join(header.subarray(0, i), pps, idr), true))
})
test('AVC is opt-in on existing WSS and respects pause, files only and direction', () => {
  const old = { op: 'request', vp8: true, opus: true }
  assert.deepEqual(streamPacket.parse(old), old)
  assert.deepEqual(streamPacket.parse({ ...old, avc: true }), { ...old, avc: true })
  assert.ok(!streamPacket.safeParse({ ...old, avc: 'auto' }).success)
  const state = {
    mode: 'control',
    paused: false,
    grants: { control: true, voice: true, files: true, record: false, systemAudio: false },
  }
  const msg = streamPacket.parse({
    op: 'data',
    n: 1,
    part: 0,
    last: true,
    lane: 'screen',
    format: 'avc-key',
    data: 'AA==',
  })
  assert.ok(permitsPacket(msg, true, state))
  assert.ok(!permitsPacket(msg, false, state))
  assert.ok(!permitsPacket(msg, true, { ...state, paused: true }))
  assert.ok(!permitsPacket(msg, true, { ...state, mode: 'files' }))
  assert.ok(!permitsPacket({ op: 'vp8' }, true, state))
  assert.ok(permitsPacket({ op: 'vp8' }, false, state))
})
test('批准前的 H.264 能力查询可共用，过期或时钟回退后会重新检查', async () => {
  let ms = 2200,
    calls = 0
  const cache = new AvcPreflight(
    async () => {
      calls++
      return calls !== 2
    },
    () => ms,
  )
  const cold = cache.check()
  assert.equal(cache.check(), cold)
  ms += 781
  assert.equal(await cache.check(), true)
  assert.equal(calls, 1)
  ms += 30000
  assert.equal(await cache.check(), false)
  ms = 900
  assert.equal(await cache.check(), true)
  assert.equal(calls, 3)
  const unavailable = new AvcPreflight(async () => {
    throw Error('disabled')
  })
  assert.equal(await unavailable.check(), false)
})

test('AVC preflight is bounded and requires Annex B support from the encoder', async () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'VideoEncoder')
  const mock = (fn: () => unknown) =>
    Object.defineProperty(globalThis, 'VideoEncoder', {
      configurable: true,
      value: { isConfigSupported: fn },
    })
  try {
    mock(async () => ({ supported: true, config: avcEncoder(960, 540, 1_000_000, 20) }))
    assert.ok(await supportsAvc(true))
    mock(async () => ({ supported: true, config: {} }))
    assert.ok(!(await supportsAvc(true)))
    mock(() => new Promise(() => {}))
    assert.ok(!(await supportsAvc(true, 5)))
    mock(() => {
      throw Error('disabled')
    })
    assert.ok(!(await supportsAvc(true)))
  } finally {
    if (prior) Object.defineProperty(globalThis, 'VideoEncoder', prior)
    else Reflect.deleteProperty(globalThis, 'VideoEncoder')
  }
})
