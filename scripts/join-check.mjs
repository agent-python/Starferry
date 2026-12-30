import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import QRCode from 'qrcode'
import { desktop, startServer, invitation, click, button, waitMedia, screenshot } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'
const errors = [],
  external = []
const host = await desktop('rejoin', errors),
  h = host.page
const browser = await openBrowser()
const phone = await browser.newPage({
  viewport: { width: 360, height: 740 },
  isMobile: true,
  hasTouch: true,
  ignoreHTTPSErrors: true,
})
phone.setDefaultTimeout(10000)
collect(phone, 'join', errors)
const idle = () =>
  h.evaluate(
    async () => !(await window.star.boot()).share.pending && !(await window.star.boot()).share.active,
  )
try {
  const link = await startServer(h)
  const origin = new URL(link).origin
  await phone.route('**/*', (r) => {
    if (
      r
        .request()
        .url()
        .startsWith(origin + '/')
    )
      return r.continue()
    external.push(new URL(r.request().url()).origin)
    return r.abort()
  })
  await phone.goto(origin)
  await phone.getByPlaceholder('输入用于本机确认的名称').fill('家中平板')
  await click(phone, '使用新邀请')
  const input = phone.getByPlaceholder('粘贴完整邀请链接')
  await input.fill(link.replace(origin, 'https://another.example.test'))
  await click(phone, '载入邀请')
  await phone.getByRole('alert').filter({ hasText: '邀请属于其他服务' }).waitFor()
  assert.equal(await idle(), true)
  await input.fill(link)
  await input.press('Enter')
  await button(phone, '手动填写').waitFor()
  assert.equal(await idle(), true)
  await click(phone, '申请连接')
  await click(h, '拒绝')
  await button(phone, '使用新邀请').waitFor()
  const code = phone.getByPlaceholder('8 位临时验证码')
  assert.equal(await code.inputValue(), '')
  const id = await phone.getByPlaceholder('9 位设备码').inputValue()
  assert.match(id, /^\d{9}$/)
  const second = await invitation(h)
  await click(phone, '使用新邀请')
  await phone
    .getByLabel('邀请二维码图片')
    .setInputFiles({
      name: 'invite.png',
      mimeType: 'image/png',
      buffer: await QRCode.toBuffer(second, { width: 640 }),
    })
  await button(phone, '手动填写').waitFor()
  assert.equal(await idle(), true)
  assert.equal(await phone.evaluate(() => location.hash), '')
  await click(phone, '仅观看')
  await click(phone, '申请连接')
  await click(h, '允许本次连接')
  await waitMedia(phone)
  await click(h, '结束会话')
  await button(phone, '使用新邀请').waitFor()
  assert.equal(await code.inputValue(), '')
  assert.equal(await phone.getByPlaceholder('输入用于本机确认的名称').inputValue(), '家中平板')
  for (const url of [link, second]) {
    const key = new URLSearchParams(new URL(url).hash.slice(1)).get('key')
    assert.equal(
      await phone.evaluate(
        (key) => JSON.stringify(localStorage).includes(key) || document.body.innerText.includes(key),
        key,
      ),
      false,
    )
  }
  assert.deepEqual(external, [])
  assert.deepEqual(errors, [])
  await screenshot(phone, 'join-manual')
  const report = {
    state: 'passed',
    at: new Date(),
    pasteSameOrigin: true,
    foreignRefused: true,
    qrLocalOnly: true,
    noAutoJoin: true,
    noTokenStored: true,
    clearedOnDenyAndEnd: true,
  }
  writeFileSync('test-results/join.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  await screenshot(phone, 'join-error').catch(() => {})
  throw e
} finally {
  await browser.close()
  await host.close()
}
