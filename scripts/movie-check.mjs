import { strict as assert } from 'node:assert'
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop, startServer, click, button, waitMedia, screenshot } from './harness.mjs'
import { eventually } from './browser.mjs'
const errors = []
const host = await desktop('movie-host', errors),
  h = host.page
const viewer = await desktop('movie-viewer', errors),
  v = viewer.page
const movies = () =>
  readdirSync(viewer.dir)
    .filter((i) => i.startsWith('星渡长录制-') && i.endsWith('.webm'))
    .sort()
    .map((i) => join(viewer.dir, i))
const size = (i) => (movies()[i] ? statSync(movies()[i]).size : 0)
const canPlay = async (i) =>
  v.evaluate(async (b64) => {
    const data = Uint8Array.from(atob(b64), (v) => v.charCodeAt(0))
    const url = URL.createObjectURL(new Blob([data], { type: 'video/webm' }))
    const video = document.createElement('video')
    video.src = url
    video.muted = true
    try {
      await Promise.race([
        video.play(),
        new Promise((_, reject) => setTimeout(() => reject(Error('play timeout')), 8000)),
      ])
      await new Promise((resolve) => setTimeout(resolve, 420))
      return [video.videoWidth, video.videoHeight, video.getVideoPlaybackQuality().totalVideoFrames]
    } finally {
      video.pause()
      video.removeAttribute('src')
      URL.revokeObjectURL(url)
    }
  }, readFileSync(movies()[i]).toString('base64'))
try {
  const url = await startServer(h)
  await v.getByLabel('远程设备地址').fill(url)
  await click(v, '发起连接')
  await h.getByRole('checkbox', { name: '截图与录制' }).check()
  await click(h, '允许本次连接')
  await waitMedia(v, 20)
  await click(v, '会话工具')
  await click(v, '长录制到文件')
  await h.getByText('对方录制中').waitFor()
  await eventually(() => size(0) > 2048, 'first streaming chunk')
  const first = size(0)
  await eventually(() => size(0) > first, 'incremental growth', 10000)
  await screenshot(v, 'record-to-file')
  await click(v, '结束录制')
  await h.getByText('对方录制中').waitFor({ state: 'detached' })
  await button(v, '长录制到文件').waitFor()
  const played = await canPlay(0)
  assert.ok(played[0] > 300 && played[1] > 200 && played[2] > 1)
  await click(v, '长录制到文件')
  await eventually(() => size(1) > 2048, 'second recording')
  await h.getByRole('switch', { name: '截图与录制' }).click()
  await v.locator('.record-pill').waitFor({ state: 'detached' })
  const stopped = size(1)
  await delay(1400)
  assert.equal(stopped, size(1))
  assert.ok(await button(v, '长录制到文件').isDisabled())
  await h.getByRole('switch', { name: '截图与录制' }).click()
  await click(v, '长录制到文件')
  await eventually(() => size(2) > 2048, 'record before hanging up')
  await click(v, '收起面板')
  await click(v, '结束会话')
  await v.getByRole('dialog').getByRole('button', { name: '结束会话' }).click()
  await v.locator('.shell').waitFor()
  const final = await canPlay(2)
  assert.ok(final[2] > 0)
  assert.deepEqual(errors, [])
  const result = {
    at: new Date().toISOString(),
    state: 'passed',
    incremental: true,
    manualStop: played,
    revocationStoppedGrowth: true,
    exitFlushed: final,
    sizes: movies().map((_, i) => size(i)),
  }
  writeFileSync('test-results/movies.json', JSON.stringify(result, null, 2))
  console.log(result)
} catch (e) {
  await screenshot(v, 'movie-viewer-error').catch(() => {})
  await screenshot(h, 'movie-host-error').catch(() => {})
  console.log((await v.locator('body').innerText()).slice(-380))
  throw e
} finally {
  await viewer.close()
  await host.close()
}
