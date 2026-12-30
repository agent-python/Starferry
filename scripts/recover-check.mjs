import { strict as assert } from 'node:assert'
import { desktop, click, button, startServer, waitMedia, screenshot } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'
const errors = []
const host = await desktop('recover-host', errors)
const h = host.page
const browser = await openBrowser()
const page = await browser.newPage({ ignoreHTTPSErrors: true })
collect(page, 'recovery', errors)
await page.addInitScript(() => {
  window.sessions = 0
  window.WebSocket = class extends WebSocket {
    constructor(...args) {
      super(...args)
      window.link = this
      window.sessions++
      if (window.shortOutage) super.addEventListener('open', () => this.close())
    }
    send(raw) {
      if (!window.shortOutage) super.send(raw)
    }
  }
})
try {
  await page.goto(await startServer(h))
  await click(page, '申请连接')
  await click(h, '允许本次连接')
  await waitMedia(page, 8)
  const before = await h.evaluate(async () => (await window.star.boot()).share.active.id)
  await page.evaluate(() => {
    window.shortOutage = true
    window.link.close()
  })
  await h.getByText('正在恢复原会话').waitFor({ timeout: 7000 })
  await screenshot(page, 'network-loss')
  await h.getByRole('switch', { name: '键盘和鼠标' }).evaluate((el) => el.click())
  await page.waitForFunction(() => window.sessions >= 3)
  await page.evaluate(() => {
    window.shortOutage = false
  })
  await page.getByText('正在恢复原会话').waitFor({ state: 'detached', timeout: 11000 })
  await h.getByText('正在恢复原会话').waitFor({ state: 'detached', timeout: 11000 })
  await waitMedia(page)
  const current = await h.evaluate(async () => (await window.star.boot()).share.active)
  assert.equal(current.id, before)
  assert.equal(current.grants.control, false)
  assert.equal(await button(page, '键盘和鼠标').count(), 0)
  await click(page, '聊天与剪贴板')
  await page.getByLabel('发送消息').fill('原会话已恢复')
  await click(page, '发送')
  await button(h, '聊天与剪贴板').evaluate((el) => el.click())
  await h.getByText('原会话已恢复').waitFor()
  console.log(
    'recovered after',
    await page.evaluate(() => window.sessions),
    'socket attempts, revocation intact',
  )
  await click(page, '结束会话')
  await button(h, '复制邀请链接').waitFor()
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
  await host.close()
}
