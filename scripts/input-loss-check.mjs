import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { desktop, startServer, waitMedia, click, button, screenshot } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'
const errors = []
const host = await desktop('inputloss', errors),
  h = host.page,
  browser = await openBrowser()
const viewer = await browser.newPage({
  ignoreHTTPSErrors: true,
  viewport: { width: 1136, height: 768 },
})
viewer.setDefaultTimeout(11000)
collect(viewer, 'input-loss', errors)
await viewer.addInitScript(() => {
  const send = RTCDataChannel.prototype.send
  window.inputEvents = []
  window.failInput = ''
  RTCDataChannel.prototype.send = function (payload) {
    if (this.label === 'control' && typeof payload === 'string') {
      const msg = JSON.parse(payload)
      if (msg.t === 'input') {
        const evt = msg.event
        if (
          window.failInput === 'all' ||
          (window.failInput === 'key' && evt.t === 'key' && !evt.down)
        ) {
          window.inputEvents.push({ ...evt, failed: true })
          if (window.failInput === 'key') window.failInput = ''
          throw new DOMException('Simulated channel saturation', 'OperationError')
        }
        window.inputEvents.push(evt)
      }
    }
    return send.apply(this, arguments)
  }
})
const fault = (mode) =>
  viewer.evaluate((mode) => {
    window.failInput = mode
    window.inputEvents = []
  }, mode)
const events = () => viewer.evaluate(() => window.inputEvents.filter((e) => e.t !== 'pulse'))
try {
  await viewer.goto(await startServer(h))
  await click(viewer, '申请连接')
  await click(h, '允许本次连接')
  await waitMedia(viewer, 16)
  await viewer.locator('.video-frame').click()
  await fault('key')
  await viewer.keyboard.press('w')
  await viewer.waitForFunction(() => window.inputEvents.some((e) => e.t === 'reset' && !e.failed))
  assert.deepEqual(
    (await events()).map((e) => [e.t, e.down, !!e.failed]),
    [
      ['key', true, false],
      ['key', false, true],
      ['reset', undefined, false],
    ],
  )
  await fault('')
  await viewer.keyboard.press('a')
  assert.deepEqual(
    (await events()).map((e) => [e.code, e.down]),
    [
      ['KeyA', true],
      ['KeyA', false],
    ],
  )
  await viewer.keyboard.down('s')
  await fault('all')
  const time = Date.now()
  await viewer.keyboard.up('s')
  await viewer.keyboard.press('d')
  await viewer.locator('.toast').filter({ hasText: '输入通道持续拥堵' }).waitFor()
  const elapsedMs = Date.now() - time
  await button(h, '复制邀请链接').waitFor()
  const lost = await events()
  assert.ok(
    lost.length > 2 && lost[0].t === 'key' && lost.slice(1).every((e) => e.t === 'reset' && e.failed),
  )
  assert.ok(elapsedMs >= 1800 && elapsedMs < 7500)
  assert.ok(!(await h.evaluate(async () => !!(await window.star.boot()).share.active)))
  assert.deepEqual(errors, [])
  const report = {
    at: new Date(),
    state: 'passed',
    isolatedReleaseLoss: true,
    automaticReset: true,
    normalAfterReset: true,
    blockedReplay: true,
    endAfterSaturationMs: elapsedMs,
    hostStopped: true,
  }
  writeFileSync('test-results/input-loss.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  await screenshot(viewer, 'input-loss-error').catch(() => {})
  console.log(await events().catch(() => []))
  throw e
} finally {
  await browser.close()
  await host.close()
}
