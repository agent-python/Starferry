import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { desktop, startServer, button, click, waitMedia, screenshot } from './harness.mjs'
import { openBrowser, collect, eventually } from './browser.mjs'

const errors = []
const host = await desktop('board-host', errors),
  h = host.page
const browser = await openBrowser()
const v = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 1088, height: 720 } })
collect(v, 'board-viewer', errors)
v.setDefaultTimeout(12000)
const active = () => h.evaluate(async () => (await window.star.boot()).share.active)
const approval = button(h, '允许本次连接')
const pick = (i) => h.getByRole('checkbox', { name: '共享第 ' + i + ' 页' })
const selected = async (id) =>
  eventually(async () => (await active())?.selected === id, 'selected source ' + id)
const visiblePage = async (kind) =>
  v.waitForFunction((kind) => {
    const video = document.querySelector('.video-frame video')
    if (!video?.videoHeight || video.readyState < 2 || document.querySelector('.stage-message'))
      return false
    const c = document.createElement('canvas')
    c.width = c.height = 40
    const g = c.getContext('2d')
    g.drawImage(video, 0, 0, 40, 40)
    const [r, g0, b] = g.getImageData(2, 2, 1, 1).data
    const ratio = video.videoWidth / video.videoHeight
    if (kind === 'grid') return ratio > 3.5
    if (kind === 'note')
      return Math.abs(ratio - 1.5) < 0.05 && r > 212 && g0 > 235 && b > 205 && g0 >= r + 7
    return Math.abs(ratio - 16 / 9) < 0.05 && b > 150 && r < 90 && g0 > 85
  }, kind)
const example = async (name) => ({
  name: '不应发出的文件名-' + name,
  mimeType: name.endsWith('.png') ? 'image/png' : 'image/jpeg',
  buffer: Buffer.from(
    await h.evaluate((name) => {
      const c = document.createElement('canvas'),
        png = name.endsWith('.png')
      c.width = 1280
      c.height = 720
      const g = c.getContext('2d')
      g.fillStyle = png ? '#306fbd' : '#e3493d'
      g.fillRect(0, 0, 1280, 720)
      g.fillStyle = '#ffffff22'
      ;[450, 280, 145].forEach((r) => {
        g.beginPath()
        g.arc(1150, 666, r, 0, Math.PI * 2)
        g.fill()
      })
      g.fillStyle = 'white'
      g.font = '600 72px sans-serif'
      g.fillText(png ? '周三设计评审' : '未勾选的图片', 96, 247)
      g.font = '37px sans-serif'
      g.fillText(png ? '视觉提案　 /　 十点开始' : '无需共享', 100, 350)
      if (png)
        for (let i = 0; i < 300; i++) {
          g.fillStyle = i % 2 ? '#f63877' : '#17ff7d'
          g.fillRect(350 + i, 390, 1, 48)
        }
      return c.toDataURL(png ? 'image/png' : 'image/jpeg').split(',')[1]
    }, name),
    'base64',
  ),
})
await v.addInitScript(() => {
  window.WebSocket = class extends WebSocket {
    constructor(...args) {
      super(...args)
      this.addEventListener('message', ({ data }) => {
        const m = JSON.parse(data)
        if (m.type === 'start') window.scope = m.info.displays
      })
    }
  }
})
try {
  await h.evaluate(() => {
    window.hits = 0
    window.urls = new Set()
    window.boardTracks = []
    navigator.mediaDevices.getDisplayMedia = () => {
      window.hits++
      throw Error('No desktop expected')
    }
    const add = URL.createObjectURL.bind(URL),
      remove = URL.revokeObjectURL.bind(URL)
    URL.createObjectURL = (blob) => {
      const url = add(blob)
      if (blob.type === 'image/png') window.urls.add(url)
      return url
    }
    URL.revokeObjectURL = (url) => {
      window.urls.delete(url)
      return remove(url)
    }
    const capture = HTMLCanvasElement.prototype.captureStream
    HTMLCanvasElement.prototype.captureStream = function (...args) {
      const video = capture.apply(this, args)
      window.boardTracks.push(...video.getTracks())
      return video
    }
  })
  await click(h, '准备资料副屏')
  const input = h.getByLabel('资料图片')
  const png = await example('蓝.png'),
    jpeg = await example('红.jpg')
  await input.setInputFiles([
    png,
    {
      name: 'bad.png',
      mimeType: 'image/png',
      buffer: Buffer.from('<svg width="200" height="200"></svg>'),
    },
  ])
  await h.locator('.board-editor [role=alert]').waitFor()
  assert.equal(await h.locator('.board-card').count(), 0)
  await input.setInputFiles([png, jpeg])
  await h.locator('.board-card').nth(1).waitFor()
  await click(h, '预览图片 1')
  await h.getByAltText('资料完整内容').evaluate((img) => img.decode())
  await click(h, '返回资料页')
  await click(h, '写便签')
  await h.getByLabel('便签标题').fill('今天的评审提纲')
  await h
    .getByLabel('便签正文')
    .fill(
      '一、对比两个配色版本\n二、核对手机小屏幕上的字距\n三、确定本周交付清单\n\n会后请整理反馈，周五复查。',
    )
  await h.getByLabel('便签配色').selectOption('mint')
  await click(h, '添加便签')
  await button(h, '前移第 3 页').waitFor()
  await click(h, '前移第 3 页')
  await button(h, '预览便签 2').waitFor()
  await click(h, '选择图片')
  await input.setInputFiles([png, jpeg])
  await h.locator('.board-editor [role=alert]').waitFor()
  assert.equal(await h.locator('.board-card').count(), 3)
  await click(h, '写便签')
  await h.getByLabel('便签标题').fill('会后安排')
  await h.getByLabel('便签正文').fill('15:30　整理会议纪要\n16:00　发出设计稿')
  await screenshot(h, 'board-editor')
  await click(h, '完成准备')
  await click(h, '继续编辑')
  assert.ok((await h.getByLabel('便签正文').inputValue()).includes('设计稿'))
  await click(h, '完成准备')
  await click(h, '放弃便签')
  await v.goto(await startServer(h))
  await screenshot(h, 'board-home')
  await click(v, '申请连接')
  await pick(2).waitFor()
  assert.ok(await approval.isDisabled())
  for (const name of ['键盘和鼠标', '电脑声音']) {
    const c = h.getByRole('checkbox', { name })
    assert.ok((await c.isDisabled()) && !(await c.isChecked()))
  }
  await pick(3).check()
  await click(h, '显示器')
  await click(h, '资料副屏')
  assert.ok(!(await pick(3).isChecked()) && (await approval.isDisabled()))
  await click(h, '放大第 2 页')
  await click(h, '返回资料页')
  await pick(2).check()
  await pick(1).check()
  await h.getByRole('switch', { name: '允许合并预览' }).click()
  await h.getByRole('checkbox', { name: '截图与录制' }).check()
  await screenshot(h, 'board-approval')
  await approval.click()
  await waitMedia(v, 1)
  await visiblePage('note')
  const scope = await v.evaluate(() => window.scope)
  assert.deepEqual(
    scope.map((d) => d.name),
    ['资料页 1', '资料页 2'],
  )
  assert.deepEqual(
    scope.map((d) => d.width),
    [1800, 1280],
  )
  assert.ok(
    scope.every((d) => d.kind === 'board' && !d.canInput) &&
      !JSON.stringify(scope).includes('不应发出'),
  )
  const { id, grants } = await active()
  const one = scope[0].id,
    two = scope[1].id
  await selected(one)
  assert.equal(grants.control || grants.systemAudio, false)
  assert.equal(await h.evaluate(() => window.urls.size), 2)
  assert.equal(await button(v, '键盘和鼠标').count(), 0)
  await assert.rejects(
    h.evaluate(([id, d]) => window.star.prepareCapture(id, d, true), [id, one]),
    /未获授权/,
  )
  await assert.rejects(
    h.evaluate((id) => window.star.host({ type: 'screen', id, selected: 'test-1' }), id),
    /未授权/,
  )
  await h.evaluate(
    ({ id, grants }) =>
      window.star.host({ type: 'grant', id, grants: { ...grants, control: true, systemAudio: true } }),
    { id, grants },
  )
  assert.deepEqual((await active()).grants, grants)
  await click(v, '下一资料页')
  await selected(two)
  await visiblePage('photo')
  const exact = v.getByAltText('当前资料页 PNG')
  const compare = async (locator, cropped) =>
    locator.evaluate(
      async (img, { data, cropped }) => {
        await img.decode()
        const ref = new Image()
        ref.src = 'data:image/png;base64,' + data
        await ref.decode()
        const c = document.createElement('canvas')
        c.width = ref.naturalWidth
        c.height = ref.naturalHeight
        const ctx = c.getContext('2d', { willReadFrequently: true })
        const w = img.naturalWidth,
          h = img.naturalHeight
        ctx.drawImage(ref, 0, 0)
        const a = ctx.getImageData(cropped ? 320 : 0, cropped ? 180 : 0, w, h).data
        ctx.clearRect(0, 0, c.width, c.height)
        ctx.drawImage(img, 0, 0)
        const b = ctx.getImageData(0, 0, w, h).data
        return [w, h, b.every((x, i) => a[i] === x)]
      },
      { data: png.buffer.toString('base64'), cropped },
    )
  await click(v, '原色阅读')
  await exact.waitFor()
  assert.deepEqual(await compare(exact, false), [1280, 720, true])
  await screenshot(v, 'board-rgb')
  await click(v, '返回视频')
  assert.equal(await exact.count(), 0)
  await click(v, '原色阅读')
  await exact.waitFor()
  await click(v, '会话工具')
  await click(v, '丢弃')
  await exact.waitFor({ state: 'detached' })
  await click(v, '截取指定区域')
  await click(v, '居中')
  await v.waitForTimeout(1600)
  await click(v, '获取选区原图')
  await button(v, '保存原图').waitFor()
  assert.deepEqual(await compare(v.getByAltText('采集端 PNG 预览'), true), [640, 360, true])
  assert.equal(await exact.count(), 0)
  await click(v, '收起面板')
  await click(h, '上一资料页')
  await selected(one)
  await visiblePage('note')
  await screenshot(v, 'board-note')
  await click(v, '并排查看资料页')
  await selected('starferry:grid')
  await visiblePage('grid')
  await screenshot(v, 'board-merged')
  await click(v, '单独查看 资料页 1')
  await selected(one)
  await visiblePage('note')
  await click(v, '会话工具')
  await v.waitForTimeout(1600)
  await click(v, '获取源画面截图')
  await exact.waitFor()
  await button(v, '保存原图').waitFor()
  const image = v.getByAltText('采集端 PNG 预览')
  await image.evaluate((img) => img.decode())
  assert.deepEqual(await image.evaluate((img) => [img.naturalWidth, img.naturalHeight]), [1800, 1200])
  await h.getByRole('switch', { name: '截图与录制' }).evaluate((el) => el.click())
  await image.waitFor({ state: 'detached' })
  await exact.waitFor({ state: 'detached' })
  assert.equal(await button(v, '原色阅读').count(), 0)
  await click(v, '收起面板')
  await click(h, '暂停')
  await v.getByText('对方已暂停共享').waitFor()
  await eventually(
    () => h.evaluate(() => window.boardTracks.every((t) => t.readyState === 'ended')),
    'release all presentation tracks',
  )
  assert.equal(await v.locator('.board-bar').count(), 0)
  await assert.rejects(
    h.evaluate(([id, selected]) => window.star.host({ type: 'screen', id, selected }), [id, two]),
    /已暂停/,
  )
  await click(h, '继续')
  await visiblePage('note')
  await v.setViewportSize({ width: 390, height: 844 })
  await click(v, '下一资料页')
  await selected(two)
  await visiblePage('photo')
  await screenshot(v, 'board-mobile')
  await click(v, '结束会话')
  await button(h, '复制邀请链接').waitFor()
  await eventually(
    () =>
      h.evaluate(() => !window.urls.size && window.boardTracks.every((t) => t.readyState === 'ended')),
    'release all tracks and refs',
  )
  const stats = await h.evaluate(() => ({
    desktopCaptures: window.hits,
    totalTracks: window.boardTracks.length,
    objectUrls: window.urls.size,
  }))
  assert.equal(stats.desktopCaptures, 0)
  assert.ok(stats.totalTracks >= 6)
  await click(h, '准备资料副屏')
  assert.equal(await h.locator('.board-card').count(), 0)
  await input.setInputFiles([png])
  await button(h, '预览图片 1').waitFor()
  await click(h, '写便签')
  await h.getByLabel('便签正文').fill('不会保存到磁盘的草稿')
  await click(h, '完成准备')
  await click(h, '添加并完成')
  await eventually(() => h.evaluate(() => window.urls.size === 2), 'save last note')
  await click(h, '关闭共享')
  await button(h, '开启共享').waitFor()
  assert.equal(await h.evaluate(() => window.urls.size), 0)
  assert.deepEqual(errors, [])
  const report = {
    state: 'passed',
    at: new Date(),
    scope: 'local canvas images and note, loopback desktop to Chromium',
    ...stats,
    approved: 2,
    excluded: 1,
    anonymousNames: true,
    permissionDenied: true,
    nativeCaptureDenied: true,
    grid: true,
    original: true,
    revoked: true,
    cleanup: true,
  }
  Object.assign(report, {
    matchedPixels: 1280 * 720,
    cropMatchedPixels: 640 * 360,
    exactViewRevoke: true,
  })
  writeFileSync('test-results/board.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  await screenshot(h, 'board-host-error').catch(() => {})
  await screenshot(v, 'board-view-error').catch(() => {})
  throw e
} finally {
  await host.close()
  await browser.close()
}
