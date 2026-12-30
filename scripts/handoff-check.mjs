import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { desktop, startServer, click, waitMedia, button } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'

// Interrupt either side of the resume handshake. Only loopback traffic from
// this simulated, explicitly approved desktop is used. Never store a ticket.
function instrument(noRtc) {
  if (noRtc)
    Object.defineProperty(window, 'RTCPeerConnection', { value: undefined, configurable: true })
  const trace = (window.handoff = {
    opened: 0,
    sent: 0,
    lost: 0,
    retry: 0,
    joins: 0,
    responses: 0,
    received: 0,
    ended: false,
    frames: 0,
    delayedFrames: 0,
    actionableWhileStale: null,
    fault: '',
  })
  const WS = WebSocket
  window.WebSocket = class extends WS {
    constructor(...args) {
      super(...args)
      window.lastWire = this
      this.addEventListener('open', () => trace.opened++)
      this.addEventListener('message', (e) => {
        const p = JSON.parse(e.data)
        if (this.skip) {
          e.stopImmediatePropagation()
          return
        }
        if (p.type === 'state' && !!p.ticket) {
          trace.responses++
          if (trace.fault === 'drop-reply') {
            trace.fault = ''
            this.skip = true
            trace.lost++
            e.stopImmediatePropagation()
            this.close()
            return
          }
          trace.received++
          if (trace.fault === 'ordinary') {
            // Delay the new image without delaying the control socket.
            // The old picture must remain non-interactive in this period.
            const queue = (this.held = [])
            setTimeout(() => {
              trace.actionableWhileStale = !!document.querySelector('.stage.interactive')
            }, 450)
            setTimeout(() => {
              this.held = undefined
              for (const data of queue) this.dispatchEvent(new MessageEvent('message', { data }))
              queue.length = 0
            }, 1300)
          }
        }
        if (this.held && p.signal?.packet?.lane === 'screen') {
          e.stopImmediatePropagation()
          this.held.push(e.data)
          if (p.signal.packet.last) trace.delayedFrames++
          return
        }
        if (p.type === 'end') trace.ended = true
        if (p.signal?.packet?.lane === 'screen' && p.signal.packet.last) trace.frames++
      })
    }
    send(data) {
      const p = JSON.parse(data)
      if (p.type === 'join') trace.joins++
      if (p.type === 'resume') {
        trace.sent++
        if (p.receipt) trace.retry++
        if (trace.fault === 'drop-request') {
          trace.fault = ''
          this.skip = true
          trace.lost++
          this.close()
          return
        }
      }
      super.send(data)
    }
  }
}
const value = (k) => process.argv.find((x) => x.startsWith('--' + k + '='))?.split('=')[1]
const label = value('label') || 'handoff'
const fixture = value('fixture')
if (!/^[a-z0-9-]+$/.test(label) || (fixture && !/^[a-z0-9-]+$/.test(fixture))) throw Error('label')
const baseline = process.argv.includes('--baseline')
const errors = []
const pc = await desktop(
  'handoff-' + label,
  errors,
  undefined,
  fixture ? '.scratch/netcase-' + fixture : '.',
)
const h = pc.page
const b = await openBrowser()
const v = await b.newPage({
  ignoreHTTPSErrors: true,
  hasTouch: true,
  isMobile: true,
  viewport: { width: 393, height: 852 },
})
collect(v, 'handoff', errors)
const output = {
  scope: 'simulated, approved WebSocket with mobile Chromium and interrupted reattach',
  cases: [],
  errors,
}
const record = () => writeFileSync('test-results/' + label + '.json', JSON.stringify(output, null, 2))
try {
  await h.evaluate(async (noRtc) => {
    if (noRtc)
      Object.defineProperty(window, 'RTCPeerConnection', { value: undefined, configurable: true })
    if (!window.star?.testOnly) throw Error('simulation required')
    const { settings } = await window.star.boot()
    settings.network.mediaPath = 'web'
    await window.star.configure(settings)
  }, !baseline)
  await v.addInitScript(instrument, !baseline)
  output.withoutWebRTC = !baseline
  await v.goto(await startServer(h))
  await click(v, '申请连接')
  await click(h, '允许本次连接')
  await waitMedia(v, 6)
  await v.waitForSelector('.stage.interactive')
  for (const fault of ['drop-request', 'drop-reply', 'drop-reply', 'ordinary']) {
    const start = Date.now()
    const prior = await v.evaluate((fault) => {
      const r = { ...window.handoff }
      window.handoff.fault = fault
      window.lastWire.close()
      return r
    }, fault)
    await v.waitForFunction(
      (r) => {
        const t = window.handoff
        return (
          t.ended ||
          (t.received > r.received &&
            t.frames >= r.frames + 8 &&
            !!document.querySelector('.stage.interactive'))
        )
      },
      prior,
      { timeout: 26000 },
    )
    const now = await v.evaluate(() => ({ ...window.handoff }))
    const active = await h.evaluate(async () => {
      const a = (await window.star.boot()).share.active
      return { running: !!a, paused: a?.paused, epoch: a?.epoch }
    })
    const result = {
      fault,
      ms: Date.now() - start,
      ended: now.ended,
      attempts: now.sent - prior.sent,
      responses: now.responses - prior.responses,
      receipts: now.retry - prior.retry,
      joins: now.joins,
      frames: now.frames - prior.frames,
      ...active,
    }
    if (fault === 'ordinary') {
      result.delayedFrames = now.delayedFrames
      result.actionableWhileStale = now.actionableWhileStale
    }
    output.cases.push(result)
    console.log(JSON.stringify(result))
    record()
    if (fault === 'ordinary') {
      assert.ok(now.delayedFrames >= 1)
      assert.equal(now.actionableWhileStale, false)
    }
    assert.equal(now.joins, 1)
    if (baseline && fault === 'drop-reply') {
      assert.ok(now.ended)
      break
    }
    assert.ok(!now.ended && active.running && !active.paused)
    assert.equal(now.sent - prior.sent, fault === 'ordinary' ? 1 : 2)
    if (!baseline) assert.equal(now.retry - prior.retry, fault === 'ordinary' ? 0 : 1)
    await waitMedia(v, 4)
  }
  if (!baseline) {
    await click(v, '聊天与剪贴板')
    const text = '重连后可以发送消息'
    await v.getByLabel('发送消息').fill(text)
    await click(v, '发送')
    await click(h, '聊天与剪贴板')
    await h.locator('.bubble').filter({ hasText: text }).waitFor()
    await click(h, '结束会话')
    await button(h, '复制邀请链接').waitFor()
    await v.waitForFunction(() => window.handoff.ended)
  }
  assert.equal(errors.length, 0)
  console.log(baseline ? 'Baseline failure reproduced' : 'PASS retry after dropped handshake')
} finally {
  record()
  await b.close()
  await pc.close()
}
