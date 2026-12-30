import { strict as assert } from 'node:assert'
import { desktop, startServer, screenshot, click, button } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'

process.env.STARFERRY_CAPTURE_TEST = '1'
const errors = []
const host = await desktop('capture', errors)
const h = host.page
const browser = await openBrowser()
const viewer = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 960, height: 650 } })
collect(viewer, 'viewer', errors)
try {
  const frame = await h.evaluate(() => window.star?.testOnly && window.star?.appFrameOnly)
  assert.equal(frame, true)
  await h.evaluate(() => {
    const base = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices)
    window.trace = []
    window.tracks = []
    navigator.mediaDevices.getDisplayMedia = async (options) => {
      try {
        const stream = await base(options)
        window.tracks.push(stream.getVideoTracks()[0])
        window.trace.push({ ok: true, settings: stream.getVideoTracks()[0].getSettings() })
        return stream
      } catch (e) {
        window.trace.push({ ok: false, error: e.message, name: e.name })
        throw e
      }
    }
  })
  const url = await startServer(h)
  await viewer.goto(url)
  await click(viewer, '仅观看')
  await click(viewer, '申请连接')
  await h.getByRole('switch', { name: '允许切屏' }).click()
  await click(h, '允许本次连接')
  await h.waitForFunction(() => window.trace.length)
  const trace = () => h.evaluate(() => window.trace)
  const first = (await trace())[0]
  console.log('initial capture of test renderer', first)
  assert.equal(first.ok, true)
  await viewer.waitForFunction(() => document.querySelector('video')?.videoWidth > 0, null, {
    timeout: 15000,
  })
  await screenshot(viewer, 'application-frame')
  await viewer.waitForTimeout(5800)
  await click(viewer, '画面与声音')
  await viewer.getByLabel('切换显示器').selectOption('test-2')
  await h.waitForFunction(() => window.trace.length >= 2, null, { timeout: 10000 })
  const second = (await trace())[1]
  console.log('authorized source switch', second)
  assert.equal(second.ok, true)
  await click(h, '暂停')
  await viewer.getByText('对方已暂停共享').waitFor()
  assert.deepEqual(await h.evaluate(() => window.tracks.map((t) => t.readyState)), ['ended', 'ended'])
  await click(h, '继续')
  await viewer.waitForFunction(() => !document.querySelector('.stage-message'))
  await h.waitForFunction(() => window.tracks.length === 3)
  assert.deepEqual(await h.evaluate(() => window.tracks.map((t) => t.readyState)), [
    'ended',
    'ended',
    'live',
  ])
  await click(h, '结束会话')
  await button(h, '复制邀请链接').waitFor()
  assert.ok(await h.evaluate(() => window.tracks.every((t) => t.readyState === 'ended')))
  assert.deepEqual(errors, [])
  console.log('Capture lifecycle passed')
} finally {
  await browser.close()
  await host.close()
}
