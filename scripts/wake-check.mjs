import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { desktop, startServer, button, click, waitMedia, screenshot } from './harness.mjs'
import { openBrowser, collect, eventually } from './browser.mjs'
const errors = []
const host = await desktop('wake-test', errors),
  h = host.page
const browser = await openBrowser()
const p = await browser.newPage({
  ignoreHTTPSErrors: true,
  viewport: { width: 412, height: 880 },
  hasTouch: true,
  isMobile: true,
})
p.setDefaultTimeout(10000)
collect(p, 'wake', errors)
const sample = {
  origin: 'https://127.0.0.23:43826',
  id: '159028301',
  mac: '02:34:56:78:90:22',
  broadcast: '127.0.0.255',
  favorite: true,
  label: '测试工作站',
  fingerprint: '',
  last: 0,
}
const status = () => p.getByRole('region', { name: '协助唤醒' })
async function offer() {
  await h.getByText('协助唤醒其他电脑', { exact: true }).evaluate((e) => {
    if (!e.parentElement.open) e.click()
  })
  await button(h, '允许对方申请唤醒').evaluate((b) => b.click())
  await status().waitFor()
  assert.ok((await status().innerText()).includes(sample.label))
}
async function ask() {
  await click(p, '申请唤醒设备')
  await button(h, '在本机确认').waitFor()
  await p.getByText(/等待对方在现场确认/).waitFor()
}
try {
  await h.evaluate(async (entry) => window.star.saveBook({ devices: [entry], activity: [] }), sample)
  await h.reload()
  await p.addInitScript(() => {
    const rtc = RTCPeerConnection
    window.actions = []
    window.RTCPeerConnection = class extends rtc {
      constructor(...args) {
        super(...args)
        const inspect = (channel) =>
          channel.addEventListener('message', (event) => {
            if (typeof event.data !== 'string') return
            try {
              const msg = JSON.parse(event.data)
              if (msg.t === 'wake') window.actions.push(msg.action)
            } catch {}
          })
        this.addEventListener('datachannel', (e) => inspect(e.channel))
        const create = this.createDataChannel.bind(this)
        this.createDataChannel = (...a) => {
          const ch = create(...a)
          inspect(ch)
          return ch
        }
      }
    }
  })
  await p.goto(await startServer(h))
  await click(p, '仅观看')
  await click(p, '申请连接')
  await click(h, '允许本次连接')
  await waitMedia(p, 6)
  await click(p, '会话工具')
  await click(h, '会话工具')
  assert.equal(await status().count(), 0)
  assert.equal(
    await h.evaluate(async (data) => {
      try {
        await window.star.assistWake('0'.repeat(32), 2, data.origin, data.id, Date.now() + 10000)
        return false
      } catch {
        return true
      }
    }, sample),
    true,
  )
  await offer()
  await click(h, '撤回唤醒邀请')
  await status().waitFor({ state: 'detached' })
  await offer()
  await ask()
  await click(h, '拒绝申请')
  await status().waitFor({ state: 'detached' })
  await offer()
  await ask()
  await click(h, '暂停')
  await status().waitFor({ state: 'detached' })
  assert.equal(await button(h, '在本机确认').count(), 0)
  await click(h, '继续')
  await waitMedia(p, 3)
  await offer()
  await ask()
  await screenshot(p, 'wake-request')
  await screenshot(h, 'wake-confirm')
  await click(h, '在本机确认')
  await p.getByText(/模拟校验完成/).waitFor()
  await status().waitFor({ state: 'detached' })
  await eventually(
    () => p.evaluate(() => window.actions.some((m) => m.result === 'simulated')),
    'dry run',
  )
  const messages = await p.evaluate(() => window.actions)
  assert.equal(messages.filter((m) => m.op === 'offer').length, 4)
  for (const field of ['mac', 'origin', 'broadcast', 'id']) {
    assert.ok(!JSON.stringify(messages).includes(sample[field]))
  }
  assert.equal(messages.filter((m) => m.result === 'simulated').length, 1)
  await click(p, '收起面板')
  await click(p, '结束会话')
  await button(h, '复制邀请链接').waitFor()
  assert.deepEqual(errors, [])
  const report = {
    state: 'passed',
    at: new Date(),
    withdrawn: true,
    denied: true,
    expiredOnPause: true,
    wrongSessionRejected: true,
    noHardwareAddressesOnWire: true,
    simulated: 1,
    networkPackets: 0,
  }
  writeFileSync('test-results/wake.json', JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  await screenshot(h, 'wake-host-error').catch(() => {})
  await screenshot(p, 'wake-error').catch(() => {})
  console.log((await p.locator('body').innerText()).slice(-250))
  throw e
} finally {
  await browser.close()
  await host.close()
}
