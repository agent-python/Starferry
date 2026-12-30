import { strict as assert } from 'node:assert'
import { randomBytes } from 'node:crypto'
import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { desktop, startServer, waitMedia, click, button } from './harness.mjs'
import { collect, openBrowser } from './browser.mjs'

// Delay the WSS confirmation on an active RTC session. Both sides are local
// test fixtures. Log counters only, never an invitation or an identifier.
function instrument(baseline) {
  const trace = (window.switchStats = {
    joins: 0,
    offers: 0,
    requests: 0,
    starts: 0,
    opens: 0,
    pictures: 0,
    ended: false,
    holding: false,
    allowed: false,
    early: false,
  })
  let info
  const Native = WebSocket
  window.WebSocket = class extends Native {
    constructor(...args) {
      super(...args)
      if (baseline)
        window.switchTest = () => {
          if (!info || !trace.allowed || !this.url.startsWith('wss://127.0.0.1:'))
            throw Error('simulation required')
          this.send(
            JSON.stringify({
              type: 'signal',
              id: info.id,
              signal: {
                kind: 'stream',
                epoch: info.epoch,
                packet: { op: 'request', vp8: true, opus: true },
              },
            }),
          )
        }
      this.addEventListener('message', (e) => {
        const message = JSON.parse(e.data)
        if (message.type === 'start') {
          info = { id: message.info.id, epoch: message.info.epoch }
          trace.allowed = message.info.stream === 'allowed'
        }
        if (message.type === 'end') trace.ended = true
        if (message.signal?.type === 'offer') trace.offers++
        const q = message.signal?.packet
        if (q?.op === 'begin') trace.starts++
        if (q?.lane === 'screen' && q.last) trace.pictures++
      })
    }
    send(data) {
      const event = JSON.parse(data)
      if (event.type === 'join') trace.joins++
      if (event.signal?.packet?.op === 'request') {
        trace.requests++
        if (!baseline && trace.requests === 1) return
      }
      if (event.signal?.packet?.op === 'open') {
        if (trace.holding) return
        if (!trace.opens++) {
          trace.holding = true
          setTimeout(() => {
            trace.early = !!document.querySelector('.stage.interactive')
          }, 600)
          setTimeout(() => {
            trace.holding = false
            if (this.readyState === Native.OPEN) super.send(data)
          }, 2800)
          return
        }
      }
      super.send(data)
    }
  }
}
const option = (k) => process.argv.find((v) => v.startsWith('--' + k + '='))?.split('=')[1]
const label = option('label') || 'path-switch'
const fixture = option('fixture')
const baseline = process.argv.includes('--baseline')
if (!/^[a-z0-9-]+$/.test(label) || (fixture && !/^[a-z0-9-]+$/.test(fixture))) throw Error('label')
const errors = []
const pc = await desktop(
  'switch-' + label,
  errors,
  undefined,
  fixture ? '.scratch/netcase-' + fixture : '.',
)
const h = pc.page,
  b = await openBrowser()
const p = await b.newPage({
  ignoreHTTPSErrors: true,
  viewport: { width: 393, height: 852 },
  hasTouch: true,
  isMobile: true,
})
collect(p, 'switch', errors)
const report = { baseline, errors }
const stats = () =>
  p.evaluate(() => ({
    ...window.switchStats,
    stage: document.querySelector('.stage')?.className || '',
  }))
try {
  await h.evaluate(async () => {
    if (!window.star?.testOnly) throw Error('Simulation required')
    const { settings } = await window.star.boot()
    settings.network.mediaPath = 'auto'
    await window.star.configure(settings)
  })
  await p.addInitScript(instrument, baseline)
  await p.goto(await startServer(h))
  await click(p, '申请连接')
  await h.getByRole('checkbox', { name: '收发文件', exact: true }).check()
  await click(h, '允许本次连接')
  await waitMedia(p, 7)
  await p.waitForSelector('.stage.interactive')
  report.before = await stats()
  assert.ok(report.before.allowed && report.before.offers > 0 && !report.before.pictures)
  const original = await h.evaluate(async () => (await window.star.boot()).share.active?.since)
  const start = Date.now()
  if (baseline) await p.evaluate(() => window.switchTest())
  else {
    await click(p, '画面与声音')
    await click(p, '切换到兼容通道')
    await p.waitForSelector('.stage-message')
    assert.equal(await p.locator('.stage.interactive').count(), 0)
  }
  await p.waitForFunction(() => window.switchStats.ended || window.switchStats.pictures > 6, null, {
    timeout: 21000,
  })
  report.after = await stats()
  report.elapsedMs = Date.now() - start
  console.log(report)
  if (baseline) {
    assert.equal(report.after.ended, true)
  } else {
    assert.ok(
      !report.after.ended &&
        !report.after.early &&
        report.after.requests > 1 &&
        report.after.joins === 1,
    )
    await waitMedia(p, 5)
    await p.waitForSelector('.stage.interactive')
    assert.equal(await h.evaluate(async () => (await window.star.boot()).share.active?.since), original)
    await button(p, '刷新远程画面').waitFor()
    await click(p, '刷新远程画面')
    await p.waitForSelector('.stage.interactive')
    await click(p, '收起面板')
    const bytes = randomBytes(500321),
      name = 'switch-file.bin'
    await click(p, '文件传输')
    await p
      .locator('.file-tools input[type=file]')
      .setInputFiles({ name, mimeType: 'application/octet-stream', buffer: bytes })
    await click(h, '接收')
    await h.getByText('校验通过', { exact: true }).waitFor({ timeout: 21500 })
    assert.ok(bytes.equals(readFileSync(join(pc.dir, name))))
    report.fileSize = bytes.length
    await click(h, '结束会话')
    await button(h, '复制邀请链接').waitFor()
    await p.waitForFunction(() => window.switchStats.ended)
    assert.equal(errors.length, 0)
    console.log('PASS manual path switch, held confirmation, refresh and file')
  }
} finally {
  report.latest = await stats().catch(() => null)
  writeFileSync('test-results/' + label + '.json', JSON.stringify(report, null, 2))
  await b.close()
  await pc.close()
}
