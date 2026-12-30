import { strict as assert } from 'node:assert'
import { setTimeout as delay } from 'node:timers/promises'
import { writeFileSync } from 'node:fs'
import { desktop, click, startServer, waitMedia, screenshot } from './harness.mjs'
import { collect, openBrowser } from './browser.mjs'
const errors = [],
  host = await desktop('pads-h', errors),
  h = host.page
const browser = await openBrowser()
const v = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 1220, height: 866 } })
v.setDefaultTimeout(11000)
collect(v, 'pad', errors)
await v.addInitScript(() => {
  const template = (index) => ({
    index,
    id: '测试手柄 ' + (index + 1),
    mapping: 'standard',
    axes: [0, 0, 0, 0],
    connected: true,
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
  })
  window.pads = [template(0), template(1)]
  window.pulses = []
  window.pads[1].vibrationActuator = {
    playEffect: async (kind, opts) => {
      window.pulses.push({ kind, ...opts })
      return 'complete'
    },
    reset: async () => 'complete',
  }
  Object.defineProperty(navigator, 'getGamepads', { value: () => window.pads })
  window.events = []
  const send = RTCDataChannel.prototype.send
  RTCDataChannel.prototype.send = function (raw) {
    if (['control', 'motion'].includes(this.label) && typeof raw === 'string') {
      const m = JSON.parse(raw)
      if (m.t === 'input' && !['reset', 'pulse'].includes(m.event.t)) window.events.push(m.event)
    }
    return send.apply(this, arguments)
  }
})
const clear = () =>
  v.evaluate(() => {
    window.events = []
  })
const list = () => v.evaluate(() => window.events)
const act = (idx, key, pressed) =>
  v.evaluate(
    ([i, k, b]) => {
      window.pads[i].buttons[k] = { pressed: b, value: b ? 1 : 0 }
    },
    [idx, key, pressed],
  )
const expect = (code, down) =>
  v.waitForFunction(
    ([code, down]) => window.events.some((e) => e.t === 'key' && e.code === code && e.down === down),
    [code, down],
  )
try {
  await v.goto(await startServer(h))
  await click(v, '申请连接')
  await click(h, '允许本次连接')
  await waitMedia(v, 18)
  await click(v, '按键映射')
  await v.getByRole('switch', { name: '实体手柄映射' }).click()
  await v.getByText('1 · 测试手柄 1', { exact: true }).waitFor()
  await click(v, '选择与检测手柄')
  const picker = v.getByLabel('选择实体手柄')
  await click(v, '手柄试振')
  await v.getByText(/当前浏览器不支持振动/).waitFor()
  await picker.selectOption('1')
  await click(v, '手柄试振')
  await v.getByText(/试振指令已完成/).waitFor()
  assert.deepEqual(await v.evaluate(() => window.pulses.map((p) => [p.kind, p.duration])), [
    ['dual-rumble', 165],
  ])
  await clear()
  await act(0, 0, true)
  await act(1, 1, true)
  await v.evaluate(() => {
    window.pads[1].axes = [-0.51, 0.44, 0.63, -0.4]
    window.pads[1].buttons[6].value = 0.6
  })
  await v.getByLabel('B 100%', { exact: true }).waitFor()
  await v.getByLabel('LT 60%', { exact: true }).waitFor()
  await screenshot(v, 'pad-monitor')
  await delay(250)
  assert.deepEqual(await list(), [])
  await act(1, 1, false)
  await v.evaluate(() => {
    window.pads[1].axes = [0.09, 0, 0, 0]
    window.pads[1].buttons[6].value = 0
  })
  await click(v, '检测漂移')
  await v.getByText(/建议死区 12%/).waitFor()
  await screenshot(v, 'pad-deadzone')
  await act(1, 1, true)
  await click(v, '使用手柄与建议死区')
  await v.getByText('请先松开按键并将摇杆归中', { exact: true }).waitFor()
  await delay(170)
  assert.deepEqual(await list(), [])
  await act(1, 1, false)
  await v.getByText('2 · 测试手柄 2', { exact: true }).waitFor()
  assert.equal(
    await v.getByRole('switch', { name: '手柄按键振动' }).getAttribute('aria-checked'),
    'false',
  )
  await v.getByRole('switch', { name: '手柄按键振动' }).click()
  await act(1, 1, true)
  await expect('KeyC', true)
  await delay(200)
  assert.deepEqual(await v.evaluate(() => window.pulses.map((p) => p.duration)), [165, 32])
  await v.evaluate(() => {
    window.pads[1].connected = false
  })
  await expect('KeyC', false)
  await delay(250)
  assert.ok((await list()).every((e) => e.code === 'KeyC'))
  await clear()
  await v.evaluate(() => {
    window.pads[1].connected = true
  })
  await delay(200)
  assert.deepEqual(await list(), [])
  await act(1, 1, false)
  await v.getByText('2 · 测试手柄 2', { exact: true }).waitFor()
  await act(1, 2, true)
  await expect('KeyR', true)
  await act(1, 2, false)
  await expect('KeyR', false)
  assert.ok((await list()).every((e) => e.code === 'KeyR'))
  await v.locator('summary').filter({ hasText: '摇杆设置' }).click()
  await v.getByText(/中心死区 · 12%/).waitFor()
  await click(v, '选择与检测手柄')
  await v.setViewportSize({ width: 360, height: 760 })
  await delay(200)
  const box = v.getByRole('dialog')
  assert.ok(await box.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth + 2))
  await screenshot(v, 'pad-mobile')
  await v.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click()
  assert.deepEqual(errors, [])
  const report = {
    state: 'passed',
    at: new Date(),
    simulatedControllers: 2,
    inspectionLocal: true,
    deadZone: 0.12,
    waitForNeutral: true,
    noUnintendedHandover: true,
    releaseOnDisconnect: true,
    reconnected: true,
    simulatedHaptics: true,
    noRumbleRepeat: true,
  }
  writeFileSync('test-results/pad.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  await screenshot(v, 'pad-error').catch(() => {})
  console.log(
    (
      await v
        .locator('body')
        .innerText()
        .catch(() => '')
    ).slice(-550),
    (await list().catch(() => [])).slice(-10),
  )
  throw e
} finally {
  await browser.close()
  await host.close()
}
