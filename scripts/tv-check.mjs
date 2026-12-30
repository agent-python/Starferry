import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { desktop, click, startServer, waitMedia, button, screenshot } from './harness.mjs'
import { openBrowser, collect, eventually } from './browser.mjs'
const errors = []
const host = await desktop('tv', errors),
  h = host.page
const browser = await openBrowser(),
  page = await browser.newPage({ viewport: { width: 1280, height: 720 }, ignoreHTTPSErrors: true })
page.setDefaultTimeout(9800)
collect(page, 'tv', errors)
await page.addInitScript(() => {
  const send = RTCDataChannel.prototype.send
  window.tvEvents = []
  RTCDataChannel.prototype.send = function (payload) {
    if (typeof payload === 'string') {
      const m = JSON.parse(payload)
      if (m.t === 'input' && !['reset', 'pulse'].includes(m.event.t)) window.tvEvents.push(m.event)
    }
    return send.apply(this, arguments)
  }
})
const press = (key) => page.keyboard.press(key)
const focused = () =>
  page.evaluate(
    () =>
      document.activeElement?.getAttribute('aria-label') || document.activeElement?.innerText?.trim(),
  )
const events = () => page.evaluate(() => window.tvEvents)
const clear = () => page.evaluate(() => (window.tvEvents = []))
const fits = async (selector) =>
  assert.ok(
    await page
      .locator(selector)
      .evaluate((s) => s.scrollWidth <= s.clientWidth + 1 && s.scrollHeight <= s.clientHeight + 1),
    'content fits ' + selector,
  )
try {
  const link = await startServer(h)
  const first = await h.evaluate(async () => (await window.star.boot()).share.pin)
  const origin = new URL(link).origin
  await page.goto(origin + '/?tv=1')
  await page.locator('.tv-digits').waitFor()
  await fits('.tv-home')
  assert.equal(await button(page, '仅观看').getAttribute('aria-pressed'), 'true')
  await screenshot(page, 'tv')
  assert.equal(await focused(), '1')
  await press('ArrowRight')
  assert.equal(await focused(), '2')
  await press('ArrowDown')
  assert.equal(await focused(), '5')
  await press('Enter')
  await press('Backspace')
  await page.setViewportSize({ width: 1920, height: 1080 })
  await fits('.tv-home')
  await screenshot(page, 'tv-hd')
  for (const digit of first) await press(digit)
  assert.equal(await focused(), '申请连接')
  assert.equal((await page.locator('body').innerText()).includes(first), false)
  await press('Enter')
  await click(h, '允许本次连接')
  await waitMedia(page)
  assert.equal(await button(page, '遥控按键').count(), 0)
  await press('Enter')
  await page.locator('.tv-watch').waitFor()
  await press('ArrowLeft')
  await page.locator('.tv-menu').waitFor()
  assert.deepEqual(await events(), [])
  await click(page, '断开')
  await button(h, '复制邀请链接').waitFor()
  await page.setViewportSize({ width: 1280, height: 720 })
  const fresh = await h.evaluate(async () => {
    const { id, share } = await window.star.boot()
    return (
      share.addresses[0] + '/#' + new URLSearchParams({ id, key: share.secret, fp: share.fingerprint })
    )
  })
  await page.goto(fresh)
  await click(page, '大屏模式')
  await page.locator('.tv-auto').waitFor()
  await click(page, '远程控制')
  await click(page, '申请连接')
  await h.getByRole('switch', { name: '允许切屏' }).click()
  await click(h, '允许本次连接')
  await waitMedia(page, 20)
  await button(page, '遥控按键').waitFor()
  await fits('.tv-bar')
  await screenshot(page, 'tv-menu')
  await clear()
  assert.equal(await focused(), '纯净观看')
  for (let n = 0; n < 3; n++) await press('ArrowRight')
  assert.equal(await focused(), '遥控按键')
  await press('Enter')
  await page.locator('.tv-keys').waitFor()
  await press('ArrowRight')
  await press('Enter')
  await press('Escape')
  assert.deepEqual(
    (await events()).map((e) => [e.code, e.down]),
    [
      ['ArrowRight', true],
      ['ArrowRight', false],
      ['Enter', true],
      ['Enter', false],
    ],
  )
  await clear()
  await click(page, '遥控鼠标')
  await press('ArrowUp')
  await press('ArrowRight')
  await press('Enter')
  await page.locator('.tv-pointer').waitFor()
  const mouse = (await events()).filter((e) => e.t === 'button')
  assert.equal(mouse.length, 2)
  assert.ok(mouse[0].x > 0.5 && mouse[0].y < 0.5 && mouse[0].down && !mouse[1].down)
  await screenshot(page, 'tv-mouse')
  await press('Escape')
  const initial = await h.evaluate(async () => (await window.star.boot()).share.active.selected)
  await click(page, '切屏')
  await eventually(
    () => h.evaluate(async (id) => (await window.star.boot()).share.active.selected !== id, initial),
    'TV switch screen',
  )
  await click(page, '静音')
  await button(page, '开声音').waitFor()
  await click(page, '遥控按键')
  await h.getByRole('switch', { name: '键盘和鼠标' }).click()
  await page.locator('.tv-menu').waitFor()
  await clear()
  await press('ArrowRight')
  assert.deepEqual(await events(), [])
  assert.equal(await button(page, '遥控按键').count(), 0)
  await click(page, '标准模式')
  await button(page, '结束会话').waitFor()
  await waitMedia(page)
  await click(page, '结束会话')
  await button(page, '大屏模式').waitFor()
  assert.deepEqual(errors, [])
  const result = {
    at: new Date(),
    state: 'passed',
    fit720p: true,
    fit1080p: true,
    pinByDpad: true,
    watchDefault: true,
    menuIsolation: true,
    remoteKeys: true,
    remotePointer: true,
    switchScreen: true,
    mute: true,
    revoke: true,
    standardSameConnection: true,
  }
  writeFileSync('test-results/tv.json', JSON.stringify(result, null, 2))
  console.log(result)
} catch (e) {
  await screenshot(page, 'tv-error').catch(() => {})
  console.log('focus', await focused().catch(() => ''))
  throw e
} finally {
  await browser.close()
  await host.close()
}
