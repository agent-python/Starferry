import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { WebSocket } from 'ws'
import { desktop, click, button, screenshot, waitMedia } from './harness.mjs'
import { openBrowser, collect, eventually } from './browser.mjs'

const testExe = resolve('build/assist-test.exe')
const digest = (b) => createHash('sha256').update(b).digest('hex')
const errors = []
const browser = await openBrowser()
const h = await browser.newPage({ viewport: { width: 1040, height: 870 } })
const v = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 870, height: 560 } })
for (const [p, label] of [
  [h, 'assist'],
  [v, 'viewer'],
]) {
  p.setDefaultTimeout(11000)
  collect(p, label, errors)
}
await h.addInitScript(() => {
  if (location.pathname !== '/assist') return
  window.sources = []
  Object.defineProperty(navigator, 'clipboard', {
    value: {
      writeText: async (link) => {
        window.latestLink = link
      },
    },
  })
  Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
    value: async (opts) => {
      if (!navigator.userActivation.isActive || opts.audio !== false)
        throw Error('Capture not requested manually')
      const canvas = document.createElement('canvas')
      canvas.width = 1280
      canvas.height = 720
      const draw = canvas.getContext('2d')
      const stream = canvas.captureStream(22),
        track = stream.getVideoTracks()[0]
      window.sources.push(track)
      let frame = 0
      const loop = setInterval(() => {
        if (track.readyState === 'ended') {
          clearInterval(loop)
          canvas.width = canvas.height = 0
          return
        }
        draw.fillStyle = '#193777'
        draw.fillRect(0, 0, 1280, 720)
        draw.fillStyle = '#f4f7ff'
        draw.font = 'bold 34px sans-serif'
        draw.fillText('星渡轻协助　·　测试画面', 122, 290)
        draw.fillStyle = '#72d6ff'
        draw.fillRect(122, 359, (++frame * 8) % 830, 24)
      }, 45)
      return stream
    },
  })
})
await v.addInitScript(() => {
  window.opens = 0
  window.WebSocket = class extends WebSocket {
    constructor(...args) {
      super(...args)
      window.channel = this
      window.opens++
    }
  }
})
const tracks = () => h.evaluate(() => window.sources.map((t) => t.readyState))
let proc, app
async function boot() {
  proc = spawn(testExe, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const [line] = await Promise.race([once(proc.stdout, 'data'), once(proc, 'exit')])
  assert.ok(Buffer.isBuffer(line), 'test process must provide a loopback address')
  const url = new URL(line.toString().trim())
  assert.equal(url.hostname, '127.0.0.1')
  assert.match(url.hash, /^#ticket=[\w-]{43}$/)
  // Keep the one-time local ticket out of Playwright navigation traces on failure.
  try {
    await h.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 22000 })
  } catch {
    throw Error('The isolated assistance page failed to load')
  }
  await h.waitForFunction(() => document.querySelector('#assist-interface')?.value === '127.0.0.1')
  assert.equal(await h.evaluate(() => location.hash), '')
  assert.equal(await h.evaluate(() => isSecureContext), true)
  return url
}
const copyLink = async () => {
  await click(h, '复制访客邀请')
  const value = await h.evaluate(() => window.latestLink)
  assert.match(value, /^https:\/\/127\.0\.0\.1:\d+\/#id=\d{9}&key=[\w-]{32}&fp=[a-f0-9]{64}$/)
  return value
}
async function exited() {
  await eventually(() => proc.exitCode === 0, 'assist process cleanup', 6500)
  proc = undefined
}
async function start() {
  const url = await boot()
  await click(h, '开启临时共享')
  const link = await copyLink()
  assert.deepEqual(await tracks(), [])
  assert.ok(new URL(link).port !== url.port)
  return link
}
const visit = async (link) => {
  await v.goto(link)
  await button(v, '手动填写').waitFor()
  await click(v, '申请连接')
  await h.getByRole('dialog', { name: '有人请求连接' }).waitFor()
}
const checkWS = async (origin) => {
  const socket = new WebSocket(origin.replace('https:', 'wss:') + '/v1/peer', {
    origin: 'https://wrong.invalid',
    rejectUnauthorized: false,
    handshakeTimeout: 4000,
  })
  const status = await new Promise((resolve) => {
    socket.on('unexpected-response', (_r, res) => {
      res.resume()
      resolve(res.statusCode)
    })
    socket.on('open', () => resolve(101))
    socket.on('error', () => resolve(0))
  })
  socket.terminate()
  assert.equal(status, 403)
}
try {
  const first = await boot()
  await screenshot(h, 'assist')
  assert.equal((await h.request.post(first.origin + '/v1/local-info')).status(), 403)
  assert.equal((await h.request.get(first.origin + '/host')).status(), 404)
  await click(h, '取消并退出轻协助')
  await exited()
  await boot()
  await h.goto('about:blank')
  await exited()
  const original = await start()
  const origin = new URL(original).origin
  for (const path of [
    '/host',
    '/assist',
    '/v1/local-info',
    '/layer.html',
    '/bar.html',
    '/v1/web-host',
  ]) {
    assert.equal((await v.request.get(origin + path)).status(), 404)
  }
  await checkWS(origin)
  const view = await v.request.get(origin + '/')
  assert.match(view.headers()['permissions-policy'], /display-capture=\(\)/)
  await visit(original)
  await click(h, '拒绝')
  await button(v, '申请连接').waitFor()
  assert.deepEqual(await tracks(), [])
  const updated = await copyLink()
  assert.ok(original !== updated)
  await visit(updated)
  await click(h, '允许并选择画面')
  await waitMedia(v, 17)
  assert.deepEqual(await tracks(), ['live'])
  assert.equal(await button(v, '键盘和鼠标').count(), 0)
  assert.equal(await h.getByRole('switch', { name: '电脑声音' }).isDisabled(), true)
  assert.equal(await v.locator('.toast').filter({ hasText: '拒绝' }).count(), 0)
  await screenshot(v, 'assist-view')
  await click(h, '暂停')
  await button(h, '重新选取画面').waitFor()
  assert.deepEqual(await tracks(), ['ended'])
  await click(h, '重新选取画面')
  await waitMedia(v, 24)
  assert.deepEqual(await tracks(), ['ended', 'live'])
  await v.evaluate(() => window.channel.close())
  await eventually(() => v.evaluate(() => window.opens >= 2), 'signal reattached')
  await eventually(() => button(h, '重新选取画面').isEnabled(), 'owner can pick again')
  assert.deepEqual(await tracks(), ['ended', 'ended'])
  await click(h, '重新选取画面')
  await waitMedia(v, 40)
  await click(v, '聊天与剪贴板')
  await v.getByLabel('发送消息').fill('轻协助连接已恢复')
  await click(v, '发送')
  await click(h, '聊天与剪贴板')
  await h.getByText('轻协助连接已恢复', { exact: true }).waitFor()
  await h.goto('about:blank')
  await exited()
  await button(v, '申请连接').waitFor()

  const files = await start()
  app = await desktop('assist-client', errors)
  const d = app.page
  await d.getByLabel('远程设备地址').fill(files)
  await click(d, '文件传输')
  await click(d, '发起连接')
  await click(h, '允许文件会话')
  await eventually(() => button(d, '选择要发送的文件').isEnabled(), 'desktop can receive')
  assert.equal(await d.locator('video').count(), 0)
  assert.deepEqual(await tracks(), [])
  const bytes = randomBytes(1024 * 1024 + 74),
    name = '轻协助测试.bin'
  await h
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name, mimeType: 'application/octet-stream', buffer: bytes })
  await click(d, '接收')
  await d.getByText('校验通过').first().waitFor({ timeout: 21000 })
  assert.equal(digest(readFileSync(join(app.dir, name))), digest(bytes))
  await click(d, '结束会话')
  await exited()
  await h.getByText('本页没有正在共享的内容。', { exact: false }).waitFor()
  assert.deepEqual(errors, [])
  const result = {
    state: 'passed',
    at: new Date(),
    localStartup: true,
    origin: true,
    managementPrivate: true,
    rejected: true,
    manualCapture: true,
    viewOnly: true,
    reselectAfterPause: true,
    reselectAfterDisconnect: true,
    chat: true,
    desktopPinnedTLS: true,
    filesOnly: true,
    fileBytes: bytes.length,
    cleanup: true,
  }
  writeFileSync('test-results/assist.json', JSON.stringify(result, null, 2))
  console.log(result)
} catch (e) {
  await screenshot(h, 'assist-error').catch(() => {})
  await screenshot(v, 'assist-guest-error').catch(() => {})
  console.log(
    (
      await h
        .locator('body')
        .innerText()
        .catch(() => '')
    ).slice(-320),
  )
  throw e
} finally {
  proc?.stdin.end()
  await app?.close()
  await browser.close()
}
