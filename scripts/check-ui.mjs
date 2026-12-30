import { desktop, screenshot, click, startServer, waitMedia } from './harness.mjs'
import { strict as assert } from 'node:assert'
const errors = []
const app = await desktop('ui', errors)
const { page } = app
try {
  await screenshot(page, 'home')
  await page.getByText('本机共享', { exact: true }).waitFor()
  assert.equal(await page.locator('.connect-card').count(), 1)
  await click(page, '我的设备')
  await screenshot(page, 'devices')
  await click(page, '设置')
  await screenshot(page, 'settings')
  await click(page, '远程连接')
  await page.locator('.demo-tile').click()
  await waitMedia(page, 18)
  await screenshot(page, 'practice')
  await click(page, '按键映射')
  await page.getByRole('switch', { name: '屏幕按键' }).click()
  await screenshot(page, 'game')
  await click(page, '结束会话')
  await startServer(page)
  await screenshot(page, 'home-ready')
  await click(page, '扫码')
  await page.getByRole('img', { name: '一次性邀请二维码' }).waitFor()
  await screenshot(page, 'invite')
  assert.deepEqual(errors, [])
  console.log('Offline practice, game layout and QR display passed')
} catch (e) {
  await screenshot(page, 'error').catch(() => {})
  console.log(
    await page
      .locator('body')
      .innerText()
      .catch(() => ''),
  )
  throw e
} finally {
  await app.close()
}
