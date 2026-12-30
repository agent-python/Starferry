import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { identity } from '../src/service/certificate.ts'
import { listen } from '../src/service/gateway.ts'
import { issueWebLink } from '../src/service/web-link.ts'
import { desktop, click, button, screenshot, waitMedia } from './harness.mjs'
import { openBrowser, collect, eventually } from './browser.mjs'
const errors = [],
  bind = '127.0.0.1',
  tls = await identity(bind),
  token = randomBytes(32).toString('hex')
const server = await listen({
  root: 'build/web',
  bind,
  port: 0,
  tls,
  relayToken: token,
  webHosting: true,
})
process.env.STARFERRY_TEST_CA = tls.cert
const browser = await openBrowser(['--mute-audio'])
const h = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 1180, height: 756 } })
const v = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 1120, height: 743 } })
for (const [page, label] of [
  [h, 'web-host'],
  [v, 'web-viewer'],
]) {
  collect(page, label, errors)
  page.setDefaultTimeout(9500)
}
await h.addInitScript(() => {
  // Always capture a synthetic animation, never a monitor. No clipboard calls leave this tab.
  window.testCapture = { tracks: [], calls: [], fail: false, delay: 0 }
  const test = window.testCapture
  Object.defineProperty(navigator, 'clipboard', {
    value: {
      writeText: async (text) => {
        window.viewerLink = text
      },
    },
  })
  Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
    value: async (settings) => {
      test.calls.push({ audio: settings.audio, activation: navigator.userActivation.isActive })
      if (test.fail) throw new DOMException('Not selected', 'NotAllowedError')
      if (test.delay) await new Promise((resolve) => setTimeout(resolve, test.delay))
      const canvas = document.createElement('canvas')
      canvas.width = 1280
      canvas.height = 720
      const draw = canvas.getContext('2d')
      const source = canvas.captureStream(24)
      const track = source.getVideoTracks()[0]
      test.tracks.push(track)
      let n = 0
      const timer = setInterval(() => {
        if (track.readyState === 'ended') {
          clearInterval(timer)
          return
        }
        draw.fillStyle = '#16294f'
        draw.fillRect(0, 0, 1280, 720)
        draw.fillStyle = '#f4faff'
        draw.font = 'bold 44px sans-serif'
        draw.fillText('星渡 • 浏览器共享测试', 140, 294)
        draw.fillStyle = '#77f7cb'
        draw.fillRect(140, 372, (n++ * 9) % 900, 21)
      }, 39)
      return source
    },
  })
})
await v.addInitScript(() => {
  window.socketOpens = 0
  window.WebSocket = class extends WebSocket {
    constructor(...args) {
      super(...args)
      window.lastSocket = this
      window.socketOpens++
    }
  }
})
const tracks = () => h.evaluate(() => window.testCapture.tracks.map((t) => t.readyState))
let app
const getLink = async () => {
  await click(h, '复制访客邀请')
  return h.evaluate(() => window.viewerLink)
}
const openHost = async (url) => {
  await h.goto(url)
  await button(h, '开启临时共享').waitFor()
  assert.ok((await tracks()).every((s) => s === 'ended'))
  await h.evaluate(() => {
    window.testCapture.tracks = []
    window.testCapture.calls = []
  })
  assert.equal(await h.evaluate(() => location.hash), '')
  await click(h, '开启临时共享')
  await button(h, '复制访客邀请').waitFor()
  assert.equal(await h.evaluate(() => window.testCapture.calls.length), 0)
}
const visit = async (files = false) => {
  const url = await getLink()
  assert.equal(new URL(url).origin, server.origin)
  assert.equal(url.includes(token), false)
  await v.goto(url)
  await button(v, '手动填写').waitFor()
  if (files) await click(v, '文件传输')
  await click(v, '申请连接')
  await h.getByRole('dialog', { name: '有人请求连接' }).waitFor()
}
try {
  app = await desktop('issuer', errors)
  const issuer = app.page
  await issuer.evaluate(
    async ({ relay, token }) => {
      const s = (await window.star.boot()).settings
      await window.star.configure({ ...s, network: { ...s.network, relay, token } })
    },
    { relay: server.origin, token },
  )
  await issuer.reload()
  await click(issuer, '设置')
  await click(issuer, '网络')
  await click(issuer, '生成网页共享链接')
  await click(issuer, '复制网页共享链接')
  const address = await issuer.evaluate(() => window.star.clipboard())
  assert.equal(new URL(address).pathname, '/host')
  assert.equal(address.includes(token), false)
  await app.close()
  app = undefined
  await openHost(address)
  await visit()
  assert.equal(await h.evaluate(() => window.testCapture.calls.length), 0)
  await click(h, '拒绝')
  await button(v, '申请连接').waitFor()
  await visit()
  await h.evaluate(() => (window.testCapture.fail = true))
  await click(h, '允许并选择画面')
  await h.locator('.toast').filter({ hasText: '没有取得画面' }).waitFor()
  assert.equal(await v.locator('video').count(), 0)
  await h.evaluate(() => (window.testCapture.fail = false))
  await h.getByRole('switch', { name: '截图与录制' }).click()
  await screenshot(h, 'browser-approval')
  await click(h, '允许并选择画面')
  await waitMedia(v, 20)
  assert.equal(await button(v, '键盘和鼠标').count(), 0)
  assert.ok(await h.getByRole('switch', { name: '键盘和鼠标' }).isDisabled())
  assert.ok(await h.getByRole('switch', { name: '电脑声音' }).isDisabled())
  assert.deepEqual(await tracks(), ['live'])
  await screenshot(v, 'browser-view')
  await click(h, '暂停')
  await button(h, '重新选取画面').waitFor()
  assert.deepEqual(await tracks(), ['ended'])
  await click(h, '重新选取画面')
  await waitMedia(v, 25)
  await eventually(
    () => h.evaluate(() => window.testCapture.tracks.length === 2),
    'new source for resume',
  )
  assert.deepEqual(await tracks(), ['ended', 'live'])
  await v.evaluate(() => window.lastSocket.close())
  await eventually(() => v.evaluate(() => window.socketOpens >= 2), 'same viewer reconnect')
  await button(h, '重新选取画面').waitFor()
  await eventually(() => button(h, '重新选取画面').isEnabled(), 'reconnected and still paused')
  assert.deepEqual(await tracks(), ['ended', 'ended'])
  await click(h, '重新选取画面')
  await waitMedia(v, 32)
  await eventually(
    () => h.evaluate(() => window.testCapture.tracks.length === 3),
    're-authenticated pick',
  )
  assert.equal(
    await h.evaluate(() => window.testCapture.calls.every((c) => c.activation && c.audio === false)),
    true,
  )
  await h.evaluate(() => {
    const t = window.testCapture.tracks.at(-1)
    t.stop()
    t.dispatchEvent(new Event('ended'))
  })
  await h.getByText('已从浏览器停止共享').waitFor()
  await button(v, '申请连接').waitFor()
  await eventually(() => server.counts().hosts === 0, 'host closes when capture ends')
  await h.goto(address)
  await click(h, '开启临时共享')
  await h.getByText(/网页共享链接已使用或失效/).waitFor()
  const other = await issueWebLink(server.origin, token, undefined, tls.cert)
  await openHost(other.url)
  await visit(true)
  await click(h, '允许文件会话')
  await eventually(() => button(v, '选择要发送的文件').isEnabled(), 'file channel')
  assert.equal(await h.evaluate(() => window.testCapture.calls.length), 0)
  assert.equal(await v.locator('video').count(), 0)
  await click(h, '结束会话')
  await button(v, '申请连接').waitFor()
  await eventually(() => server.counts().hosts === 0, 'files-only end')
  await openHost((await issueWebLink(server.origin, token, undefined, tls.cert)).url)
  await visit()
  await h.evaluate(() => (window.testCapture.delay = 1400))
  await click(h, '允许并选择画面')
  await click(v, '取消连接')
  await h.getByRole('dialog', { name: '有人请求连接' }).waitFor({ state: 'detached' })
  await eventually(async () => (await tracks())[0] === 'ended', 'late picker discarded')
  await h.close()
  await eventually(() => server.counts().hosts === 0, 'closing tab removes room')
  assert.deepEqual(errors, [])
  const result = {
    at: new Date(),
    state: 'passed',
    desktopIssuer: true,
    noLongTermToken: true,
    approval: true,
    screenSelectionRejected: true,
    viewOnly: true,
    sourceReacquired: true,
    reconnectRequiresReselect: true,
    browserStop: true,
    replayBlocked: true,
    filesOnly: true,
    latePickerStopped: true,
    tabClose: true,
  }
  writeFileSync('test-results/web-host.json', JSON.stringify(result, null, 2))
  console.log(result)
} catch (e) {
  await screenshot(h, 'web-host-error').catch(() => {})
  await screenshot(v, 'web-view-error').catch(() => {})
  throw e
} finally {
  delete process.env.STARFERRY_TEST_CA
  await app?.close()
  await browser.close()
  await server.close()
}
