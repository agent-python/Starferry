import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { desktop, startServer, click, waitMedia, button } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'

// Drop decoded video locally. WSS, picture packets, control and heartbeats keep working.
// Only the generated synthetic desktop and the loopback gateway are involved.
function interrupt({ forcePhotos, player, avc }) {
  if (avc && location.origin.startsWith('https://127.0.0.1:'))
    localStorage.setItem('star.web', JSON.stringify({ codec: 'H264' }))
  Object.defineProperty(window, 'RTCPeerConnection', { value: undefined, configurable: true })
  const trace = (window.frameTest = {
    open: 0,
    joined: 0,
    refresh: 0,
    jpeg: 0,
    screen: 0,
    keys: 0,
    avc: 0,
    stuck: false,
    ignored: 0,
    frozenInput: false,
    silenced: 0,
    mute: false,
    hidden: false,
    ended: false,
  })
  if (player) {
    const capture = HTMLCanvasElement.prototype.captureStream
    HTMLCanvasElement.prototype.captureStream = function (rate) {
      const original = this
      const relay = document.createElement('canvas')
      relay.width = original.width
      relay.height = original.height
      const ctx = relay.getContext('2d')
      const stream = capture.call(relay, 0)
      const track = stream.getVideoTracks()[0]
      const request = track.requestFrame.bind(track)
      track.requestFrame = () => {
        if (trace.stuck) {
          trace.ignored++
          return
        }
        if (relay.width !== original.width) relay.width = original.width
        if (relay.height !== original.height) relay.height = original.height
        ctx.drawImage(original, 0, 0)
        request()
      }
      return stream
    }
  }
  if (forcePhotos)
    Object.defineProperty(window, 'VideoDecoder', { value: undefined, configurable: true })
  else {
    // Keep the decoder's key/delta chain intact, but withhold its output.
    // Dropping compressed input would trigger an immediate codec error instead.
    const NativeDecoder = VideoDecoder
    window.VideoDecoder = class extends NativeDecoder {
      configure(config) {
        this.h264 = config.codec.startsWith('avc')
        return super.configure(config)
      }
      constructor(opts) {
        super({
          ...opts,
          output: (frame) => {
            if (trace.mute && (!avc || this.h264)) {
              trace.silenced++
              frame.close()
              return
            }
            opts.output(frame)
          },
        })
      }
    }
  }
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get() {
      return trace.hidden
    },
  })
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get() {
      return trace.hidden ? 'hidden' : 'visible'
    },
  })
  const Native = WebSocket
  window.WebSocket = class extends Native {
    constructor(...args) {
      super(...args)
      this.addEventListener('open', () => trace.open++)
      this.addEventListener('message', (e) => {
        const message = JSON.parse(e.data)
        if (message.type === 'end') trace.ended = true
        const pkt = message.signal?.packet
        if (pkt?.lane !== 'screen' || !pkt.last) return
        trace.screen++
        if (pkt.format === 'key') trace.keys++
        if (pkt.format === 'avc-key') trace.avc++
        if (pkt.format === 'jpeg') trace.jpeg++
      })
    }
    send(data) {
      const packet = JSON.parse(data)
      if (packet.type === 'join') trace.joined++
      if (trace.stuck && !document.querySelector('.stage.interactive')) trace.frozenInput = true
      if (packet.signal?.packet?.op === 'refresh') trace.refresh++
      super.send(data)
    }
  }
}

const arg = (k) => process.argv.find((x) => x.startsWith('--' + k + '='))?.split('=')[1]
const photos = process.argv.includes('--photos')
const player = process.argv.includes('--player')
const avc = process.argv.includes('--avc-stall')
assert.ok(Number(photos) + Number(player) + Number(avc) <= 1)
const baseline = process.argv.includes('--baseline')
const label =
  arg('label') || (photos ? 'frame-photos' : player ? 'frame-player' : avc ? 'frame-avc' : 'frame')
const fixture = arg('fixture')
if (!/^[a-z0-9-]+$/.test(label) || (fixture && !/^[a-z0-9-]+$/.test(fixture))) throw Error('label')
const errors = []
const pc = await desktop(
  'frame-' + label,
  errors,
  undefined,
  fixture ? '.scratch/netcase-' + fixture : '.',
)
const h = pc.page,
  browser = await openBrowser()
const phone = await browser.newPage({
  ignoreHTTPSErrors: true,
  hasTouch: true,
  isMobile: true,
  viewport: { width: 393, height: 852 },
})
collect(phone, 'frames', errors)
const output = {
  photos,
  player,
  avc,
  baseline,
  scope: 'loopback WSS, healthy signal with simulated decoder and visibility events',
  errors,
}
const describe = () =>
  phone.evaluate(() => {
    const media = document.querySelector('video')
    return {
      ...window.frameTest,
      active: !!document.querySelector('.stage.interactive'),
      waiting: !!document.querySelector('.stage-message'),
      paused: media?.paused,
      total: media?.getVideoPlaybackQuality().totalVideoFrames,
    }
  })
try {
  await h.evaluate(async () => {
    if (!window.star?.testOnly) throw Error('Simulation required')
    Object.defineProperty(window, 'RTCPeerConnection', { value: undefined, configurable: true })
    const { settings } = await window.star.boot()
    settings.network.mediaPath = 'web'
    await window.star.configure(settings)
  })
  await phone.addInitScript(interrupt, { forcePhotos: photos, player, avc })
  await phone.goto(await startServer(h))
  await click(phone, '申请连接')
  await click(h, '允许本次连接')
  await waitMedia(phone, 8)
  await phone.waitForSelector('.stage.interactive')
  output.before = await describe()
  if (!photos) assert.ok((avc ? output.before.avc : output.before.keys) > 0 && output.before.jpeg === 0)
  await phone.evaluate(() => {
    window.frameTest.hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    document.querySelector('video').pause()
  })
  await phone.waitForTimeout(1100)
  const hidden = (output.hidden = await describe())
  await phone.evaluate(() => {
    const trace = window.frameTest
    trace.mute = true
    trace.hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await phone.waitForTimeout(750)
  output.returned = await describe()
  console.log('foreground', output.returned)
  if (baseline) {
    assert.ok(
      output.returned.paused && output.returned.active && output.returned.screen > hidden.screen,
    )
    console.log('Old viewer stayed interactive on a paused video')
  } else {
    assert.equal(output.returned.paused, false)
    if (!photos) {
      assert.equal(output.returned.active, false)
      assert.ok(output.returned.waiting && output.returned.silenced > 0)
    }
    await phone.evaluate(() => (window.frameTest.mute = false))
    await phone.waitForFunction(
      (old) => {
        const v = document.querySelector('video')
        return (
          !!document.querySelector('.stage.interactive') &&
          !v.paused &&
          v.getVideoPlaybackQuality().totalVideoFrames > old + 3
        )
      },
      hidden.total,
      { timeout: 11000 },
    )
    output.recovered = await describe()
    if (player) {
      const t = Date.now()
      await phone.evaluate(() => {
        window.frameTest.stuck = true
        new MutationObserver(() => {
          if (document.querySelector('.stage:not(.interactive) .stage-message'))
            window.frameTest.frozenInput = true
        }).observe(document.body, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ['class'],
        })
      })
      await phone.waitForSelector('.stage.interactive .stream-surface canvas', { timeout: 12000 })
      output.fallbackMs = Date.now() - t
      output.fallback = await describe()
      assert.ok(output.fallback.ignored >= 3)
      assert.ok(output.fallback.frozenInput, 'input frozen during player recovery')
      const old = output.fallback.screen
      await phone.waitForFunction((n) => window.frameTest.screen > n + 4, old, { timeout: 5000 })
      assert.equal(
        await phone.evaluate(
          () => !!document.querySelector('.stage.interactive .stream-surface canvas'),
        ),
        true,
      )
      assert.equal(output.fallback.jpeg, 0)
    } else if (!photos) {
      const start = Date.now()
      await phone.evaluate(() => (window.frameTest.mute = true))
      await phone.waitForSelector('.stage-message', { timeout: 11000 })
      output.stalled = await describe()
      assert.ok(!output.stalled.active && output.stalled.refresh > output.recovered.refresh)
      await phone.waitForFunction(
        (avc) =>
          (avc ? window.frameTest.keys >= 1 : window.frameTest.jpeg >= 4) &&
          !!document.querySelector('.stage.interactive') &&
          document.querySelector('video').getVideoPlaybackQuality().totalVideoFrames >= 3,
        avc,
        { timeout: 17500 },
      )
      if (avc) await waitMedia(phone, output.stalled.total + 4)
      output.fallback = await describe()
      if (avc) assert.equal(output.fallback.jpeg, 0)
      output.fallbackMs = Date.now() - start
      assert.equal(output.fallback.paused, false)
      assert.ok(output.fallback.total > output.stalled.total + 1)
    }
    await click(phone, '聊天与剪贴板')
    await phone.getByLabel('发送消息').fill('画面恢复')
    await click(phone, '发送')
    await click(h, '聊天与剪贴板')
    await h.locator('.bubble').filter({ hasText: '画面恢复' }).waitFor()
    await click(h, '结束会话')
    await button(h, '复制邀请链接').waitFor()
    await phone.waitForFunction(() => window.frameTest.ended)
    const final = await describe()
    assert.equal(final.open, 1)
    assert.equal(final.joined, 1)
    assert.equal(errors.length, 0)
    console.log('PASS foreground and stalled video', output.fallbackMs || 0)
  }
} finally {
  output.last = await describe().catch(() => null)
  writeFileSync('test-results/' + label + '.json', JSON.stringify(output, null, 2))
  await browser.close()
  await pc.close()
}
