import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { firefox, webkit } from 'playwright'
import { desktop, button, startServer, click, screenshot } from './harness.mjs'
const records = [],
  errors = []
const pc = await desktop('stream-browsers', errors)
const host = pc.page
try {
  for (const kind of [firefox, webkit]) {
    const engine = kind.name()
    const browser = await kind.launch({ headless: true })
    let page
    try {
      page = await browser.newPage({
        viewport: { width: 414, height: 896 },
        ignoreHTTPSErrors: true,
        locale: 'zh-CN',
      })
      page.setDefaultTimeout(10500)
      page.on('pageerror', (e) => errors.push(engine + ': ' + String(e).slice(0, 130)))
      await host.evaluate(async () => {
        const { settings } = await window.star.boot()
        settings.network.mediaPath = 'web'
        await window.star.configure(settings)
      })
      const url = await startServer(host)
      await page.goto(url)
      const info = await page.evaluate(() => ({
        secure: window.isSecureContext,
        rtc: typeof RTCPeerConnection,
        canvas: typeof HTMLCanvasElement.prototype.captureStream,
        video: typeof VideoDecoder,
        audio: typeof AudioDecoder,
        media: typeof MediaStream,
      }))
      console.log(engine, info)
      await click(page, '仅观看')
      await click(page, '申请连接')
      await host.getByRole('switch', { name: '允许切屏' }).click()
      await click(host, '允许本次连接')
      const check = async () => {
        if (info.canvas === 'undefined' || info.media === 'undefined') {
          await page.waitForFunction(
            () =>
              document.querySelector('.stream-surface canvas')?.width &&
              !document.querySelector('.stage-message'),
            null,
            { timeout: 20000 },
          )
          await page.waitForFunction(() => {
            const source = document.querySelector('.stream-surface canvas')
            const target = document.createElement('canvas')
            target.width = 80
            target.height = 44
            const ctx = target.getContext('2d')
            ctx.drawImage(source, 0, 0, target.width, target.height)
            const color = ctx
              .getImageData(0, 0, target.width, target.height)
              .data.reduce((s, v, i) => (i % 4 === 3 ? s : (s * 31 + v) >>> 0), 1)
            if (color === 1) return false
            if (!window.initialColor) window.initialColor = color
            return window.initialColor !== color
          })
          await page.evaluate(() => {
            window.initialColor = null
          })
          return
        }
        await page.waitForFunction(
          () =>
            !!document.querySelector('video')?.videoWidth && !document.querySelector('.stage-message'),
          null,
          { timeout: 20000 },
        )
        const t = await page
          .locator('.stage video')
          .first()
          .evaluate((v) => v.currentTime)
        await page.waitForFunction((t) => document.querySelector('video').currentTime > t + 0.5, t)
      }
      await check()
      console.log('video')
      await click(page, '画面与声音')
      await page.getByLabel('切换显示器').selectOption('test-2')
      await page.waitForFunction(
        () =>
          Math.abs(
            (document.querySelector('.stream-surface canvas')?.width ||
              document.querySelector('video').videoWidth) /
              (document.querySelector('.stream-surface canvas')?.height ||
                document.querySelector('video').videoHeight) -
              1.6,
          ) < 0.01,
      )
      await click(page, '收起面板')
      console.log('switched')
      await click(host, '暂停')
      await page.getByText('对方已暂停共享').waitFor()
      await click(host, '继续')
      await check()
      await click(page, '网络统计')
      await page.getByText('加密连接 · WSS', { exact: true }).first().waitFor()
      await screenshot(page, 'stream-' + engine)
      const stats = await page.evaluate(() => ({
        width:
          document.querySelector('.stream-surface canvas')?.width ||
          document.querySelector('video')?.videoWidth,
        height:
          document.querySelector('.stream-surface canvas')?.height ||
          document.querySelector('video')?.videoHeight,
        codec: document.body.innerText.match(/VP8|JPEG/)?.[0],
      }))
      records.push({ engine, info, stats, watch: true, switched: true, resumed: true })
      console.log('PASS', engine, stats)
      await click(host, '结束会话')
      await page.waitForFunction(() => !document.querySelector('video,.stream-surface canvas'))
    } catch (e) {
      errors.push(engine + ': ' + e.message.split('\n')[0])
      console.log(
        'FAIL',
        engine,
        e.stack
          .split('\n')
          .filter((s) => s.includes('stream-browsers'))
          .join(' '),
      )
      if (page)
        console.log(
          await page
            .evaluate(() => ({
              stage: document.querySelector('.stage-message')?.innerText,
              width: document.querySelector('video')?.videoWidth,
              error: document.querySelector('.toast')?.innerText,
            }))
            .catch(() => ({})),
        )
    } finally {
      await browser.close()
      if (await button(host, '结束会话').count()) await click(host, '结束会话').catch(() => {})
      if (await button(host, '关闭共享').count()) await click(host, '关闭共享')
      await button(host, '开启共享').waitFor()
      writeFileSync('test-results/stream-browsers.json', JSON.stringify({ records, errors }, null, 2))
    }
  }
  assert.deepEqual(errors, [])
  assert.equal(records.length, 2)
} finally {
  await pc.close()
}
