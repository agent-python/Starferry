import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { desktop, click, screenshot, waitMedia } from './harness.mjs'
const errors = []
const { instance, page: p, close } = await desktop('guide', errors, undefined, '.', ['--page=guide'])
const find = p.getByLabel('搜索使用指南')
const topic = p.locator('.help-topics details')
const check = () =>
  p.evaluate(() => ({
    peers: window.connections.length,
    live: window.connections.filter((c) => c.connectionState !== 'closed').length,
    tracks: window.captured.length,
    playing: window.captured.filter((t) => t.readyState !== 'ended').length,
    permission: window.permission,
  }))
try {
  await find.waitFor()
  await p.evaluate(() => {
    window.permission = 0
    window.captured = []
    window.connections = []
    for (const name of ['getDisplayMedia', 'getUserMedia'])
      navigator.mediaDevices[name] = async () => {
        window.permission++
        throw Error('No capture allowed')
      }
    const original = HTMLCanvasElement.prototype.captureStream
    HTMLCanvasElement.prototype.captureStream = function () {
      const stream = original.apply(this, arguments)
      window.captured.push(...stream.getTracks())
      return stream
    }
    const PC = window.RTCPeerConnection
    window.RTCPeerConnection = class extends PC {
      constructor(opts) {
        super(opts)
        if (opts?.iceServers?.length) window.permission++
        window.connections.push(this)
      }
    }
    const blobs = new Map()
    const objectURL = URL.createObjectURL
    URL.createObjectURL = function (file) {
      const url = objectURL.call(this, file)
      if (file.type === 'application/json') blobs.set(url, file)
      return url
    }
    HTMLAnchorElement.prototype.click = function () {
      window.saved = blobs.get(this.href)?.text()
    }
  })
  assert.ok((await topic.count()) >= 36)
  await topic.first().locator('summary').click()
  await screenshot(p, 'guide')
  await click(p, '键鼠手柄')
  assert.ok((await topic.count()) >= 7)
  for (const label of ['精细指针', '漂移', '直接触控', '组合键'])
    assert.ok((await topic.locator('summary').filter({ hasText: label }).count()) > 0)
  assert.equal(await topic.locator('summary').filter({ hasText: '对讲、按住说话' }).count(), 0)
  await find.fill('断点续传')
  await click(p, '在全部分类中搜索')
  await click(p, '打开通用设置')
  await p.getByText('保留断点以便续传', { exact: true }).waitFor()
  await click(p, '使用指南')
  await find.fill('ｔｕｒｎ　信令')
  await click(p, '前往网络设置')
  await p.getByText('自托管跨网连接').waitFor()
  await click(p, '使用指南')
  await find.fill('不存在的文本')
  await click(p, '查看全部问题')
  assert.equal(await find.inputValue(), '')
  await find.fill('ＸＢＯＸ 漂移')
  await click(p, '本机检测手柄')
  await p.getByRole('dialog', { name: '手柄检测' }).waitFor()
  await click(p, '关闭对话框')
  await click(p, '清除搜索')
  await click(p, '本机自检')
  await click(p, '开始检测')
  await p.waitForFunction(() => window.captured.length > 0)
  await click(p, '停止检测')
  await p.waitForFunction(() => window.captured.every((t) => t.readyState === 'ended'))
  assert.deepEqual(await check(), { peers: 2, live: 0, tracks: 1, playing: 0, permission: 0 })
  await click(p, '开始检测')
  await p.getByText('本机回环通过').waitFor({ timeout: 22000 })
  await screenshot(p, 'self-test')
  assert.equal(await p.locator('[data-status=ok]').count(), 4)
  await click(p, '导出自检结果')
  const result = JSON.parse(await p.evaluate(() => window.saved))
  assert.deepEqual(
    Object.keys(result).sort(),
    'adapter bytes codec connected echo elapsed fps frames height inputHelper state test time transfer version video width'
      .split(' ')
      .sort(),
  )
  assert.equal(result.bytes, 65541)
  assert.equal(result.state, 'passed')
  assert.ok(
    result.frames > 5 &&
      result.width > 0 &&
      result.height > 0 &&
      result.video &&
      result.echo &&
      result.transfer,
  )
  writeFileSync('test-results/self-test.json', JSON.stringify(result, null, 2))
  await click(p, '重新检测')
  await p.waitForFunction(() => window.captured.length === 3)
  await p.keyboard.press('Escape')
  await p.waitForFunction(() => window.captured.every((t) => t.readyState === 'ended'))
  assert.deepEqual(await check(), { peers: 6, live: 0, tracks: 3, playing: 0, permission: 0 })
  assert.equal((await p.evaluate(() => window.star.boot())).share.status, 'off')
  await instance.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(880, 610))
  await p.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await find.fill('丢包')
  await p.waitForTimeout(180)
  await screenshot(p, 'guide-small')
  assert.ok(
    await p.evaluate(() =>
      ['.page', '.guide-search', '.guide-start', '.help-topics'].every((selector) => {
        const el = document.querySelector(selector)
        return el.scrollWidth <= el.clientWidth + 1
      }),
    ),
  )
  await click(p, '进入体验')
  await waitMedia(p, 12)
  await click(p, '结束会话')
  assert.deepEqual(errors, [])
  console.log(
    JSON.stringify(
      { result, search: true, stop: true, dispose: true, settings: true, practice: true },
      null,
      2,
    ),
  )
} catch (e) {
  await screenshot(p, 'guide-fail').catch(() => {})
  console.log(
    await p
      .locator('body')
      .innerText()
      .catch(() => ''),
    await check().catch(() => {}),
  )
  throw e
} finally {
  await close()
}
