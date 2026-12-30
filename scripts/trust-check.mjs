import { strict as assert } from 'node:assert'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { desktop, click, button, startServer, waitMedia, screenshot } from './harness.mjs'
import { eventually } from './browser.mjs'
const errors = []
const host = await desktop('trust-host', errors),
  h = host.page
let viewer = await desktop('trust-viewer', errors),
  v = viewer.page
const count = async (page, n) =>
  eventually(
    () => page.evaluate(async (expected) => (await window.star.pairs()).length === expected, n),
    'pair count ' + n,
  )
const waitEnd = async () => {
  await button(h, '复制邀请链接').waitFor()
  await v.locator('.shell').waitFor()
}
const request = async (address) => {
  await v.getByLabel('远程设备地址').fill(address)
  await click(v, '发起连接')
  await click(v, '使用配对申请连接')
}
try {
  const link = await startServer(h)
  const url = new URL(link),
    params = new URLSearchParams(url.hash.slice(1))
  params.delete('key')
  const known = url.origin + '/#' + params.toString()
  await v.getByLabel('远程设备地址').fill(link)
  await v.getByLabel(/申请局域网配对/).check()
  await screenshot(v, 'trust-request')
  await click(v, '发起连接')
  const opt = h.getByRole('switch', { name: '允许局域网配对' })
  await opt.waitFor()
  assert.equal(await opt.isChecked(), false)
  await opt.click()
  await screenshot(h, 'trust-accept')
  await click(h, '允许本次连接')
  await waitMedia(v)
  await count(h, 1)
  await count(v, 1)
  for (const app of [host, viewer]) {
    const data = await app.page.evaluate(() => window.star.pairs())
    assert.ok(!Object.keys(data[0]).some((key) => ['key', 'token', 'digest', 'pass'].includes(key)))
    assert.equal(readFileSync(join(app.dir, 'client.bin'))[0], 1)
  }
  await click(v, '结束会话')
  await waitEnd()
  const dir = viewer.dir
  await viewer.close()
  viewer = await desktop('trust-next', errors, dir)
  v = viewer.page
  await count(v, 1)
  await request(known)
  await h.getByText(/配对时名称/).waitFor()
  assert.equal(await h.evaluate(async () => !!(await window.star.boot()).share.active), false)
  await click(h, '拒绝')
  await waitEnd()
  await request(known)
  await h.getByText(/配对时名称/).waitFor()
  await click(h, '允许本次连接')
  await waitMedia(v)
  await click(v, '结束会话')
  await waitEnd()
  await click(h, '设置')
  await click(h, '安全')
  await click(h, '管理配对 · 1')
  await screenshot(h, 'trust-manage')
  await h.getByRole('button', { name: /移除配对 / }).click()
  await click(h, '确认移除')
  await count(h, 0)
  await click(h, '完成')
  await request(known)
  await v.locator('.toast').filter({ hasText: '配对已失效' }).waitFor()
  assert.ok(!(await h.evaluate(async () => !!(await window.star.boot()).share.pending)))
  await v.getByLabel('远程设备地址').fill(known.replace(/fp=[a-f0-9]{64}/, 'fp=' + '0'.repeat(64)))
  await click(v, '发起连接')
  await v.getByPlaceholder('输入对方的 8 位验证码').waitFor()
  await v.waitForTimeout(260)
  assert.equal(await button(v, '使用配对申请连接').count(), 0)
  await click(v, '取消')
  assert.deepEqual(errors, [])
  const report = {
    at: new Date().toISOString(),
    state: 'passed',
    separateOptIn: true,
    encrypted: true,
    privateFieldsHidden: true,
    restart: true,
    deniedWithoutConsent: true,
    pairedConnection: true,
    revoked: true,
    changedFingerprintNotOffered: true,
  }
  writeFileSync('test-results/trust.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  await screenshot(v, 'trust-viewer-error').catch(() => {})
  await screenshot(h, 'trust-host-error').catch(() => {})
  console.log(
    (
      await v
        .locator('body')
        .innerText()
        .catch(() => '')
    ).slice(-280),
  )
  throw e
} finally {
  await viewer.close()
  await host.close()
}
