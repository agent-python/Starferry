import { strict as assert } from 'node:assert'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes, createHash } from 'node:crypto'
import { desktop, startServer, button, click, screenshot } from './harness.mjs'
import { openBrowser, collect, eventually } from './browser.mjs'
const errors = []
const host = await desktop('multi-host', errors),
  h = host.page
const browser = await openBrowser()
const p = await browser.newPage({
  ignoreHTTPSErrors: true,
  viewport: { width: 360, height: 760 },
  hasTouch: true,
  isMobile: true,
  acceptDownloads: true,
})
p.setDefaultTimeout(15000)
collect(p, 'group-receive', errors)
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const files = [
  { name: '会议资料.bin', buffer: randomBytes(2 * 1024 * 1024 + 211) },
  { name: '会议资料.bin', buffer: randomBytes(1074) },
  { name: '空白文档.txt', buffer: Buffer.alloc(0) },
  { name: '本机配置.ini', buffer: Buffer.from('Starferry fixture') },
]
const list = (page) => page.getByRole('dialog', { name: '批量接收' })
const offer = async (page, file) =>
  page
    .locator('.file-tools input[type=file]')
    .setInputFiles({ ...file, mimeType: 'application/octet-stream' })
const send = async (from, to, items) => {
  const before = await button(to, '接收').count()
  for (const [i, file] of items.entries()) {
    await offer(from, file)
    await eventually(async () => (await button(to, '接收').count()) === before + i + 1, 'offer ' + i)
  }
}
const completed = async (page, n) =>
  eventually(async () => (await button(page, '校验通过').count()) === n, n + ' verified files', 24000)
const directories = () => readdirSync(host.dir).filter((f) => f.startsWith('星渡接收-'))
try {
  await p.addInitScript(() =>
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }),
  )
  await p.goto(await startServer(h))
  await click(p, '文件传输')
  await click(p, '申请连接')
  await click(h, '允许本次连接')
  await p.waitForFunction(() => document.querySelector('.send-file')?.disabled === false)
  await send(p, h, files)
  const group = '批量接收 · 4 项待选'
  await click(h, group)
  const selected = list(h)
  assert.equal(await selected.getByRole('checkbox', { checked: true }).count(), 0)
  assert.ok(await selected.getByRole('checkbox', { name: '接收 本机配置.ini' }).isDisabled())
  await click(selected, '全选可接收项')
  assert.equal(await selected.getByRole('checkbox', { checked: true }).count(), 3)
  await selected.getByText(/保存为 2-会议资料/).waitFor()
  await screenshot(h, 'receive-directory')
  await click(selected, '返回队列')
  assert.deepEqual(directories(), [])
  await click(h, group)
  await click(selected, '全选可接收项')
  await click(selected, '选择目录并接收')
  await completed(h, 3)
  await completed(p, 3)
  assert.equal(await button(h, '接收').count(), 1)
  const folders = directories()
  assert.equal(folders.length, 1)
  const dest = join(host.dir, folders[0])
  const names = ['会议资料.bin', '2-会议资料.bin', '空白文档.txt']
  assert.equal(readdirSync(dest).length, names.length)
  names.forEach((name, i) =>
    assert.equal(digest(readFileSync(join(dest, name))), digest(files[i].buffer)),
  )
  await click(h, '拒绝')
  await send(h, p, files.slice(0, 3))
  await click(p, '批量接收 · 3 项待选')
  const page = list(p)
  await click(page, '全选可接收项')
  assert.ok(await page.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await screenshot(p, 'receive-inbox')
  await click(h.locator('.transfer-card').filter({ hasText: '空白文档.txt' }).first(), '取消传输')
  await page.getByText(/所选文件已变化/).waitFor()
  assert.ok(await button(page, '确认暂存').isDisabled())
  await send(h, p, [{ name: '后续文件.txt', buffer: Buffer.from('later') }])
  assert.equal(await page.getByText('后续文件.txt').count(), 0)
  await click(page, '清空选择')
  await click(page, '全选可接收项')
  await click(page, '确认暂存')
  await completed(p, 5)
  await completed(h, 5)
  assert.equal(await button(p, '接收').count(), 1)
  await click(p, '拒绝')
  const received = []
  for (let n = 0; n < 2; n++) {
    const [file] = await Promise.all([
      p.waitForEvent('download'),
      button(p, '保存到设备').first().click(),
    ])
    const slot = names.indexOf(file.suggestedFilename())
    assert.ok(slot === 0 || slot === 1)
    const bytes = readFileSync(await file.path())
    assert.equal(digest(bytes), digest(files[slot].buffer))
    received.push(slot)
    await file.delete()
  }
  assert.deepEqual(received.sort(), [0, 1])
  await click(h, '结束会话')
  assert.deepEqual(errors, [])
  const report = {
    state: 'passed',
    at: new Date(),
    windows: 3,
    web: 2,
    deduped: true,
    zeroByte: true,
    sensitiveExcluded: true,
    staleBlocked: true,
    laterIgnored: true,
    bytesVerified: files[0].buffer.length * 2 + files[1].buffer.length * 2,
  }
  writeFileSync('test-results/group.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  await screenshot(p, 'group-error-mobile').catch(() => {})
  await screenshot(h, 'group-error-host').catch(() => {})
  throw e
} finally {
  await browser.close()
  await host.close()
}
