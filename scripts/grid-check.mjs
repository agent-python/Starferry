import { strict as assert } from 'node:assert'
import { desktop, button, click, screenshot, startServer, waitMedia, invitation } from './harness.mjs'
import { openBrowser, collect, eventually } from './browser.mjs'
import { writeFileSync } from 'node:fs'
const errors = []
const host = await desktop('grid-host', errors)
const h = host.page
const browser = await openBrowser()
const viewer = await browser.newPage({
  ignoreHTTPSErrors: true,
  viewport: { width: 1250, height: 760 },
})
viewer.setDefaultTimeout(14000)
collect(viewer, 'grid-viewer', errors)
const choose = async (grid) => {
  await viewer.goto(await invitation(h))
  await click(viewer, '申请连接')
  await h.getByRole('switch', { name: '允许切屏' }).evaluate((el) => el.click())
  if (grid) await h.getByRole('switch', { name: '允许合并预览' }).evaluate((el) => el.click())
  await button(h, '允许本次连接').evaluate((el) => el.click())
  await waitMedia(viewer, 8)
}
const count = async (n) =>
  await eventually(
    () =>
      h.evaluate(
        (expected) => window.canvasTracks.filter((t) => t.readyState === 'live').length === expected,
        n,
      ),
    'exactly ' + n + ' active synthetic tracks',
  )
const measure = async () =>
  viewer.evaluate(() => {
    const video = document.querySelector('video')
    const canvas = document.createElement('canvas')
    canvas.width = 64
    canvas.height = 18
    const c = canvas.getContext('2d', { willReadFrequently: true })
    c.drawImage(video, 0, 0, 64, 18)
    const left = Array.from(c.getImageData(10, 3, 1, 1).data)
    const right = Array.from(c.getImageData(42, 3, 1, 1).data)
    return { width: video.videoWidth, height: video.videoHeight, left, right }
  })
try {
  await h.evaluate(() => {
    window.canvasTracks = []
    const capture = HTMLCanvasElement.prototype.captureStream
    HTMLCanvasElement.prototype.captureStream = function (...args) {
      const s = capture.apply(this, args)
      window.canvasTracks.push(...s.getVideoTracks())
      return s
    }
  })
  await startServer(h)
  await choose(false)
  const denied = await h.evaluate(async () => {
    const id = (await window.star.boot()).share.active.id
    try {
      await window.star.host({ type: 'screen', id, selected: 'starferry:grid' })
      return false
    } catch {
      return true
    }
  })
  assert.equal(denied, true)
  await count(1)
  await click(viewer, '结束会话')
  await button(h, '复制邀请链接').waitFor()
  await count(0)
  await choose(true)
  let samples = []
  for (let i = 0; i < 3; i++) {
    await click(viewer, '画面与声音')
    await viewer.getByLabel('切换显示器').selectOption('starferry:grid')
    await click(viewer, '收起面板')
    await count(3)
    await viewer.waitForFunction(
      () =>
        document.querySelector('video').videoWidth / document.querySelector('video').videoHeight > 3.4,
    )
    await eventually(async () => {
      const m = await measure()
      return m.left[2] > m.left[1] + 30 && m.right[1] > m.right[2] + 5
    }, 'distinct content on the two panels')
    samples.push(await measure())
    assert.equal(await button(viewer, '键盘和鼠标').count(), 0)
    assert.equal(await button(viewer, '按键映射').count(), 0)
    if (i === 0) {
      await viewer.waitForTimeout(1100)
      await screenshot(viewer, 'grid')
      await button(h, '暂停').evaluate((el) => el.click())
      await count(0)
      await button(h, '继续').evaluate((el) => el.click())
      await count(3)
      await waitMedia(viewer)
    }
    const name = '模拟显示器 ' + (i % 2 ? 1 : 2)
    await click(viewer, '单独查看 ' + name)
    await count(1)
    await viewer.waitForFunction(
      () =>
        document.querySelector('video').videoWidth / document.querySelector('video').videoHeight < 2,
    )
    await button(viewer, '键盘和鼠标').waitFor()
  }
  await click(viewer, '结束会话')
  await button(h, '复制邀请链接').waitFor()
  await count(0)
  assert.deepEqual(errors, [])
  const result = {
    at: new Date(),
    state: 'passed',
    deniedWhenUnapproved: denied,
    samples,
    afterStop: 0,
  }
  console.log(result)
  writeFileSync('test-results/grid.json', JSON.stringify(result, null, 2))
} catch (e) {
  console.error(await measure().catch(() => null))
  await screenshot(viewer, 'grid-error').catch(() => {})
  await screenshot(h, 'grid-error-host').catch(() => {})
  throw e
} finally {
  await browser.close()
  await host.close()
}
