import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { desktop, button, click, screenshot, startServer, waitMedia } from './harness.mjs'
import { eventually } from './browser.mjs'

const errors = []
const host = await desktop('compact-host', errors),
  h = host.page
const viewer = await desktop('compact-viewer', errors),
  v = viewer.page
const scan = () =>
  viewer.instance.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))
    const rect = w.getBounds()
    return { ...rect, min: w.getMinimumSize(), top: w.isAlwaysOnTop(), hidden: !w.isVisible() }
  })
const invoke = (p, text) => button(p, text).evaluate((b) => b.click())
const miniature = async () => {
  await invoke(v, '会话工具')
  await invoke(v, '置顶小窗')
  await v.locator('.compact-session').waitFor()
  await eventually(async () => {
    const w = await scan()
    return w.top && w.width <= 595 && w.min[0] === 360
  }, 'always-on-top compact bounds')
  assert.equal(await v.locator('.stage.interactive').count(), 0)
  assert.ok(
    await v.evaluate(
      () => window.before === document.querySelector('video').srcObject.getVideoTracks()[0],
    ),
  )
  return scan()
}
try {
  const initial = await scan()
  assert.ok(initial.hidden && !initial.top)
  await assert.rejects(
    v.evaluate(() => window.star.compact('not-connected', 1)),
    /正在观看/,
  )
  await v.evaluate(() => {
    const send = RTCDataChannel.prototype.send
    window.events = []
    RTCDataChannel.prototype.send = function (data) {
      if (typeof data === 'string') {
        const msg = JSON.parse(data)
        if (msg.t === 'input' && msg.event.t !== 'pulse') window.events.push(msg.event)
      }
      return send.apply(this, arguments)
    }
  })
  await v.getByLabel('远程设备地址').fill(await startServer(h))
  await invoke(v, '发起连接')
  await h.getByRole('switch', { name: '允许切屏' }).evaluate((s) => s.click())
  await invoke(h, '允许本次连接')
  await waitMedia(v, 6)
  await v.locator('.stage.interactive').waitFor()
  const cursor = () => v.locator('.video-frame').evaluate((e) => getComputedStyle(e).cursor)
  assert.match(await cursor(), /data:image\/svg/)
  await invoke(v, '画面与声音')
  await v.locator('.screen-facts').waitFor()
  assert.equal(await v.evaluate(() => window.star.viewerScreen()), '1920 1080 60')
  await v.locator('.screen-facts').getByText('1920 × 1080 · 60 Hz', { exact: true }).waitFor()
  const localPointer = v.getByRole('switch', { name: '高亮本地指针' })
  await localPointer.click()
  assert.doesNotMatch(await cursor(), /data:image\/svg/)
  await localPointer.click()
  assert.match(await cursor(), /data:image\/svg/)
  await invoke(v, '收起面板')
  const id = await h.evaluate(async () => (await window.star.boot()).share.active.id)
  await assert.rejects(
    h.evaluate((id) => window.star.compact(id, 1.5), id),
    /正在观看/,
  )
  await assert.rejects(
    v.evaluate((id) => window.star.compact(id, -1), id),
    /画面大小/,
  )
  await v.evaluate(() => {
    window.before = document.querySelector('video').srcObject.getVideoTracks()[0]
  })
  await v.keyboard.down('a')
  await v.waitForFunction(() => window.events.some((e) => e.t === 'key' && e.code === 'KeyA' && e.down))
  const compact = await miniature()
  await v.waitForFunction(() =>
    window.events
      .slice(window.events.findIndex((e) => e.t === 'key' && e.down))
      .some((e) => e.t === 'reset' || (e.t === 'key' && !e.down)),
  )
  await v.keyboard.up('a')
  await v.evaluate(() => {
    window.events = []
  })
  await v.keyboard.press('b')
  await v.locator('.video-frame').click()
  await v.mouse.wheel(22, 36)
  await v.waitForTimeout(200)
  assert.deepEqual(await v.evaluate(() => window.events.filter((e) => e.t !== 'reset')), [])
  assert.ok(compact.hidden)
  assert.doesNotMatch(await cursor(), /data:image\/svg/)
  const fit = await v.locator('.compact-head').evaluate((e) => e.scrollWidth <= e.clientWidth + 1)
  assert.ok(fit)
  await screenshot(v, 'compact')
  await invoke(v, '切换下一画面')
  await v.waitForFunction(
    () =>
      Math.abs(
        document.querySelector('video').videoWidth / document.querySelector('video').videoHeight - 1.6,
      ) < 0.05,
  )
  await invoke(h, '暂停')
  await v.getByText('对方已暂停共享').waitFor()
  assert.ok(await button(v, '切换下一画面').isDisabled())
  await invoke(h, '继续')
  await waitMedia(v)
  await invoke(h, '聊天与剪贴板')
  await h.getByLabel('发送消息').fill('请查看第二块屏幕')
  await invoke(h, '发送')
  await button(v, '还原并查看消息').waitFor()
  await screenshot(v, 'compact-message')
  await invoke(v, '还原并查看消息')
  await v.locator('.bubble').filter({ hasText: '请查看第二块屏幕' }).waitFor()
  await v.locator('.stage.interactive').waitFor()
  assert.deepEqual(await scan(), initial)
  await invoke(v, '会话工具')
  await invoke(v, '窗口置顶')
  await button(v, '取消置顶').waitFor()
  await invoke(v, '置顶小窗')
  await v.locator('.compact-session').waitFor()
  await eventually(async () => (await scan()).min[0] === 360, 'second compact cycle')
  await v.keyboard.press('Escape')
  await v.locator('.stage.interactive').waitFor()
  assert.deepEqual(await scan(), { ...initial, top: true })
  await miniature()
  await invoke(h, '结束会话')
  await button(v, '发起连接').waitFor()
  await eventually(async () => !(await scan()).top, 'clear floating mode on disconnect')
  assert.deepEqual(await scan(), initial)
  assert.ok(await v.evaluate(() => window.before.readyState === 'ended'))
  await v.locator('.demo-tile').evaluate((b) => b.click())
  await waitMedia(v)
  await v.evaluate(() => {
    window.before = document.querySelector('video').srcObject.getVideoTracks()[0]
  })
  await miniature()
  await invoke(v, '结束会话')
  await button(v, '发起连接').waitFor()
  await eventually(async () => !(await scan()).top, 'restore after demo')
  assert.deepEqual(await scan(), initial)
  assert.deepEqual(errors, [])
  const report = {
    state: 'passed',
    at: new Date(),
    scope: 'two hidden local Electron sessions and built-in practice',
    width: compact.width,
    height: compact.height,
    sameTrack: true,
    miniatureInput: 0,
    release: true,
    pause: true,
    chat: true,
    switch: true,
    pinRestored: true,
    geometryRestored: true,
    remoteDisconnect: true,
    practice: true,
  }
  writeFileSync('test-results/compact.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (err) {
  await screenshot(h, 'compact-host-error').catch(() => {})
  await screenshot(v, 'compact-view-error').catch(() => {})
  throw err
} finally {
  await host.close()
  await viewer.close()
}
