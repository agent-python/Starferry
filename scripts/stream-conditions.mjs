import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { desktop, startServer, click, waitMedia } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'

// An in-page FIFO on the receive side emulates narrow mobile downlinks. It
// leaves the gateway and host untouched and never changes machine networking.
function network({ jpeg, avc }) {
  if (avc && location.origin.startsWith('https://127.0.0.1:'))
    localStorage.setItem(
      'star.web',
      JSON.stringify({
        codec: 'H264',
        quality: { height: 720, fps: 60, mbps: 6, adaptive: true, detail: false },
      }),
    )
  const wire = WebSocket
  if (jpeg) Object.defineProperty(window, 'VideoDecoder', { value: undefined, configurable: true })
  const state = (window.pathTest = {
    phase: 'opening',
    rate: 3000000,
    pings: [],
    host: [],
    frames: [],
    received: 0,
    opens: 0,
  })
  window.WebSocket = class extends wire {
    constructor(...args) {
      super(...args)
      state.opens++
      let free = performance.now()
      const queue = []
      let timer = 0
      const drain = () => {
        timer = 0
        while (queue.length && this.readyState === wire.OPEN) {
          const delay = queue[0].at - performance.now()
          if (delay > 0.4) {
            timer = setTimeout(drain, Math.ceil(delay))
            return
          }
          queue.shift().run()
        }
      }
      this.addEventListener('close', () => {
        clearTimeout(timer)
        queue.length = 0
      })
      const beats = new Map()
      this.mark = (n) => beats.set(n, performance.now())
      this.addEventListener('message', (e) => {
        const now = performance.now()
        const packet = JSON.parse(e.data)
        const ms = (e.data.length * 1000) / state.rate
        const done = (free = Math.max(free, now) + ms)
        queue.push({
          at: done + 90,
          run: () => {
            if (this.readyState !== wire.OPEN) return
            state.received += e.data.length
            const p = packet.signal?.packet
            if (p?.lane === 'control' && p.format === 'text' && p.part === 0 && p.last) {
              try {
                const message = JSON.parse(atob(p.data))
                if (message.t === 'pong' && message.delivery) {
                  const { step, queue, encodingHeight } = message.delivery
                  state.host.push({ phase: state.phase, step, queue, encodingHeight })
                }
              } catch {}
            }
            if (p?.lane === 'screen' && p.last) {
              state.frames.push({
                ms: Math.round(performance.now() - now),
                phase: state.phase,
                format: p.format,
              })
            }
            if (packet.type === 'alive' && beats.has(packet.seq)) {
              state.pings.push({
                ms: Math.round(performance.now() - beats.get(packet.seq)),
                phase: state.phase,
              })
              beats.delete(packet.seq)
            }
            this.data?.call(this, e)
          },
        })
        if (!timer) drain()
      })
    }
    send(raw) {
      const p = JSON.parse(raw)
      if (p.type === 'heartbeat') this.mark(p.seq)
      super.send(raw)
    }
    set onmessage(handler) {
      this.data = handler
    }
    get onmessage() {
      return this.data
    }
  }
}
function motion() {
  const orig = HTMLCanvasElement.prototype.captureStream
  HTMLCanvasElement.prototype.captureStream = function (rate) {
    if (rate === 24 && this.width === 1280 && this.height === 720) {
      const ctx = this.getContext('2d')
      const base = ctx.drawImage.bind(ctx)
      ctx.drawImage = function (...args) {
        base(...args)
        if (!window.activity) return
        const now = Math.floor(performance.now() / 45)
        for (let y = 0; y < 15; y++)
          for (let x = 0; x < 34; x++) {
            const a = now * 7 + x * 11 + y * 19
            ctx.fillStyle = 'hsl(' + ((a + Math.cos(a / 8) * 70) % 360) + 'deg 65% 52%)'
            ctx.fillRect(x * 32 + 55, y * 32 + 53, 31, 31)
          }
      }
    }
    return orig.call(this, rate)
  }
}
const label = process.argv.find((v) => v.startsWith('--label='))?.slice(8) || 'stream-conditions'
assert.ok(/^[a-zA-Z0-9_-]{1,55}$/.test(label))
const jpeg = process.argv.includes('--jpeg')
const avc = process.argv.includes('--avc')
assert.ok(!(avc && jpeg))
const reference = process.argv.includes('--reference')
const errors = [],
  pc = await desktop(
    'conditions-' + label,
    errors,
    undefined,
    process.argv.includes('--fixture') ? '.scratch/netcase-' + label : '.',
  )
const host = pc.page,
  browser = await openBrowser()
const phone = await browser.newPage({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  ignoreHTTPSErrors: true,
})
collect(phone, 'mobile-path', errors)
const output = {
  jpeg,
  avc,
  label,
  scope: 'loopback synthetic moving canvas, ordered WebSocket delivery with downlink shaping',
  phases: [],
  errors,
}
const record = () => writeFileSync('test-results/' + label + '.json', JSON.stringify(output, null, 2))
const sample = () =>
  phone.evaluate(() => {
    const { frames, pings, opens, received, phase } = window.pathTest
    const v = document.querySelector('video')
    return {
      phase,
      frames: frames.filter((k) => k.phase === phase).map((k) => k.ms),
      formats: [...new Set(frames.filter((k) => k.phase === phase).map((k) => k.format))],
      pings: pings.filter((k) => k.phase === phase).map((k) => k.ms),
      delivery: window.pathTest.host
        .filter((k) => k.phase === phase)
        .map((k) => [k.step, k.queue, k.encodingHeight]),
      opens,
      received,
      decoded: v?.getVideoPlaybackQuality().totalVideoFrames || 0,
      w: v?.videoWidth,
      h: v?.videoHeight,
      active: !!document.querySelector('.stage.interactive'),
      stage: document.querySelector('.stage')?.className,
      status: document
        .querySelector('.session-head small,.stage-message h3,.toast')
        ?.textContent?.replace(/[a-zA-Z0-9]{7,}/g, '...')
        .slice(-70),
    }
  })
const percentile = (values, p) =>
  values.length ? [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) * p)] : null
try {
  await host.evaluate(motion)
  await host.evaluate(async () => {
    if (!window.star?.testOnly) throw Error('simulation only')
    const { settings } = await window.star.boot()
    settings.network.mediaPath = 'web'
    await window.star.configure(settings)
  })
  await phone.addInitScript(network, { jpeg, avc })
  await phone.goto(await startServer(host))
  await click(phone, '申请连接')
  await click(host, '允许本次连接')
  await waitMedia(phone, 5)
  await phone.waitForSelector('.stage.interactive', { timeout: 8500 })
  await host.evaluate(() => {
    window.activity = true
  })
  for (const [name, rate, seconds] of [
    ['warm', 2400000, 7],
    ['constrained', 210000, 22],
    ['recovered', 2400000, 26],
  ]) {
    await phone.evaluate(
      ({ name, rate }) => Object.assign(window.pathTest, { phase: name, rate }) && true,
      { name, rate },
    )
    const beg = await sample()
    await phone.waitForTimeout(seconds * 1000)
    const end = await sample(),
      last = end.frames.slice(-Math.max(10, Math.ceil(end.frames.length / 2)))
    const row = {
      name,
      rate,
      seconds,
      received: end.received - beg.received,
      decoded: end.decoded - beg.decoded,
      formats: end.formats,
      width: end.w,
      height: end.h,
      opens: end.opens,
      active: end.active,
      stage: end.stage,
      status: end.status,
      p50: percentile(end.frames, 0.5),
      p95: percentile(end.frames, 0.95),
      lastMedian: percentile(last, 0.5),
      last95: percentile(last, 0.95),
      pings: end.pings,
      hostDelivery: end.delivery,
    }
    output.phases.push(row)
    console.log(JSON.stringify(row))
    record()
    assert.ok(row.active && row.decoded > 0 && row.opens === 1)
    if (avc)
      assert.ok(
        row.formats.includes('avc-key') &&
          row.formats.every((f) => f === 'avc-key' || f === 'avc-delta'),
        'AVC must stay active across rate changes',
      )
  }
  await click(host, '结束会话')
  assert.equal(errors.length, 0)
  if (!reference) {
    const [, weak, fast] = output.phases
    assert.ok(weak.lastMedian > 0 && weak.lastMedian < 600, 'excessive queue')
    assert.ok(weak.decoded >= 22, 'no progress')
    assert.ok(fast.lastMedian > 0 && fast.lastMedian < 250, 'stale queue')
    assert.ok(fast.decoded >= 90, 'no recovery')
  }
  console.log('PASS downlink changes')
} finally {
  record()
  await browser.close()
  await pc.close()
}
