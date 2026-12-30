import { build } from 'esbuild'
import { strict as assert } from 'node:assert'
import { createServer } from 'node:http'
import { writeFileSync, mkdirSync } from 'node:fs'
import { once } from 'node:events'
import { openBrowser, collect, eventually } from './browser.mjs'

// Real WebRTC encoders, decoders and data channels. Inject a loss *counter* in a local fixture
// only, keeping the network and the operating system's interface settings unchanged.
const bundle = (
  await build({
    entryPoints: ['tests/video.fixture.ts'],
    format: 'iife',
    bundle: true,
    write: false,
    target: 'es2022',
  })
).outputFiles[0].contents
const server = createServer((req, res) => {
  if (req.url === '/bench.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript' })
    res.end(bundle)
  } else res.end('<!doctype html><meta charset="utf-8"><body><script src="/bench.js"></script></body>')
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const browser = await openBrowser(['--autoplay-policy=no-user-gesture-required', '--mute-audio'])
const p = await browser.newPage({ viewport: { width: 1000, height: 680 } })
const errors = collect(p, 'protect')
const state = () => p.evaluate(() => window.bench.state())
const stages = []
const capture = async (name) => {
  const s = await state()
  assert.deepEqual(s.errors, [])
  const entry = {
    name,
    at: new Date(),
    decoded: s.decoded,
    step: s.guard?.step,
    ceiling: s.guard?.ceiling,
    params: s.params,
  }
  stages.push(entry)
  console.log(name, s.params)
  return entry
}
try {
  await p.goto('http://127.0.0.1:' + server.address().port)
  await p.evaluate(async () => {
    const get = RTCPeerConnection.prototype.getStats
    let lost = 0,
      mark = 0
    window.beginLoss = () => {
      mark = performance.now()
    }
    window.endLoss = () => {
      mark = 0
    }
    RTCPeerConnection.prototype.getStats = async function () {
      const report = await get.apply(this, arguments)
      const rows = new Map(report)
      for (const [id, row] of rows) {
        if (row.type === 'inbound-rtp' && row.kind === 'video') {
          if (mark && performance.now() - mark > 750) {
            lost += 90
            mark = performance.now()
          }
          rows.set(id, {
            ...row,
            packetsLost: lost,
            packetsReceived: row.packetsReceived + jitterCompensation(lost),
          })
        }
      }
      return rows
    }
    function jitterCompensation(value) {
      return Math.round(value * 3)
    }
    const b = window.bench
    await b.begin('VP8', b.profiles.balanced, 1280, 720, 30)
  })
  await eventually(
    async () => {
      const s = await state()
      return s.decoded > 30 && s.params.bitrate === 16000000
    },
    'real video start',
    20000,
  )
  await capture('original')
  await p.evaluate(() => window.beginLoss())
  await eventually(
    async () => {
      const s = await state()
      return s.guard?.step === 1 && s.params.bitrate === 11000000
    },
    'downshift',
    16000,
  )
  const lower = await capture('reduced')
  assert.equal(lower.ceiling.mbps, 16)
  assert.equal(lower.params.fps, 45)
  await p.evaluate(() => window.endLoss())
  await eventually(
    async () => {
      const s = await state()
      return s.guard?.step === 0 && s.params.bitrate === 16000000
    },
    'healthy recovery',
    44500,
  )
  const restored = await capture('restored')
  assert.equal(restored.params.fps, 60)
  assert.ok(restored.decoded > lower.decoded + 100)
  await p.evaluate(() => {
    window.bench.protect(false)
    window.bench.set(window.bench.profiles.economy)
  })
  await eventually(async () => {
    const s = await state()
    return !s.guard && s.params.bitrate === 4000000
  }, 'manual override')
  await capture('manual')
  assert.deepEqual(errors, [])
  mkdirSync('test-results', { recursive: true })
  writeFileSync(
    'test-results/protection.json',
    JSON.stringify(
      { state: 'passed', scope: 'actual WebRTC loopback with simulated packet statistics', stages },
      null,
      2,
    ),
  )
} finally {
  await p.evaluate(() => window.bench?.stop()).catch(() => {})
  await browser.close()
  server.closeAllConnections()
  server.close()
}
