import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop, startServer, button, click, screenshot, waitMedia } from './harness.mjs'
import { openBrowser, collect, eventually } from './browser.mjs'

// Only the isolated test build can expose testOnly. The native side also
// returns "simulated" before any window mutation or restart is dispatched.
const errors = []
const host = await desktop('screen-tools', errors)
const h = host.page
const browser = await openBrowser()
const p = await browser.newPage({
  viewport: { width: 390, height: 842 },
  isMobile: true,
  hasTouch: true,
  ignoreHTTPSErrors: true,
})
collect(p, 'desk', errors)
p.setDefaultTimeout(12500)
const state = () => h.evaluate(async () => (await window.star.boot()).share.layer)
const tool = (v) =>
  h.evaluate(async (q) => {
    if (!window.star.testOnly) throw Error('simulation required')
    const active = (await window.star.boot()).share.active
    return window.star.screenTool({ id: active.id, epoch: active.epoch, n: 100, stage: 'apply', ...q })
  }, v)
const report = { at: new Date(), simulation: true }
const check = (label) => p.locator('.desk-tools [role=status]').filter({ hasText: label }).waitFor()
try {
  assert.equal(await h.evaluate(() => !!window.star?.testOnly), true)
  await p.goto(await startServer(h))
  await click(p, '申请连接')
  await click(h, '允许本次连接')
  await waitMedia(p, 10)
  await click(p, '会话工具')
  await button(p, '最小化星渡窗口').waitFor()
  await screenshot(p, 'desk-tools')
  for (const action of ['最小化星渡窗口', '还原星渡窗口', '最大化星渡窗口']) {
    await click(p, action)
    await check(action + ' · 模拟完成')
    await delay(260)
  }
  report.windows = 3
  assert.equal(await tool({ tool: 'maximize', epoch: 0 }), 'unavailable')
  assert.equal(await tool({ tool: 'restore', id: 'old-session' }), 'unavailable')
  assert.equal(await tool({ tool: 'restart', stage: 'commit' }), 'unavailable')
  assert.equal(await tool({ tool: 'close' }), 'unavailable')
  report.exactScope = true
  await click(p, '申请隐私屏 · 5 分钟')
  await button(h, '在本机审核').waitFor()
  assert.equal(await state(), 'off')
  await screenshot(h, 'desk-local-review')
  await click(h, '在本机审核')
  await check('开启隐私屏 · 模拟完成')
  assert.equal(await state(), 'dark')
  await click(h, '暂停')
  await eventually(async () => (await state()) === 'off', 'privacy removed on pause')
  await p.locator('.desk-tools').waitFor({ state: 'detached' })
  await click(h, '继续')
  await waitMedia(p, 8)
  await button(p, '申请重启电脑').waitFor()
  report.privacyRestored = true
  await delay(10100)
  await click(p, '申请重启电脑')
  await click(p, '发送重启申请')
  await click(h, '拒绝申请')
  await check('重启电脑 · 已取消')
  report.declined = true
  await delay(10100)
  await click(p, '申请重启电脑')
  await click(p, '发送重启申请')
  await click(h, '在本机审核')
  const commit = button(p, '确认重启')
  await commit.waitFor()
  assert.ok(await commit.isDisabled())
  await click(p, '取消操作')
  await h.locator('.desk-review').waitFor({ state: 'detached' })
  report.viewerCancelled = true
  await delay(10100)
  await click(p, '申请重启电脑')
  await click(p, '发送重启申请')
  await click(h, '在本机审核')
  await commit.waitFor()
  assert.ok(await commit.isDisabled())
  await screenshot(p, 'desk-review')
  const started = Date.now()
  await eventually(async () => await commit.isEnabled(), 'delayed confirmation', 19000)
  report.waitMs = Date.now() - started
  assert.ok(report.waitMs >= 14400)
  await commit.click()
  await check('重启电脑 · 模拟完成')
  assert.equal(await tool({ tool: 'restart', stage: 'commit' }), 'unavailable')
  report.oneShot = true
  await click(p, '申请重启电脑')
  await click(p, '发送重启申请')
  await click(h, '在本机审核')
  await commit.waitFor()
  await h.getByRole('switch', { name: '键盘和鼠标' }).click()
  await commit.waitFor({ state: 'detached' })
  await h.locator('.desk-review').waitFor({ state: 'detached' })
  assert.equal(await tool({ tool: 'minimize' }), 'unavailable')
  report.revocation = true
  await click(h, '结束会话')
  assert.deepEqual(errors, [])
  report.state = 'passed'
  writeFileSync('test-results/desktop-tools.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  console.log(report)
  await screenshot(h, 'desk-host-error').catch(() => {})
  await screenshot(p, 'desk-phone-error').catch(() => {})
  throw e
} finally {
  await browser.close()
  await host.close()
}
