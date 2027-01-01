import { strict as assert } from 'node:assert'
import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import QRCode from 'qrcode'
import { unzipSync } from 'fflate'
import { openBrowser, collect, eventually } from './browser.mjs'
import { desktop, startServer, invitation, click, screenshot, waitMedia, button } from './harness.mjs'
import { pocketName, checkContents } from './pocket-package.mjs'
import { openTestInbox } from './android-storage.mjs'
import { openTestWire, queryPair } from './android-transport.mjs'
import {
  durationMinutes,
  durationLabel,
  freezePocket,
  approvePocket,
  exercisePocket,
} from './pocket-duration.mjs'

import { release } from './release-path.mjs'
const apk = join(release, pocketName)
const binary = checkContents(apk)
const files = unzipSync(readFileSync(apk))
const home = 'https://appassets.androidplatform.net/site/index.html'
const origin = new URL(home).origin
const browser = await openBrowser()
const errors = [],
  unexpected = [],
  sent = [],
  saveSteps = []
const host = await desktop('pocket-host', errors, undefined, freezePocket()),
  h = host.page
const lifetime = Math.ceil(durationMinutes * 60) + 240
let extraJoins = 0
const p = await browser.newPage({
  viewport: { width: 390, height: 850 },
  isMobile: true,
  hasTouch: true,
  userAgent:
    'Mozilla/5.0 (Linux; Android 15; Starferry Test) AppleWebKit/537.36 Chrome/142.0.0.0 Mobile Safari/537.36',
})
p.setDefaultTimeout(12000)
collect(p, 'pocket', errors)
const inbox = await openTestInbox(lifetime)
const pieces = []
let photo
const wires = new Map()
const wakeCalls = []
const connections = []
const switches = {}
let accepted = 0,
  redacted = true
let chooser = 'cancel',
  target = null,
  lastFile,
  opens = 0
const dialTimes = []
const emit = (packet) => p.evaluate((data) => window.testSend(data), packet)
const tell = (id, type, offset) => emit({ type, id, offset })
const chip = () => p.getByPlaceholder('粘贴电脑发来的完整邀请')
const invite = async (text) => {
  await chip().fill(text)
  await click(p, '载入邀请')
  await button(p, '申请连接').waitFor()
}
try {
  await p.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.protocol === 'blob:') return route.continue()
    const data = files['assets' + url.pathname]
    if (url.origin !== origin || !data) {
      unexpected.push(url.origin + url.pathname)
      return route.abort()
    }
    const ext = url.pathname.split('.').at(-1)
    const mime = {
      js: 'text/javascript',
      css: 'text/css',
      html: 'text/html',
      webmanifest: 'application/manifest+json',
      svg: 'image/svg+xml',
      png: 'image/png',
    }
    return route.fulfill({
      status: 200,
      contentType: mime[ext],
      body: Buffer.from(data),
      headers: { 'X-Content-Type-Options': 'nosniff' },
    })
  })
  await p.exposeBinding('testNative', async (_source, msg) => {
    try {
      const { type, id, raw, value } = msg
      if (type === 'screen-mode') {
        assert.deepEqual(Object.keys(msg).sort(), ['id', 'type'])
        await emit({ id, type: 'screen-mode', raw: '1080 2400 120' })
      } else if (type === 'local-wake') {
        wakeCalls.push(msg)
        await emit({ id, type: wakeCalls.length === 1 ? 'wake-cancelled' : 'wake-sent' })
      } else if (['pair-check', 'pair-forget', 'pair-clear'].includes(type)) {
        const expires = queryPair(msg)
        await tell(id, 'pair-status', expires)
      } else if (type === 'open') {
        opens++
        const wire = openTestWire(
          msg.origin,
          msg.fp,
          (kind, data) => {
            if (kind === 'paired') {
              accepted++
              return
            }
            if (kind === 'data' && JSON.parse(data).pass) redacted = false
            if (kind === 'closed' || kind === 'fail') wires.delete(id)
            void emit({
              id,
              type: kind,
              raw: data,
              message: kind === 'fail' ? '共享端证书或指纹不符，请核对设备并重新获取邀请' : undefined,
            }).catch(() => {})
          },
          { ...msg, seconds: lifetime },
        )
        connections.push(wire)
        wires.set(id, wire)
      } else if (type === 'send') {
        if (JSON.parse(raw).paired || JSON.parse(raw).remember) redacted = false
        sent.push(JSON.parse(raw).type)
        if (sent.at(-1) === 'join') dialTimes.push(Date.now())
        wires.get(id)?.send(raw)
      } else if (type === 'close') {
        wires.get(id)?.close()
        wires.delete(id)
      } else if (type === 'tap') {
        assert.equal(switches.session, true)
        assert.equal(value, true)
        switches.tap = (switches.tap || 0) + 1
      } else if (['awake', 'fullscreen', 'landscape', 'session', 'camera'].includes(type)) {
        switches[type] = value
        if (type === 'session' && !value) await inbox.message({ type: 'end' })
      } else if (['reserve', 'append', 'verify', 'drop'].includes(type)) {
        if (type === 'reserve') assert.equal(switches.session, true)
        pieces.push(type)
        if (type === 'append') assert.ok(Buffer.from(raw, 'base64').length <= 131072)
        const reply = await inbox.message(msg)
        if (type !== 'drop') await tell(id, 'saved', reply)
      } else if (type === 'export') {
        saveSteps.push(type)
        if (chooser === 'cancel') {
          await tell(id, 'cancelled')
          return
        }
        if (chooser === 'pending') {
          await tell(id, 'progress', Math.floor(msg.size / 2))
          return
        }
        const bytes = await inbox.message(msg)
        assert.equal(bytes.length, msg.size)
        lastFile = { name: msg.name, bytes }
        await tell(id, 'saved', msg.size)
      } else if (type === 'create') {
        saveSteps.push(type)
        if (chooser === 'cancel') {
          await tell(id, 'cancelled')
          return
        }
        assert.equal(target, null)
        target = { id, name: msg.name, bytes: [], length: 0, size: msg.size }
        await tell(id, 'saved', 0)
      } else if (type === 'write') {
        saveSteps.push(type)
        assert.equal(id, target.id)
        assert.equal(msg.offset, target.length)
        const bytes = Buffer.from(raw, 'base64')
        assert.ok(bytes.length <= 49152 && bytes.length > 0)
        target.bytes.push(bytes)
        target.length += bytes.length
        await tell(id, 'saved', target.length)
      } else if (type === 'finish') {
        saveSteps.push(type)
        assert.equal(msg.offset, target.size)
        photo = { name: target.name, bytes: Buffer.concat(target.bytes) }
        target = null
        await tell(id, 'saved', msg.offset)
      } else if (type === 'abort') {
        saveSteps.push(type)
        if (target?.id === id) target = null
      }
    } catch (e) {
      errors.push(String(e))
      console.error(String(e))
    }
  })
  await p.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true })
    window.scans = []
    window.cameraMode = 'denied'
    navigator.mediaDevices.getUserMedia = async (options) => {
      if (!options.video || options.audio !== false) throw Error('Unexpected media request')
      if (window.cameraMode === 'denied') throw new DOMException('No camera', 'NotAllowedError')
      const canvas = document.createElement('canvas')
      canvas.width = 650
      canvas.height = 650
      const image = new Image()
      image.src = window.cameraFrame
      await image.decode()
      const ctx = canvas.getContext('2d')
      ctx.drawImage(image, 0, 0, 650, 650)
      const stream = canvas.captureStream(5)
      const track = stream.getVideoTracks()[0]
      window.scans.push(track)
      const refresh = setInterval(() => {
        if (track.readyState === 'ended') {
          clearInterval(refresh)
          return
        }
        ctx.drawImage(image, 0, 0, 650, 650)
      }, 160)
      if (window.cameraMode === 'slow') await new Promise((resolve) => (window.cameraLate = resolve))
      return stream
    }
    window.addEventListener(
      'load',
      () => {
        const pair = new MessageChannel()
        window.testSend = (data) => pair.port1.postMessage(JSON.stringify(data))
        pair.port1.onmessage = (event) => void window.testNative(JSON.parse(event.data))
        window.postMessage('starferry-pocket-v1', location.origin, [pair.port2])
      },
      { once: true },
    )
  })
  const url = await startServer(h)
  const parsed = new URL(url),
    params = new URLSearchParams(parsed.hash.substring(1))
  const original = params.get('key')
  await p.goto(home)
  await chip().waitFor()
  await p.getByText(/正在载入本机连接组件/).waitFor({ state: 'detached' })
  for (const [width, height] of [
    [320, 700],
    [430, 884],
    [854, 392],
    [390, 850],
  ]) {
    await p.setViewportSize({ width, height })
    assert.ok(await p.locator('.pocket').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    if (width === 854 || width === 390)
      await screenshot(p, width === 390 ? 'android-home' : 'android-side')
  }
  await click(p, '扫一扫')
  await p.getByText(/相机权限未开启/).waitFor()
  await click(p, '返回')
  const picture = await QRCode.toDataURL(url, { width: 650 })
  await p.evaluate((data) => {
    window.cameraMode = 'slow'
    window.cameraFrame = data
  }, picture)
  await click(p, '扫一扫')
  await p.waitForFunction(() => !!window.cameraLate)
  await click(p, '取消扫码')
  await p.evaluate(() => window.cameraLate())
  await p.waitForFunction(() => window.scans.length === 1 && window.scans[0].readyState === 'ended')
  await p.evaluate(
    (data) => {
      window.cameraMode = 'open'
      window.cameraFrame = data
    },
    await QRCode.toDataURL('https://invalid.invalid/', { width: 650 }),
  )
  await click(p, '扫一扫')
  await p.getByText(/未识别出星渡邀请/).waitFor()
  await emit({ type: 'hidden' })
  await p.waitForFunction(() => window.scans.length === 2 && window.scans[1].readyState === 'ended')
  await emit({ type: 'visible' })
  await p.evaluate((data) => (window.cameraFrame = data), picture)
  await click(p, '扫一扫')
  await button(p, '申请连接').waitFor()
  await p.waitForFunction(
    () => window.scans.length === 3 && window.scans.every((track) => track.readyState === 'ended'),
  )
  await eventually(() => switches.camera === false, 'scan permission released')
  assert.equal(opens, 0)
  await click(p, '更换设备')
  await click(p, '连接帮助')
  await p.getByRole('dialog').waitFor()
  await emit({ type: 'back' })
  await p.getByRole('dialog').waitFor({ state: 'detached' })
  await click(p, '先体验触控桌面 用模拟画面练习，不连接真实电脑')
  await waitMedia(p, 3)
  await click(p, '结束会话')
  await chip().waitFor()
  assert.equal(opens, 0)
  await emit({ type: 'invite', raw: 'https://invalid.invalid/' })
  await p.getByText(/未识别出完整邀请/).waitFor()
  await emit({ type: 'invite', raw: url.replace(params.get('fp'), 'a'.repeat(64)) })
  await button(p, '申请连接').waitFor()
  assert.equal(opens, 0)
  await click(p, '申请连接')
  await p.getByText(/共享端证书或指纹不符/).waitFor()
  assert.equal(sent.length, 0)
  assert.equal(await h.evaluate(async () => !!(await window.star.boot()).share.pending), false)
  await click(p, '更换设备')
  await invite(url)
  await click(p, '收藏这台设备')
  await p.getByLabel('备注名').fill('家里的电脑')
  await click(p, '保存收藏')
  await click(p, '更换设备')
  const book = await p.evaluate(() => JSON.parse(localStorage.getItem('star.pocket.book')))
  assert.deepEqual(Object.keys(book[0]).sort(), ['fingerprint', 'id', 'label', 'origin'])
  assert.ok(!JSON.stringify(book).includes(original))
  await p.locator('.pocket-row').click()
  await p.getByPlaceholder('8 位临时验证码').waitFor()
  await click(p, '编辑收藏')
  const editor = p.getByRole('dialog', { name: '收藏设备' })
  await editor.getByRole('switch', { name: '使用独立连接设置' }).click()
  await click(editor, '仅观看')
  await editor.getByText('画质与输入偏好').click()
  await click(editor, '省流')
  await editor.getByLabel('播放缓冲').selectOption('30')
  await editor.getByLabel('偏好视频编码').selectOption('VP8')
  assert.ok(await editor.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await screenshot(p, 'android-profile')
  await click(editor, '保存收藏')
  const profile = () =>
    p.evaluate(() => JSON.parse(localStorage.getItem('star.pocket.book'))[0]?.profile)
  assert.equal((await profile()).mode, 'watch')
  assert.equal((await profile()).playout, 30)
  assert.equal((await profile()).quality.height, 720)
  await click(p, '更换设备')
  await invite(url.replace(params.get('fp'), 'e'.repeat(64)))
  await p.getByText(/收藏记录与新邀请/).waitFor()
  assert.equal(await p.locator('.profile-summary').count(), 0)
  assert.ok(await button(p, '申请连接').isDisabled())
  await click(p, '更换设备')
  await p.getByLabel('邀请二维码图片').setInputFiles({
    name: 'test.png',
    buffer: await QRCode.toBuffer(url, { width: 540 }),
    mimeType: 'image/png',
  })
  await button(p, '申请连接').waitFor()
  await screenshot(p, 'android-invite')
  assert.equal(await button(p, '仅观看').getAttribute('aria-pressed'), 'true')
  await click(p, '控制桌面')
  assert.ok(!(await p.locator('body').innerText()).includes(original))
  assert.equal(opens, 1)
  const askPair = p.getByRole('switch', { name: '申请局域网配对' })
  const allowPair = h.getByRole('switch', { name: '允许局域网配对' })
  await askPair.waitFor()
  assert.equal(await askPair.isChecked(), false)
  await askPair.click()
  await click(p, '申请连接')
  await button(h, '允许本次连接').waitFor()
  assert.equal(await allowPair.isChecked(), false)
  assert.equal(await p.locator('video').count(), 0)
  const transfer = h.getByRole('checkbox', { name: '收发文件', exact: true })
  assert.equal(await transfer.isChecked(), false)
  await transfer.check()
  await h.getByRole('checkbox', { name: '截图与录制' }).check()
  await click(h, '允许本次连接')
  await waitMedia(p, 12)
  await screenshot(p, 'android-live')
  await click(p, '画面与声音')
  await p.locator('.screen-facts').getByText('1080 × 2400 · 120 Hz', { exact: true }).waitFor()
  await p.locator('.screen-facts').getByText('本机屏幕', { exact: true }).waitFor()
  assert.equal(await p.getByLabel('播放缓冲').inputValue(), '30')
  assert.equal(await p.getByLabel('分辨率上限').inputValue(), '720')
  await p.getByLabel('播放缓冲').selectOption('75')
  await click(p, '均衡')
  await click(p, '放大')
  await click(p, '仅为这台设备保存')
  assert.equal((await profile()).screen.zoom, 1.25)
  assert.equal((await profile()).screen.touch, 'safe')
  assert.equal((await profile()).playout, 75)
  assert.equal((await profile()).mode, 'watch')
  assert.equal((await profile()).quality.height, 1080)
  const savedKeys = await p.evaluate(() => JSON.parse(localStorage.getItem('star.pocket.book')))
  assert.ok(!JSON.stringify(savedKeys).includes(original))
  assert.deepEqual(Object.keys(savedKeys[0]).sort(), [
    'fingerprint',
    'id',
    'label',
    'origin',
    'profile',
  ])
  assert.notEqual(await p.evaluate(() => JSON.parse(localStorage.getItem('star.web'))?.playout), 75)
  await click(p, '收起面板')
  assert.ok(!switches.tap)
  await click(p, '按键映射')
  await p.getByRole('switch', { name: '屏幕按键', exact: true }).click()
  await p.getByRole('switch', { name: '按键触感' }).click()
  await eventually(() => switches.tap === 1, 'native haptic request')
  await click(p, '收起面板')
  await p.waitForTimeout(150)
  await p.locator('.touch-key').first().tap()
  await eventually(() => switches.tap === 2, 'native touch feedback')
  await click(p, '按键映射')
  await p.getByRole('switch', { name: '屏幕按键', exact: true }).click()
  await click(p, '收起面板')
  const [linkId] = wires.keys()
  const current = wires.get(linkId)
  current.close()
  wires.delete(linkId)
  await current.finished
  await emit({ type: 'closed', id: linkId })
  await eventually(() => sent.includes('resume'), 'new native socket reattached')
  await p.waitForFunction(() => document.querySelector('.session-head')?.innerText.includes('控制中'))
  await waitMedia(p, 16)
  assert.equal(await h.evaluate(async () => !!(await window.star.boot()).share.pending), false)
  await click(p, '画面与声音')
  await p.getByRole('switch', { name: '会话期间常亮' }).click()
  await eventually(() => switches.awake, 'enable keep-awake')
  await click(p, '锁定横屏')
  await eventually(() => switches.landscape, 'rotation request')
  await click(p, '恢复自动旋转')
  await eventually(() => !switches.landscape, 'release landscape')
  await emit({ type: 'back' })
  await button(p, '收起面板').waitFor({ state: 'detached' })
  await click(p, '全屏')
  await eventually(() => switches.fullscreen, 'fullscreen request')
  await emit({ type: 'back' })
  await eventually(() => !switches.fullscreen, 'release fullscreen')
  await click(p, '会话工具')
  await click(p, '截取指定区域')
  await click(p, '获取选区原图')
  chooser = 'save'
  await click(p, '保存原图')
  await eventually(() => !!photo, 'native PNG export')
  assert.deepEqual([photo.bytes.readUInt32BE(16), photo.bytes.readUInt32BE(20)], [640, 360])
  assert.ok(photo.name.endsWith('.png'))
  chooser = 'cancel'
  await click(p, '收起面板')
  await click(p, '聊天与剪贴板')
  await p.getByLabel('发送消息').fill('安卓端已连接 🌎')
  await click(p, '发送')
  await click(h, '聊天与剪贴板')
  await h.locator('.bubble').filter({ hasText: '安卓端已连接 🌎' }).waitFor()
  await click(h, '文件传输')
  await click(p, '文件传输')
  const sample = randomBytes(2 * 1024 * 1024 + 512)
  const name = '移动传输验证.bin'
  await h
    .locator('.file-tools input[type=file]')
    .setInputFiles({ name, buffer: sample, mimeType: 'application/octet-stream' })
  await click(p, '接收')
  await button(p, '保存到设备').waitFor()
  await button(h, '校验通过').waitFor()
  await click(p, '保存到设备')
  await eventually(() => saveSteps.includes('abort'), 'cancel system save')
  await button(p, '保存到设备').waitFor()
  await click(h, '结束会话')
  await p.locator('.web-inbox').click()
  await p.getByRole('dialog', { name: '手机暂存' }).waitFor()
  assert.ok(pieces.includes('reserve') && pieces.includes('verify'))
  assert.ok(pieces.filter((t) => t === 'append').length > 8)
  chooser = 'pending'
  await click(p, '保存到设备')
  await p.getByText('正在保存 50%').waitFor()
  await screenshot(p, 'android-cache')
  await click(p, '取消保存')
  await eventually(
    () => saveSteps.filter((s) => s === 'abort').length >= 2,
    'cancel an in-progress export',
  )
  chooser = 'save'
  await click(p, '保存到设备')
  await button(p, '再次保存').waitFor()
  assert.deepEqual(lastFile?.bytes, sample)
  assert.equal(lastFile.name, name)
  await click(p, '移除')
  await click(p, '确认移除')
  await eventually(() => pieces.includes('drop'), 'discard native cache')
  await p.locator('.web-inbox').waitFor({ state: 'detached' })
  await click(p, '更换设备')
  await p.locator('.pocket-row').click()
  assert.equal(accepted, 0)
  assert.equal((await h.evaluate(() => window.star.pairs())).length, 0)
  await askPair.waitFor()
  assert.equal(await askPair.isChecked(), false)
  await askPair.click()
  const newCode = await h.evaluate(async () => (await window.star.boot()).share.pin)
  await p.getByPlaceholder('8 位临时验证码').fill(newCode)
  await click(p, '仅观看')
  await click(p, '申请连接')
  await allowPair.click()
  await click(h, '允许本次连接')
  await waitMedia(p, 3)
  await click(p, '画面与声音')
  assert.equal(await p.getByLabel('播放缓冲').inputValue(), '75')
  await p.locator('.zoom-line').filter({ hasText: '125%' }).waitFor()
  await click(p, '下次恢复默认设置')
  assert.equal(await profile(), undefined)
  await click(p, '收起面板')
  await emit({ type: 'back' })
  await p.getByRole('dialog', { name: '确认结束会话' }).waitFor()
  await click(p.getByRole('dialog', { name: '确认结束会话' }), '结束会话')
  await button(h, '复制邀请链接').waitFor({ timeout: 5000 })
  await click(p, '更换设备')
  assert.equal(accepted, 1)
  await p.locator('.pocket-row').click()
  const using = p.getByRole('switch', { name: '使用已保存的配对' })
  await using.waitFor()
  assert.equal(await using.isChecked(), true)
  assert.equal(await p.getByPlaceholder('8 位临时验证码').count(), 0)
  await screenshot(p, 'android-pair')
  await using.click()
  await p.getByPlaceholder('8 位临时验证码').waitFor()
  await using.click()
  await click(p, '更换设备')
  await button(p, '向家里的电脑免码申请').waitFor()
  assert.ok(await p.locator('.pocket-book').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await screenshot(p, 'android-fast-apply')
  await click(p, '向家里的电脑免码申请')
  await h.getByText(/配对时名称/).waitFor()
  assert.equal(await p.locator('video').count(), 0)
  assert.equal(await h.evaluate(async () => !!(await window.star.boot()).share.active), false)
  await click(h, '拒绝')
  await button(p, '申请连接').waitFor()
  await click(p, '仅观看')
  await click(p, '申请连接')
  await h.getByText(/配对时名称/).waitFor()
  if (durationMinutes) await approvePocket(h)
  else await click(h, '允许本次连接')
  await waitMedia(p, 3)
  if (durationMinutes)
    extraJoins = await exercisePocket({
      h,
      p,
      emit,
      wires,
      sent,
      errors,
      unexpected,
      apk: binary.sha256,
      output: () => lastFile,
    })
  await click(h, '结束会话')
  await using.waitFor()
  const hostList = await h.evaluate(() => window.star.pairs())
  assert.equal(hostList.length, 1)
  await h.evaluate((id) => window.star.pairs(id), hostList[0].id)
  await click(p, '申请连接')
  await p.locator('.toast').filter({ hasText: '配对已失效' }).waitFor()
  assert.ok(!(await h.evaluate(async () => !!(await window.star.boot()).share.pending)))
  assert.equal(accepted, 1)
  assert.ok(redacted)
  await click(p, '移除本机配对')
  await click(p, '确认清除配对')
  await askPair.waitFor()
  assert.ok(await button(p, '申请连接').isDisabled())
  await click(p, '更换设备')
  await click(p, '移除收藏 家里的电脑')
  await click(p, '确认移除')
  await p.locator('.pocket-row').waitFor({ state: 'detached' })
  // This suite adds two legitimate joins after five earlier attempts on the same
  // simulated host. Wait for their ordinary per-origin rate-limit slots.
  if (dialTimes.length >= 4) {
    const wait = dialTimes.at(-4) + 62000 - Date.now()
    if (wait > 0) await p.waitForTimeout(wait)
  }
  const savedList = () => p.evaluate(() => JSON.parse(localStorage.getItem('star.pocket.book') || '[]'))
  const keep = p.getByRole('switch', { name: '记住这台电脑' })
  const requestRemember = async () => {
    await invite(await invitation(h))
    await keep.waitFor()
    assert.equal(await keep.isChecked(), false)
    await keep.click()
    await askPair.waitFor()
    assert.equal(await askPair.isChecked(), false)
    await click(p, '申请连接')
    await button(h, '允许本次连接').waitFor()
    assert.deepEqual(await savedList(), [])
  }
  await requestRemember()
  await click(h, '拒绝')
  await button(p, '申请连接').waitFor()
  assert.deepEqual(await savedList(), [])
  await click(p, '更换设备')
  await requestRemember()
  await click(h, '允许本次连接')
  await waitMedia(p, 3)
  const after = await savedList()
  assert.equal(after.length, 1)
  assert.deepEqual(Object.keys(after[0]).sort(), ['fingerprint', 'id', 'label', 'origin'])
  await click(h, '结束会话')
  await button(p, '更换设备').waitFor()
  await click(p, '更换设备')
  await click(p, '移除收藏 ' + after[0].label)
  await click(p, '确认移除')
  await p.locator('.pocket-row').waitFor({ state: 'detached' })
  extraJoins += 2
  // Only the local bridge is mocked. No test sends a broadcast or contacts
  // this non-routable fixture. An invitation alone cannot initiate a wake.
  const localInvite = new URL(url)
  localInvite.hostname = '192.168.71.22'
  const beforeWake = opens
  await invite(localInvite.href)
  await click(p, '收藏这台设备')
  const wakeEditor = p.getByRole('dialog', { name: '收藏设备' })
  await wakeEditor.getByLabel('备注名').fill('唤醒样例')
  await wakeEditor.getByText('局域网唤醒设置').click()
  const macInput = wakeEditor.getByLabel('网卡 MAC 地址')
  await macInput.fill('ff:ff:ff:ff:ff:ff')
  await click(wakeEditor, '保存收藏')
  await p.getByText(/请检查电脑的网卡 MAC/).waitFor()
  assert.equal(await wakeEditor.count(), 1)
  await macInput.fill('02-ab-00-00-CD-11')
  await click(wakeEditor, '保存收藏')
  await click(p, '更换设备')
  await p.locator('.pocket-row').click()
  await button(p, '局域网唤醒').waitFor()
  assert.equal(wakeCalls.length, 0)
  await click(p, '局域网唤醒')
  await p.getByText('已取消唤醒', { exact: true }).waitFor()
  await click(p, '局域网唤醒')
  await p.getByText(/已发送一个局域网唤醒包/).waitFor()
  assert.equal(wakeCalls.length, 2)
  for (const request of wakeCalls) {
    assert.deepEqual(Object.keys(request).sort(), ['address', 'id', 'mac', 'type'])
    assert.equal(request.address, '192.168.71.22')
    assert.equal(request.mac, '02:AB:00:00:CD:11')
  }
  assert.equal(opens, beforeWake)
  await click(p, '更换设备')
  await invite(localInvite.href.replace(params.get('fp'), 'b'.repeat(64)))
  await p.getByText(/收藏记录与新邀请/).waitFor()
  assert.equal(await button(p, '局域网唤醒').count(), 0)
  await click(p, '更换设备')
  await click(p, '移除收藏 唤醒样例')
  await click(p, '确认移除')
  await p.locator('.pocket-row').waitFor({ state: 'detached' })
  assert.ok(!(await p.evaluate(() => JSON.stringify(localStorage).includes('02:AB:00:00:CD:11'))))
  await click(p, '连接帮助')
  await click(p, '清除手机上的所有配对')
  await click(p, '确认清除配对')
  await p.getByRole('dialog').waitFor({ state: 'detached' })
  await eventually(() => !switches.session && !switches.awake, 'stopped')
  assert.equal(await p.evaluate((key) => JSON.stringify(localStorage).includes(key), original), false)
  assert.deepEqual(errors, [])
  assert.deepEqual(unexpected, [])
  assert.equal(sent.filter((type) => type === 'join').length, 5 + extraJoins)
  assert.ok(sent.includes('leave'))
  const report = {
    state: 'passed',
    at: new Date(),
    scope:
      'APK assets + mock Android picker and camera + real JVM file cache and WSS + Electron test host',
    apk: binary.sha256,
    device: false,
    localPractice: true,
    wrongPinRejected: true,
    preapprovalVideo: false,
    secretSaved: false,
    changedPinBlocked: true,
    qr: true,
    unicodeChat: true,
    resumeWire: true,
    returnFavorite: true,
    deviceProfile: true,
    nativeModeFixture: '1080x2400, 120Hz',
    restoreZoom: true,
    approvedOnlyFavorite: true,
    wake: {
      mockBridge: true,
      realDatagrams: 0,
      cancelled: true,
      confirmed: true,
      noAutomaticVisit: true,
      changedFingerprintBlocked: true,
    },
    quickPairRequest: true,
    globalUntouched: true,
    hangUp: true,
    pairing: {
      paired: true,
      denialRespected: true,
      perSessionPrompt: true,
      hostRevoked: true,
      cleared: true,
      redacted,
      realKeystore: false,
    },
    decoded: true,
    cameraSimulated: {
      denied: true,
      lateCancelled: true,
      backgroundStopped: true,
      invalidIgnored: true,
      invitationRead: true,
      noAutomaticRequest: true,
    },
    systemSaveMock: {
      cancellation: true,
      afterDisconnect: true,
      size: sample.length,
      verified: true,
      privateChunks: pieces.filter((t) => t === 'append').length,
      cleared: true,
      regionPNG: photo.bytes.length,
      photoChunks: saveSteps.filter((t) => t === 'write').length,
    },
    externalRequests: unexpected.length,
  }
  writeFileSync(
    durationMinutes
      ? 'test-results/' + durationLabel + '/final.json'
      : 'test-results/android-check.json',
    JSON.stringify(report, null, 2),
  )
  console.log(report)
} catch (e) {
  await screenshot(p, 'android-error').catch(() => {})
  await screenshot(h, 'android-host-error').catch(() => {})
  console.log((await p.locator('body').innerText()).slice(-300))
  console.log('wires', opens, sent.length, 'errors', errors)
  throw e
} finally {
  for (const wire of connections) wire.close()
  await Promise.all(connections.map((wire) => wire.finished))
  await browser.close()
  await host.close()
  await inbox.close()
}
