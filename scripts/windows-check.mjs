import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { desktop, startServer, button, click, waitMedia, screenshot } from './harness.mjs'
import { openBrowser, collect, eventually } from './browser.mjs'

const errors = []
const host = await desktop('window-host', errors)
const h = host.page
const browser = await openBrowser()
const viewer = await browser.newPage({
  ignoreHTTPSErrors: true,
  viewport: { width: 1140, height: 720 },
})
viewer.setDefaultTimeout(12500)
collect(viewer, 'window-viewer', errors)
await viewer.addInitScript(() => {
  window.WebSocket = class extends WebSocket {
    constructor(...args) {
      super(...args)
      this.addEventListener('message', ({ data }) => {
        const packet = JSON.parse(data)
        if (packet.type === 'start') window.scope = packet.info.displays
      })
    }
  }
})
const choose = (name) => h.getByRole('checkbox', { name: name + ' · 模拟窗口', exact: true })
const selector = viewer.getByLabel('切换应用窗口')
const active = () => h.evaluate(async () => (await window.star.boot()).share.active)
const approval = button(h, '允许本次连接')
const grid = 'starferry:grid'
const swap = async (id, ratio) => {
  await selector.selectOption(id)
  await eventually(async () => (await selector.inputValue()) === id, 'source ' + id)
  await viewer.waitForFunction((ratio) => {
    const v = document.querySelector('.video-frame video')
    return v?.videoHeight && Math.abs(v.videoWidth / v.videoHeight - ratio) < 0.06
  }, ratio)
}
try {
  await viewer.goto(await startServer(h))
  await click(viewer, '申请连接')
  await click(h, '应用窗口 · 仅观看')
  await choose('便签').waitFor()
  assert.equal(await approval.isDisabled(), true)
  await choose('日历').check()
  await click(h, '重新获取窗口')
  await choose('日历').waitFor()
  assert.equal(await approval.isDisabled(), true)
  const control = h.getByRole('checkbox', { name: '键盘和鼠标' })
  const audio = h.getByRole('checkbox', { name: '电脑声音' })
  assert.ok(
    (await control.isDisabled()) &&
      (await audio.isDisabled()) &&
      !(await control.isChecked()) &&
      !(await audio.isChecked()),
  )
  await h.getByLabel('搜索本机窗口').fill('项目')
  assert.equal(await h.locator('.app-choice').count(), 1)
  await choose('项目进度').check()
  await h.getByLabel('搜索本机窗口').fill('')
  await choose('便签').check()
  await choose('讨论').check()
  await choose('参考图').check()
  assert.equal(await choose('日历').isDisabled(), true)
  const allowGrid = h.getByRole('switch', { name: '允许合并预览' })
  await allowGrid.click()
  await click(h, '取消共享 讨论 · 模拟窗口')
  assert.equal(await allowGrid.getAttribute('aria-checked'), 'false')
  await click(h, '取消共享 参考图 · 模拟窗口')
  await allowGrid.click()
  await screenshot(h, 'window-approval')
  await approval.click()
  await waitMedia(viewer, 5)
  const sources = await viewer.evaluate(() => window.scope)
  assert.deepEqual(
    sources.map((d) => d.name),
    ['窗口 1', '窗口 2'],
  )
  assert.deepEqual(
    sources.map((d) => d.id),
    ['test-window2', 'test-window'],
  )
  assert.ok(sources.every((d) => !d.canInput && d.kind === 'window'))
  const { id, grants, selected } = await active()
  assert.equal(selected, 'test-window2')
  assert.equal(grants.systemAudio || grants.control, false)
  await assert.rejects(
    h.evaluate((id) => window.star.host({ type: 'screen', id, selected: 'test-window6' }), id),
    /未授权/,
  )
  assert.equal((await active()).selected, 'test-window2')
  assert.equal(await button(viewer, '键盘和鼠标').count(), 0)
  assert.equal(await button(viewer, '按键映射').count(), 0)
  await click(viewer, '画面与声音')
  await swap('test-window', 16 / 9)
  await swap('test-window2', 1.6)
  await swap(grid, 32 / 9)
  await click(viewer, '左右')
  await viewer.locator('.video-frame:not(.stacked)').waitFor()
  await click(viewer, '上下')
  await viewer.locator('.video-frame.stacked').waitFor()
  await viewer.waitForFunction(() => document.querySelector('.lower')?.videoWidth > 0)
  await screenshot(viewer, 'window-overview')
  await click(viewer, '自动')
  const [tile] = await Promise.all([
    viewer.context().waitForEvent('page'),
    click(viewer, '分窗查看 窗口 1'),
  ])
  await tile.waitForFunction(() => document.body?.classList.contains('live'))
  assert.ok(!(await tile.locator('body').innerText()).includes('项目进度'))
  await button(h, '暂停').evaluate((e) => e.click())
  await eventually(() => tile.isClosed(), 'close tile on pause')
  assert.ok(await selector.isDisabled())
  await button(h, '继续').evaluate((e) => e.click())
  await waitMedia(viewer)
  await click(viewer, '收起面板')
  await viewer.setViewportSize({ width: 390, height: 844 })
  await viewer.waitForFunction(
    () => document.querySelector('.video-frame.stacked video.lower')?.videoWidth > 0,
  )
  const frame = viewer.locator('.video-frame')
  const first = await button(viewer, '单独查看 窗口 1').boundingBox(),
    second = await button(viewer, '单独查看 窗口 2').boundingBox()
  assert.ok(first.width >= 380 && first.height >= 210 && second.y >= first.y + first.height - 1)
  assert.ok(
    await viewer
      .locator('video.lower')
      .evaluate((v) => v.muted && !v.srcObject.getAudioTracks().length),
  )
  await screenshot(viewer, 'window-portrait')
  await click(viewer, '屏幕标注')
  const box = await frame.boundingBox()
  await viewer.mouse.move(box.x + box.width * 0.28, box.y + box.height * 0.71)
  await viewer.mouse.down()
  await viewer.mouse.move(box.x + box.width * 0.78, box.y + box.height * 0.8, { steps: 8 })
  await viewer.mouse.up()
  const mark = h.locator('.ink polyline').first()
  await mark.waitFor({ state: 'attached' })
  const points = await mark.evaluate((e) => Array.from(e.points, (p) => [p.x, p.y]))
  assert.ok(points.length >= 2 && Math.abs(points[0][0] - 640) < 7 && Math.abs(points[0][1] - 420) < 10)
  assert.ok(points.every(([x]) => x >= 500))
  await screenshot(viewer, 'window-portrait-ink')
  await viewer.setViewportSize({ width: 970, height: 442 })
  await viewer.locator('.video-frame:not(.stacked)').waitFor()
  await viewer.locator('video.lower').waitFor({ state: 'detached' })
  await screenshot(viewer, 'window-landscape-ink')
  await click(viewer, '清除标注')
  await mark.waitFor({ state: 'detached' })
  await click(viewer, '结束标注')
  await viewer.setViewportSize({ width: 390, height: 844 })
  await viewer.locator('.video-frame.stacked').waitFor()
  await click(viewer, '单独查看 窗口 2')
  await eventually(async () => (await active()).selected === 'test-window', 'return to selected window')
  assert.equal((await active()).grants.control, false)
  await click(viewer, '结束会话')
  await button(h, '复制邀请链接').waitFor()
  assert.deepEqual(errors, [])
  const report = {
    state: 'passed',
    at: new Date(),
    scope: 'loopback, synthetic window sources',
    anonymousTitles: true,
    restrictedInput: true,
    clearOnRefresh: true,
    orderPreserved: true,
    fourWindowCap: true,
    unauthorizedRejected: true,
    merge: true,
    detach: true,
    closeOnPause: true,
    rotate: true,
    inkOrigin: points[0],
    silentSecondTile: true,
  }
  writeFileSync('test-results/windows.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  await screenshot(h, 'window-request-error').catch(() => {})
  await screenshot(viewer, 'window-view-error').catch(() => {})
  throw e
} finally {
  await host.close()
  await browser.close()
}
