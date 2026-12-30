import { strict as assert } from 'node:assert'
import { desktop, button, click, screenshot, startServer, waitMedia } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
const errors = []
const host = await desktop('shot-host', errors)
const h = host.page
const browser = await openBrowser()
const p = await browser.newPage({
  ignoreHTTPSErrors: true,
  acceptDownloads: true,
  viewport: { width: 1100, height: 740 },
})
p.setDefaultTimeout(14000)
collect(p, 'snapshot-viewer', errors)
try {
  await p.goto(await startServer(h))
  await click(p, '仅观看')
  await click(p, '申请连接')
  await h.getByRole('switch', { name: '允许切屏' }).evaluate((el) => el.click())
  await button(h, '允许本次连接').evaluate((el) => el.click())
  await waitMedia(p, 4)
  await click(p, '会话工具')
  assert.equal(await button(p, '获取源画面截图').count(), 0)
  const grant = h.getByRole('switch', { name: '截图与录制' })
  await grant.evaluate((el) => el.click())
  await button(p, '获取源画面截图').waitFor()
  await click(p, '画面与声音')
  await p.getByLabel('切换显示器').selectOption('test-2')
  await p.waitForFunction(() => document.querySelector('video')?.videoWidth === 1440)
  await click(p, '省流')
  await p.waitForFunction(() => document.querySelector('video')?.videoHeight <= 720)
  const received = await p.evaluate(() => {
    const v = document.querySelector('video')
    return [v.videoWidth, v.videoHeight]
  })
  await click(p, '会话工具')
  await click(p, '获取源画面截图')
  await button(p, '保存原图').waitFor()
  const image = p.getByAltText('采集端 PNG 预览')
  await image.evaluate((img) => img.decode())
  assert.deepEqual(await image.evaluate((img) => [img.naturalWidth, img.naturalHeight]), [1440, 900])
  await screenshot(p, 'source-frame')
  const [download] = await Promise.all([p.waitForEvent('download'), click(p, '保存原图')])
  await download.saveAs('test-results/source-original.png')
  const stored = readFileSync('test-results/source-original.png')
  const dimensions = [stored.readUInt32BE(16), stored.readUInt32BE(20)]
  assert.deepEqual(dimensions, [1440, 900])
  assert.ok(stored.byteLength > 32000)
  assert.ok(received[1] < dimensions[1])
  await click(p, '查看原图细节')
  const lab = p.getByRole('dialog', { name: '查看源画面' })
  await lab.waitFor()
  const img = lab.getByAltText('原始截图')
  await img.evaluate((img) => img.decode())
  await p.waitForFunction(() =>
    document.querySelector('.shot-value strong')?.textContent.startsWith('#'),
  )
  await p.waitForTimeout(200)
  const source = p.locator('.shot-raw')
  const point = async (x, y) => {
    const f = await source.boundingBox()
    return { x: Math.round(f.x + f.width * x), y: Math.round(f.y + f.height * y) }
  }
  const coord = async ({ x, y }) => {
    const f = await source.boundingBox()
    return [Math.floor(((x - f.x) * 1440) / f.width), Math.floor(((y - f.y) * 900) / f.height)]
  }
  const select = await point(0.27, 0.47),
    [px, py] = await coord(select)
  await p.mouse.click(select.x, select.y)
  await p.keyboard.press('ArrowRight')
  const expected = await img.evaluate(
    (img, [x, y]) => {
      const c = document.createElement('canvas')
      c.width = c.height = 1
      const d = c.getContext('2d')
      d.drawImage(img, -x, -y)
      return (
        '#' +
        Array.from(d.getImageData(0, 0, 1, 1).data.slice(0, 3))
          .map((n) => n.toString(16).padStart(2, '0'))
          .join('')
          .toUpperCase()
      )
    },
    [px + 1, py],
  )
  assert.equal(await lab.locator('.shot-value strong').innerText(), expected)
  assert.ok((await lab.locator('.shot-value small').innerText()).includes(px + 1 + ', ' + py))
  await screenshot(p, 'pixel-inspection')
  await click(p, '原图放大')
  await click(p, '原图放大')
  await click(p, '选区')
  const a = await point(0.63, 0.65),
    b = await point(0.41, 0.42)
  const [right, bottom] = await coord(a),
    [left, top] = await coord(b)
  const width = right - left + 1,
    height = bottom - top + 1
  await p.mouse.move(a.x, a.y)
  await p.mouse.down()
  await p.mouse.move(b.x, b.y, { steps: 9 })
  await p.mouse.up()
  assert.equal(await lab.locator('.shot-value strong').innerText(), width + ' × ' + height)
  await screenshot(p, 'region-selection')
  const [regionDownload] = await Promise.all([p.waitForEvent('download'), click(p, '保存选区')])
  await regionDownload.saveAs('test-results/source-section.png')
  const data = readFileSync('test-results/source-section.png')
  assert.deepEqual([data.readUInt32BE(16), data.readUInt32BE(20)], [width, height])
  const pixels = await img.evaluate(
    async (img, { base64, left, top, width, height }) => {
      const png = await createImageBitmap(
        new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: 'image/png' }),
      )
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      ctx.drawImage(img, -left, -top)
      const original = ctx.getImageData(0, 0, width, height).data
      ctx.drawImage(png, 0, 0)
      const saved = ctx.getImageData(0, 0, width, height).data
      png.close()
      return saved.every((value, i) => value === original[i]) ? width * height : 0
    },
    { base64: data.toString('base64'), left, top, width, height },
  )
  assert.equal(pixels, width * height)
  await click(p, '显示完整原图')
  await click(p, '取色')
  const formats = [
    [390, 844],
    [844, 390],
    [320, 600],
    [600, 364],
    [1160, 790],
  ]
  for (const [width, height] of formats) {
    await p.setViewportSize({ width, height })
    await p.waitForTimeout(160)
    const checks = await lab.evaluate((box) => {
      const frame = box.getBoundingClientRect()
      const inside = [...box.querySelectorAll('button,.shot-stage,.shot-value')].every((e) => {
        const r = e.getBoundingClientRect()
        return (
          r.left >= frame.left - 1 &&
          r.top >= frame.top - 1 &&
          r.right <= frame.right + 1 &&
          r.bottom <= frame.bottom + 1
        )
      })
      return {
        inside,
        overflow: box.scrollWidth > box.clientWidth + 2 || box.scrollHeight > box.clientHeight + 2,
        view: box.querySelector('.shot-stage').clientHeight > 104,
      }
    })
    if (width === 390 || width === 844) await screenshot(p, 'viewer-pixel-' + width)
    assert.deepEqual(
      checks,
      { inside: true, overflow: false, view: true },
      'layout ' + width + ' × ' + height,
    )
  }
  await grant.evaluate((el) => el.click())
  await lab.waitFor({ state: 'detached' })
  await image.waitFor({ state: 'detached' })
  assert.equal(await button(p, '获取源画面截图').count(), 0)
  assert.equal(await h.getByRole('switch', { name: '收发文件' }).getAttribute('aria-checked'), 'false')
  await click(p, '收起面板')
  await click(p, '结束会话')
  await button(h, '复制邀请链接').waitFor()
  assert.deepEqual(errors, [])
  const report = {
    at: new Date(),
    state: 'passed',
    received,
    dimensions,
    bytes: stored.length,
    clearedOnRevoke: true,
    sampled: expected,
    verifiedPixels: pixels,
    cropped: [width, height],
    viewports: formats,
  }
  writeFileSync('test-results/snapshot.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (error) {
  await screenshot(h, 'shot-host-error').catch(() => {})
  await screenshot(p, 'shot-error').catch(() => {})
  throw error
} finally {
  await browser.close()
  await host.close()
}
