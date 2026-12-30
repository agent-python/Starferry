import { strict as assert } from 'node:assert'
import { readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop, waitMedia, startServer, button, click, screenshot } from './harness.mjs'
import { eventually } from './browser.mjs'
const fixture = process.argv.find((x) => x.startsWith('--fixture='))?.slice(10)
if (fixture && !/^[a-z0-9-]+$/.test(fixture)) throw Error('label')
const root = fixture ? '.scratch/netcase-' + fixture : '.'
const errors = []
const host = await desktop('ack-h', errors, undefined, root),
  h = host.page
const viewer = await desktop('ack-v', errors, undefined, root),
  v = viewer.page
const output = () =>
  readdirSync(viewer.dir)
    .filter((f) => f.endsWith('.webm'))
    .map((f) => statSync(join(viewer.dir, f)).size)
const inject = (page) =>
  page.evaluate(() => {
    const send = RTCDataChannel.prototype.send
    window.mode = 'normal'
    window.events = []
    window.starts = 0
    window.firstParts = []
    RTCDataChannel.prototype.send = function (data) {
      if (this.label === 'control' && typeof data === 'string') {
        const m = JSON.parse(data)
        if (m.t === 'record' || m.t === 'recordAck') {
          window.events.push({ type: m.t, mode: window.mode, on: m.on, seq: m.seq, at: Date.now() })
          if (m.t === 'recordAck' && window.mode === 'drop') return
          if (m.t === 'record' && window.mode === (m.on ? 'start' : 'stop'))
            throw new DOMException('Simulated saturation', 'OperationError')
        }
      }
      return send.apply(this, arguments)
    }
    const start = MediaRecorder.prototype.start
    MediaRecorder.prototype.start = function () {
      window.starts++
      // Split real recorder output across the EBML signature. Some engines
      // deliver very short first timeslices on a busy machine.
      const take = this.ondataavailable
      let first = true
      this.ondataavailable = (e) => {
        if (!first || !e.data.size) return take.call(this, e)
        first = false
        window.firstParts.push(e.data.size)
        const n = Math.min(3, e.data.size)
        for (let i = 0; i < n; i++)
          take.call(this, new BlobEvent('dataavailable', { data: e.data.slice(i, i + 1) }))
        take.call(this, new BlobEvent('dataavailable', { data: e.data.slice(n) }))
      }
      return start.apply(this, arguments)
    }
  })
const mode = (page, value) =>
  page.evaluate((value) => {
    window.mode = value
  }, value)
const starts = () => v.evaluate(() => window.starts)
try {
  await inject(v)
  await inject(h)
  await v.getByLabel('远程设备地址').fill(await startServer(h))
  await click(v, '发起连接')
  await h.getByRole('checkbox', { name: '截图与录制' }).check()
  await click(h, '允许本次连接')
  await waitMedia(v, 12)
  await click(v, '会话工具')
  const record = () => click(v, '长录制到文件')
  const indicator = h.getByText('对方录制中')
  const blocked = v.locator('.toast').filter({ hasText: '未收到共享端的录制提示确认' })
  await mode(v, 'start')
  await click(v, '录制画面')
  await blocked.waitFor()
  assert.equal(await starts(), 0)
  assert.equal(await indicator.count(), 0)
  await mode(v, 'normal')
  await mode(h, 'drop')
  await record()
  await indicator.waitFor()
  await indicator.waitFor({ state: 'detached', timeout: 11000 })
  await blocked.waitFor()
  assert.equal(await starts(), 0)
  assert.deepEqual(output(), [])
  await mode(h, 'normal')
  await record()
  await indicator.waitFor()
  const start = Date.now()
  await mode(h, 'drop')
  await eventually(() => output()[0] > 1000, 'first acknowledged start')
  assert.equal(await starts(), 1)
  await indicator.waitFor({ state: 'detached', timeout: 16000 })
  await button(v, '长录制到文件').waitFor()
  const stopMs = Date.now() - start
  assert.ok(stopMs > 8000 && stopMs < 14500)
  const frozen = output()
  await delay(1250)
  assert.deepEqual(frozen, output())
  await mode(h, 'normal')
  await record()
  await eventually(() => output().length === 2, 'second acknowledged start')
  await mode(v, 'stop')
  await click(v, '结束录制')
  await button(v, '长录制到文件').waitFor()
  await indicator.waitFor()
  await mode(v, 'normal')
  await indicator.waitFor({ state: 'detached', timeout: 4000 })
  assert.equal(await starts(), 2)
  await record()
  await eventually(() => output().length === 3, 'start before pause')
  await h.locator('.pause-share').click({ timeout: 3000 })
  await indicator.waitFor({ state: 'detached' })
  await eventually(async () => await button(v, '长录制到文件').isDisabled(), 'pause')
  const afterPause = output()
  await delay(1400)
  assert.deepEqual(output(), afterPause)
  assert.equal(await starts(), 3)
  assert.deepEqual(errors, [])
  const result = {
    at: new Date(),
    state: 'passed',
    deniedWithoutRequest: true,
    deniedWithoutAcknowledgement: true,
    emptyOnUnconfirmed: true,
    noHeartbeatStopMs: stopMs,
    endRetried: true,
    pausedNoGrowth: true,
    bytes: afterPause,
    fragmentHeader: true,
    firstParts: await v.evaluate(() => window.firstParts),
  }
  writeFileSync('test-results/record-loss.json', JSON.stringify(result, null, 2))
  console.log(result)
} catch (e) {
  await screenshot(h, 'ack-h-error').catch(() => {})
  await screenshot(v, 'ack-v-error').catch(() => {})
  console.log(
    'recorder',
    await starts().catch(() => -1),
    'files',
    output(),
    'first parts',
    await v.evaluate(() => window.firstParts).catch(() => []),
    await v.evaluate(() => window.events).catch(() => []),
  )
  throw e
} finally {
  await viewer.close()
  await host.close()
}
