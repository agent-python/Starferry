// Exercise the mobile toolbar over the browser fallback, with a synthetic host.
import { firefox, webkit } from 'playwright'
import { desktop, startServer, click, button } from './harness.mjs'
import { openBrowser, eventually } from './browser.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const result = {
  state: 'running',
  at: new Date(),
  tests: [],
  scope: 'mobile viewport, touch events, local synthetic Electron host and direct WebSocket stream',
}
const errors = []
const pc = await desktop('alt-touch', errors)
const host = pc.page
try {
  for (const mode of ['mouse', 'hybrid', 'chromium', 'webkit', 'firefox']) {
    const touch = mode !== 'mouse' && mode !== 'hybrid'
    const name = touch ? mode : 'chromium'
    const browser =
      name === 'chromium'
        ? await openBrowser()
        : await { webkit, firefox }[name].launch({ headless: true })
    const log = { name, mode, version: browser.version() }
    let p
    try {
      await host.evaluate(async () => {
        const { settings } = await window.star.boot()
        settings.network.mediaPath = 'web'
        await window.star.configure(settings)
      })
      p = await browser.newPage({
        viewport: { width: 393, height: 852 },
        ignoreHTTPSErrors: true,
        hasTouch: touch,
        locale: 'zh-CN',
        deviceScaleFactor: 2,
        ...(name === 'firefox' || !touch ? {} : { isMobile: true }),
      })
      p.setDefaultTimeout(10500)
      p.on('pageerror', (e) => errors.push(name + ' ' + String(e).slice(0, 90)))
      // Headless Chromium can inherit up to ten contacts from the Windows host
      // even without touch emulation. Exercise both a mouse-only PC and a hybrid.
      if (!touch) {
        await p.addInitScript(
          (value) => {
            Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value })
          },
          mode === 'mouse' ? 0 : 10,
        )
      }
      await p.addInitScript(() => {
        const send = WebSocket.prototype.send
        window.inputs = []
        WebSocket.prototype.send = function (value) {
          if (typeof value === 'string') {
            try {
              const packet = JSON.parse(value)?.signal?.packet
              if (
                packet?.format === 'text' &&
                packet?.last &&
                packet.part === 0 &&
                ['control', 'motion'].includes(packet.lane)
              ) {
                const m = JSON.parse(atob(packet.data))
                if (m.t === 'input' && ['button', 'move', 'wheel', 'reset'].includes(m.event.t))
                  window.inputs.push(m.event)
              }
            } catch {}
          }
          return send.apply(this, arguments)
        }
      })
      await p.goto(await startServer(host))
      await click(p, '申请连接')
      await click(host, '允许本次连接')
      const left = button(p, '鼠标左键'),
        right = button(p, '鼠标右键')
      const box = () => p.locator('.video-frame').boundingBox()
      const inputs = () => p.evaluate(() => window.inputs.filter((x) => x.t === 'button'))
      const tap = (f, x, y) => p.touchscreen.tap(f.x + x * f.width, f.y + y * f.height)
      await p.waitForSelector('.stage.interactive', { timeout: 24000 })
      log.capabilities = await p.evaluate(() => ({
        contacts: navigator.maxTouchPoints,
        coarse: matchMedia('(pointer: coarse) and (hover: none)').matches,
      }))
      if (!touch) {
        assert(!log.capabilities.coarse)
        if (mode === 'mouse') {
          assert.equal(log.capabilities.contacts, 0)
          await button(p, '平移画面').waitFor()
          assert.equal(await left.count(), 0)
          assert.equal(await right.count(), 0)
        } else {
          assert.equal(log.capabilities.contacts, 10)
          await left.waitFor()
          await right.waitFor()
        }
        const full = await box()
        await click(p, '放大画面')
        await eventually(
          async () => Math.abs((await box()).width / full.width - 1.25) < 0.015,
          'mouse zoom',
        )
        await click(p, '适应窗口')
        await eventually(
          async () => Math.abs((await box()).width / full.width - 1) < 0.015,
          'mouse fit',
        )
        assert.deepEqual(await inputs(), [])
        await p.mouse.click(full.x + full.width / 2, full.y + full.height / 2)
        await eventually(async () => (await inputs()).length === 2, 'physical mouse click')
        assert.deepEqual(
          (await inputs()).map((x) => [x.b, x.down]),
          [
            [0, true],
            [0, false],
          ],
        )
        log.physicalMouse = true
        log.narrowDesktop = true
        log.state = 'passed'
        console.log(JSON.stringify(log))
        continue
      }
      assert(log.capabilities.contacts > 0 || log.capabilities.coarse)
      await left.waitFor()
      const base = await box()
      assert(base.width > 300 && base.height > 150)
      await left.tap()
      await tap(base, 0.37, 0.65)
      await tap(base, 0.53, 0.42)
      await p.waitForFunction(() => window.inputs.some((m) => m.t === 'move'))
      assert.deepEqual(await inputs(), [])
      log.unintentionalClicks = 0
      await left.tap()
      await right.tap()
      await eventually(async () => (await inputs()).length === 4, 'L/R signals')
      let events = await inputs()
      assert.deepEqual(
        events.map((e) => [e.b, e.down]),
        [
          [0, true],
          [0, false],
          [2, true],
          [2, false],
        ],
      )
      log.buttonEvents = events.length
      log.maxError = Math.max(
        ...events.map((e) => Math.hypot((e.x - 0.53) * base.width, (e.y - 0.42) * base.height)),
      )
      assert(log.maxError < 2)
      await click(p, '放大画面')
      await eventually(async () => Math.abs((await box()).width / base.width - 1.25) < 0.015, 'zoom125')
      const scaled = await box()
      await tap(scaled, 0.29, 0.66)
      await left.tap()
      await eventually(async () => (await inputs()).length === 6, 'zoom input')
      const e = (await inputs()).at(-1)
      log.zoomMaxError = Math.hypot((e.x - 0.29) * scaled.width, (e.y - 0.66) * scaled.height)
      assert(log.zoomMaxError < 2)
      await click(p, '缩小画面')
      await eventually(
        async () => Math.abs((await box()).width / base.width - 1) < 0.015,
        'reset after -',
      )
      await click(p, '画面与声音')
      const facts = p.locator('.screen-facts dd')
      await facts.first().waitFor()
      log.facts = await facts.allTextContents()
      assert(log.facts.length === 4 && log.facts.every((f) => f.includes('×')))
      await click(p, '收起面板')
      await host.getByRole('switch', { name: '键盘和鼠标' }).click()
      await left.waitFor({ state: 'detached' })
      await p.evaluate(() => {
        window.inputs = []
      })
      await tap(await box(), 0.5, 0.5)
      const before = await box()
      await click(p, '放大画面')
      await eventually(
        async () => Math.abs((await box()).width / before.width - 1.25) < 0.015,
        'zoom after revoke',
      )
      await click(p, '适应窗口')
      await eventually(
        async () => Math.abs((await box()).width / before.width - 1) < 0.015,
        'fit after revoke',
      )
      assert.deepEqual(await p.evaluate(() => window.inputs.filter((x) => x.t !== 'reset')), [])
      log.viewOnlyZoom = true
      log.state = 'passed'
      console.log(JSON.stringify(log))
    } catch (e) {
      log.state = 'failed'
      log.reason = e.message.split('\n')[0].slice(0, 180)
      console.log(
        name,
        log.reason,
        e.stack
          ?.split('\n')
          .find((l) => l.includes('touch-browsers.mjs'))
          ?.slice(-64),
      )
    } finally {
      result.tests.push(log)
      if (await button(host, '结束会话').count()) await click(host, '结束会话').catch(() => {})
      await browser.close()
      if (await button(host, '关闭共享').count()) await click(host, '关闭共享')
      await button(host, '开启共享').waitFor()
    }
  }
  assert.deepEqual(errors, [])
  assert.equal(result.tests.filter((s) => s.state === 'passed').length, 5)
  result.state = 'passed'
} finally {
  if (result.state !== 'passed') result.state = 'failed'
  await pc.close()
  fs.writeFileSync('test-results/touch-browsers.json', JSON.stringify(result, null, 2) + '\n')
}
