import { makeScratch } from './scratch.mjs'
import { strict as assert } from 'node:assert'
import {
  cpSync,
  writeFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  realpathSync,
  lstatSync,
  mkdirSync,
} from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop, startServer, click, button, waitMedia, screenshot } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'

const target = Number(process.argv[2] || 270)
if (!Number.isFinite(target) || target < 1 || target > 400) throw Error('Invalid sample size')
const folder = resolve('test-results', 'recording-soak')
mkdirSync(folder, { recursive: true })
const app = makeScratch('movie-frozen')
for (const path of ['desktop', 'native', 'web', 'star.png'])
  cpSync(join('build', path), join(app, 'build', path), { recursive: true })
writeFileSync(
  join(app, 'package.json'),
  JSON.stringify({
    name: 'starferry-recording-test',
    version: '1.0.0',
    main: 'build/desktop/main.cjs',
  }),
)
const errors = []
const host = await desktop('movie-load-h', errors, undefined, app),
  h = host.page
const viewer = await desktop('movie-load-v', errors, undefined, app),
  v = viewer.page
let file, browser
const samples = [],
  start = Date.now()
const report = (state, extra = {}) => {
  const value = {
    state,
    at: new Date(),
    elapsedSec: Math.round((Date.now() - start) / 1000),
    targetMiB: target,
    errors,
    samples,
    ...extra,
  }
  writeFileSync(join(folder, 'summary.json'), JSON.stringify(value, null, 2))
}
try {
  assert.equal(await h.evaluate(() => window.star.testOnly), true)
  await h.evaluate(() => {
    // High motion content from anonymous generated pixels in the isolated synthetic desktop.
    const capture = HTMLCanvasElement.prototype.captureStream
    HTMLCanvasElement.prototype.captureStream = function (...params) {
      const media = capture.apply(this, params)
      if (this.width !== 1280 || this.height !== 720) return media
      const output = this.getContext('2d'),
        tile = document.createElement('canvas')
      tile.width = 620
      tile.height = 336
      const src = tile.getContext('2d'),
        data = src.createImageData(tile.width, tile.height)
      const words = new Uint32Array(data.data.buffer)
      let round = 0
      const timer = setInterval(() => {
        if (!media.active) {
          clearInterval(timer)
          return
        }
        let seed = ++round * 47
        for (let i = 0; i < words.length; i++) {
          seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
          words[i] = seed | 0xff000000
        }
        src.putImageData(data, 0, 0)
        output.drawImage(tile, 22, 18, 1232, 672)
        output.fillStyle = '#142a65'
        output.fillRect(45, 50, 380, 62)
        output.fillStyle = '#fff'
        output.font = 'bold 24px sans-serif'
        output.fillText('星渡 · 录制测试   ' + round, 64, 90)
      }, 39)
      return media
    }
  })
  const url = await startServer(h)
  await v.getByLabel('远程设备地址').fill(url)
  await click(v, '发起连接')
  await h.getByRole('checkbox', { name: '截图与录制' }).check()
  await click(h, '允许本次连接')
  await waitMedia(v, 20)
  await click(v, '会话工具')
  await click(v, '长录制到文件')
  await h.getByText('对方录制中').waitFor()
  const since = Date.now()
  let previous = 0
  while (previous < target * 1048576) {
    await delay(12000)
    assert.ok(Date.now() - since < 900000, 'File did not reach requested size within 15 minutes')
    const name = readdirSync(viewer.dir).find((v) => /^星渡长录制-\d+\.webm$/.test(v))
    assert.ok(name)
    file = join(viewer.dir, name)
    const size = statSync(file).size
    assert.ok(size > previous, 'Movie file stopped growing')
    previous = size
    const workingSetMiB = await viewer.instance.evaluate(({ app }) =>
      Math.round(app.getAppMetrics().reduce((n, p) => n + p.memory.workingSetSize, 0) / 1024),
    )
    const metrics = await v.evaluate(() => {
      const video = document.querySelector('video')
      return {
        frames: video.getVideoPlaybackQuality().totalVideoFrames,
        heapMiB: Math.round((performance.memory?.usedJSHeapSize || 0) / 1048576),
        width: video.videoWidth,
        height: video.videoHeight,
      }
    })
    const sample = {
      seconds: Math.round((Date.now() - since) / 1000),
      bytes: size,
      workingSetMiB,
      ...metrics,
    }
    samples.push(sample)
    assert.deepEqual(errors, [])
    if (samples.length % 6 === 1) console.log(sample)
    report('recording')
  }
  await click(v, '结束录制')
  await button(v, '长录制到文件').waitFor()
  await h.getByText('对方录制中').waitFor({ state: 'detached' })
  const recordedSec = (Date.now() - since) / 1000,
    bytes = statSync(file).size
  await click(v, '收起面板')
  await click(v, '结束会话')
  await button(h, '复制邀请链接').waitFor()
  await click(h, '关闭共享')
  report('playback', { recordedSec, bytes })
  browser = await openBrowser(['--mute-audio'])
  const page = await browser.newPage()
  collect(page, 'movie-playback', errors)
  await page.setContent('<input type="file"><video muted playsinline></video>')
  await page.locator('input').setInputFiles(file)
  await page.evaluate(async () => {
    const video = document.querySelector('video')
    video.src = URL.createObjectURL(document.querySelector('input').files[0])
    video.playbackRate = 6
    await video.play()
  })
  await page.waitForFunction(
    () => document.querySelector('video').ended || document.querySelector('video').error,
    null,
    { timeout: Math.floor(recordedSec * 650 + 30000) },
  )
  const playback = await page.evaluate(() => {
    const video = document.querySelector('video')
    return {
      ended: video.ended,
      seconds: video.currentTime,
      width: video.videoWidth,
      height: video.videoHeight,
      frames: video.getVideoPlaybackQuality().totalVideoFrames,
      error: video.error?.message,
    }
  })
  assert.ok(
    playback.ended &&
      playback.width > 0 &&
      playback.height > 0 &&
      playback.seconds > recordedSec * 0.88,
  )
  assert.deepEqual(errors, [])
  await browser.close()
  browser = undefined
  const expected = realpathSync(viewer.dir)
  if (
    dirname(expected) !== realpathSync('.scratch') ||
    dirname(realpathSync(file)) !== expected ||
    !lstatSync(file).isFile()
  )
    throw Error('Unexpected test directory')
  unlinkSync(file)
  report('passed', { recordedSec, bytes, playback })
  console.log({ recordedSec, bytes, playback })
} catch (e) {
  report('failed', { reason: String(e).slice(0, 450) })
  await screenshot(v, 'movie-soak-error').catch(() => {})
  throw e
} finally {
  await browser?.close()
  await viewer.close()
  await host.close()
}
