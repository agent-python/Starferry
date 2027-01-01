import { strict as assert } from 'node:assert'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { openTestWire } from './android-transport.mjs'
import { desktop, click, button, startServer, waitMedia, screenshot } from './harness.mjs'
import { openBrowser, collect, eventually } from './browser.mjs'
import { release } from './release-path.mjs'
import { pocketName, checkContents, pocketPage } from './pocket-package.mjs'

const fixture = process.argv.find((x) => x.startsWith('--fixture='))?.slice(10)
if (fixture && !/^[a-z0-9-]+$/.test(fixture)) throw Error('fixture')
const base = fixture ? '.scratch/netcase-' + fixture : '.'
const apk = join(release, pocketName)
const binary = fixture ? undefined : checkContents(apk)
const files = fixture ? pocketPage(join(base, 'build/web')) : unzipSync(readFileSync(apk))
const home = 'https://appassets.androidplatform.net/site/index.html'
const errors = [],
  external = [],
  actions = [],
  types = [],
  opened = [],
  connections = []
const wires = new Map()
const host = await desktop('path-phone', errors, undefined, base)
const h = host.page
const browser = await openBrowser()
const p = await browser.newPage({
  viewport: { width: 390, height: 850 },
  hasTouch: true,
  isMobile: true,
})
collect(p, 'phone-path', errors)
const tell = (msg) => p.evaluate((msg) => window.tell(msg), msg)
const report = {
  scope:
    'Android WebView UI in Chromium, JVM TLS and disposable loopback server, simulated network callback',
  apk: binary?.sha256,
  fixture,
}
let silent = false
try {
  await p.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.protocol === 'blob:') return route.continue()
    const body = files['assets' + url.pathname]
    if (!body || url.origin !== new URL(home).origin) {
      external.push('external')
      return route.abort()
    }
    const mime = {
      js: 'text/javascript',
      css: 'text/css',
      html: 'text/html',
      png: 'image/png',
      svg: 'image/svg+xml',
      webmanifest: 'application/manifest+json',
    }
    return route.fulfill({ contentType: mime[url.pathname.split('.').at(-1)], body: Buffer.from(body) })
  })
  await p.exposeBinding('phonePort', async (_source, msg) => {
    const { id, type, raw } = msg
    try {
      if (type === 'screen-mode') {
        assert.deepEqual(Object.keys(msg).sort(), ['id', 'type'])
        await tell({ type, id, raw: '1440 3200 90' })
      } else if (type === 'open') {
        assert.match(msg.origin, /^https:\/\/127\.0\.0\.1:\d+$/)
        opened.push(msg.pair)
        if (silent) {
          wires.set(id, { close() {} })
          return
        }
        const wire = openTestWire(
          msg.origin,
          msg.fp,
          (kind, data) => {
            if (kind === 'closed' || kind === 'fail') wires.delete(id)
            void tell({
              type: kind,
              raw: data,
              id,
              message: kind === 'fail' ? '证书验证失败' : undefined,
            }).catch(() => {})
          },
          msg,
        )
        wires.set(id, wire)
        connections.push(wire)
      } else if (type === 'close') {
        wires.get(id)?.close()
        wires.delete(id)
      } else if (type === 'send') {
        types.push(JSON.parse(raw).type)
        wires.get(id)?.send(raw)
      } else if (type === 'open-mesh' || type === 'get-mesh') {
        assert.deepEqual(Object.keys(msg).sort(), ['type', 'value'])
        actions.push(type)
      } else if (
        !['ready', 'session', 'awake', 'landscape', 'fullscreen', 'camera', 'tap'].includes(type)
      ) {
        errors.push('Unknown local action')
      }
    } catch (e) {
      errors.push(e.name)
    }
  })
  await p.addInitScript(() => {
    window.addEventListener(
      'load',
      () => {
        const pair = new MessageChannel()
        window.tell = (msg) => pair.port1.postMessage(JSON.stringify(msg))
        pair.port1.onmessage = (e) => void window.phonePort(JSON.parse(e.data))
        window.postMessage('starferry-pocket-v1', location.origin, [pair.port2])
      },
      { once: true },
    )
  })
  await h.evaluate(async () => {
    if (!window.star.testOnly) throw Error('simulation only')
    const { settings } = await window.star.boot()
    settings.network.mediaPath = 'web'
    await window.star.configure(settings)
  })
  const invite = await startServer(h)
  const pin = new URLSearchParams(new URL(invite).hash.slice(1)).get('fp')
  const idle = () =>
    h.evaluate(async () => {
      const s = (await window.star.boot()).share
      return !s.pending && !s.active
    })
  await p.goto(home)
  await p.locator('.cell-guide summary').click()
  await click(p, '打开 Tailscale')
  await click(p, '官网下载')
  await eventually(() => actions.length === 2, 'private app actions')
  assert.deepEqual(actions, ['open-mesh', 'get-mesh'])
  await screenshot(p, 'android-flow-help')
  await tell({ type: 'route', raw: '53' })
  // Display the mesh hints without ever connecting to a non-loopback host.
  const demo = new URL(invite)
  demo.host = '100.69.80.42:43826'
  const details = new URLSearchParams(demo.hash.slice(1))
  details.set('id', '123456789')
  demo.hash = details.toString()
  await tell({ type: 'invite', raw: demo.href })
  await p.getByText('手机专网 · 核验证书指纹').waitFor()
  await p.getByText(/系统未报告 VPN/).waitFor()
  await tell({ type: 'route', raw: '55' })
  await p.getByText('蜂窝网络 · VPN · 系统标记为按量计费').waitFor()
  await p.getByText(/系统未报告 VPN/).waitFor({ state: 'detached' })
  for (const [width, height] of [
    [320, 720],
    [852, 393],
    [390, 850],
  ]) {
    await p.setViewportSize({ width, height })
    assert.ok(await p.locator('.pocket').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
  }
  await screenshot(p, 'android-mesh-check')
  assert.equal(opened.length, 0)
  await click(p, '更换设备')
  await tell({ type: 'invite', raw: invite.replace(pin, '0'.repeat(64)) })
  await click(p, '测试连接')
  await p.locator('.probe-issue').waitFor()
  assert.equal(await idle(), true)
  assert.equal(types.length, 0)
  await click(p, '更换设备')
  await tell({ type: 'invite', raw: invite })
  await tell({ type: 'route', raw: '53' })
  await p.getByText(/当前是局域网邀请/).waitFor()
  silent = true
  await click(p, '测试连接')
  assert.equal(await button(p, '申请连接').isDisabled(), true)
  await click(p, '取消测试')
  await eventually(() => wires.size === 0, 'probe cancelled')
  await click(p, '测试连接')
  await eventually(() => opened.length === 3, 'probe on old route')
  await tell({ type: 'route', raw: '41' })
  await eventually(() => wires.size === 0, 'cancel probe when route changes')
  await button(p, '测试连接').waitFor()
  assert.equal(await p.locator('.probe-ok,.probe-issue').count(), 0)
  silent = false
  await click(p, '测试连接')
  await p.locator('.probe-ok').waitFor()
  await eventually(() => wires.size === 0, 'checked channel closed')
  assert.deepEqual(opened, ['none', 'none', 'none', 'none'])
  assert.equal(types.length, 0)
  assert.equal(await idle(), true)
  await screenshot(p, 'android-probe-success')
  Object.assign(report, {
    mismatchBlocked: true,
    cancelled: true,
    probeOnly: true,
    staleProbeCancelled: true,
    noJoinBeforeTap: true,
    routeChanged: true,
  })
  await click(p, '申请连接')
  await click(h, '允许本次连接')
  await waitMedia(p, 6)
  await p.waitForSelector('.stage.interactive')
  await click(p, '画面与声音')
  await p.locator('.screen-facts').getByText('1440 × 3200 · 90 Hz', { exact: true }).waitFor()
  const usage = p.locator('.mobile-traffic')
  await usage.waitFor()
  const profile = p.getByLabel('分辨率上限')
  const initial = await profile.inputValue()
  assert.notEqual(initial, '540')
  await click(p, '本次省流 · 540p / 1 Mbps')
  assert.equal(await profile.inputValue(), '540')
  await p.waitForFunction(() =>
    document.querySelector('.traffic-read span:last-child strong')?.textContent?.includes('B'),
  )
  await usage.scrollIntoViewIfNeeded()
  await screenshot(p, 'android-usage')
  await click(p, '恢复之前的画质')
  assert.equal(await profile.inputValue(), initial)
  await click(p, '收起面板')
  const beats = types.filter((x) => x === 'heartbeat').length
  await tell({ type: 'route', raw: '0' })
  await tell({ type: 'route', raw: '55' })
  await eventually(() => types.filter((x) => x === 'heartbeat').length > beats, 'path probe')
  await waitMedia(p, 15)
  assert.equal(types.filter((x) => x === 'join').length, 1)
  assert.equal(types.filter((x) => x === 'resume').length, 0)
  assert.deepEqual(errors, [])
  assert.deepEqual(external, [])
  await click(h, '结束会话')
  await button(h, '复制邀请链接').waitFor()
  Object.assign(report, {
    sessionMeter: true,
    economyRestored: true,
    probedExistingSession: true,
    unexpectedExternal: 0,
  })
  writeFileSync('test-results/android-path.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  console.log(
    'failed',
    e.name,
    String(e.message).split('\n')[0].slice(0, 128),
    'opened',
    opened.length,
    'packets',
    types.length,
    'errors',
    errors.length,
  )
  await screenshot(p, 'android-path-debug').catch(() => {})
  throw e
} finally {
  for (const wire of connections) wire.close()
  await Promise.all(connections.map((w) => w.finished))
  await browser.close()
  await host.close()
}
