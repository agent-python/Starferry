import { makeScratch } from './scratch.mjs'
import { strict as assert } from 'node:assert'
import { join } from 'node:path'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { desktop, startServer, button, click, screenshot } from './harness.mjs'
import { openBrowser, collect, eventually } from './browser.mjs'
const errors = []
const root = join(makeScratch('catalog-data'), '项目资料')
mkdirSync(join(root, '图片'), { recursive: true })
mkdirSync(join(root, '文稿'), { recursive: true })
for (let i = 0; i < 21; i++)
  writeFileSync(join(root, '文稿', '第' + (i + 1) + '章.txt'), '第' + (i + 1) + '章 · 内容')
writeFileSync(join(root, '图片', '附图.bin'), Buffer.alloc(80035, 33))
writeFileSync(join(root, '.env'), 'TEST_FIXTURE_ONLY=1')
const host = await desktop('catalog-host', errors),
  h = host.page
const browser = await openBrowser()
const p = await browser.newPage({
  ignoreHTTPSErrors: true,
  viewport: { width: 412, height: 862 },
  hasTouch: true,
  isMobile: true,
})
p.setDefaultTimeout(10000)
collect(p, 'catalog', errors)
async function publish() {
  const [picker] = await Promise.all([p.waitForEvent('filechooser'), click(p, '发送文件夹')])
  await picker.setFiles(root)
  await p.getByText('准备发送 22 项').waitFor()
  await click(p, '仅共享文件清单')
  await h.getByText('对方共享的文件清单').waitFor()
  assert.equal(await h.locator('.catalog-files label').count(), 22)
  assert.ok(!(await h.locator('.catalog-files').innerText()).includes('.env'))
}
try {
  await p.goto(await startServer(h))
  await click(p, '文件传输')
  await click(p, '申请连接')
  await click(h, '允许本次连接')
  await p.waitForFunction(() => document.querySelector('.send-file')?.disabled === false)
  await publish()
  const search = h.getByPlaceholder('搜索文件名或文件夹')
  await search.fill('文稿/第19章')
  assert.equal(await h.locator('.catalog-files label').count(), 1)
  await h.locator('.catalog-files input').check()
  await click(h, '申请接收 1 项')
  await button(p, '拒绝申请').waitFor()
  assert.equal(await h.locator('.transfer-card').count(), 0)
  await click(p, '拒绝申请')
  await search.fill('图片/')
  await h.locator('.catalog-files input').check()
  await search.fill('第20章')
  await h.locator('.catalog-files input').check()
  await search.fill('')
  await screenshot(h, 'catalog')
  await click(h, '申请接收 2 项')
  await button(p, '确认发送 2 项').waitFor()
  await screenshot(p, 'catalog-confirm')
  await click(p, '确认发送 2 项')
  for (let i = 0; i < 2; i++) {
    await button(h, '接收')
      .first()
      .evaluate((el) => el.click())
    await eventually(
      () =>
        button(h, '校验通过')
          .count()
          .then((n) => n >= i + 1),
      'selection ' + i,
    )
  }
  assert.deepEqual(readFileSync(join(host.dir, '附图.bin')), Buffer.alloc(80035, 33))
  assert.equal(readFileSync(join(host.dir, '第20章.txt'), 'utf8'), '第20章 · 内容')
  assert.equal(existsSync(join(host.dir, '第19章.txt')), false)
  assert.equal(existsSync(join(host.dir, '.env')), false)
  await click(p, '撤回清单')
  await h.locator('.catalog-files').waitFor({ state: 'detached' })
  await publish()
  await click(h, '暂停')
  await h.locator('.catalog-box').waitFor({ state: 'detached' })
  await click(h, '继续')
  await p.getByText(/会话已暂停/).waitFor({ state: 'detached' })
  assert.equal(await p.locator('.catalog-box').count(), 0)
  assert.equal(await h.locator('.catalog-box').count(), 0)
  await click(p, '结束会话')
  assert.deepEqual(errors, [])
  const report = {
    state: 'passed',
    at: new Date().toISOString(),
    listed: 22,
    excluded: 1,
    declined: 1,
    transferred: 2,
    verified: true,
    withdraw: true,
    pausedCleared: true,
  }
  writeFileSync('test-results/catalog.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  await screenshot(p, 'catalog-error').catch(() => {})
  await screenshot(h, 'catalog-host-error').catch(() => {})
  console.log((await p.locator('body').innerText()).slice(-260))
  throw e
} finally {
  await browser.close()
  await host.close()
}
