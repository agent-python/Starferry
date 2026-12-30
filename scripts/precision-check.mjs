import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { desktop, screenshot, startServer, waitMedia, click, button } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'

const errors = []
const host = await desktop('precision', errors),
  h = host.page
const browser = await openBrowser(['--mute-audio'])
const context = await browser.newContext({
  viewport: { width: 852, height: 393 },
  hasTouch: true,
  isMobile: true,
  ignoreHTTPSErrors: true,
})
const p = await context.newPage()
collect(p, 'precision', errors)
p.setDefaultTimeout(9500)
await p.addInitScript(() => {
  const send = RTCDataChannel.prototype.send
  window.events = []
  RTCDataChannel.prototype.send = function (data) {
    if (typeof data === 'string' && data.startsWith('{')) {
      const msg = JSON.parse(data)
      if (msg.t === 'input' && msg.event.t !== 'pulse') window.events.push(msg.event)
    }
    return send.apply(this, arguments)
  }
})
const session = await context.newCDPSession(p)
const touch = (type, points = []) =>
  session.send('Input.dispatchTouchEvent', { type, touchPoints: points })
const events = () => p.evaluate(() => window.events)
const clear = async () =>
  p.evaluate(() => {
    window.events = []
  })
const coords = async (x = 0.5, y = 0.5, id = 1) => {
  const b = await p.locator('.video-frame video').boundingBox()
  return { x: b.x + b.width * x, y: b.y + b.height * y, id }
}
const dock = p.locator('.fine-controls')
const buttons = async () => (await events()).filter((e) => e.t === 'button')
const waitClicks = (n) =>
  p.waitForFunction((n) => window.events.filter((e) => e.t === 'button').length >= n, n)
const glass = p.locator('.fine-glass')
const layout = async () =>
  assert.ok(
    await dock.evaluate((el) => {
      const root = el.parentElement.getBoundingClientRect()
      return [...el.querySelectorAll('button')].every((b) => {
        const r = b.getBoundingClientRect()
        return (
          r.left >= root.left && r.right <= root.right && r.top >= root.top && r.bottom <= root.bottom
        )
      })
    }),
  )
const point = async () => {
  await touch('touchStart', [await coords(0.5, 0.5)])
  await glass.waitFor()
  await p.waitForTimeout(75)
}
try {
  await p.goto(await startServer(h))
  await click(p, '申请连接')
  await click(h, '允许本次连接')
  await waitMedia(p, 15)
  await click(p, '键盘和鼠标')
  await click(p, '精细指针')
  await click(p, '收起面板')
  await dock.waitFor()
  await layout()
  await p.waitForTimeout(300)
  await clear()
  await point()
  await touch('touchMove', [await coords(0.7, 0.3)])
  await p.waitForTimeout(200)
  const sample = await glass.locator('canvas').evaluate((c) => {
    const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
    return data.some((n, i) => i % 4 === 0 && n > 55)
  })
  assert.ok(sample)
  const unobstructed = () =>
    p.evaluate(() => {
      const f = document.querySelector('.fine-glass').getBoundingClientRect(),
        d = document.querySelector('.fine-controls').getBoundingClientRect()
      return f.bottom <= d.top || f.top >= d.bottom || f.right <= d.left || f.left >= d.right
    })
  assert.ok(await unobstructed())
  await screenshot(p, 'precision-wide')
  await touch('touchEnd')
  await glass.waitFor({ state: 'detached' })
  assert.equal((await buttons()).length, 0)
  const at = (await events()).filter((v) => v.t === 'move').at(-1)
  assert.ok(Math.abs(at.x - 0.55) < 0.01 && Math.abs(at.y - 0.45) < 0.01)
  await click(dock, '双击')
  await waitClicks(4)
  await click(dock, '右键')
  await waitClicks(6)
  const sent = await buttons()
  assert.deepEqual(
    sent.map((v) => [v.b, v.down]),
    [
      [0, true],
      [0, false],
      [0, true],
      [0, false],
      [2, true],
      [2, false],
    ],
  )
  assert.ok(sent.every((v) => Math.abs(at.x - v.x) < 0.01 && Math.abs(at.y - v.y) < 0.01))
  await clear()
  await click(dock, '拖动')
  assert.deepEqual(await buttons(), [])
  await touch('touchStart', [await coords(0.2, 0.3)])
  await waitClicks(1)
  await touch('touchMove', [await coords(0.4, 0.5)])
  await touch('touchEnd')
  await waitClicks(2)
  const drag = await buttons()
  assert.deepEqual(
    drag.map((v) => [v.b, v.down]),
    [
      [0, true],
      [0, false],
    ],
  )
  assert.ok(
    Math.abs(drag[0].x - at.x) < 0.01 &&
      Math.abs(drag[1].x - 0.75) < 0.01 &&
      Math.abs(drag[1].y - 0.65) < 0.01,
  )
  await clear()
  await click(dock, '拖动')
  await point()
  await touch('touchCancel')
  await waitClicks(2)
  assert.deepEqual(
    (await buttons()).map((v) => v.down),
    [true, false],
  )
  await clear()
  await click(dock, '拖动')
  await point()
  await p.evaluate(() => window.dispatchEvent(new Event('blur')))
  await p.waitForFunction(() => window.events.at(-1)?.t === 'reset')
  await touch('touchEnd')
  assert.ok(await button(dock, '双击').isDisabled())
  await click(dock, '操作条移到顶部')
  await layout()
  for (const [width, height] of [
    [390, 844],
    [320, 568],
    [600, 360],
    [844, 390],
  ]) {
    await p.setViewportSize({ width, height })
    await p.waitForTimeout(250)
    await layout()
    await point()
    assert.ok(await unobstructed())
    if (width === 390) await screenshot(p, 'precision-phone')
    await touch('touchMove', [await coords(0.01, 0.02)])
    await p.waitForTimeout(100)
    assert.ok(
      await glass.evaluate((el) => {
        const b = el.getBoundingClientRect(),
          a = el.parentElement.getBoundingClientRect()
        return b.left >= a.left && b.top >= a.top && b.right <= a.right && b.bottom <= a.bottom
      }),
    )
    await touch('touchEnd')
  }
  await click(dock, '退出精细指针')
  await dock.waitFor({ state: 'detached' })
  await click(p, '键盘和鼠标')
  assert.equal(await button(p, '直接触控').getAttribute('aria-pressed'), 'true')
  await click(p, '精细指针')
  await click(p, '收起面板')
  await dock.waitFor()
  await p.waitForTimeout(220)
  await point()
  await touch('touchEnd')
  await click(dock, '拖动')
  await point()
  await h.getByRole('switch', { name: '键盘和鼠标' }).evaluate((el) => el.click())
  await dock.waitFor({ state: 'detached' })
  await clear()
  await touch('touchMove', [await coords(0.24, 0.6)])
  await touch('touchEnd')
  assert.equal((await buttons()).length, 0)
  await click(p, '结束会话')
  assert.deepEqual(errors, [])
  const report = {
    at: new Date(),
    state: 'passed',
    layouts: 5,
    liveLens: sample,
    moveOnly: true,
    matchedCoordinates: true,
    drag: true,
    lossRelease: true,
    revoke: true,
  }
  writeFileSync('test-results/precision.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  await screenshot(p, 'precision-error').catch(() => {})
  console.log((await events().catch(() => [])).slice(-10))
  throw e
} finally {
  await browser.close()
  await host.close()
}
