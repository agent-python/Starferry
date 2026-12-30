import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop, startServer, click, screenshot, waitMedia } from './harness.mjs'
import { openBrowser, collect, eventually } from './browser.mjs'
const errors = []
const host = await desktop('view-host', errors),
  h = host.page
const browser = await openBrowser()
const context = await browser.newContext({
  viewport: { width: 1096, height: 760 },
  hasTouch: true,
  ignoreHTTPSErrors: true,
})
const page = await context.newPage()
page.setDefaultTimeout(12000)
collect(page, 'zoom', errors)
const session = await context.newCDPSession(page)
const touch = (type, points) => session.send('Input.dispatchTouchEvent', { type, touchPoints: points })
await page.addInitScript(() => {
  const send = RTCDataChannel.prototype.send
  window.events = []
  RTCDataChannel.prototype.send = function (data) {
    if (['control', 'motion'].includes(this.label) && typeof data === 'string') {
      const msg = JSON.parse(data)
      if (msg.t === 'input' && !['pulse', 'reset'].includes(msg.event.t)) window.events.push(msg.event)
    }
    return send.apply(this, arguments)
  }
})
const frame = () => page.locator('.video-frame').boundingBox()
const pos = (f, x, y) => [(x - f.x) / f.width, (y - f.y) / f.height]
const diff = (first, second) => Math.hypot((first[0] - second[0]) * 1280, (first[1] - second[1]) * 720)
try {
  await page.goto(await startServer(h))
  await click(page, '申请连接')
  await click(h, '允许本次连接')
  await waitMedia(page, 20)
  await click(page, '画面与声音')
  await page.getByRole('switch', { name: '本地浏览' }).click()
  await click(page, '收起面板')
  await page.locator('.resume-control').waitFor()
  await delay(250)
  await page.evaluate(() => {
    window.events = []
  })
  const base = await frame()
  const x = Math.round(base.x + base.width * 0.35),
    y = Math.round(base.y + base.height * 0.43)
  const target = pos(base, x, y)
  const touches = (n, x, y) => [
    { id: 1, x: x - n, y },
    { id: 2, x: x + n, y },
  ]
  await touch('touchStart', touches(65, x, y))
  for (let i = 1; i <= 5; i++) await touch('touchMove', touches(65 + 13 * i, x + 5 * i, y + 6 * i))
  await touch('touchEnd', [])
  await eventually(async () => (await frame()).width > base.width * 1.96, 'two finger zoom')
  const zoomed = await frame()
  const pinchDelta = diff(target, pos(zoomed, x + 25, y + 30))
  assert.ok(pinchDelta < 3, 'unexpected pinch drift ' + pinchDelta)
  const drag = pos(zoomed, x, y)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 73, y - 57, { steps: 9 })
  await page.mouse.up()
  const moved = await frame()
  const panDelta = diff(drag, pos(moved, x + 73, y - 57))
  assert.ok(panDelta < 2, 'pan drift ' + panDelta)
  const at = pos(moved, x, y)
  await page.mouse.move(x, y)
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -151)
  await page.keyboard.up('Control')
  await eventually(async () => (await frame()).width > moved.width * 1.2, 'wheel zoom')
  const wheelDelta = diff(at, pos(await frame(), x, y))
  assert.ok(wheelDelta < 2, 'wheel drift ' + wheelDelta)
  await page.keyboard.press('w')
  await page.mouse.click(x, y)
  await page.touchscreen.tap(x, y)
  assert.deepEqual(await page.evaluate(() => window.events), [])
  await screenshot(page, 'local-zoom')
  await page.locator('.resume-control').click()
  await page.mouse.click(x, y)
  await page.keyboard.press('w')
  await page.waitForFunction(
    () =>
      window.events.some((e) => e.code === 'KeyW' && e.down) &&
      window.events.some((e) => e.t === 'button' && e.down),
  )
  await click(page, '画面与声音')
  await click(page, '还原')
  await click(page, '收起面板')
  await eventually(async () => Math.abs((await frame()).width - base.width) < 1, 'restore')
  assert.deepEqual(errors, [])
  const report = {
    state: 'passed',
    at: new Date(),
    deltaSourcePixel: { pinch: pinchDelta, pan: panDelta, wheel: wheelDelta },
    suppressedLocalInput: true,
    controlRestored: true,
  }
  writeFileSync('test-results/viewport.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  await screenshot(page, 'viewport-error').catch(() => {})
  console.log(
    'frame',
    await frame().catch(() => null),
    'events',
    await page.evaluate(() => window.events.slice(-8)).catch(() => []),
  )
  throw e
} finally {
  await browser.close()
  await host.close()
}
