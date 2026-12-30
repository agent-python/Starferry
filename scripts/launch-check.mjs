import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { desktop, click, button, screenshot, waitMedia } from './harness.mjs'
const errors = []
const host = await desktop('launch', errors, undefined, '.', [
  '--connect',
  '127.0.0.1:46353',
  '--mode=watch',
])
const h = host.page
const again = (args) =>
  host.instance.evaluate(
    ({ app }, argv) => app.emit('second-instance', {}, ['app', ...argv], '.', {}),
    args,
  )
const address = h.getByLabel('远程设备地址')
try {
  await h.waitForFunction(() =>
    document.querySelector('[aria-label="远程设备地址"]')?.value.includes('46353'),
  )
  assert.equal(await address.inputValue(), 'https://127.0.0.1:46353')
  assert.equal(await button(h, '仅观看').getAttribute('aria-pressed'), 'true')
  assert.equal(await h.locator('dialog[open]').count(), 0)
  await again(['--find=演示电脑'])
  await h.getByPlaceholder('搜索名称、设备码或地址').waitFor()
  assert.equal(await h.getByPlaceholder('搜索名称、设备码或地址').inputValue(), '演示电脑')
  await again(['--connect', 'https://127.0.0.1/#key=12345678'])
  await h.locator('.toast').filter({ hasText: '只接受设备码或地址' }).waitFor()
  assert.ok(!(await h.locator('body').innerText()).includes('12345678'))
  await again(['--practice'])
  await waitMedia(h)
  await again(['--page=activity'])
  await h.locator('.toast').filter({ hasText: '请先处理当前窗口' }).waitFor()
  await waitMedia(h)
  await click(h, '结束会话')
  await h.locator('.shell').waitFor()
  await h.evaluate(async () => {
    await window.star.changeLock('', '329788')
    await window.star.lock()
  })
  await h.locator('.lock-card').waitFor()
  await again(['--connect', '987654321', '--mode', 'files'])
  await h.waitForTimeout(250)
  assert.equal(await address.count(), 0)
  await h.evaluate(() => window.star.lock('329788'))
  await h.waitForFunction(
    () => document.querySelector('[aria-label="远程设备地址"]')?.value === '987654321',
  )
  assert.equal(await button(h, '文件传输').getAttribute('aria-pressed'), 'true')
  assert.equal(await h.evaluate(async () => (await window.star.boot()).share.status), 'off')
  assert.deepEqual(errors, [])
  const result = {
    at: new Date().toISOString(),
    state: 'passed',
    prefilled: true,
    search: true,
    refusedSecret: true,
    practice: true,
    activePreserved: true,
    unlockRequired: true,
    noSharing: true,
  }
  writeFileSync('test-results/launch.json', JSON.stringify(result, null, 2))
  console.log(result)
} catch (e) {
  await screenshot(h, 'launch-error').catch(() => {})
  throw e
} finally {
  await host.close()
}
