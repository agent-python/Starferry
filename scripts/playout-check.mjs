import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { desktop, startServer, button, click, screenshot, waitMedia } from './harness.mjs'
import { openBrowser, collect, eventually } from './browser.mjs'
const errors = []
const host = await desktop('playout', errors),
  h = host.page
const browser = await openBrowser(['--mute-audio'])
const p = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 1260, height: 790 } })
p.setDefaultTimeout(14000)
collect(p, 'playout', errors)
const inspect = () =>
  p.evaluate(async () => {
    const pc = window.playoutPC
    const video = [...(await pc.getStats()).values()].find(
      (v) => v.kind === 'video' && v.type === 'inbound-rtp',
    )
    const {
      framesDecoded,
      jitterBufferDelay,
      jitterBufferMinimumDelay,
      jitterBufferTargetDelay,
      jitterBufferEmittedCount,
      freezeCount,
    } = video || {}
    return {
      framesDecoded,
      jitterBufferDelay,
      jitterBufferMinimumDelay,
      jitterBufferTargetDelay,
      jitterBufferEmittedCount,
      freezeCount,
      targets: Object.fromEntries(pc.getReceivers().map((v) => [v.track.kind, v.jitterBufferTarget])),
    }
  })
const select = p.getByLabel('播放缓冲')
const results = []
try {
  await p.addInitScript(() => {
    const Base = window.RTCPeerConnection
    window.RTCPeerConnection = class extends Base {
      constructor(...args) {
        super(...args)
        window.playoutPC = this
      }
    }
  })
  await p.goto(await startServer(h))
  await click(p, '申请连接')
  await h.getByRole('switch', { name: '允许切屏' }).evaluate((el) => el.click())
  await click(h, '允许本次连接')
  await waitMedia(p, 12)
  await click(p, '画面与声音')
  for (const ms of [null, 150, 0, 30, 75, null]) {
    await select.selectOption(ms === null ? 'auto' : String(ms))
    await eventually(async () => {
      const x = (await inspect()).targets
      return x.video === ms && x.audio === ms
    }, 'receiver targets')
    if (ms === 75) {
      await p.getByLabel('切换显示器').selectOption('test-2')
      await p.waitForFunction(
        () => document.querySelector('select[aria-label="切换显示器"]')?.value === 'test-2',
      )
      await button(h, '暂停').evaluate((el) => el.click())
      await p.getByText('对方已暂停共享').waitFor()
      await button(h, '继续').evaluate((el) => el.click())
      await p.getByText('对方已暂停共享').waitFor({ state: 'detached' })
      if (!(await select.isVisible())) await click(p, '画面与声音')
    }
    await p.waitForTimeout(ms === 30 ? 300 : 950)
    const a = await inspect()
    await p.waitForTimeout(ms === 30 ? 800 : 2400)
    const b = await inspect()
    const count = b.jitterBufferEmittedCount - a.jitterBufferEmittedCount
    assert.deepEqual(b.targets, { audio: ms, video: ms })
    assert.ok(count > 0 && b.framesDecoded > a.framesDecoded)
    const mean = (key) =>
      Number.isFinite(b[key] - a[key]) ? Number((((b[key] - a[key]) * 1000) / count).toFixed(2)) : null
    results.push({
      requested: ms,
      decoded: b.framesDecoded - a.framesDecoded,
      emitted: count,
      actualMs: mean('jitterBufferDelay'),
      targetMs: mean('jitterBufferTargetDelay'),
      minimumMs: mean('jitterBufferMinimumDelay'),
      freezes: b.freezeCount - a.freezeCount,
    })
    if (ms === 150) {
      await select.scrollIntoViewIfNeeded()
      await screenshot(p, 'playout')
    }
  }
  assert.ok(results.some((v) => v.actualMs != null && v.targetMs != null && v.minimumMs != null))
  await p.evaluate(() => {
    const audio = window.playoutPC.getReceivers().find((v) => v.track.kind === 'audio')
    Object.defineProperty(audio, 'jitterBufferTarget', {
      configurable: true,
      get: () => null,
      set: () => {
        throw Error('receiver refused')
      },
    })
  })
  await select.selectOption('75')
  await p.getByText('此设备未接受缓冲设置', { exact: false }).waitFor()
  assert.deepEqual((await inspect()).targets, { audio: null, video: null })
  await select.selectOption('auto')
  await p.locator('.stats-link').click()
  await p.getByText('浏览器目标缓冲', { exact: true }).waitFor()
  await p.getByText('链路最低缓冲', { exact: true }).waitFor()
  await click(p, '结束会话')
  assert.deepEqual(errors, [])
  const report = {
    at: new Date(),
    state: 'passed',
    transport: 'loopback',
    audioVideoTargets: true,
    refusalFallback: true,
    displayAndPause: true,
    results,
  }
  writeFileSync('test-results/playout.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  await screenshot(p, 'playout-error').catch(() => {})
  console.log(results)
  throw e
} finally {
  await browser.close()
  await host.close()
}
