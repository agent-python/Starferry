import { makeScratch } from './scratch.mjs'
import { strict as assert } from 'node:assert'
import { join } from 'node:path'
import { randomBytes, createHash } from 'node:crypto'
import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { desktop, startServer, button, click, screenshot } from './harness.mjs'
import { openBrowser, collect, eventually } from './browser.mjs'
const errors = []
let host = await desktop('resumable', errors)
const dest = host.dir
const browser = await openBrowser()
const page = await browser.newPage({ ignoreHTTPSErrors: true })
collect(page, 'sender', errors)
const mb = Number(process.env.MB || 48)
const data = randomBytes(mb * 1024 ** 2 + 311)
const filename = 'resume-' + mb + '.bin'
const path = join(makeScratch('resume-input'), filename)
writeFileSync(path, data)
const hash = (buf) => createHash('sha256').update(buf).digest('hex')
const connect = async () => {
  const url = await startServer(host.page)
  await page.goto('about:blank')
  await page.goto(url)
  await click(page, '文件传输')
  await click(page, '申请连接')
  await click(host.page, '允许本次连接')
  await page.waitForFunction(
    () => document.querySelector('.send-file') && !document.querySelector('.send-file').disabled,
    null,
    { timeout: 15000 },
  )
  await page.locator('input[type=file]').setInputFiles(path)
  await click(host.page, '接收')
}
try {
  await connect()
  await page.waitForFunction(
    () => parseFloat(document.querySelector('.progress div')?.style.getPropertyValue('--progress')) > 4,
  )
  await click(page, '暂停传输')
  await page.getByText(/已暂停 ·/).waitFor()
  await page.reload()
  await button(host.page, '复制邀请链接').waitFor({ timeout: 15000 })
  await eventually(
    () => host.page.evaluate(async () => (await window.star.transferCache()).bytes > 0),
    'saved partial file',
  )
  const saved = await host.page.evaluate(() => window.star.transferCache())
  assert.ok(saved.bytes > 0 && saved.bytes < data.length)
  assert.equal(existsSync(join(dest, filename)), false)
  console.log('interrupted', saved)
  await host.close()
  host = await desktop('resumed', errors, dest)
  await connect()
  await page.getByText(/已从 .* 继续传输/).waitFor({ timeout: 20000 })
  const begin = Date.now()
  await page.getByText('校验通过', { exact: true }).waitFor({ timeout: 180000 })
  const elapsed = Date.now() - begin
  assert.equal(hash(readFileSync(join(dest, filename))), hash(data))
  assert.deepEqual(await host.page.evaluate(() => window.star.transferCache()), { count: 0, bytes: 0 })
  await screenshot(page, 'resumed')
  const entry = {
    length: data.length,
    checkpoint: saved.bytes,
    remaining: data.length - saved.bytes,
    elapsedMs: elapsed,
    digest: hash(data),
    passed: !errors.length,
  }
  console.log('resume after app restart', entry)
  writeFileSync('test-results/resume-' + mb + '.json', JSON.stringify(entry, null, 2))
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
  await host.close()
}
