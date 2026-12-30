import { strict as assert } from 'node:assert'
import { readFileSync, writeFileSync } from 'node:fs'
import { desktop, button, click, screenshot, startServer, waitMedia } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'

const errors = []
const host = await desktop('region-host', errors)
const h = host.page
const browser = await openBrowser()
const p = await browser.newPage({
  ignoreHTTPSErrors: true,
  acceptDownloads: true,
  hasTouch: true,
  viewport: { width: 1100, height: 750 },
})
p.setDefaultTimeout(13000)
collect(p, 'region-viewer', errors)
try {
  await p.goto(await startServer(h))
  await click(p, '仅观看')
  await click(p, '申请连接')
  await h.getByRole('switch', { name: '允许切屏' }).evaluate((el) => el.click())
  await button(h, '允许本次连接').evaluate((el) => el.click())
  await waitMedia(p, 4)
  await click(p, '会话工具')
  assert.equal(await button(p, '截取指定区域').count(), 0)
  const grant = h.getByRole('switch', { name: '截图与录制' })
  await grant.evaluate((el) => el.click())
  await click(p, '画面与声音')
  await p.getByLabel('切换显示器').selectOption('test-2')
  await p.waitForFunction(() => document.querySelector('video')?.videoWidth === 1440)
  await click(p, '省流')
  await p.waitForFunction(() => document.querySelector('video')?.videoHeight <= 720)
  const video = await p.evaluate(() => {
    const v = document.querySelector('video')
    return [v.videoWidth, v.videoHeight]
  })
  await h.evaluate(() => {
    if (!window.star?.testOnly) throw Error('A synthetic host is required')
    const orig = CanvasRenderingContext2D.prototype.drawImage
    const make = window.createImageBitmap
    const fullName = (v) =>
      v instanceof HTMLVideoElement ? v.videoWidth : v instanceof ImageBitmap ? v.width : 0
    window.framesChecked = []
    const canvas = (w, h) => {
      const c = document.createElement('canvas')
      c.width = w
      c.height = h
      return c.getContext('2d', { alpha: false, willReadFrequently: true })
    }
    const stamp = (v, args) => {
      const [x, y, w, h] = args
      const whole = canvas(1440, 900)
      orig.call(whole, v, 0, 0)
      return whole.getImageData(x, y, w, h).data
    }
    const record = (args, before, crop, method) => {
      const [x, y, width, height] = args
      const match = before.length === crop.length && before.every((v, i) => v === crop[i])
      const hash = crypto.subtle.digest('SHA-256', before)
      window.framesChecked.push(
        hash.then((buf) => ({ x, y, width, height, match, method, digest: [...new Uint8Array(buf)] })),
      )
    }
    window.createImageBitmap = async function (v, ...args) {
      if (args.length !== 4 || fullName(v) !== 1440) return make.call(window, v, ...args)
      const original = stamp(v, args)
      const bitmap = await make.call(window, v, ...args)
      const crop = canvas(bitmap.width, bitmap.height)
      orig.call(crop, bitmap, 0, 0)
      record(args, original, crop.getImageData(0, 0, bitmap.width, bitmap.height).data, 'bitmap')
      return bitmap
    }
    CanvasRenderingContext2D.prototype.drawImage = function (v, ...args) {
      const output = orig.call(this, v, ...args)
      if (fullName(v) === 1440 && args.length === 8) {
        const before = stamp(v, args)
        record(args, before, this.getImageData(0, 0, args[2], args[3]).data, 'canvas')
      }
      return output
    }
  })
  await click(p, '会话工具')
  await click(p, '截取指定区域')
  const dialog = p.getByRole('dialog', { name: '截取指定区域' })
  await dialog.waitFor()
  const select = dialog.locator('.region-frame')
  await select.locator('.crop-shade').waitFor()
  const layouts = [
    [390, 844],
    [844, 390],
    [320, 568],
    [600, 364],
    [1100, 750],
  ]
  for (const [width, height] of layouts) {
    await p.setViewportSize({ width, height })
    await p.waitForTimeout(160)
    const check = await dialog.evaluate((box) => {
      const frame = box.getBoundingClientRect()
      const inside = [...box.querySelectorAll('button,.region-frame,.shot-value')].every((e) => {
        const r = e.getBoundingClientRect()
        return (
          r.left >= frame.left - 1 &&
          r.top >= frame.top - 1 &&
          r.right <= frame.right + 1 &&
          r.bottom <= frame.bottom + 1
        )
      })
      const video = box.querySelector('video').getBoundingClientRect()
      return {
        inside,
        overflow: box.scrollWidth > box.clientWidth + 2 || box.scrollHeight > box.clientHeight + 2,
        correct: video.height > 112 && Math.abs(video.width / video.height - 1.6) < 0.02,
      }
    })
    if (width === 390 || width === 844 || width === 1100) await screenshot(p, 'region-live-' + width)
    assert.deepEqual(
      check,
      { inside: true, overflow: false, correct: true },
      'viewport ' + width + ' × ' + height,
    )
  }
  await p.setViewportSize({ width: 390, height: 844 })
  await p.waitForTimeout(170)
  const phone = await select.boundingBox()
  const session = await p.context().newCDPSession(p)
  const touch = (type, points) =>
    session.send('Input.dispatchTouchEvent', { type, touchPoints: points })
  const position = (x, y) => [{ id: 1, x: phone.x + phone.width * x, y: phone.y + phone.height * y }]
  await touch('touchStart', position(0.85, 0.85))
  await touch('touchMove', position(0.55, 0.6))
  await touch('touchMove', position(0.24, 0.21))
  await p.locator('.region-lens').waitFor()
  await p.waitForFunction(
    () => Number.parseFloat(document.querySelector('.region-frame .crop-shade')?.style.width) > 60,
  )
  await screenshot(p, 'region-lens-touch')
  await touch('touchEnd', [])
  await p.locator('.region-lens').waitFor({ state: 'hidden' })
  assert.equal(
    await p.locator('.region-lens').evaluate((c) =>
      c
        .getContext('2d')
        .getImageData(0, 0, 264, 168)
        .data.every((n) => !n),
    ),
    true,
  )
  const touchWidth = await select
    .locator('.crop-shade')
    .evaluate((el) => Number.parseFloat(el.style.width))
  assert.ok(Math.abs(touchWidth - 61) < 1)
  await click(p, '居中')
  await p.setViewportSize({ width: 1100, height: 750 })
  await p.waitForTimeout(170)
  const box = await select.boundingBox()
  const drag = async (a, b) => {
    await p.mouse.move(box.x + box.width * a[0], box.y + box.height * a[1])
    await p.mouse.down()
    await p.mouse.move(box.x + box.width * b[0], box.y + box.height * b[1], { steps: 8 })
    await p.mouse.up()
  }
  const rect = async () =>
    await select
      .locator('.crop-shade')
      .evaluate((el) => ['left', 'top', 'width', 'height'].map((k) => Number.parseFloat(el.style[k])))
  await drag([0.9, 0.92], [0.3, 0.23])
  const [x, y, w, t] = await rect()
  assert.ok(
    Math.abs(x - 30) < 0.5 &&
      Math.abs(y - 23) < 0.5 &&
      Math.abs(w - 60) < 0.5 &&
      Math.abs(t - 69) < 0.5,
  )
  await drag([0.6, 0.575], [0.5, 0.48])
  assert.ok(Math.abs((await rect())[0] - 20) < 1)
  await p.keyboard.press('ArrowRight')
  const moved = await rect()
  assert.ok(Math.abs(moved[0] - 21) < 1)
  await p.keyboard.press('Shift+ArrowRight')
  assert.ok(Math.abs((await rect())[2] - moved[2] - 1) < 0.001)
  await click(p, '居中')
  assert.deepEqual(await rect(), [25, 25, 50, 50])
  await click(p, '获取选区原图')
  await button(p, '保存原图').waitFor()
  const preview = p.getByAltText('采集端 PNG 预览')
  await preview.evaluate((img) => img.decode())
  const [download] = await Promise.all([p.waitForEvent('download'), click(p, '保存原图')])
  await download.saveAs('test-results/region-only.png')
  const stored = readFileSync('test-results/region-only.png')
  const dimensions = [stored.readUInt32BE(16), stored.readUInt32BE(20)]
  assert.deepEqual(dimensions, [720, 450])
  const receivedPixels = () =>
    preview.evaluate(async (img) => {
      await img.decode()
      const c = document.createElement('canvas')
      c.width = img.naturalWidth
      c.height = img.naturalHeight
      const ctx = c.getContext('2d', { alpha: false, willReadFrequently: true })
      ctx.drawImage(img, 0, 0)
      return [
        ...new Uint8Array(
          await crypto.subtle.digest('SHA-256', ctx.getImageData(0, 0, c.width, c.height).data),
        ),
      ]
    })
  const received = [await receivedPixels()]
  await h.evaluate(() => {
    if (!window.star?.testOnly) throw Error('simulation required')
    Object.defineProperty(window, 'Worker', { value: undefined, configurable: true })
    Object.defineProperty(window, 'ImageCapture', { value: undefined, configurable: true })
  })
  const first = await preview.getAttribute('src')
  await p.waitForTimeout(1600)
  await click(p, '重拍选区')
  await p.waitForFunction((first) => {
    const img = document.querySelector('.inspect-preview img')
    return img && img.src !== first && img.naturalWidth === 720
  }, first)
  received.push(await receivedPixels())
  const checks = await h.evaluate(() => Promise.all(window.framesChecked))
  assert.equal(checks.length, 2)
  const calls = checks.map(({ digest, ...entry }, index) => {
    assert.deepEqual(entry, {
      x: 360,
      y: 225,
      width: 720,
      height: 450,
      match: true,
      method: index === 0 ? 'bitmap' : 'canvas',
    })
    assert.deepEqual(
      digest,
      received[index],
      'received PNG pixels must match the original source region',
    )
    return { ...entry, receivedVerified: true }
  })
  await click(p, '调整选区')
  await dialog.waitFor()
  await select.locator('.crop-shade').waitFor()
  assert.deepEqual(await rect(), [25, 25, 50, 50])
  await grant.evaluate((el) => el.click())
  await dialog.waitFor({ state: 'detached' })
  await preview.waitFor({ state: 'detached' })
  assert.equal(await button(p, '截取指定区域').count(), 0)
  await click(p, '收起面板')
  await click(p, '结束会话')
  await button(h, '复制邀请链接').waitFor()
  assert.deepEqual(errors, [])
  const report = {
    at: new Date(),
    state: 'passed',
    resolution: [1440, 900],
    video,
    dimensions,
    bytes: stored.length,
    checks: calls,
    verifiedPixels: 720 * 450 * calls.length,
    layouts,
    closedOnRevoke: true,
    touchWidth,
    lensCleared: true,
  }
  writeFileSync('test-results/region.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (error) {
  await screenshot(h, 'region-host-error').catch(() => {})
  await screenshot(p, 'region-error').catch(() => {})
  throw error
} finally {
  await browser.close()
  await host.close()
}
