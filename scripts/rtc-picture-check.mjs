import { strict as assert } from 'node:assert'
import { readFileSync, writeFileSync } from 'node:fs'
import { desktop, click, startServer, waitMedia, screenshot } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'

// Synthetic desktop only. Withhold one counter at a time without closing the
// control channel. Leave all actual WebRTC and WSS negotiation in place.
function stopViewerCounters(player) {
  const f = (window.fault = {
    requested: 0,
    joins: 0,
    screen: 0,
    active: false,
    pausedInputs: false,
    intercepted: 0,
    counter: 0,
  })
  const nativeSocket = WebSocket
  window.WebSocket = class extends nativeSocket {
    constructor(...args) {
      super(...args)
      this.addEventListener('message', (e) => {
        if (typeof e.data !== 'string') return
        const packet = JSON.parse(e.data).signal?.packet
        if (packet?.lane === 'screen' && packet.last) f.screen++
      })
    }
    send(payload) {
      if (typeof payload === 'string') {
        const data = JSON.parse(payload)
        if (data.type === 'join') f.joins++
        if (data.signal?.packet?.op === 'request') f.requested++
      }
      return super.send(payload)
    }
  }
  if (!player) {
    const report = RTCPeerConnection.prototype.getStats
    RTCPeerConnection.prototype.getStats = async function () {
      const real = await report.apply(this, arguments)
      const copy = new Map()
      for (const [id, value] of real) {
        if (value.type === 'inbound-rtp' && value.kind === 'video' && value.framesDecoded != null) {
          if (f.active) {
            f.intercepted++
            copy.set(id, { ...value, framesDecoded: f.counter })
            continue
          }
          f.counter = value.framesDecoded
        }
        copy.set(id, value)
      }
      return copy
    }
  } else {
    const quality = HTMLVideoElement.prototype.getVideoPlaybackQuality
    HTMLVideoElement.prototype.getVideoPlaybackQuality = function () {
      if (f.active && this === document.querySelector('.video-frame video') && !f.requested) {
        f.intercepted++
        return { totalVideoFrames: f.counter, droppedVideoFrames: 0 }
      }
      const value = quality.apply(this, arguments)
      if (this === document.querySelector('.video-frame video'))
        f.counter = value.totalVideoFrames - value.droppedVideoFrames
      return value
    }
    const frame = HTMLVideoElement.prototype.requestVideoFrameCallback
    HTMLVideoElement.prototype.requestVideoFrameCallback = function (callback) {
      return frame.call(this, (...params) => {
        if (!f.active || f.requested || this !== document.querySelector('.video-frame video'))
          return callback(...params)
        f.intercepted++
      })
    }
  }
}
const player = process.argv.includes('--player')
const label = player ? 'rtc-player' : 'rtc-video'
const errors = []
const host = await desktop(label, errors)
const h = host.page
const browser = await openBrowser()
const phone = await browser.newPage({
  ignoreHTTPSErrors: true,
  isMobile: true,
  hasTouch: true,
  viewport: { width: 393, height: 852 },
  acceptDownloads: true,
})
phone.setDefaultTimeout(14000)
collect(phone, label, errors)
const output = {
  player,
  scope: 'loopback synthetic RTC, counters suppressed in test page only',
  errors,
}
const trace = () =>
  phone.evaluate(() => ({ ...window.fault, active: !!document.querySelector('.stage.interactive') }))
try {
  await h.evaluate(() => {
    if (!window.star?.testOnly) throw Error('Simulation required')
    window.sentPictures = []
    const send = RTCDataChannel.prototype.send
    RTCDataChannel.prototype.send = function (payload) {
      if (this.label === 'control' && typeof payload === 'string') {
        const m = JSON.parse(payload)
        if (m.t === 'pong' && m.picture) window.sentPictures.push(m.picture.sent)
      }
      return send.apply(this, arguments)
    }
  })
  await phone.addInitScript(stopViewerCounters, player)
  const url = await startServer(h)
  await phone.goto(url)
  await click(phone, '申请连接')
  await click(h, '允许本次连接')
  await waitMedia(phone, 12)
  await h.waitForFunction(
    () => window.sentPictures.length >= 4 && window.sentPictures.at(-1) > window.sentPictures[0],
  )
  await phone.waitForFunction(() => window.fault.counter > 5)
  output.before = await trace()
  assert.equal(output.before.requested, 0)
  const session = () => h.evaluate(async () => (await window.star.boot()).share.active.id)
  const id = await session()
  await phone.evaluate(() => {
    const f = window.fault
    f.active = true
    new MutationObserver(() => {
      if (document.querySelector('.stage:not(.interactive) .stage-message')) f.pausedInputs = true
    }).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['class'],
    })
  })
  const at = Date.now()
  await phone.waitForFunction(() => window.fault.requested > 0, undefined, { timeout: 23000 })
  output.detectedMs = Date.now() - at
  await phone.waitForFunction(
    () => window.fault.screen >= 6 && !!document.querySelector('.stage.interactive'),
  )
  await waitMedia(phone, 8)
  output.restoredMs = Date.now() - at
  output.after = await trace()
  assert.equal(output.after.joins, 1)
  assert.ok(output.after.pausedInputs)
  assert.ok(output.after.intercepted >= 3)
  assert.equal(await session(), id)
  await phone.locator('.stats-link').click()
  await phone.locator('summary').filter({ hasText: '恢复记录' }).click()
  await phone.getByText('已在兼容通道收到新画面', { exact: false }).waitFor()
  await screenshot(phone, label + '-report')
  const file = phone.waitForEvent('download')
  await click(phone, '导出诊断报告')
  const text = readFileSync(await (await file).path(), 'utf8')
  assert.ok(
    !text.includes(id) &&
      !text.includes('127.0.0.1') &&
      !text.includes(new URLSearchParams(new URL(url).hash.slice(1)).get('key')),
  )
  const report = JSON.parse(text)
  output.incidents = report.pictureEvents
  assert.ok(output.incidents.some((r) => r.event === label))
  assert.equal(output.incidents.at(-1)?.event, 'path-ready')
  assert.deepEqual(errors, [])
  console.log(output)
} catch (error) {
  console.log('viewer', await trace().catch(() => ({})))
  console.log('reported frames', await h.evaluate(() => window.sentPictures).catch(() => []))
  await screenshot(phone, label + '-failure').catch(() => {})
  throw error
} finally {
  writeFileSync('test-results/' + label + '.json', JSON.stringify(output, null, 2))
  await browser.close()
  await host.close()
}
