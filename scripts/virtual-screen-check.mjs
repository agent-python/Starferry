import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { desktop, click, button, startServer, waitMedia, screenshot } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'

const errors = []
const host = await desktop('virtual-host', errors)
const h = host.page
const browser = await openBrowser()
const p = await browser.newPage({
  viewport: { width: 400, height: 810 },
  isMobile: true,
  hasTouch: true,
  ignoreHTTPSErrors: true,
})
collect(p, 'virtual', errors)
p.setDefaultTimeout(12000)
const report = {
  at: new Date(),
  scope: 'isolated test host + synthetic two-screen inventory, loopback only',
}
try {
  const displays = await h.evaluate(async () => {
    if (!window.star.testOnly) throw Error('Simulation required')
    return window.star.screenInfo()
  })
  assert.equal(displays.length, 2)
  assert.equal(displays[1].pathType, 'virtual')
  await click(h, '虚拟屏与本机显示器')
  await h.locator('.virtual-guide li').filter({ hasText: '1440 × 900' }).waitFor()
  await click(h, '重新检测')
  await screenshot(h, 'virtual-screens')
  await click(h, '完成')
  await p.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args)
        this.addEventListener('message', (e) => {
          if (typeof e.data === 'string' && e.data.startsWith('{')) {
            const msg = JSON.parse(e.data)
            if (msg.type === 'start')
              window.shared = msg.info.displays.map(({ id, pathType, width, height }) => ({
                id,
                pathType,
                width,
                height,
              }))
          }
        })
      }
    }
  })
  await p.goto(await startServer(h))
  await click(p, '申请连接')
  const all = h.getByRole('switch', { name: '允许切屏' })
  await all.click()
  assert.ok(await all.isChecked())
  await click(h, '仅共享虚拟屏')
  assert.ok(!(await all.isChecked()))
  assert.equal(await h.getByLabel('选择共享来源').inputValue(), 'test-2')
  assert.equal(await h.getByRole('switch', { name: '允许合并预览' }).count(), 0)
  await screenshot(h, 'virtual-only')
  await click(h, '允许本次连接')
  await waitMedia(p, 8)
  report.received = await p.evaluate(() => window.shared)
  assert.deepEqual(report.received, [{ id: 'test-2', pathType: 'virtual', width: 1440, height: 900 }])
  await click(p, '画面与声音')
  assert.equal(await p.getByLabel('切换显示器').count(), 0)
  await p.locator('.screen-facts').getByText('对方虚拟屏').waitFor()
  await p.locator('.screen-facts').getByText('1440 × 900 · 60 Hz').waitFor()
  await screenshot(p, 'virtual-phone')
  await click(p, '收起面板')
  await p.locator('.stage.interactive').waitFor()
  report.video = await p
    .locator('video')
    .first()
    .evaluate((v) => [v.videoWidth, v.videoHeight])
  assert.deepEqual(report.video, [1440, 900])
  await host.instance.evaluate(({ screen }) => screen.emit('display-removed', {}, { id: 321 }))
  await button(h, '复制邀请链接').waitFor()
  await p.locator('.session').waitFor({ state: 'detached' })
  report.fallbackToOtherScreen = false
  assert.deepEqual(errors, [])
  report.state = 'passed'
  writeFileSync('test-results/virtual-screen.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  await screenshot(p, 'virtual-phone-error').catch(() => {})
  await screenshot(h, 'virtual-host-error').catch(() => {})
  console.log(report)
  throw e
} finally {
  await browser.close()
  await host.close()
}
