import { strict as assert } from 'node:assert'
import { writeFileSync, readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop, button, click, screenshot, startServer, waitMedia } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'
import { exportLayout, templates } from '../src/client/layouts.ts'
import { parseBackup } from '../src/client/layout-library.ts'
const errors = []
const host = await desktop('layout-h', errors),
  h = host.page
const browser = await openBrowser()
const v = await browser.newPage({
  acceptDownloads: true,
  ignoreHTTPSErrors: true,
  viewport: { width: 1172, height: 771 },
})
v.setDefaultTimeout(11000)
collect(v, 'library', errors)
const layout = {
  ...templates[5],
  name: '连按演示',
  stick: false,
  buttons: [
    {
      ...templates[5].buttons[0],
      id: 'test',
      label: '三步',
      x: 0.85,
      y: 0.3,
      size: 62,
      action: 'sequence',
      keys: ['KeyJ', 'KeyK', 'KeyL'],
      holdMs: 160,
      gapMs: 340,
    },
  ],
}
await v.addInitScript(() => {
  const send = RTCDataChannel.prototype.send
  window.steps = []
  RTCDataChannel.prototype.send = function (data) {
    if (this.label === 'control' && typeof data === 'string') {
      const m = JSON.parse(data)
      if (m.t === 'input' && m.event.t === 'key')
        window.steps.push({ ...m.event, now: performance.now() })
    }
    return send.apply(this, arguments)
  }
})
const steps = () => v.evaluate(() => window.steps)
const clear = () => v.evaluate(() => (window.steps = []))
const bank = () => v.evaluate(() => JSON.parse(localStorage.getItem('star.custom') || '[]'))
try {
  await v.goto(await startServer(h))
  await click(v, '申请连接')
  await click(h, '允许本次连接')
  await waitMedia(v, 15)
  await click(v, '按键映射')
  await click(v, '按键方案库')
  await v.getByPlaceholder('搜索方案或按键名称').fill('幻灯')
  assert.equal(await v.locator('.layout-row').count(), 1)
  await click(v, '查看方案 幻灯演示')
  await screenshot(v, 'key-layout')
  await click(v, '使用此方案')
  await v.locator('.touch-key').filter({ hasText: '上一页' }).waitFor()
  await click(v, '导入方案')
  await v.getByPlaceholder('粘贴 SF1 分享码').fill(exportLayout(layout))
  await click(v, '预览方案')
  await v.getByText('J → K → L', { exact: false }).first().waitFor()
  await screenshot(v, 'layout-verify')
  assert.equal((await steps()).length, 0)
  await click(v, '载入编辑')
  assert.equal(await v.getByLabel('按下时长', { exact: true }).inputValue(), '160')
  assert.equal(await v.getByLabel('两次间隔', { exact: true }).inputValue(), '340')
  await click(v, '保存方案')
  assert.equal((await bank()).length, 1)
  await click(v, '按键方案库')
  const [file] = await Promise.all([v.waitForEvent('download'), click(v, '备份我的方案')])
  const raw = readFileSync(await file.path())
  assert.deepEqual(parseBackup(raw.toString('utf8')), [layout])
  await click(v, '移除方案 连按演示')
  await click(v, '确认移除')
  assert.deepEqual(await bank(), [])
  const restore = () =>
    v
      .getByLabel('选择按键备份')
      .setInputFiles({ name: 'keys.json', mimeType: 'application/json', buffer: raw })
  await restore()
  await v.getByText('将新增 1 套方案').waitFor()
  assert.deepEqual(await bank(), [])
  await click(v, '确认导入')
  assert.deepEqual(await bank(), [layout])
  await restore()
  await v.locator('.toast').filter({ hasText: '备份中的方案均已存在' }).waitFor()
  assert.deepEqual(await bank(), [layout])
  await click(v, '查看方案 连按演示')
  await click(v, '使用此方案')
  await click(v, '收起面板')
  await clear()
  const press = () => v.locator('.touch-key').filter({ hasText: '三步' }).click()
  await press()
  await v.waitForFunction(() => window.steps.length === 6)
  const log = await steps()
  assert.deepEqual(
    log.map((k) => [k.code, k.down]),
    [
      ['KeyJ', true],
      ['KeyJ', false],
      ['KeyK', true],
      ['KeyK', false],
      ['KeyL', true],
      ['KeyL', false],
    ],
  )
  const durations = [log[1].now - log[0].now, log[2].now - log[1].now]
  assert.ok(durations[0] >= 135 && durations[1] >= 310)
  await clear()
  await press()
  await click(v, '停止顺序点按')
  await delay(800)
  assert.equal((await steps()).length, 2)
  await clear()
  await press()
  await v.waitForFunction(() => window.steps.length > 0)
  await v.evaluate(() => window.dispatchEvent(new Event('blur')))
  await delay(820)
  assert.ok((await steps()).every((k) => k.code === 'KeyJ'))
  await click(v, '按键映射')
  await click(v, '按键方案库')
  await v.setViewportSize({ width: 390, height: 844 })
  await click(v, '内置 16')
  await screenshot(v, 'layout-mobile')
  await click(v, '查看方案 数字小键盘')
  assert.ok(await v.getByRole('dialog').evaluate((d) => d.scrollWidth <= d.clientWidth + 1))
  assert.deepEqual(errors, [])
  const report = {
    state: 'passed',
    at: new Date(),
    templates: templates.length,
    preview: true,
    backupBytes: raw.length,
    restored: true,
    noDuplicate: true,
    actualHoldAndGapMs: durations,
    manualStop: true,
    blurStopped: true,
  }
  console.log(report)
  writeFileSync('test-results/layouts.json', JSON.stringify(report, null, 2))
} catch (e) {
  await screenshot(v, 'layout-error').catch(() => {})
  console.log(
    (
      await v
        .locator('body')
        .innerText()
        .catch(() => '')
    ).slice(-480),
    await steps().catch(() => []),
  )
  throw e
} finally {
  await browser.close()
  await host.close()
}
