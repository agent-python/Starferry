import { strict as assert } from 'node:assert'
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { desktop, startServer, button, click, screenshot } from './harness.mjs'
import { openBrowser, collect, eventually } from './browser.mjs'

const errors = []
const host = await desktop('inbox-host', errors),
  h = host.page
const browser = await openBrowser()
const p = await browser.newPage({
  ignoreHTTPSErrors: true,
  viewport: { width: 360, height: 780 },
  hasTouch: true,
  isMobile: true,
  acceptDownloads: true,
})
p.setDefaultTimeout(15000)
collect(p, 'inbox', errors)
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const offer = async (name, buffer, option = '接收') => {
  await h
    .locator('.file-tools input[type=file]')
    .setInputFiles({ name, buffer, mimeType: 'application/octet-stream' })
  const row = p.locator('.transfer-card').filter({ hasText: name })
  await row.waitFor()
  if (option === '接收') await row.getByText(/暂存在本页/).waitFor()
  await click(row, option)
  await button(row, '保存到设备').waitFor()
  return row
}
const get = async (scope, file, name, buttonName = '保存到设备') => {
  const [download] = await Promise.all([p.waitForEvent('download'), click(scope, buttonName)])
  assert.equal(download.suggestedFilename(), name)
  assert.equal(await download.failure(), null)
  const bytes = readFileSync(await download.path())
  assert.equal(bytes.length, file.length)
  assert.equal(digest(bytes), digest(file))
  await download.delete()
}
try {
  const url = await startServer(h)
  await p.addInitScript(() =>
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }),
  )
  await p.goto(url)
  await click(p, '文件传输')
  await click(p, '申请连接')
  await click(h, '允许本次连接')
  await p.waitForFunction(() => document.querySelector('.send-file')?.disabled === false)
  const original = randomBytes(1024 * 1024 + 367)
  const sample = '交接记录🌐.bin'
  const first = await offer(sample, original)
  await get(first, original, sample)
  await button(first, '再次保存').waitFor()
  await p.evaluate(() =>
    Object.defineProperty(window, 'showSaveFilePicker', {
      value: async () => {
        throw Error('Native picker was not requested')
      },
      configurable: true,
    }),
  )
  const blank = '空白文件.txt'
  const second = await offer(blank, Buffer.alloc(0), '暂存到网页')
  await p.locator('.web-inbox').click()
  const dialog = p.getByRole('dialog', { name: '本页暂存' })
  await dialog.waitFor()
  const item = dialog.locator('.inbox-item').filter({ hasText: blank })
  await click(item, '移除')
  await p.getByText(/还没有点过保存/).waitFor()
  await click(p, '取消')
  await get(item, Buffer.alloc(0), blank)
  await click(item, '移除')
  await click(p, '确认移除')
  await click(dialog, '关闭对话框')
  await second.getByText('暂存已移除').waitFor()
  const another = randomBytes(49153)
  const risk = '安装程序样本.exe'
  await offer(risk, another, '暂存到网页')
  await eventually(
    () =>
      button(h, '校验通过')
        .count()
        .then((n) => n === 3),
    'three completed transfers',
  )
  await click(h, '结束会话')
  await button(p, '申请连接').waitFor()
  await p.locator('.web-inbox').click()
  await dialog.waitFor()
  assert.equal(await dialog.locator('.inbox-item').count(), 2)
  await dialog.getByText(/此文件可能执行程序/).waitFor()
  for (const width of [320, 360, 430, 820]) {
    await p.setViewportSize({ width, height: 810 })
    assert.equal(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true)
    if (width === 430) await screenshot(p, 'inbox-recovered')
  }
  await get(dialog.locator('.inbox-item').filter({ hasText: sample }), original, sample, '再次保存')
  await get(dialog.locator('.inbox-item').filter({ hasText: risk }), another, risk)
  await click(dialog, '清空暂存')
  await p.getByText(/选中的 2 个文件/).waitFor()
  await click(p, '确认移除')
  await p.locator('.web-inbox').waitFor({ state: 'detached' })
  assert.deepEqual(errors, [])
  const report = {
    state: 'passed',
    at: new Date(),
    testedWidths: [320, 360, 430, 820],
    accepted: 3,
    downloaded: 4,
    afterPeerLeft: 2,
    bytes: original.length + another.length,
    zeroByte: true,
    verified: true,
    clear: true,
  }
  writeFileSync('test-results/inbox.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  await screenshot(p, 'inbox-error').catch(() => {})
  await screenshot(h, 'inbox-host-error').catch(() => {})
  console.log((await p.locator('body').innerText()).slice(-380))
  throw e
} finally {
  await browser.close()
  await host.close()
}
