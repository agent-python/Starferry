import { strict as assert } from 'node:assert'
import { join } from 'node:path'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import QRCode from 'qrcode'
import { desktop, startServer, click, waitMedia, screenshot } from './harness.mjs'
import { eventually } from './browser.mjs'
const errors = []
const host = await desktop('qr-host', errors),
  h = host.page
const viewer = await desktop('qr-viewer', errors),
  v = viewer.page
const file = join(host.dir, 'test-invitation.png')
try {
  const link = await startServer(h)
  await click(h, '扫码')
  await h.getByRole('img', { name: '一次性邀请二维码' }).waitFor()
  await host.instance.evaluate(({ session }, path) => {
    session.defaultSession.once('will-download', (_e, item) => item.setSavePath(path))
  }, file)
  await click(h, '保存二维码')
  await eventually(() => existsSync(file) && readFileSync(file).length > 100, 'local PNG')
  await click(h, '关闭对话框')
  await v
    .getByLabel('选择邀请图片')
    .setInputFiles({
      name: 'unrelated.png',
      mimeType: 'image/png',
      buffer: await QRCode.toBuffer('https://example.org/', { width: 320 }),
    })
  await v
    .locator('.toast')
    .filter({ hasText: /一次性邀请/ })
    .waitFor()
  assert.equal(await v.getByLabel('远程设备地址').inputValue(), '')
  const [picker] = await Promise.all([v.waitForEvent('filechooser'), click(v, '从图片识别邀请二维码')])
  await picker.setFiles(file)
  await v.locator('.target-preview').waitFor()
  const value = await v.getByLabel('远程设备地址').inputValue()
  assert.ok(value === link, 'Invitation differs')
  assert.equal(await v.getByLabel('远程设备地址').getAttribute('type'), 'password')
  assert.equal(await h.evaluate(async () => !!(await window.star.boot()).share.pending), false)
  assert.ok(
    !(await v.locator('body').innerText()).includes(
      new URLSearchParams(new URL(link).hash.slice(1)).get('key'),
    ),
  )
  await screenshot(v, 'qr-prefill')
  await click(v, '发起连接')
  await click(h, '允许本次连接')
  await waitMedia(v)
  await click(v, '结束会话')
  assert.deepEqual(errors, [])
  const result = {
    state: 'passed',
    at: new Date().toISOString(),
    savedAndDecoded: true,
    unrelatedRejected: true,
    automaticRequest: false,
    receivedVideo: true,
  }
  writeFileSync('test-results/qr.json', JSON.stringify(result, null, 2))
  console.log(result)
} catch (e) {
  await screenshot(v, 'qr-error').catch(() => {})
  console.log((await v.locator('body').innerText()).slice(-210))
  throw e
} finally {
  await viewer.close()
  await host.close()
}
