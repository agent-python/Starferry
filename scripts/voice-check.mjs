import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { desktop, click, startServer, waitMedia, button, screenshot } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'
const errors = []
const host = await desktop('ptt', errors),
  h = host.page
const browser = await openBrowser(['--mute-audio', '--autoplay-policy=no-user-gesture-required'])
const p = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 1100, height: 760 } })
p.setDefaultTimeout(9500)
collect(p, 'voice', errors)
await p.addInitScript(() => {
  // A silent in-memory MediaStream replaces the entire microphone API before app initialization.
  const devices = navigator.mediaDevices
  const test = (window.voiceTest = { tracks: [], requests: [], delay: 320, sink: '' })
  Object.defineProperty(devices, 'enumerateDevices', {
    value: async () => [
      { label: '模拟话筒', deviceId: 'mic-test', kind: 'audioinput' },
      { label: '模拟耳机', deviceId: 'out-test', kind: 'audiooutput' },
    ],
  })
  Object.defineProperty(devices, 'getUserMedia', {
    value: async (options) => {
      test.requests.push(options)
      await new Promise((resolve) => setTimeout(resolve, test.delay))
      const audio = (test.ctx ||= new AudioContext())
      const stream = audio.createMediaStreamDestination().stream
      test.tracks.push(stream.getAudioTracks()[0])
      return stream
    },
  })
  Object.defineProperty(HTMLMediaElement.prototype, 'setSinkId', {
    value: async function (id) {
      test.sink = id
    },
  })
  Object.defineProperty(HTMLMediaElement.prototype, 'sinkId', {
    get() {
      return test.sink
    },
  })
})
const inactive = async (n) =>
  p.waitForFunction(
    (count) =>
      window.voiceTest.tracks.length === count &&
      window.voiceTest.tracks.every((t) => t.readyState === 'ended'),
    n,
  )
const hold = button(p, '按住说话')
const active = () => button(p, '关闭麦克风').waitFor()
const down = async () => {
  await hold.hover()
  await p.mouse.down()
}
try {
  await p.goto(await startServer(h))
  await click(p, '申请连接')
  await h.getByRole('checkbox', { name: '语音对讲' }).check()
  await click(h, '允许本次连接')
  await waitMedia(p, 15)
  await click(p, '画面与声音')
  await p.locator('summary').filter({ hasText: '音频设备与对讲' }).click()
  await p.getByLabel('本次对讲麦克风').selectOption('mic-test')
  await p.getByLabel('会话声音输出').selectOption('out-test')
  assert.equal(await p.evaluate(() => window.voiceTest.sink), 'out-test')
  assert.equal(await p.evaluate(() => window.voiceTest.requests.length), 0)
  await down()
  await p.mouse.up()
  await inactive(1)
  assert.equal(await button(p, '关闭麦克风').count(), 0)
  await down()
  await active()
  await p.getByLabel('麦克风输入电平').waitFor()
  await h.getByLabel('对方正在使用麦克风').waitFor()
  await screenshot(p, 'ptt')
  await p.mouse.move(40, 96)
  await p.mouse.up()
  await inactive(2)
  await h.getByLabel('对方正在使用麦克风').waitFor({ state: 'detached' })
  await hold.focus()
  await p.keyboard.down('Space')
  await active()
  await p.keyboard.up('Space')
  await inactive(3)
  await down()
  await active()
  await p.evaluate(() => window.dispatchEvent(new Event('blur')))
  await inactive(4)
  await p.mouse.up()
  await p.evaluate(() => (window.voiceTest.delay = 1300))
  await click(p, '打开麦克风')
  await click(p, '取消麦克风申请')
  await inactive(5)
  await p.evaluate(() => (window.voiceTest.delay = 50))
  await click(p, '打开麦克风')
  await active()
  await h.getByRole('switch', { name: '语音对讲' }).click()
  await inactive(6)
  assert.equal(await hold.count(), 0)
  assert.ok(
    await p.evaluate(() =>
      window.voiceTest.requests.every(
        (o) => o.audio.deviceId.exact === 'mic-test' && o.video === false,
      ),
    ),
  )
  await click(p, '结束会话')
  assert.deepEqual(errors, [])
  const result = {
    at: new Date(),
    state: 'passed',
    scope: 'synthetic silent tracks; simulated sink',
    inputSelection: true,
    outputSelection: true,
    latePermission: true,
    releaseOutside: true,
    keyboardRelease: true,
    blurRelease: true,
    pendingCancel: true,
    revoke: true,
  }
  writeFileSync('test-results/voice.json', JSON.stringify(result, null, 2))
  console.log(result)
} catch (e) {
  await screenshot(p, 'voice-error').catch(() => {})
  throw e
} finally {
  await browser.close()
  await host.close()
}
