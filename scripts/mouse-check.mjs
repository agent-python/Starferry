import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop, startServer, button, click, screenshot, waitMedia } from './harness.mjs'
import { openBrowser, collect, eventually } from './browser.mjs'

const errors = []
const host = await desktop('safe-mouse', errors)
const h = host.page
const browser = await openBrowser()
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2.75,
  isMobile: true,
  hasTouch: true,
  ignoreHTTPSErrors: true,
})
const p = await context.newPage()
collect(p, 'safe mouse', errors)
p.setDefaultTimeout(12000)
const session = await context.newCDPSession(p)
const touch = (type, touchPoints = []) =>
  session.send('Input.dispatchTouchEvent', { type, touchPoints })
await p.addInitScript(() => {
  const send = RTCDataChannel.prototype.send
  window.events = []
  RTCDataChannel.prototype.send = function (data) {
    if (
      ['control', 'motion'].includes(this.label) &&
      typeof data === 'string' &&
      data.startsWith('{')
    ) {
      const msg = JSON.parse(data)
      if (msg.t === 'input' && msg.event.t !== 'pulse') window.events.push(msg.event)
    }
    return send.apply(this, arguments)
  }
})
const events = () => p.evaluate(() => window.events)
const clear = () =>
  p.evaluate(() => {
    window.events = []
  })
const buttons = async () => (await events()).filter((e) => e.t === 'button')
const frame = () => p.locator('.video-frame').boundingBox()
const at = (box, rx = 0.5, ry = 0.5, id = 1) => ({
  x: box.x + rx * box.width,
  y: box.y + ry * box.height,
  id,
})
const tap = (point) => p.touchscreen.tap(point.x, point.y)
const checkLayout = () =>
  p.locator('.view-bar').evaluate((e) => {
    const box = e.getBoundingClientRect()
    const children = [...e.querySelectorAll('button')].map((b) => b.getBoundingClientRect())
    return {
      width: box.width,
      height: box.height,
      count: children.length,
      fits: children.every(
        (r) =>
          r.left >= box.left - 1 &&
          r.right <= box.right + 1 &&
          r.top >= box.top &&
          r.bottom <= box.bottom,
      ),
      smallest: Math.min(...children.map((r) => Math.min(r.width, r.height))),
      over: e.scrollWidth - e.clientWidth,
    }
  })
const report = { at: new Date(), layouts: [] }
try {
  await p.goto(await startServer(h))
  await click(p, '申请连接')
  await click(h, '允许本次连接')
  await waitMedia(p, 10)
  const left = button(p, '鼠标左键'),
    right = button(p, '鼠标右键')
  await left.waitFor()
  for (const [width, height] of [
    [320, 640],
    [360, 740],
    [393, 852],
    [844, 390],
    [1024, 770],
    [390, 844],
  ]) {
    await p.setViewportSize({ width, height })
    await delay(95)
    const result = await checkLayout()
    report.layouts.push(result)
    assert.ok(result.fits && result.smallest >= 34, JSON.stringify(result))
    assert.equal(result.count, 7)
    if (width === 844) await screenshot(p, 'mouse-wide')
  }
  await clear()
  // Pressing before selecting a point must not click whatever happens to be under the host cursor.
  await left.tap()
  assert.deepEqual(await buttons(), [])
  await delay(220)
  assert.ok(
    await p.evaluate(() => {
      const toast = document.querySelector('.toast')
      return (
        !toast ||
        toast.getBoundingClientRect().bottom <=
          document.querySelector('.view-bar').getBoundingClientRect().top
      )
    }),
    'notification clear of controls',
  )
  const base = await frame()
  const point = at(base, 0.32, 0.65)
  await tap(point)
  await p.waitForFunction(() => window.events.some((e) => e.t === 'move'))
  assert.deepEqual(await buttons(), [])
  const marker = p.locator('.aim-point')
  const spot = () =>
    marker.evaluate((e) => {
      const b = e.getBoundingClientRect()
      return { x: b.x, y: b.y, hidden: e.hidden }
    })
  const actual = await spot()
  assert.ok(
    !actual.hidden && Math.hypot(actual.x - point.x, actual.y - point.y) < 1.7,
    JSON.stringify(actual),
  )
  await touch('touchStart', [point])
  await delay(640)
  await touch('touchMove', [at(base, 0.47, 0.55)])
  await touch('touchEnd')
  const moves = (await events()).filter((e) => e.t === 'move')
  assert.ok(moves.length > 1)
  assert.deepEqual(await buttons(), [])
  report.moveOnly = true
  await screenshot(p, 'mouse-portrait')
  await p.screenshot({ path: 'test-results/mouse-portrait-guide.png', scale: 'css' })
  await left.tap()
  await right.tap()
  const pairs = await buttons()
  assert.deepEqual(
    pairs.map((e) => [e.b, e.down]),
    [
      [0, true],
      [0, false],
      [2, true],
      [2, false],
    ],
  )
  assert.ok(pairs.every((e) => Math.abs(e.x - 0.47) < 0.006 && Math.abs(e.y - 0.55) < 0.009))
  report.discreteClicks = true
  await clear()
  const pad = at(await left.boundingBox(), 0.5, 0.5, 1)
  await touch('touchStart', [pad])
  await touch('touchStart', [pad, at(base, 0.47, 0.55, 2)])
  await touch('touchMove', [pad, at(base, 0.7, 0.8, 2)])
  await touch('touchEnd')
  const drag = await buttons()
  assert.deepEqual(
    drag.map((e) => [e.b, e.down]),
    [
      [0, true],
      [0, false],
    ],
  )
  assert.ok(Math.abs(drag[1].x - 0.7) < 0.008 && Math.abs(drag[1].y - 0.8) < 0.01)
  report.dragCoordinates = drag
  await clear()
  await touch('touchStart', [pad])
  await touch('touchCancel')
  assert.deepEqual(
    (await buttons()).map((e) => e.down),
    [true, false],
  )
  await clear()
  const wheel = await button(p, '鼠标滚轮').boundingBox()
  await touch('touchStart', [at(wheel)])
  await touch('touchMove', [at(wheel, 0.5, 0.1)])
  await touch('touchEnd')
  await eventually(async () => (await events()).some((e) => e.t === 'wheel' && e.dy < 0), 'scroll')
  assert.deepEqual(await buttons(), [])
  report.cancelAndWheel = true
  await clear()
  const a = at(base, 0.5, -0.24, 1),
    b = at(base, 0.5, 0.65, 2)
  await touch('touchStart', [a, b])
  await touch('touchMove', [
    { ...a, y: a.y - 60 },
    { ...b, y: b.y + 60 },
  ])
  await touch('touchEnd')
  await eventually(async () => (await frame()).width > base.width * 1.35, 'pinch on letterbox')
  assert.deepEqual(
    (await events()).filter((e) => ['button', 'wheel', 'move'].includes(e.t)),
    [],
  )
  report.borderPinch = true
  await click(p, '适应窗口')
  await click(p, '放大画面')
  await eventually(async () => Math.abs((await frame()).width / base.width - 1.25) < 0.01, 'zoom in')
  const scaled = await frame()
  await tap(at(scaled, 0.81, 0.21))
  await left.tap()
  const afterZoom = await buttons()
  assert.equal(afterZoom.length, 2)
  report.zoomErrorPixels = Math.hypot(
    (afterZoom[0].x - 0.81) * scaled.width,
    (afterZoom[0].y - 0.21) * scaled.height,
  )
  assert.ok(report.zoomErrorPixels < 1.6)
  await click(p, '缩小画面')
  await clear()
  await tap(at(base, 0.05, 0.5))
  await click(p, '放大画面')
  assert.ok((await spot()).hidden)
  await left.tap()
  await button(p, '鼠标滚轮').tap()
  assert.deepEqual(
    (await events()).filter((e) => e.t === 'button' || e.t === 'wheel'),
    [],
  )
  report.hiddenTargetCleared = true
  await click(p, '适应窗口')
  await click(p, '隐藏工具栏')
  await left.waitFor()
  await tap(at(await frame()))
  await left.tap()
  assert.deepEqual(
    (await buttons()).map((e) => e.down),
    [true, false],
  )
  await p.locator('button.restore').click()
  report.immersiveClicks = true
  await click(p, '画面与声音')
  const facts = p.locator('.screen-facts')
  await facts.waitFor()
  await facts.scrollIntoViewIfNeeded()
  report.facts = await facts.locator('dd').allTextContents()
  assert.equal(report.facts.length, 4)
  assert.ok(report.facts.every((f) => f.includes('×')))
  await p.locator('.toast').first().waitFor({ state: 'hidden' })
  await screenshot(p, 'mouse-resolution')
  await p.screenshot({ path: 'test-results/mouse-resolution-guide.png', scale: 'css' })
  await click(p, '收起面板')
  await clear()
  await tap(at(await frame()))
  await touch('touchStart', [at(await left.boundingBox())])
  await h.getByRole('switch', { name: '键盘和鼠标' }).click()
  await left.waitFor({ state: 'detached' })
  await touch('touchEnd')
  await eventually(async () => (await events()).some((e) => e.t === 'reset'), 'release on revocation')
  await clear()
  await tap(at(await frame()))
  await click(p, '放大画面')
  await click(p, '适应窗口')
  assert.deepEqual(
    (await events()).filter((e) => e.t !== 'reset'),
    [],
  )
  report.readOnlyZoom = true
  await h.getByRole('switch', { name: '键盘和鼠标' }).click()
  await left.waitFor()
  await clear()
  await left.tap()
  assert.deepEqual(await buttons(), [])
  await click(p, '仅移动，选择触控方式')
  await click(p, '直接触控')
  await click(p, '收起面板')
  await tap(at(await frame()))
  assert.deepEqual(
    (await buttons()).map((e) => e.down),
    [true, false],
  )
  await click(p, '切换到仅移动')
  await left.waitFor()
  assert.equal(await p.evaluate(() => localStorage.getItem('star.touchMode')), JSON.stringify('safe'))
  report.gateAndPreference = true
  assert.deepEqual(errors, [])
  report.state = 'passed'
  writeFileSync('test-results/mouse.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  console.log(report, (await events()).slice(-9))
  await screenshot(p, 'mouse-error').catch(() => {})
  throw e
} finally {
  await browser.close()
  await host.close()
}
