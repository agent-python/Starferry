import { strict as assert } from 'node:assert'
import { desktop, click, button, startServer, waitMedia, screenshot, invitation } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'
import { writeFileSync } from 'node:fs'

const errors = [],
  checks = []
const host = await desktop('local-layer', errors)
const h = host.page
const browser = await openBrowser()
const viewer = await browser.newPage({
  ignoreHTTPSErrors: true,
  viewport: { width: 1050, height: 700 },
})
collect(viewer, 'safety-viewer', errors)
const pass = (name) => {
  checks.push(name)
  console.log('✓', name)
}
const inspect = async () =>
  host.instance.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().endsWith('/layer.html'),
    )
    if (!win) {
      const all = BrowserWindow.getAllWindows()
      if (all.length !== 1)
        throw Error(
          'Window states ' +
            JSON.stringify(all.map((w) => [w.id, w.webContents.getURL(), w.isVisible()])),
        )
      return null
    }
    return {
      visible: win.isVisible(),
      ...(await win.webContents.executeJavaScript(
        '({mode:document.body.dataset.mode,bridge:!!window.star,strokes:document.querySelectorAll("polyline").length})',
      )),
    }
  })
const mode = async (desired) => {
  for (let i = 0; i < 120; i++) {
    const actual = await h.evaluate(async () => (await window.star.boot()).share.layer || 'off')
    if (actual === desired) return
    await h.waitForTimeout(60)
  }
  throw Error('Timed out waiting for ' + desired)
}
const enter = async () => {
  await viewer.goto(await invitation(h))
  await click(viewer, '申请连接')
  await h.getByRole('switch', { name: '允许切屏' }).evaluate((el) => el.click())
  await button(h, '允许本次连接').evaluate((el) => el.click())
  await waitMedia(viewer, 5)
  await mode('off')
}
try {
  await startServer(h)
  await enter()
  assert.equal(await button(viewer, '遮挡本机屏幕').count(), 0)
  await click(h, '遮挡本机屏幕')
  await mode('blue')
  assert.deepEqual(await inspect(), { visible: false, mode: 'blue', bridge: false, strokes: 0 })
  const layerPage = host.instance.windows().find((w) => w.url().endsWith('/layer.html'))
  if (layerPage) await screenshot(layerPage, 'local-layer')
  await click(h, '暂停')
  await mode('off')
  assert.equal(await inspect(), null)
  pass('Hidden local-only status pane, no privileged bridge, removed on pause')
  await click(h, '继续')
  await waitMedia(viewer)
  await h.getByLabel('遮挡样式').selectOption('dark')
  await click(h, '遮挡本机屏幕')
  await mode('dark')
  assert.equal((await inspect()).visible, false)
  await click(viewer, '画面与声音')
  await viewer.getByLabel('切换显示器').selectOption('test-2')
  await mode('off')
  await viewer.waitForFunction(() => document.querySelector('video')?.videoWidth === 1440)
  assert.equal(await inspect(), null)
  await click(viewer, '收起面板')
  pass('Screen change releases the old display pane')
  await click(h, '标注同步到桌面')
  await mode('ink')
  assert.deepEqual(await inspect(), { visible: false, mode: 'ink', bridge: false, strokes: 0 })
  await click(viewer, '屏幕标注')
  const box = await viewer.locator('.video-frame').boundingBox()
  await viewer.mouse.move(box.x + 120, box.y + 100)
  await viewer.mouse.down()
  await viewer.mouse.move(box.x + 405, box.y + 233, { steps: 11 })
  await viewer.mouse.up()
  for (let i = 0; i < 40 && !(await inspect())?.strokes; i++) await viewer.waitForTimeout(75)
  assert.equal((await inspect()).strokes, 1)
  await click(viewer, '清除标注')
  for (let i = 0; i < 40 && (await inspect())?.strokes; i++) await viewer.waitForTimeout(75)
  assert.equal((await inspect()).strokes, 0)
  await click(h, '关闭桌面标注')
  await mode('off')
  pass('Annotation projection and clearing in the isolated test window')
  await click(h, '遮挡本机屏幕')
  await mode('dark')
  await host.instance.evaluate(({ screen }) => screen.emit('display-removed', {}, {}))
  await button(h, '复制邀请链接').waitFor()
  assert.equal(await inspect(), null)
  pass('Display removal requires a new authorization')
  await enter()
  await click(h, '遮挡本机屏幕')
  await mode('blue')
  await host.instance.evaluate(({ powerMonitor }) => powerMonitor.emit('lock-screen'))
  await button(h, '开启共享').waitFor()
  await button(viewer, '申请连接').waitFor({ timeout: 8000 })
  const after = await h.evaluate(() => window.star.boot())
  assert.equal(after.share.status, 'off')
  assert.equal(after.share.active, undefined)
  assert.equal(await inspect(), null)
  assert.deepEqual(errors, [])
  pass('Simulated OS screen lock stops sharing even without a client PIN')
  writeFileSync('test-results/safety.json', JSON.stringify({ at: new Date(), checks }, null, 2))
} catch (e) {
  console.error(
    'windows',
    await host.instance.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((w) => [w.id, w.webContents.getURL(), w.isVisible()]),
    ),
  )
  await screenshot(h, 'safety-error').catch(() => {})
  throw e
} finally {
  await browser.close()
  await host.close()
}
