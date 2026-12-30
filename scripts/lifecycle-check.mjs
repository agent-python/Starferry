import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop, click, button, invitation, screenshot, startServer, waitMedia } from './harness.mjs'
import { collect, openBrowser } from './browser.mjs'

const errors = [],
  host = await desktop('lifecycle', errors),
  h = host.page
const browser = await openBrowser(['--mute-audio'])
const v = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 1100, height: 730 } })
v.setDefaultTimeout(10000)
collect(v, 'bfcache', errors)
await v.addInitScript(() => {
  // Only in-memory silent tracks are used. No physical input device is opened.
  const test = (window.life = { peers: [], tracks: [], delay: 25, requested: 0 })
  const RTCPeer = window.RTCPeerConnection
  window.RTCPeerConnection = class extends RTCPeer {
    constructor(...args) {
      super(...args)
      test.peers.push(this)
    }
  }
  Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
    value: async () => {
      test.requested++
      await new Promise((resolve) => setTimeout(resolve, test.delay))
      const ctx = (test.ctx ||= new AudioContext())
      const stream = ctx.createMediaStreamDestination().stream
      test.tracks.push(stream.getAudioTracks()[0])
      return stream
    },
  })
  localStorage.setItem(
    'star.web',
    JSON.stringify({
      name: '临时浏览器',
      cursorSpeed: 'invalid',
      network: { token: 'fake-local-only' },
      theme: 'not-valid',
    }),
  )
})
const hide = () =>
  v.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
  })
const restore = () =>
  v.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  })
const idle = async () => {
  await button(h, '复制邀请链接').waitFor()
  await button(v, '申请连接').waitFor()
  const pin = v.getByPlaceholder('8 位临时验证码')
  await pin.waitFor()
  assert.equal(await pin.inputValue(), '')
  await v.waitForFunction(() => window.life.peers.every((pc) => pc.connectionState === 'closed'))
  assert.ok(
    await h.evaluate(async () => {
      const state = (await window.star.boot()).share
      return !state.active && !state.pending
    }),
  )
}
const propose = async () => {
  const url = await invitation(h)
  await v.goto(url)
  await v.getByText(/已载入一次性邀请/).waitFor()
  await click(v, '申请连接')
  await button(h, '允许本次连接').waitFor()
}
const enter = async () => {
  await propose()
  await h.getByRole('checkbox', { name: '语音对讲' }).check()
  await click(h, '允许本次连接')
  await waitMedia(v, 8)
}
try {
  await v.goto(await startServer(h))
  await button(v, '申请连接').waitFor()
  await hide()
  await restore()
  await idle()
  await v.getByPlaceholder('8 位临时验证码').fill('10293847')
  await hide()
  await restore()
  await idle()
  await propose()
  await hide()
  await restore()
  await idle()
  await enter()
  await click(v, '打开麦克风')
  await button(v, '关闭麦克风').waitFor()
  const data = await v.evaluate(() => JSON.parse(localStorage.getItem('star.web')))
  assert.equal(data.network, undefined)
  assert.equal(data.name, '浏览器')
  await hide()
  await restore()
  await idle()
  assert.deepEqual(await v.evaluate(() => window.life.tracks.map((t) => t.readyState)), ['ended'])
  await enter()
  await v.evaluate(() => (window.life.delay = 800))
  await click(v, '打开麦克风')
  await button(v, '取消麦克风申请').waitFor()
  await hide()
  await restore()
  await idle()
  await v.waitForFunction(
    () => window.life.tracks.length === 2 && window.life.tracks.every((t) => t.readyState === 'ended'),
  )
  await delay(500)
  assert.ok(
    await h.evaluate(async () => {
      const s = (await window.star.boot()).share
      return !s.active && !s.pending
    }),
  )
  assert.deepEqual(errors, [])
  const report = {
    at: new Date(),
    state: 'passed',
    event: 'synthetic persisted pagehide/pageshow',
    pinCleared: true,
    pendingCanceled: true,
    cachedPagesDisconnected: true,
    micTracksStopped: 2,
    latePermissionClosed: true,
    invalidSettingsRemoved: true,
  }
  writeFileSync('test-results/lifecycle.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  await screenshot(v, 'cache-error').catch(() => {})
  console.log(
    (
      await v
        .locator('body')
        .innerText()
        .catch(() => '')
    ).slice(-340),
  )
  throw e
} finally {
  await browser.close()
  await host.close()
}
