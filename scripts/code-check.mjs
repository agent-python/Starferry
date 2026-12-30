import { strict as assert } from 'node:assert'
import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { desktop, startServer, click, button, screenshot, waitMedia } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'
const errors = []
let host = await desktop('custom-code', errors),
  h = host.page
const browser = await openBrowser()
const p = await browser.newPage({ ignoreHTTPSErrors: true })
p.setDefaultTimeout(10000)
collect(p, 'web-code', errors)
const custom = '56190485',
  local = '87934613'
const go = async () => {
  await click(h, '设置')
  await click(h, '安全')
}
const setCode = async (code, pin) => {
  if (pin) await h.getByPlaceholder('本机安全码').fill(pin)
  await h.getByPlaceholder('8 位自定义验证码').fill(code)
  await h.getByPlaceholder('再次输入自定义验证码').fill(code)
  await click(h, '保存自定义码')
}
const attempt = async () => {
  await p.getByPlaceholder('8 位临时验证码').fill(custom)
  await click(p, '申请连接')
}
try {
  await go()
  await click(h, '设置安全码')
  await h.getByPlaceholder('新安全码，6 到 12 位数字').fill(local)
  await h.getByPlaceholder('再次输入安全码').fill(local)
  await click(h, '确认')
  await h.getByText('已设置安全码', { exact: true }).waitFor()
  await click(h, '设置自定义码')
  await setCode('12345678', local)
  await h.getByRole('alert').filter({ hasText: '请避免' }).waitFor()
  await setCode(local, local)
  await h.getByRole('alert').filter({ hasText: '请勿与本机安全码相同' }).waitFor()
  await setCode(custom, local)
  await button(h, '更改自定义码').waitFor()
  const boot = await h.evaluate(() => window.star.boot())
  assert.equal(boot.customCode, true)
  assert.equal(JSON.stringify(boot).includes(custom), false)
  await assert.rejects(
    h.evaluate(([before, next]) => window.star.changeLock(before, next), [local, custom]),
    /不能与局域网/,
  )
  const dir = host.dir
  assert.equal(readFileSync(join(dir, 'client.bin'))[0], 1)
  await host.close()
  host = await desktop('custom-reopen', errors, dir)
  h = host.page
  await h.getByPlaceholder('本机安全码').fill(local)
  await click(h, '解锁')
  const url = await startServer(h)
  await h.getByText(/已启用，可在安全设置中移除/).waitFor()
  await p.goto(new URL(url).origin)
  await attempt()
  await h.getByText(/对方使用了局域网自定义验证码/).waitFor()
  const state = await h.evaluate(async () => (await window.star.boot()).share)
  assert.equal(state.pending.customCode, true)
  assert.equal(state.active, undefined)
  await click(h, '拒绝')
  await button(p, '申请连接').waitFor()
  await click(h, '刷新验证码和链接')
  await attempt()
  await h.getByText(/对方使用了局域网自定义验证码/).waitFor()
  await click(h, '允许本次连接')
  await waitMedia(p)
  await click(p, '结束会话')
  await click(h, '关闭共享')
  await go()
  await click(h, '移除自定义码')
  await h.getByPlaceholder('本机安全码').fill(local)
  await click(h, '确认移除')
  await button(h, '设置自定义码').waitFor()
  await click(h, '远程连接')
  const fresh = await startServer(h)
  await p.goto(new URL(fresh).origin)
  await attempt()
  await p.locator('.toast').filter({ hasText: '验证码无效' }).waitFor()
  assert.ok(!(await h.evaluate(async () => !!(await window.star.boot()).share.pending)))
  assert.deepEqual(errors, [])
  const result = {
    at: new Date(),
    state: 'passed',
    weakRejected: true,
    separateLock: true,
    encrypted: true,
    notInBoot: true,
    afterRestart: true,
    rejection: true,
    explicitApproval: true,
    survivesRefresh: true,
    revoked: true,
  }
  writeFileSync('test-results/code.json', JSON.stringify(result, null, 2))
  console.log(result)
} catch (e) {
  await screenshot(h, 'custom-error').catch(() => {})
  await screenshot(p, 'custom-web-error').catch(() => {})
  throw e
} finally {
  await browser.close()
  await host.close()
}
