import { strict as assert } from 'node:assert'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { desktop, screenshot, startServer, waitMedia, invitation, button, click } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'
const errors = []
const host = await desktop('host', errors)
const h = host.page
const browser = await openBrowser()
const context = await browser.newContext({
  viewport: { width: 393, height: 852 },
  hasTouch: true,
  isMobile: true,
  ignoreHTTPSErrors: true,
  acceptDownloads: true,
})
const phone = await context.newPage()
phone.setDefaultTimeout(10000)
collect(phone, 'mobile', errors)
const results = []
const pass = (label) => {
  console.log('✓', label)
  results.push({ label, time: new Date().toISOString() })
}
const readyPhone = async (name = '手机测试') => {
  await phone.goto(await invitation(h))
  await phone.waitForFunction(() => location.hash.length === 0)
  await phone.getByPlaceholder('输入用于本机确认的名称').fill(name)
}
const permit = async (page, kind) => {
  const c = page.getByRole('checkbox', { name: kind, exact: true })
  if (!(await c.isChecked())) await c.check()
}
const allow = async () => {
  await click(h, '允许本次连接')
  await h.locator('.session-head').waitFor()
}
const noOverflow = async (page, selector) => {
  const dims = await page.locator(selector).evaluate((e) => [e.clientWidth, e.scrollWidth])
  assert.ok(dims[0] >= dims[1] - 1, selector + ' overflow ' + dims.join('/'))
}
const digest = (buf) => createHash('sha256').update(buf).digest('hex')
let guest
try {
  const originalLink = await startServer(h)
  await readyPhone()
  await screenshot(phone, 'mobile-join')
  await noOverflow(phone, '.join-content')
  const response = await context.request.get(new URL(await invitation(h)).origin + '/healthz')
  assert.equal(await response.text(), 'starferry/1')
  assert.match(response.headers()['content-security-policy'], /frame-ancestors 'none'/)
  pass('loopback HTTPS and mobile invite')
  await click(phone, '申请连接')
  await h.getByRole('dialog', { name: '有人请求连接本机' }).waitFor()
  await screenshot(h, 'request')
  await click(h, '拒绝')
  await button(phone, '申请连接').waitFor()
  assert.equal(await phone.getByPlaceholder('8 位临时验证码').inputValue(), '')
  await phone.goto(originalLink)
  await phone.getByText('已载入一次性邀请', { exact: false }).waitFor()
  await click(phone, '申请连接')
  await phone.locator('.toast').filter({ hasText: '验证码无效' }).waitFor()
  pass('explicit rejection and single-use invitation')
  await readyPhone()
  await click(phone, '申请连接')
  await permit(h, '收发文件')
  await permit(h, '交换剪贴板')
  await permit(h, '截图与录制')
  await h.getByRole('switch', { name: '允许切屏' }).click()
  await allow()
  await waitMedia(phone)
  await phone.waitForFunction(() => document.querySelector('video').videoWidth >= 1000, null, {
    timeout: 18000,
  })
  pass('desktop host and mobile WebRTC with synthetic input')
  await screenshot(h, 'host-active')
  await screenshot(phone, 'mobile-control')
  await noOverflow(phone, '.session-head')
  await click(phone, '画面与声音')
  await phone.getByLabel('切换显示器').selectOption('test-2')
  await phone.waitForFunction(() => document.querySelector('video').videoWidth === 1440, null, {
    timeout: 15000,
  })
  await click(phone, '省流')
  await phone.waitForFunction(() => document.querySelector('video').videoHeight <= 720)
  await click(phone, '收起面板')
  pass('display switch and stream configuration')
  await click(phone, '按键映射')
  await phone.getByRole('switch', { name: '屏幕按键' }).click()
  await click(phone, '收起面板')
  await phone.setViewportSize({ width: 852, height: 393 })
  await phone.getByRole('button', { name: '跳跃', exact: true }).tap()
  await screenshot(phone, 'mobile-game')
  await click(phone, '聊天与剪贴板')
  await phone.getByLabel('发送消息').fill('移动端发送的消息')
  await click(phone, '发送')
  await click(h, '聊天与剪贴板')
  await h.locator('.bubble').filter({ hasText: '移动端发送的消息' }).waitFor()
  await click(h, '交换剪贴板')
  await h.getByLabel('剪贴板内容').fill('Clipboard 中文 123')
  await click(h, '发送')
  await phone.locator('.bubble').filter({ hasText: 'Clipboard 中文 123' }).waitFor()
  pass('touch overlay, chat and manual clipboard')
  await click(h, '收起面板')
  await click(phone, '收起面板')
  await click(phone, '屏幕标注')
  const box = await phone.locator('.video-frame').boundingBox()
  await phone.mouse.move(box.x + 100, box.y + 100)
  await phone.mouse.down()
  await phone.mouse.move(box.x + 200, box.y + 135, { steps: 6 })
  await phone.mouse.up()
  await h.locator('.ink polyline').waitFor({ state: 'attached' })
  await click(phone, '清除标注')
  await h.locator('.ink polyline').waitFor({ state: 'detached' })
  await click(phone, '结束标注')
  pass('bidirectional annotation channel')
  await click(h, '暂停')
  await phone.getByText('对方已暂停共享').waitFor()
  await click(h, '继续')
  await waitMedia(phone, 15)
  await click(h, '会话权限')
  await h.getByRole('switch', { name: '键盘和鼠标' }).click()
  await button(phone, '键盘和鼠标').waitFor({ state: 'detached' })
  await h.getByRole('switch', { name: '键盘和鼠标' }).click()
  await button(phone, '键盘和鼠标').waitFor()
  pass('pause, resume and live permission revocation')
  await click(phone, '文件传输')
  const bytes = randomBytes(3 * 1024 * 1024 + 7)
  const upload = { name: '传输验证.bin', mimeType: 'application/octet-stream', buffer: bytes }
  await phone.locator('input[type=file]').setInputFiles(upload)
  await click(h, '接收')
  await h.getByText('校验通过', { exact: true }).waitFor({ timeout: 30000 })
  assert.equal(digest(readFileSync(join(host.dir, upload.name))), digest(bytes))
  pass('mobile upload to native writer with content verification')
  await click(phone, '结束会话')
  await button(h, '复制邀请链接').waitFor()
  await readyPhone('协助演示')
  await click(phone, '仅观看')
  await click(phone, '申请连接')
  await click(h, '应用窗口 · 仅观看')
  await h.getByRole('checkbox', { name: '便签 · 模拟窗口' }).check()
  await allow()
  await waitMedia(phone)
  assert.equal(await button(phone, '按键映射').count(), 0)
  assert.equal(await button(phone, '键盘和鼠标').count(), 0)
  await click(phone, '结束会话')
  await button(h, '复制邀请链接').waitFor()
  pass('window-only watch session')
  guest = await desktop('guest', errors)
  const g = guest.page
  await g.getByLabel('远程设备地址').fill(await invitation(h))
  await click(g, '文件传输')
  await click(g, '发起连接')
  await allow()
  await button(g, '选择要发送的文件').waitFor()
  await g.waitForFunction(() => !document.querySelector('.send-file')?.disabled)
  assert.equal(await g.locator('video').count(), 0)
  await h
    .locator('input[type=file]')
    .setInputFiles({
      name: '主机发出.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('星渡测试 star'),
    })
  await click(g, '接收')
  await g.getByText('校验通过').waitFor()
  assert.equal(readFileSync(join(guest.dir, '主机发出.txt'), 'utf8'), '星渡测试 star')
  await screenshot(g, 'file-only')
  await click(g, '结束会话')
  await button(h, '复制邀请链接').waitFor()
  pass('desktop-to-desktop certificate pinning and files-only connection')
  await click(h, '关闭共享')
  await button(h, '开启共享').waitFor()
  await click(g, '我的设备')
  assert.ok(await g.locator('.device-tile').count())
  await click(g, '设置')
  await click(g, '安全')
  await click(g, '设置安全码')
  await g.getByPlaceholder('新安全码，6 到 12 位数字').fill('982764')
  await g.getByPlaceholder('再次输入安全码').fill('982764')
  await click(g, '确认')
  await button(g, '更改').waitFor()
  await click(g, '锁定客户端')
  await g.getByPlaceholder('本机安全码').fill('135791')
  await click(g, '解锁')
  await g.getByText('安全码不正确').waitFor()
  await g.getByPlaceholder('本机安全码').fill('982764')
  await click(g, '解锁')
  await button(g, '开启共享').waitFor()
  pass('activity, device persistence and client lock')
  assert.deepEqual(errors, [])
  writeFileSync('test-results/e2e.json', JSON.stringify(results, null, 2))
  console.log('E2E passed', results.length)
} catch (error) {
  console.error('E2E failure after', results.length, 'checks', error)
  for (const [id, p] of [
    ['host', h],
    ['phone', phone],
    ['guest', guest?.page],
  ]) {
    if (!p || p.isClosed()) continue
    await screenshot(p, id + '-error').catch(() => {})
    console.error(
      id,
      (
        await p
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(-650),
    )
  }
  process.exitCode = 1
} finally {
  await guest?.close()
  await browser.close()
  await host.close()
}
