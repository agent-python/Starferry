import { build } from 'esbuild'
import { strict as assert } from 'node:assert'
import { createServer } from 'node:http'
import { writeFileSync, mkdirSync } from 'node:fs'
import { once } from 'node:events'
import { openBrowser, collect, eventually } from './browser.mjs'

const js = (
  await build({
    entryPoints: ['tests/video.fixture.ts'],
    format: 'esm',
    bundle: true,
    write: false,
    target: 'es2022',
  })
).outputFiles[0].contents
const worker = (
  await build({
    entryPoints: ['src/client/still-worker.ts'],
    format: 'esm',
    bundle: true,
    write: false,
    target: 'es2022',
  })
).outputFiles[0].contents
let pngWorker = false
const server = createServer((req, res) => {
  if (req.url === '/still-worker.ts') {
    pngWorker = true
    res.writeHead(200, { 'Content-Type': 'text/javascript' })
    res.end(worker)
    return
  }
  if (req.url === '/bench.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript' })
    res.end(js)
  } else
    res.end(
      '<!doctype html><meta charset="utf-8"><body><script type="module" src="/bench.js"></script></body>',
    )
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const paced = process.env.STAR_BENCH_UNPACED !== '1'
const software = process.env.STAR_BENCH_GPU !== 'auto'
const browser = await openBrowser([
  '--autoplay-policy=no-user-gesture-required',
  '--mute-audio',
  ...(software ? ['--disable-gpu'] : []),
])
const p = await browser.newPage({ viewport: { width: 1200, height: 770 } })
const errors = collect(p, 'quality')
// The resolution and the high refresh checks use different sources. 4K
// capture rate can be varied independently from the requested sender caps.
const rate4K = Number(process.env.STAR_BENCH_4K_FPS || 24)
const prefer4K = process.env.STAR_BENCH_4K_CODEC || 'H264'
assert.ok(['H264', 'VP8', 'VP9', 'AV1'].includes(prefer4K))
assert.ok(Number.isInteger(rate4K) && rate4K >= 2 && rate4K <= 30)
const state = () => p.evaluate(() => window.bench.state())
const rows = []
let stallTimer
function guard(stage, timeout = 35000) {
  clearTimeout(stallTimer)
  stallTimer = setTimeout(() => {
    errors.push('Renderer stalled during ' + stage)
    console.error(errors.at(-1))
    write('failed')
    void browser.close().catch(() => {})
  }, timeout)
}
mkdirSync('test-results', { recursive: true })
const write = (phase) =>
  writeFileSync(
    'test-results/video-bench.json',
    JSON.stringify(
      {
        state: phase,
        source4KFps: rate4K,
        prefer4K,
        paced4K: paced,
        software,
        pngWorker,
        at: new Date().toISOString(),
        scope: 'Synthetic canvas → WebRTC → headless Chromium loopback. No native desktop or Internet.',
        rows,
        errors,
      },
      null,
      2,
    ),
  )
async function sample(name, request, ms = 3500) {
  guard('collecting ' + name)
  await eventually(
    async () => {
      const s = await state()
      if (s.errors.length) throw Error(s.errors.join(' '))
      return s.phase === 'ready' && s.decoded > 3 && s.received[1] > 0
    },
    'first video frame ' + name,
    22000,
  )
  const before = await state(),
    t = performance.now()
  await p.waitForTimeout(ms)
  const result = await state()
  const measuredFps = Number(
    (((result.decoded - before.decoded) * 1000) / (performance.now() - t)).toFixed(2),
  )
  const data = {
    name,
    request,
    codec: result.codec,
    received: result.received,
    measuredFps,
    sourceFps: +(((result.drawn - before.drawn) * 1000) / (performance.now() - t)).toFixed(2),
    skippedDraws: result.skipped - before.skipped,
    params: result.params,
    encoded: result.sender.frames,
    decoded: result.decoded,
    measurement: result.measurement,
    encoder: result.sender.decoder,
    decoder: result.receiver.decoder,
    notes: result.notes,
  }
  rows.push(data)
  write('running')
  console.log(
    name,
    JSON.stringify({ received: data.received, codec: data.codec, measuredFps, params: data.params }),
  )
  assert.ok(result.decoded > before.decoded && measuredFps > 0)
  assert.equal(result.params.fps, request.fps)
  assert.equal(result.params.bitrate, request.mbps * 1e6)
  assert.deepEqual(result.errors, [])
  return result
}
async function begin(codec, q, width, height, fps) {
  guard('initializing ' + codec + ' ' + width + 'x' + height)
  await p.evaluate(
    async (args) => {
      await window.bench.begin(...args)
      // Test fixed limits here. The separate loss and recovery tests use the normal defaults.
      window.bench.protect(false)
    },
    [codec, q, width, height, fps, paced && height >= 2160],
  )
  assert.ok(!(await state()).guard)
}
try {
  await p.addInitScript(() => {
    const proto = globalThis.ImageCapture?.prototype
    if (!proto?.grabFrame) return
    const grab = proto.grabFrame
    window.stillTrace = { attempts: 0, completed: 0, failed: 0 }
    const stamp = () => Math.round(performance.now())
    const thread = window.Worker
    window.Worker = class extends thread {
      constructor(...args) {
        super(...args)
        window.stillTrace.created = stamp()
        this.addEventListener('message', (e) => {
          window.stillTrace.delivered = stamp()
          window.stillTrace.outputSize = e.data?.size
        })
      }
    }
    const encode = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (cb, ...options) {
      const s = window.stillTrace
      s.encode = stamp()
      return encode.call(
        this,
        (value) => {
          s.encoded = stamp()
          s.bytes = value?.size
          cb(value)
        },
        ...options,
      )
    }
    proto.grabFrame = async function () {
      window.stillTrace.attempts++
      window.stillTrace.start = stamp()
      try {
        const frame = await grab.call(this)
        window.stillTrace.completed++
        window.stillTrace.grab = stamp()
        return frame
      } catch (error) {
        window.stillTrace.failed++
        throw error
      }
    }
  })
  await p.goto('http://127.0.0.1:' + server.address().port)
  const { support, profiles } = await p.evaluate(() => ({
    support: window.bench.supported(),
    profiles: window.bench.profiles,
  }))
  console.log('Video codecs', support)
  const ultra = { ...profiles.ultra, detail: true, adaptive: false }
  const codec4K = support.includes(prefer4K) ? prefer4K : 'VP8'
  console.log('4K starting', codec4K, { paced, software, rate4K })
  await begin(codec4K, ultra, 3840, 2160, rate4K)
  const wide = await sample('4K resolution', ultra, 5100)
  assert.deepEqual(wide.received, [3840, 2160])
  guard('4K source capture')
  await p.evaluate(() => window.bench.shot())
  const startedShot = performance.now()
  try {
    await eventually(async () => !!(await state()).snapshot, '4K still', 20000)
  } finally {
    const current = await state()
    rows.at(-1).stillMs = Math.round(performance.now() - startedShot)
    rows.at(-1).stillNotes = current.notes
    rows.at(-1).stillTrace = await p.evaluate(() => window.stillTrace)
    console.log('4K snapshot', rows.at(-1).stillMs, current.snapshot, current.notes, {
      pngWorker,
      ...rows.at(-1).stillTrace,
    })
    write('running')
  }
  rows.at(-1).sourcePng = (await state()).snapshot
  assert.deepEqual(rows.at(-1).sourcePng.slice(0, 2), [3840, 2160])
  guard('scale-down')
  await p.screenshot({ path: 'test-results/resolution-check.png' })
  await p.evaluate((q) => window.bench.set(q), profiles.economy)
  await eventually(async () => (await state()).received[1] <= 720, 'streaming scale-down', 18000)
  const lower = await sample('4K to 720p', profiles.economy)
  assert.equal(lower.params.scale, 3)
  const fast = { ...profiles.ultra, height: 1080, mbps: 35 }
  await begin(codec4K, fast, 1920, 1080, 144)
  await sample('High refresh request', fast, 6200)
  const q = { ...profiles.economy, mbps: 8 }
  for (const codec of ['VP8', 'VP9', 'H264', 'AV1', 'H265']) {
    if (!support.includes(codec)) {
      rows.push({ name: 'Codec ' + codec, skipped: 'not advertised by this browser' })
      continue
    }
    await begin(codec, q, 1280, 720, 24)
    const check = await sample('Codec ' + codec, q, 2700)
    assert.equal(check.codec.toUpperCase(), 'VIDEO/' + codec)
  }
  await p.evaluate(() => window.bench.stop())
  assert.deepEqual(errors, [])
  write('passed')
} catch (e) {
  write('failed')
  throw e
} finally {
  clearTimeout(stallTimer)
  await browser.close()
  server.close()
}
