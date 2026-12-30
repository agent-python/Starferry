import { strict as assert } from 'node:assert'
import { join } from 'node:path'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { desktop, click, button, screenshot } from './harness.mjs'
import { eventually } from './browser.mjs'

const errors = []
let app = await desktop('book', errors)
let page = app.page
const dir = app.dir
const alias = '合成测试设备-' + randomBytes(4).toString('hex')
const stored = () => page.evaluate(async () => (await window.star.boot()).book)
const pin = '17340286'
try {
  await click(page, '我的设备')
  await click(page, '发现附近设备')
  await page.getByText(/没有找到设备/).waitFor()
  await click(page, '关闭对话框')
  await click(page, '添加设备')
  const modal = page.getByRole('dialog')
  await modal.getByPlaceholder('例如，家里的电脑').fill(alias)
  await modal
    .getByPlaceholder('IP 地址、邀请链接或设备码')
    .fill('https://127.0.0.1:43826/#id=123456789&key=' + pin + '&fp=' + 'a'.repeat(64))
  await modal.getByPlaceholder('工作、家用、游戏…').fill('演示')
  await click(page, '保存设备')
  await eventually(async () => (await stored())?.devices[0]?.label === alias, 'persisted bookmark')
  const data = readFileSync(join(dir, 'client.bin'))
  assert.equal(data[0], 1)
  assert.ok(!data.includes(Buffer.from(alias)))
  assert.ok(!JSON.stringify(await stored()).includes(pin))
  assert.equal(await page.evaluate(() => localStorage.getItem('star.devices')), null)
  const destination = join(dir, 'book-export.json')
  await app.instance.evaluate(({ session }, path) => {
    session.defaultSession.once('will-download', (_e, item) => item.setSavePath(path))
  }, destination)
  await click(page, '地址簿管理')
  await click(page, '导出地址簿')
  await eventually(
    () => existsSync(destination) && readFileSync(destination).length > 10,
    'native download',
  )
  const backup = JSON.parse(readFileSync(destination, 'utf8'))
  assert.equal(backup.devices[0].label, alias)
  assert.ok(!('fingerprint' in backup.devices[0]))
  await modal
    .locator('input[type=file]')
    .setInputFiles({
      name: '错误.json',
      mimeType: 'application/json',
      buffer: Buffer.from('{"token":"example"}'),
    })
  await page.getByText(/地址簿格式错误/).waitFor()
  backup.devices.push({
    label: '移动工作站',
    origin: 'https://127.0.0.1:50234',
    id: '987654321',
    group: '协作',
    favorite: false,
  })
  await modal
    .locator('input[type=file]')
    .setInputFiles({
      name: '恢复.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(backup)),
    })
  await page.getByText('可新增 1 台 · 已跳过 1 台').waitFor()
  await click(page, '确认导入')
  await eventually(async () => (await stored())?.devices.length === 2, 'two records')
  await app.instance.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(880, 610))
  await page.waitForFunction(() => window.innerWidth <= 890)
  await screenshot(page, 'book-small')
  assert.ok(await page.locator('.toolbar').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await page.evaluate(() => window.star.changeLock('', '634021'))
  await page.evaluate(() => window.star.lock())
  await page.getByPlaceholder('本机安全码').waitFor()
  assert.equal(await stored(), undefined)
  await app.close()
  app = await desktop('book-reopened', errors, dir)
  page = app.page
  assert.equal(await stored(), undefined)
  await page.getByPlaceholder('本机安全码').fill('634021')
  await click(page, '解锁')
  await click(page, '我的设备')
  await button(page, '连接 ' + alias).waitFor()
  const restored = await stored()
  assert.equal(restored.devices.length, 2)
  assert.equal(restored.devices.find((d) => d.label === alias).fingerprint, 'a'.repeat(64))
  assert.equal(restored.devices.find((d) => d.label === '移动工作站').fingerprint, '')
  assert.deepEqual(errors, [])
  const report = {
    at: new Date(),
    state: 'passed',
    devices: 2,
    encrypted: true,
    lockedOnRestart: true,
    originTrustNotTransferred: true,
  }
  writeFileSync('test-results/book.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  await screenshot(page, 'book-error').catch(() => {})
  throw e
} finally {
  await app.close()
}
