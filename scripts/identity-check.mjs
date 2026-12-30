import { strict as assert } from 'node:assert'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { desktop, click, button, startServer, waitMedia, screenshot } from './harness.mjs'
import { eventually } from './browser.mjs'
const errors = []
let host = await desktop('identity-test', errors),
  h = host.page
const viewer = await desktop('identity-viewer', errors),
  v = viewer.page
const boot = () => h.evaluate(() => window.star.boot())
const keys = () => h.evaluate(() => window.star.pairs())
const serial = () => readFileSync(join(host.dir, 'client.bin'))
try {
  const url = await startServer(h),
    before = await boot()
  await assert.rejects(
    h.evaluate((id) => window.star.rotateIdentity(id, ''), before.id),
    /请先关闭共享/,
  )
  await v.getByLabel('远程设备地址').fill(url)
  await v.getByLabel(/申请局域网配对/).check()
  await click(v, '发起连接')
  await h.getByRole('switch', { name: '允许局域网配对' }).click()
  await click(h, '允许本次连接')
  await waitMedia(v)
  await click(v, '结束会话')
  await click(h, '关闭共享')
  await eventually(async () => !!(await boot()).book?.activity?.length, 'history committed')
  assert.equal((await keys()).length, 1)
  const saved = await boot()
  const previous = serial()
  await host.instance.evaluate(({ safeStorage }) => {
    globalThis.previousEncryption = safeStorage.isAsyncEncryptionAvailable
    safeStorage.isAsyncEncryptionAvailable = async () => false
  })
  await assert.rejects(
    h.evaluate(async () =>
      window.star.configure({ ...(await window.star.boot()).settings, name: '另一个名称' }),
    ),
    /系统安全存储不可用/,
  )
  assert.deepEqual(previous, serial())
  assert.deepEqual(saved.settings, (await boot()).settings)
  await host.instance.evaluate(({ safeStorage }) => {
    safeStorage.isAsyncEncryptionAvailable = globalThis.previousEncryption
    delete globalThis.previousEncryption
  })
  await click(h, '设置')
  await click(h, '安全')
  await click(h, '设置安全码')
  await h.getByPlaceholder('新安全码，6 到 12 位数字').fill('123456')
  await h.getByPlaceholder('再次输入安全码').fill('123456')
  await click(h, '确认')
  await h.getByText('已设置安全码', { exact: true }).waitFor()
  await click(h, '更换设备码')
  const approve = button(h, '确认更换')
  assert.equal(await approve.isDisabled(), true)
  await h.getByRole('dialog').getByRole('checkbox').check()
  const pass = h.getByPlaceholder('本机安全码')
  await pass.fill('665544')
  await approve.click()
  await h.getByRole('alert').filter({ hasText: '本机安全码不正确' }).waitFor()
  assert.equal((await boot()).id, before.id)
  await pass.fill('123456')
  await screenshot(h, 'rotate-device')
  await approve.click()
  await h.getByRole('dialog').waitFor({ state: 'detached' })
  await button(h, '管理配对 · 0').waitFor()
  const after = await boot()
  assert.notEqual(after.id, before.id)
  assert.ok(after.hasLock)
  assert.deepEqual(after.settings, saved.settings)
  assert.deepEqual(after.book, saved.book)
  assert.equal((await keys()).length, 0)
  assert.equal(serial()[0], 1)
  assert.ok(!serial().includes(Buffer.from(after.id)))
  const dir = host.dir
  await host.close()
  host = await desktop('identity-next', errors, dir)
  h = host.page
  assert.ok((await boot()).locked)
  await h.getByPlaceholder('本机安全码').fill('123456')
  await click(h, '解锁')
  const next = await startServer(h)
  const latest = await boot()
  assert.equal(latest.id, after.id)
  assert.notEqual(latest.share.fingerprint, before.share.fingerprint)
  assert.equal((await keys()).length, 0)
  await v.getByLabel('远程设备地址').fill(new URL(next).origin + '/' + new URL(url).hash)
  await click(v, '发起连接')
  await v
    .locator('.toast')
    .filter({ hasText: /指纹|证书/ })
    .waitFor()
  assert.ok(!(await boot()).share.pending)
  await v.getByLabel('远程设备地址').fill(next)
  await click(v, '发起连接')
  await click(h, '允许本次连接')
  await waitMedia(v)
  await click(v, '结束会话')
  assert.deepEqual(errors, [])
  const report = {
    at: new Date(),
    state: 'passed',
    blockedWhileSharing: true,
    secureStorageFailureKeptState: true,
    requiresLocalPin: true,
    idChanged: true,
    newCert: true,
    pairsCleared: true,
    settingsAndHistoryPreserved: true,
    oldInviteDenied: true,
    newInviteApproved: true,
  }
  writeFileSync('test-results/identity.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  await screenshot(h, 'identity-host-error').catch(() => {})
  await screenshot(v, 'identity-viewer-error').catch(() => {})
  throw e
} finally {
  await host.close()
  await viewer.close()
}
