import { strict as assert } from 'node:assert'
import { desktop, screenshot, startServer, waitMedia, click } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'
const errors = []
const h = await desktop('owner-dock', errors)
const browser = await openBrowser()
try {
  const p = await browser.newPage({
    viewport: { width: 393, height: 852 },
    hasTouch: true,
    isMobile: true,
    ignoreHTTPSErrors: true,
  })
  p.setDefaultTimeout(14000)
  collect(p, 'owner-dock', errors)
  await p.goto(await startServer(h.page))
  await p.getByPlaceholder('输入用于本机确认的名称').fill('本人手机')
  await click(p, '申请连接')
  await click(h.page, '允许本次连接')
  await waitMedia(p)
  await click(p, '放大点按区域')
  await click(p, '手机输入')
  const input = p.getByRole('textbox', { name: '发往远程输入框' })
  await input.fill('星渡 · 输入测试')
  for (const [width, height] of [
    [393, 480],
    [320, 420],
    [740, 320],
  ]) {
    await p.setViewportSize({ width, height })
    await p.waitForFunction(() => {
      const a = document.querySelector('.phone-dock')?.getBoundingClientRect(),
        b = document.querySelector('.stage')?.getBoundingClientRect()
      return (
        a &&
        b &&
        a.bottom <= window.innerHeight + 1 &&
        a.right <= window.innerWidth + 1 &&
        b.height > 80 &&
        b.bottom <= a.top + 1
      )
    })
    await screenshot(p, 'owner-input-' + width)
  }
  await click(p, '发送到远程输入框')
  assert.equal(await input.inputValue(), '')
  await click(p, '收起手机输入')
  await p.setViewportSize({ width: 393, height: 852 })
  await click(p, '还原画面')
  await p.locator('.session-toolbar').waitFor()
  assert.deepEqual(errors, [])
  console.log('Mobile input and viewport checks passed')
} finally {
  await browser.close()
  await h.close()
}
