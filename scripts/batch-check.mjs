import { strict as assert } from 'node:assert'
import { join, resolve } from 'node:path'
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { randomBytes, createHash } from 'node:crypto'
import { unzipSync } from 'fflate'
import { desktop, startServer, button, click, screenshot } from './harness.mjs'
import { openBrowser, collect, eventually } from './browser.mjs'
const errors = []
const folder = join(mkdtempSync(resolve('.scratch', 'batch-fixture-')), '会议资料')
mkdirSync(join(folder, '插图'), { recursive: true })
const data = randomBytes(1024 * 1024 * 4 + 33)
writeFileSync(join(folder, '插图', '帧 01.bin'), data)
writeFileSync(join(folder, '纪要.txt'), '项目交流🌏')
writeFileSync(join(folder, '空文件.txt'), '')
writeFileSync(join(folder, '.env'), 'FAKE_SAMPLE_ONLY=1')
const host = await desktop('batch-host', errors)
const h = host.page
const browser = await openBrowser()
const p = await browser.newPage({
  ignoreHTTPSErrors: true,
  viewport: { width: 412, height: 868 },
  isMobile: true,
  hasTouch: true,
})
p.setDefaultTimeout(15000)
collect(p, 'batch', errors)
const digest = (data) => createHash('sha256').update(data).digest('hex')
try {
  await p.goto(await startServer(h))
  await click(p, '文件传输')
  await click(p, '申请连接')
  await click(h, '允许本次连接')
  await p.waitForFunction(() => document.querySelector('.send-file')?.disabled === false)
  const [picker] = await Promise.all([p.waitForEvent('filechooser'), click(p, '发送文件夹')])
  await picker.setFiles(folder)
  const modal = p.getByRole('dialog', { name: '发送文件夹' })
  await modal.waitFor()
  await modal.getByText('准备发送 3 项').waitFor()
  assert.equal(
    await modal.getByRole('switch', { name: '包含敏感文件' }).getAttribute('aria-checked'),
    'false',
  )
  assert.equal(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth + 2), true)
  await screenshot(p, 'batch-folder')
  await click(p, '合成 ZIP 发送')
  await h.getByText('会议资料.zip', { exact: true }).waitFor()
  await click(h, '接收')
  await h.getByText('校验通过', { exact: true }).waitFor({ timeout: 25000 })
  const zip = readFileSync(join(host.dir, '会议资料.zip'))
  const unpacked = unzipSync(zip)
  assert.deepEqual(
    Object.keys(unpacked).sort(),
    ['会议资料/插图/帧 01.bin', '会议资料/纪要.txt', '会议资料/空文件.txt'].sort(),
  )
  assert.equal(digest(unpacked['会议资料/插图/帧 01.bin']), digest(data))
  assert.equal(new TextDecoder().decode(unpacked['会议资料/纪要.txt']), '项目交流🌏')
  assert.equal(unpacked['会议资料/空文件.txt'].length, 0)
  console.log('Folder integrity and sensitive exclusion passed')
  const list = Array.from({ length: 12 }, (_, i) => ({
    name: 'day-' + i + '.dat',
    buffer: randomBytes(32768 + i),
    mimeType: 'application/octet-stream',
  }))
  await p.locator('input[type=file]').setInputFiles(list)
  await click(p, '逐个发送')
  await p.getByText(/另有 8 项排队中/).waitFor()
  await click(h, '暂停')
  await p.getByText(/会话已暂停/).waitFor()
  assert.equal(await button(h, '接收').first().isDisabled(), true)
  await click(h, '继续')
  for (let i = 0; i < list.length; i++) {
    await button(h, '接收')
      .first()
      .evaluate((el) => el.click())
    await eventually(
      () =>
        h
          .getByText('校验通过', { exact: true })
          .count()
          .then((n) => n >= i + 2),
      'file ' + i,
    )
  }
  await eventually(
    () =>
      p
        .getByText('校验通过', { exact: true })
        .count()
        .then((n) => n === list.length + 1),
    'all files',
  )
  for (const file of list) assert.deepEqual(readFileSync(join(host.dir, file.name)), file.buffer)
  await click(p, '结束会话')
  await button(h, '复制邀请链接').waitFor()
  assert.deepEqual(errors, [])
  const report = {
    state: 'passed',
    at: new Date(),
    folderFiles: 3,
    excluded: 1,
    bytes: zip.length,
    queued: list.length,
    sessionPause: true,
  }
  writeFileSync('test-results/batch.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  await screenshot(p, 'batch-error').catch(() => {})
  await screenshot(h, 'batch-error-host').catch(() => {})
  throw e
} finally {
  await browser.close()
  await host.close()
}
