import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { desktop, button, click, screenshot, startServer, waitMedia } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'
const errors = []
const host = await desktop('mobile', errors),
  h = host.page
const browser = await openBrowser()
const context = await browser.newContext({
  ignoreHTTPSErrors: true,
  hasTouch: true,
  isMobile: true,
  viewport: { width: 390, height: 844 },
})
const p = await context.newPage()
p.setDefaultTimeout(10000)
collect(p, 'mobile-view', errors)
await p.addInitScript(() => {
  window.metrics = { wake: 0, release: 0, lock: 0, unlock: 0 }
  Object.defineProperty(navigator, 'wakeLock', {
    value: {
      async request(kind) {
        if (kind !== 'screen') throw Error('Unexpected wake lock')
        window.metrics.wake++
        const result = new EventTarget()
        result.release = async () => {
          window.metrics.release++
          result.dispatchEvent(new Event('release'))
        }
        return result
      },
    },
  })
  Object.defineProperty(screen.orientation, 'lock', {
    value: async (mode) => {
      if (mode !== 'landscape') throw Error('Unexpected orientation')
      window.metrics.lock++
    },
  })
  Object.defineProperty(screen.orientation, 'unlock', { value: () => window.metrics.unlock++ })
})
const count = (key, n) => p.waitForFunction(([k, v]) => window.metrics[k] === v, [key, n])
try {
  const url = await startServer(h)
  await p.goto(url)
  await button(p, '申请连接').waitFor()
  assert.equal(await p.evaluate(() => location.hash), '')
  const manifest = await p.evaluate(async () => {
    const ref = document.querySelector('link[rel=manifest]').href
    const resp = await fetch(ref)
    const data = await resp.json()
    const dimensions = []
    for (const icon of data.icons.filter((i) => i.type === 'image/png')) {
      const res = await fetch(new URL(icon.src, ref))
      const bmp = await createImageBitmap(await res.blob())
      dimensions.push([bmp.width, bmp.height])
      bmp.close()
    }
    return {
      path: new URL(data.start_url, ref).pathname,
      hash: new URL(data.start_url, ref).hash,
      scope: data.scope,
      dimensions,
    }
  })
  assert.deepEqual(manifest, {
    path: '/',
    hash: '',
    scope: './',
    dimensions: [
      [192, 192],
      [512, 512],
    ],
  })
  await click(p, '添加到主屏幕')
  await p.getByRole('dialog').getByText('iPhone 和 iPad').waitFor()
  await click(p, '知道了')
  await screenshot(p, 'mobile-start')
  await click(p, '申请连接')
  await click(h, '允许本次连接')
  await waitMedia(p, 10)
  await click(p, '画面与声音')
  await count('wake', 0)
  await p.getByRole('switch', { name: '会话期间常亮' }).click()
  await count('wake', 1)
  await click(p, '横屏全屏')
  await count('lock', 1)
  await button(p, '恢复自动旋转').waitFor()
  await click(p, '恢复自动旋转')
  await count('unlock', 1)
  await screenshot(p, 'mobile-display')
  await click(p, '收起面板')
  await click(h, '暂停')
  await count('release', 1)
  await click(h, '继续')
  await count('wake', 2)
  await click(p, '退出全屏')
  await click(p, '结束会话')
  await count('release', 2)
  assert.deepEqual(errors, [])
  const lifecycle = await p.evaluate(() => window.metrics)
  const result = {
    at: new Date().toISOString(),
    state: 'passed',
    manifest,
    simulatedWakeAndOrientation: lifecycle,
  }
  writeFileSync('test-results/mobile.json', JSON.stringify(result, null, 2))
  console.log(result)
} catch (e) {
  await screenshot(p, 'mobile-view-error').catch(() => {})
  console.log(
    await p
      .evaluate(() => ({ summary: document.body.innerText.slice(-440), metrics: window.metrics }))
      .catch(() => {}),
  )
  throw e
} finally {
  await browser.close()
  await host.close()
}
