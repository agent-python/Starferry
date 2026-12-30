import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { desktop, button, click, screenshot, startServer, invitation, waitMedia } from './harness.mjs'
import { openBrowser, collect, eventually } from './browser.mjs'

const errors = [],
  reports = []
const host = await desktop('split-host', errors),
  h = host.page
const browser = await openBrowser()
const viewer = await desktop('split-viewer', errors)
const b = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 1270, height: 800 } })
b.setDefaultTimeout(11000)
collect(b, 'split-browser', errors)
const read = (page) =>
  page.evaluate(() => {
    const c = document.querySelector('canvas')
    const rgb = Array.from(
      c
        .getContext('2d')
        .getImageData(Math.floor(c.width * 0.31), Math.floor(c.height * 0.19), 1, 1)
        .data.slice(0, 3),
    )
    return {
      width: c.width,
      height: c.height,
      rgb,
      noBridge: typeof window.star === 'undefined',
      noOpener: !window.opener,
      hash: location.hash,
      live: document.body.classList.contains('live'),
      screen: document.querySelector('strong').textContent,
    }
  })
async function check(native) {
  const v = native ? viewer.page : b
  const tabs = () => (native ? viewer.instance.windows() : b.context().pages())
  const start = await invitation(h)
  if (native) {
    await v.getByLabel('远程设备地址').fill(start)
    await click(v, '发起连接')
  } else {
    await v.goto(start)
    await click(v, '申请连接')
  }
  await h.getByRole('switch', { name: '允许切屏' }).evaluate((e) => e.click())
  await h.getByRole('switch', { name: '允许合并预览' }).evaluate((e) => e.click())
  await button(h, '允许本次连接').evaluate((e) => e.click())
  await waitMedia(v, 12)
  if (native) {
    const id = await h.evaluate(async () => (await window.star.boot()).share.active.id)
    await assert.rejects(
      v.evaluate((id) => window.star.split(id, 0, '12'.repeat(16), true), id),
      /合并预览/,
    )
    await assert.rejects(
      v.evaluate((id) => window.star.split(id, 0, 'invalid', true), id),
      /分窗参数无效/,
    )
  }
  await click(v, '画面与声音')
  await v.getByLabel('切换显示器').selectOption('starferry:grid')
  await v.waitForFunction(
    () =>
      document.querySelector('video').videoWidth / document.querySelector('video').videoHeight > 3.3,
  )
  const open = async (number) => {
    const prior = new Set(tabs())
    await click(v, '分窗查看 模拟显示器 ' + number)
    let child
    await eventually(
      () => {
        child = tabs().find((page) => !prior.has(page) && !page.isClosed())
        return !!child
      },
      'new window',
      5000,
    )
    child.setDefaultTimeout(6500)
    collect(child, 'window', errors)
    try {
      await child.waitForFunction(() => document.body?.classList.contains('live'))
      await eventually(
        async () => {
          const {
            rgb: [, g, b],
          } = await read(child)
          return number === 1 ? b > g + 25 : g > b + 5
        },
        'expected colored tile ' + number,
        4500,
      )
    } catch (e) {
      console.log(
        'child status',
        await read(child).catch(() => [child.isClosed(), 'closed']),
        await child
          .locator('body')
          .innerText()
          .catch(() => ''),
      )
      throw e
    }
    const data = await read(child)
    assert.equal(data.noBridge, true)
    assert.equal(data.noOpener, true)
    assert.equal(data.hash, '')
    assert.equal(data.screen, '模拟显示器 ' + number)
    assert.ok(data.width >= 320 && data.width <= 960 && data.height > 0 && data.height <= 540)
    return child
  }
  const one = await open(1),
    two = await open(2)
  await screenshot(v, native ? 'split-desktop' : 'split-browser')
  await screenshot(two, native ? 'detached-native' : 'detached-browser')
  const left = await read(one),
    right = await read(two)
  assert.notDeepEqual(left.rgb, right.rgb)
  await click(v, '收起面板')
  assert.ok((await read(one)).live && (await read(two)).live)
  await click(one, '关闭')
  await eventually(() => one.isClosed(), 'close first tile')
  assert.ok((await read(two)).live)
  await click(v, '画面与声音')
  await button(v, '分窗查看 模拟显示器 1').waitFor()
  await button(v, '收回 模拟显示器 2').waitFor()
  await button(h, '暂停').evaluate((e) => e.click())
  await eventually(() => two.isClosed(), 'pause closed both tiles')
  assert.ok(await button(v, '分窗查看 模拟显示器 2').isDisabled())
  await button(h, '继续').evaluate((e) => e.click())
  await waitMedia(v)
  await eventually(async () => await button(v, '分窗查看 模拟显示器 2').isEnabled(), 'resume')
  const again = await open(1)
  await v.getByLabel('切换显示器').selectOption('test-1')
  await eventually(() => again.isClosed(), 'switch closed tile')
  assert.equal(await v.locator('.split-panel').count(), 0)
  await v.getByLabel('切换显示器').selectOption('starferry:grid')
  const last = await open(2)
  await click(v, '收起面板')
  await click(v, '结束会话')
  await eventually(() => last.isClosed(), 'session closed tile')
  await button(h, '复制邀请链接').waitFor()
  reports.push({
    platform: native ? 'desktop' : 'browser',
    left,
    right,
    pauseClosed: true,
    switchClosed: true,
    endClosed: true,
  })
}
try {
  await startServer(h)
  if (!process.argv.includes('--native')) await check(false)
  if (!process.argv.includes('--web')) await check(true)
  assert.deepEqual(errors, [])
  const result = { at: new Date(), state: 'passed', reports }
  writeFileSync('test-results/split.json', JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result))
} catch (e) {
  console.log(
    'test',
    reports.length,
    'tabs',
    b.context().pages().length,
    viewer.instance.windows().length,
  )
  await screenshot(b, 'split-web-error').catch(() => {})
  await screenshot(viewer.page, 'split-native-error').catch(() => {})
  throw e
} finally {
  await browser.close()
  await viewer.close()
  await host.close()
}
