import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { desktop, screenshot, startServer, waitMedia, click } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'
const errors = []
const host = await desktop('game', errors)
const h = host.page
const browser = await openBrowser()
const context = await browser.newContext({
  viewport: { width: 852, height: 393 },
  hasTouch: true,
  isMobile: true,
  ignoreHTTPSErrors: true,
})
const phone = await context.newPage()
phone.setDefaultTimeout(9000)
collect(phone, 'game-mobile', errors)
await phone.addInitScript(() => {
  const send = RTCDataChannel.prototype.send
  window.events = []
  window.fixturePad = null
  window.pulses = []
  Object.defineProperty(navigator, 'vibrate', {
    value: (ms) => {
      window.pulses.push(ms)
      return true
    },
  })
  Object.defineProperty(navigator, 'getGamepads', { value: () => [window.fixturePad, null] })
  RTCDataChannel.prototype.send = function (data) {
    if (typeof data === 'string' && data.startsWith('{')) {
      const msg = JSON.parse(data)
      if (msg.t === 'input' && msg.event.t !== 'pulse') window.events.push(msg.event)
    }
    return send.apply(this, arguments)
  }
})
const session = await context.newCDPSession(phone)
const touch = (type, points) => session.send('Input.dispatchTouchEvent', { type, touchPoints: points })
const point = async (selector, id, dx = 0.5, dy = 0.5) => {
  const b = await phone.locator(selector).boundingBox()
  assert.ok(b && b.width > 10 && b.height > 10, selector + ' not visible')
  return { x: b.x + b.width * dx, y: b.y + b.height * dy, id }
}
const find = async (sample) =>
  phone.waitForFunction(
    (query) => window.events.some((e) => Object.keys(query).every((k) => query[k] === e[k])),
    sample,
  )
const clear = async () => phone.evaluate(() => (window.events = []))
try {
  await phone.goto(await startServer(h))
  await phone.getByPlaceholder('输入用于本机确认的名称').fill('手柄与多指触控测试')
  await click(phone, '申请连接')
  await click(h, '允许本次连接')
  await waitMedia(phone, 14)
  await click(phone, '按键映射')
  await phone.getByLabel('按键方案', { exact: true }).selectOption({ label: '双摇杆射击' })
  const feedback = phone.getByRole('switch', { name: '按键触感' })
  assert.equal(await feedback.getAttribute('aria-checked'), 'false')
  await feedback.click()
  assert.deepEqual(await phone.evaluate(() => window.pulses), [14])
  await click(phone, '收起面板')
  await phone.locator('.stick-right').waitFor()
  await clear()
  const left = await point('.stick-left', 1, 0.51, 0.13),
    right = await point('.stick-right', 2, 0.88, 0.5),
    shoot = await point('.touch-key:has-text("开火")', 3)
  await phone.waitForTimeout(90)
  await touch('touchStart', [left, right, shoot])
  await find({ t: 'key', down: true, code: 'KeyW' })
  await find({ t: 'relative' })
  await find({ t: 'button', b: 0, down: true })
  await screenshot(phone, 'dual-stick')
  assert.deepEqual(await phone.evaluate(() => window.pulses), [14, 14])
  await touch('touchEnd', [])
  await find({ t: 'key', down: false, code: 'KeyW' })
  await find({ t: 'button', b: 0, down: false })
  await clear()
  await phone.waitForTimeout(180)
  assert.equal(await phone.evaluate(() => window.events.filter((e) => e.t === 'relative').length), 0)
  await touch('touchStart', [left, right])
  await find({ t: 'relative' })
  await phone.evaluate(() => window.dispatchEvent(new Event('blur')))
  await find({ t: 'reset' })
  await clear()
  await phone.waitForTimeout(160)
  assert.equal(await phone.evaluate(() => window.events.length), 0)
  await touch('touchEnd', [])
  await click(phone, '按键映射')
  await click(phone, '编辑布局')
  const before = await point('.stick-right', 4)
  await touch('touchStart', [before])
  await touch('touchMove', [{ ...before, x: before.x - 50, y: before.y - 40 }])
  await touch('touchEnd', [])
  await phone.getByText(/视角摇杆大小/).waitFor()
  const after = await point('.stick-right', 4)
  assert.ok(before.x - after.x > 35 && before.y - after.y > 25)
  await screenshot(phone, 'dual-edit')
  await click(phone, '保存方案')
  await phone.getByRole('switch', { name: '实体手柄映射' }).click()
  await phone.locator('summary').filter({ hasText: '摇杆设置' }).click()
  await phone.getByRole('switch', { name: '反转上下视角' }).click()
  await click(phone, '收起面板')
  await clear()
  await phone.evaluate(
    () =>
      (window.fixturePad = {
        id: '测试手柄',
        axes: [-1, 0, 0, 1],
        buttons: [{ pressed: true }],
        connected: true,
      }),
  )
  await find({ t: 'key', code: 'KeyA', down: true })
  await find({ t: 'key', code: 'Space', down: true })
  await find({ t: 'relative' })
  assert.ok(await phone.evaluate(() => window.events.find((e) => e.t === 'relative').dy < 0))
  await phone.evaluate(() => (window.fixturePad = null))
  await find({ t: 'key', code: 'KeyA', down: false })
  await find({ t: 'key', code: 'Space', down: false })
  await clear()
  const screen = await phone.locator('.video-frame').boundingBox()
  await phone.mouse.move(screen.x + screen.width * 0.48, screen.y + screen.height * 0.52)
  await phone.mouse.down({ button: 'left' })
  await phone.mouse.down({ button: 'right' })
  await phone.mouse.up({ button: 'left' })
  await phone.mouse.up({ button: 'right' })
  await find({ t: 'button', b: 2, down: false })
  const sequence = await phone.evaluate(() =>
    window.events.filter((e) => e.t === 'button').map((e) => [e.b, e.down]),
  )
  assert.deepEqual(sequence, [
    [0, true],
    [2, true],
    [0, false],
    [2, false],
  ])
  await phone.setViewportSize({ width: 393, height: 852 })
  await phone.waitForTimeout(320)
  await screenshot(phone, 'dual-portrait')
  await click(phone, '结束会话')
  assert.deepEqual(errors, [])
  const result = {
    at: new Date().toISOString(),
    state: 'passed',
    threeTouch: true,
    chordedMouse: true,
    blurCancels: true,
    drag: true,
    simulatedPad: true,
    invertY: true,
    unplugRelease: true,
    touchFeedbackCoalesced: true,
  }
  writeFileSync('test-results/game.json', JSON.stringify(result, null, 2))
  console.log(result)
} catch (e) {
  await screenshot(phone, 'game-error').catch(() => {})
  console.log(
    'UI',
    await phone
      .locator('body')
      .innerText()
      .catch(() => ''),
  )
  console.log('Recent', await phone.evaluate(() => window.events?.slice(-10)).catch(() => null))
  throw e
} finally {
  await browser.close()
  await host.close()
}
