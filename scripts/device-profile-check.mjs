import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { desktop, button, click, screenshot, startServer, waitMedia } from './harness.mjs'
import { eventually } from './browser.mjs'
const errors = []
const host = await desktop('profile-host', errors),
  h = host.page
let viewer = await desktop('profile-viewer', errors),
  p = viewer.page
const store = () => p.evaluate(() => window.star.boot())
const entry = async () => (await store()).book?.devices[0]
const title = '设计工作站'
const request = async (multiple = false) => {
  await click(p, '连接 ' + title)
  const options = p.getByRole('dialog', { name: title })
  assert.equal(await button(options, '仅观看').getAttribute('aria-pressed'), 'true')
  await click(options, '发起连接')
  const pin = await h.evaluate(async () => (await window.star.boot()).share.pin)
  await p.getByPlaceholder('输入对方的 8 位验证码').fill(pin)
  await click(p, '申请仅观看')
  const source = h.getByLabel('选择共享来源')
  await source.selectOption('test-1')
  const allow = h.getByRole('switch', { name: '允许切屏' })
  if ((await allow.isChecked()) !== multiple) await allow.click()
  await click(h, '允许本次连接')
  await waitMedia(p, 4)
  await click(p, '画面与声音')
}
try {
  const link = await startServer(h)
  const inherit = (await store()).settings
  await click(p, '我的设备')
  await click(p, '添加设备')
  const modal = p.getByRole('dialog', { name: '添加设备' })
  await modal.getByPlaceholder('例如，家里的电脑').fill(title)
  await modal.getByPlaceholder('IP 地址、邀请链接或设备码').fill(link)
  await modal.getByRole('switch', { name: '使用独立连接设置' }).click()
  await click(modal, '仅观看')
  await modal.getByText('画质与输入偏好', { exact: true }).click()
  await click(modal, '省流')
  await modal.getByLabel('偏好视频编码').selectOption('VP8')
  await modal.getByLabel('播放缓冲').selectOption('75')
  await modal.getByLabel('画面适配').selectOption('cover')
  await modal.getByRole('switch', { name: '播放远端声音' }).click()
  await modal.getByRole('switch', { name: '弱网保护', exact: true }).click()
  assert.ok(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await screenshot(p, 'device-preferences')
  await click(modal, '保存设备')
  await eventually(async () => !!(await entry())?.profile, 'preference persisted')
  const initial = (await entry()).profile
  assert.equal(initial.mode, 'watch')
  assert.equal(initial.quality.height, 720)
  assert.equal(initial.computerSound, false)
  assert.equal(initial.codec, 'VP8')
  assert.equal(initial.playout, 75)
  await request(true)
  await p.getByLabel('切换显示器').selectOption('test-2')
  await p.locator('.screen-facts').getByText('对方虚拟屏').waitFor()
  await p.waitForFunction(() => document.querySelector('video')?.videoHeight > 0)
  assert.equal(await p.getByLabel('分辨率上限').inputValue(), '720')
  assert.equal(await button(p, '铺满').getAttribute('aria-pressed'), 'true')
  assert.equal(await p.getByRole('switch', { name: '弱网保护' }).getAttribute('aria-checked'), 'false')
  assert.ok(await button(p, '打开声音').count())
  assert.equal(await p.getByLabel('播放缓冲').inputValue(), '75')
  await p.getByLabel('播放缓冲').selectOption('0')
  await click(p, '办公')
  await click(p, '完整显示')
  await click(p, '放大')
  await click(p, '仅为这台设备保存')
  await eventually(
    async () => (await entry())?.profile?.quality.height === 1440,
    'session preference saved',
  )
  await click(p, '结束会话')
  await button(h, '复制邀请链接').waitFor()
  const data = viewer.dir
  await viewer.close()
  viewer = await desktop('profile-viewer', errors, data)
  p = viewer.page
  const revised = (await entry()).profile
  assert.equal(revised.quality.height, 1440)
  assert.equal(revised.mode, 'watch')
  assert.equal(revised.fit, 'contain')
  assert.deepEqual(revised.screen, { id: 'test-2', width: 1440, height: 900, zoom: 1.25 })
  assert.equal(revised.codec, 'VP8')
  assert.equal(revised.playout, 0)
  assert.deepEqual((await store()).settings, inherit)
  await click(p, '我的设备')
  await request(true)
  await p.locator('.screen-facts').getByText('对方虚拟屏').waitFor()
  await p.locator('.zoom-line').filter({ hasText: '125%' }).waitFor()
  assert.equal(await p.getByLabel('切换显示器').inputValue(), 'test-2')
  assert.equal(await p.getByLabel('分辨率上限').inputValue(), '1440')
  assert.equal(await p.getByLabel('播放缓冲').inputValue(), '0')
  assert.equal(await button(p, '完整显示').getAttribute('aria-pressed'), 'true')
  await click(p, '结束会话')
  await button(h, '复制邀请链接').waitFor()
  // The same favorite must not enlarge the host's new scope of approval.
  await request(false)
  await p.locator('.screen-facts').getByText('对方屏幕').waitFor()
  assert.equal(await p.getByLabel('切换显示器').count(), 0)
  await p.locator('.zoom-line').filter({ hasText: '100%' }).waitFor()
  assert.equal((await entry()).profile.screen.id, 'test-2')
  await click(p, '下次恢复默认设置')
  await eventually(async () => !(await entry())?.profile, 'profile reset')
  await click(p, '结束会话')
  await button(h, '复制邀请链接').waitFor()
  assert.deepEqual((await store()).settings, inherit)
  assert.deepEqual(errors, [])
  const report = {
    state: 'passed',
    at: new Date(),
    restarted: true,
    savedDuringSession: true,
    resumedProfile: true,
    allowedMonitorAndZoom: true,
    restrictedToNewApproval: true,
    reset: true,
    globalUnchanged: true,
  }
  writeFileSync('test-results/device-profile.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  await screenshot(p, 'device-profile-error').catch(() => {})
  console.log((await p.locator('body').innerText()).slice(-230))
  throw e
} finally {
  await viewer.close()
  await host.close()
}
