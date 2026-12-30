import { strict as assert } from 'node:assert'
import { desktop, button, click, screenshot, startServer, waitMedia } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const errors = []
const host = await desktop('clipboard', errors),
  h = host.page
const browser = await openBrowser()
const p = await browser.newPage({
  ignoreHTTPSErrors: true,
  viewport: { width: 393, height: 852 },
  isMobile: true,
  hasTouch: true,
})
p.setDefaultTimeout(9000)
collect(p, 'phone', errors)
await p.addInitScript(() => {
  window.fakeReads = 0
  Object.defineProperty(navigator, 'clipboard', {
    value: {
      async read() {
        window.fakeReads++
        const canvas = document.createElement('canvas')
        canvas.width = 481
        canvas.height = 274
        const ctx = canvas.getContext('2d')
        const gradient = ctx.createLinearGradient(0, 0, 481, 274)
        gradient.addColorStop(0, '#2847ba')
        gradient.addColorStop(1, '#80bed5')
        ctx.fillStyle = gradient
        ctx.fillRect(0, 0, 481, 274)
        ctx.font = 'bold 36px sans-serif'
        ctx.fillStyle = '#fff'
        ctx.fillText('星渡 · 从剪贴板发送', 40, 112)
        ctx.font = '20px sans-serif'
        ctx.fillText('PNG    |    481 × 274', 43, 165)
        window.sourcePixels = ctx.getImageData(0, 0, 481, 274).data
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
        return [{ types: ['image/png'], getType: async () => blob }]
      },
    },
  })
})
const findFiles = () => readdirSync(host.dir).filter((i) => i.startsWith('剪贴板图片-'))
try {
  await p.goto(await startServer(h))
  await click(p, '申请连接')
  for (const name of ['交换剪贴板', '收发文件'])
    await h.getByRole('checkbox', { name, exact: true }).check()
  await click(h, '允许本次连接')
  await waitMedia(p)
  await click(h, '聊天与剪贴板')
  await click(h, '交换剪贴板')
  await click(h, '粘贴图片')
  await h.locator('.clip-image img').waitFor()
  assert.ok(
    await h.locator('.clip-image img').evaluate(async (img) => {
      await img.decode()
      return img.naturalWidth > 0
    }),
  )
  await click(h, '取消')
  await click(h, '会话权限')
  await click(p, '聊天与剪贴板')
  await click(p, '交换剪贴板')
  assert.equal(await p.evaluate(() => window.fakeReads), 0)
  await click(p, '粘贴图片')
  await p.getByRole('dialog', { name: '发送剪贴板图片' }).waitFor()
  await screenshot(p, 'clip-image')
  assert.equal(findFiles().length, 0)
  await h.getByRole('switch', { name: '收发文件' }).click()
  await p.locator('.clip-image').waitFor({ state: 'detached' })
  assert.equal(await button(p, '粘贴图片').count(), 0)
  assert.equal(
    await h.evaluate(async () => {
      try {
        await window.star.clipImage((await window.star.boot()).share.active.id)
        return false
      } catch {
        return true
      }
    }),
    true,
  )
  await h.getByRole('switch', { name: '收发文件' }).click()
  await click(p, '粘贴图片')
  await click(p, '确认发送图片')
  await button(h, '接收').waitFor()
  assert.equal(findFiles().length, 0)
  await click(h, '接收')
  await button(h, '校验通过').waitFor()
  const saved = findFiles()
  assert.equal(saved.length, 1)
  const data = readFileSync(join(host.dir, saved[0]))
  const same = await p.evaluate(async (b64) => {
    const data = Uint8Array.from(atob(b64), (x) => x.charCodeAt(0))
    const image = await createImageBitmap(new Blob([data], { type: 'image/png' }))
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const ctx = canvas.getContext('2d')
    ctx.drawImage(image, 0, 0)
    const dest = ctx.getImageData(0, 0, image.width, image.height).data
    return (
      dest.length === window.sourcePixels.length && dest.every((v, i) => v === window.sourcePixels[i])
    )
  }, data.toString('base64'))
  assert.equal(same, true)
  assert.equal(await p.evaluate(() => window.fakeReads), 2)
  await click(p, '收起面板')
  await click(p, '结束会话')
  assert.deepEqual(errors, [])
  const result = {
    at: new Date().toISOString(),
    state: 'passed',
    automaticReads: 0,
    nativeSimulation: true,
    revoked: true,
    bytes: data.length,
    samePixels: same,
  }
  writeFileSync('test-results/clip-image.json', JSON.stringify(result, null, 2))
  console.log(result)
} catch (e) {
  await screenshot(p, 'clip-error').catch(() => {})
  await screenshot(h, 'clip-host-error').catch(() => {})
  console.log((await h.locator('body').innerText()).slice(-380))
  throw e
} finally {
  await browser.close()
  await host.close()
}
