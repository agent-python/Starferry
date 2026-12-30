import { strict as assert } from 'node:assert'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { openBrowser, collect, eventually } from './browser.mjs'
import { desktop, startServer, click, screenshot, waitMedia, button } from './harness.mjs'
import { pocketName, checkContents } from './pocket-package.mjs'
import { findTestHost, openTestWire } from './android-transport.mjs'

import { release } from './release-path.mjs'
const path = join(release, pocketName)
const binary = checkContents(path),
  files = unzipSync(readFileSync(path))
const home = 'https://appassets.androidplatform.net/site/index.html'
const errors = [],
  unexpected = [],
  all = []
const host = await desktop('android-tv', errors),
  h = host.page
const browser = await openBrowser()
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
collect(page, 'android-tv', errors)
page.setDefaultTimeout(10000)
const emit = (msg) => page.evaluate((data) => window.testSend(data), msg)
const focused = () =>
  page.evaluate(
    () =>
      document.activeElement?.getAttribute('aria-label') || document.activeElement?.innerText?.trim(),
  )
const keys = async (...names) => {
  for (const key of names) await page.keyboard.press(key)
}
const fits = async (selector) =>
  assert.ok(
    await page
      .locator(selector)
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1),
    'TV frame overflow',
  )
let requests = 0,
  found = 0,
  current
try {
  const invite = new URL(await startServer(h))
  const { id, share } = await h.evaluate(() => window.star.boot())
  const descriptor = { name: '书房的电脑', id, origin: invite.origin, fp: share.fingerprint }
  await click(h, '核对指纹')
  assert.equal((await h.locator('.host-digest code').allInnerTexts()).join(''), descriptor.fp)
  const proof = await h.getByRole('dialog', { name: '核对本机 HTTPS 证书' }).innerText()
  assert.ok(!proof.includes(share.secret) && !proof.includes(share.pin))
  await click(h, '完成核对')
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    const data = files['assets' + url.pathname]
    if (url.origin !== new URL(home).origin || !data) {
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
  await page.exposeBinding('testNative', async (_, m) => {
    try {
      if (m.type === 'ready') {
        await emit({ type: 'television' })
        return
      }
      if (m.type === 'nearby') {
        assert.deepEqual(Object.keys(m).sort(), ['id', 'type'])
        found++
        const result = await findTestHost(descriptor)
        await emit({ type: 'nearby-results', id: m.id, raw: JSON.stringify(result) })
      }
      if (m.type === 'open') {
        assert.equal(m.origin, descriptor.origin)
        assert.equal(m.fp, descriptor.fp)
        assert.equal(m.target, id)
        current = openTestWire(
          m.origin,
          m.fp,
          (kind, raw) => {
            void emit({ id: m.id, type: kind, raw }).catch(() => {})
          },
          m,
        )
        all.push(current)
      }
      if (m.type === 'send') {
        if (JSON.parse(m.raw).type === 'join') {
          requests++
          assert.equal(JSON.parse(m.raw).mode, 'watch')
          assert.ok(JSON.parse(m.raw).code === share.pin)
        }
        current?.send(m.raw)
      }
      if (m.type === 'close') current?.close()
    } catch (e) {
      errors.push(String(e))
      console.warn(String(e))
    }
  })
  await page.addInitScript(() => {
    window.addEventListener(
      'load',
      () => {
        const ports = new MessageChannel()
        window.testSend = (data) => ports.port1.postMessage(JSON.stringify(data))
        ports.port1.onmessage = (e) => void window.testNative(JSON.parse(e.data))
        window.postMessage('starferry-pocket-v1', location.origin, [ports.port2])
      },
      { once: true },
    )
  })
  await page.goto(home)
  await page.locator('.near-tv').waitFor()
  assert.equal(found, 0)
  await eventually(async () => (await focused()) === '查找附近电脑', 'initial focus')
  await screenshot(page, 'android-tv-home')
  await keys('Enter')
  await page.locator('.near-row').waitFor()
  await screenshot(page, 'android-tv-near')
  assert.match(await focused(), /书房/)
  await keys('Enter')
  await page.locator('.near-proof').waitFor()
  assert.equal((await page.locator('.near-digest code').allInnerTexts()).join(''), descriptor.fp)
  assert.equal(await focused(), '返回列表')
  for (const [width, height] of [
    [960, 540],
    [1920, 1080],
    [3840, 2160],
    [1280, 720],
  ]) {
    await page.setViewportSize({ width, height })
    await fits('.tv-home')
    const size = await button(page, '指纹一致，继续').evaluate((el) =>
      parseFloat(getComputedStyle(el).fontSize),
    )
    assert.ok(size >= Math.min(height * 0.028, 39), 'TV button text size')
  }
  await screenshot(page, 'android-tv-proof')
  await emit({ type: 'back' })
  await page.locator('.near-row').waitFor()
  await keys('Enter', 'ArrowRight')
  assert.equal(await focused(), '指纹一致，继续')
  await keys('Enter')
  await page.locator('.tv-digits').waitFor()
  await fits('.tv-home')
  assert.equal(await button(page, '仅观看').getAttribute('aria-pressed'), 'true')
  assert.equal(all.length, 0)
  // Some remotes have no digit keys. Enter the complete PIN on the directional pad.
  const pad = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '清空', '0', '退格']
  for (const digit of share.pin) {
    const start = pad.indexOf(await focused()),
      end = pad.indexOf(digit)
    assert.ok(start >= 0 && end >= 0)
    const dx = (end % 3) - (start % 3),
      dy = Math.floor(end / 3) - Math.floor(start / 3)
    await keys(
      ...Array(Math.abs(dy)).fill(dy < 0 ? 'ArrowUp' : 'ArrowDown'),
      ...Array(Math.abs(dx)).fill(dx < 0 ? 'ArrowLeft' : 'ArrowRight'),
    )
    assert.ok((await focused()) === digit, 'directional focus')
    await keys('Enter')
  }
  assert.equal(await focused(), '申请连接')
  assert.equal((await page.locator('body').innerText()).includes(share.pin), false)
  await keys('Enter')
  await button(h, '允许本次连接').waitFor()
  assert.equal(await page.locator('video').count(), 0)
  await click(h, '允许本次连接')
  await waitMedia(page, 12)
  await page.locator('.tv-menu').waitFor()
  assert.equal(await button(page, '遥控按键').count(), 0)
  await screenshot(page, 'android-tv-menu')
  await emit({ type: 'back' })
  await page.locator('.tv-watch').waitFor()
  await emit({ type: 'back' })
  await page.locator('.tv-menu').waitFor()
  await click(page, '断开')
  await page.locator('.tv-digits').waitFor()
  await emit({ type: 'back' })
  await page.locator('.near-tv').waitFor()
  await click(page, '标准模式')
  await page.setViewportSize({ width: 390, height: 840 })
  await click(page, '发现附近电脑')
  await click(page, '查找附近电脑')
  await page.locator('.near-row').click()
  await button(page, '指纹一致，继续').waitFor()
  await screenshot(page, 'android-near-proof')
  await click(page, '指纹一致，继续')
  await button(page, '申请连接').waitFor()
  assert.equal(await button(page, '申请连接').isDisabled(), true)
  assert.equal(requests, 1)
  assert.equal(all.length, 1)
  assert.equal(found, 2)
  assert.deepEqual(unexpected, [])
  assert.deepEqual(errors, [])
  const report = {
    state: 'passed',
    at: new Date(),
    apk: binary.sha256,
    scope:
      'APK site + TV keyboard simulation + Java loopback UDP discovery and WSS + Electron synthetic desktop',
    device: false,
    requests,
    found,
    manualDiscovery: true,
    checkedFullDigest: true,
    back: true,
    defaultWatch: true,
    pinHidden: true,
    directionalPin: true,
    preapprovalVideo: false,
    decoded: true,
    compactPhone: true,
    externalRequests: 0,
  }
  writeFileSync('test-results/android-tv.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  await screenshot(page, 'android-tv-error').catch(() => {})
  console.log('Stage counts', requests, found, all.length, errors)
  throw e
} finally {
  for (const wire of all) wire.close()
  await Promise.all(all.map((wire) => wire.finished))
  await browser.close()
  await host.close()
}
