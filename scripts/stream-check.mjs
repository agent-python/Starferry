import { strict as assert } from 'node:assert'
import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { desktop, startServer, button, click, waitMedia, screenshot } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'

function observe({ block, compat } = {}) {
  window.trace = {
    frames: 0,
    offers: 0,
    chunks: 0,
    interruptions: 0,
    blackholed: 0,
    restores: 0,
    sound: 0,
    sentSound: 0,
    handshake: [],
    video: '',
    codec: '',
    requests: 0,
    opens: 0,
  }
  if (compat)
    for (const feature of ['VideoDecoder', 'AudioEncoder', 'AudioDecoder']) {
      Object.defineProperty(window, feature, { value: undefined, configurable: true })
    }
  const WS = WebSocket
  window.WebSocket = class extends WS {
    constructor(...args) {
      super(...args)
      window.signal = this
      this.addEventListener('message', (e) => {
        const { signal } = JSON.parse(e.data)
        if (!signal) return
        if (signal.type === 'offer') window.trace.offers++
        const p = signal.packet
        if (!p) return
        if (p.lane === 'screen' && p.last) {
          window.trace.video = p.format === 'jpeg' ? 'jpeg' : 'vp8'
          window.trace.frames++
        }
        if (p.lane === 'sound') {
          window.trace.sound++
          window.trace.codec = p.format
        }
        if (['probe', 'begin', 'jpeg', 'pcm'].includes(p.op)) window.trace.handshake.push(p.op)
      })
    }
    send(data) {
      const { signal } = JSON.parse(data)
      if (this === window.blackhole) {
        window.trace.blackholed++
        return
      }
      const p = signal?.packet
      if (p?.lane === 'sound') window.trace.sentSound++
      if (p?.lane === 'files' && !compat && ++window.trace.chunks === 55) {
        window.trace.interruptions++
        this.close()
        return
      }
      if (signal === undefined && JSON.parse(data).type === 'resume') window.trace.restores++
      if (p?.op === 'request') window.trace.requests++
      if (p?.op === 'open') window.trace.opens++
      if (block && (signal?.kind === 'ice' || signal?.kind === 'description')) return
      return super.send(data)
    }
  }
}
async function metrics(page) {
  return page.evaluate(() => {
    const v = document.querySelector('video')
    return {
      ...window.trace,
      received: window.trace.frames,
      frames: v?.getVideoPlaybackQuality().totalVideoFrames,
      width: v?.videoWidth,
      height: v?.videoHeight,
    }
  })
}
async function message(from, to, text) {
  await click(from, '聊天与剪贴板')
  await from.getByLabel('发送消息').fill(text)
  await click(from, '发送')
  await click(to, '聊天与剪贴板')
  await to.locator('.bubble').filter({ hasText: text }).waitFor()
  await click(from, '收起面板')
  await click(to, '收起面板')
}

const errors = [],
  summary = []
const pc = await desktop('stream-path', errors)
const host = pc.page
const browser = await openBrowser([
  '--use-fake-device-for-media-stream',
  '--use-fake-ui-for-media-stream',
  '--mute-audio',
])
let page
try {
  await host.evaluate(() => {
    if (!window.star?.testOnly) throw Error('isolated desktop required')
    // The simulated application deliberately denies hardware microphones.
    // Exercise the actual mixer and encoder with a synthetic audio track.
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      if (!constraints.audio || constraints.video) throw Error('audio fixture only')
      const ctx = new AudioContext({ sampleRate: 48000 })
      const sink = ctx.createMediaStreamDestination()
      const source = ctx.createConstantSource()
      source.offset.value = 0.005
      source.connect(sink)
      source.start()
      await ctx.resume()
      const [track] = sink.stream.getTracks()
      const stop = track.stop.bind(track)
      track.stop = () => {
        stop()
        void ctx.close()
      }
      return sink.stream
    }
  })
  for (const [path, compat, block] of [
    ['web', false, false],
    ['web', true, false],
    ['tcp', false, true],
  ]) {
    page = await browser.newPage({
      viewport: { width: 393, height: 852 },
      isMobile: true,
      hasTouch: true,
      ignoreHTTPSErrors: true,
    })
    collect(page, 'viewer', errors)
    await page.addInitScript(observe, { compat, block })
    await host.evaluate(async (path) => {
      const { settings } = await window.star.boot()
      settings.network.mediaPath = path
      await window.star.configure(settings)
    }, path)
    await page.goto(await startServer(host))
    await click(page, '申请连接')
    for (const name of ['收发文件', '语音对讲', '截图与录制'])
      await host.getByRole('checkbox', { name, exact: true }).check()
    const before = Date.now()
    await click(host, '允许本次连接')
    await waitMedia(page, 7)
    const data = await metrics(page)
    console.log('media', data)
    const record = { path, block, compat, data, elapsed: Date.now() - before }
    assert.ok(data.width > 0 && data.height > 0 && data.frames >= 7 && data.received >= 2)
    assert.equal(data.video, compat ? 'jpeg' : 'vp8')
    assert.ok(data.opens > 0 && data.requests > 0)
    if (block) assert.ok(data.offers > 0)
    await message(page, host, '加密兼容通道 · 手机已接收画面')
    await message(host, page, '加密兼容通道 · 电脑已收到')
    if (!block) {
      await button(page, '打开麦克风').evaluate((e) => e.click())
      await host.getByLabel('对方正在使用麦克风').waitFor()
      await button(host, '打开麦克风').evaluate((e) => e.click())
      await page.waitForFunction(() => window.trace.sound > 10 && window.trace.sentSound > 10, null, {
        timeout: 10500,
      })
      const sound = await metrics(page)
      assert.equal(sound.codec, compat ? 'pcm' : 'opus')
      record.voice = { codec: sound.codec, tx: sound.sentSound, rx: sound.sound }
      console.log('voice', record.voice)
      await click(page, '会话工具')
      await click(page, '获取源画面截图')
      const image = page.getByAltText('采集端 PNG 预览')
      await image.evaluate((img) => img.decode(), null, { timeout: 12000 })
      assert.ok(await image.evaluate((img) => img.naturalWidth > 320 && img.naturalHeight > 200))
      record.snapshot = true
      console.log('snapshot')
      await click(host, '会话权限')
      await host.getByRole('switch', { name: '截图与录制' }).evaluate((e) => e.click())
      await image.waitFor({ state: 'detached' })
      await click(host, '收起面板')
      await click(page, '收起面板')
    }
    await click(host, '暂停')
    await page.getByText('对方已暂停共享').waitFor()
    const paused = await metrics(page)
    await page.waitForTimeout(530)
    assert.equal((await metrics(page)).received, paused.received)
    await click(host, '继续')
    await page.waitForFunction((n) => window.trace.frames > n + 4, paused.received)
    await waitMedia(page, paused.frames + 4)
    record.paused = true
    if (!block) {
      assert.equal(await button(page, '关闭麦克风').count(), 0)
      assert.equal(await button(host, '关闭麦克风').count(), 0)
    }
    console.log('pause and resume')
    if (!block) {
      const bytes = randomBytes((compat ? 1 : 9) * 1024 * 1024 + 167)
      const t = Date.now()
      const file = 'wss-' + path + (compat ? '-compat' : '') + '.bin'
      await click(page, '文件传输')
      await page
        .locator('.file-tools input[type=file]')
        .setInputFiles({ name: file, mimeType: 'application/octet-stream', buffer: bytes })
      await click(host, '接收')
      if (!compat) {
        await page.waitForFunction(
          () => window.trace.chunks >= 153 && window.trace.restores >= 1,
          null,
          { timeout: 16000 },
        )
        await button(host, '暂停').evaluate((el) => el.click())
        await page.getByText('对方已暂停共享').waitFor()
        const count = await page.evaluate(() => window.trace.chunks)
        await page.waitForTimeout(500)
        assert.equal(await page.evaluate(() => window.trace.chunks), count)
        assert.ok(count < 560)
        await button(host, '继续').evaluate((el) => el.click())
        record.midFilePause = count
        record.midFileRecovery = true
      }
      await host.getByText('校验通过', { exact: true }).waitFor({ timeout: 36000 })
      assert.ok(bytes.equals(readFileSync(join(pc.dir, file))))
      record.file = bytes.length
      record.fileMs = Date.now() - t
      console.log('file', record.file, record.fileMs)
      await click(page, '收起面板')
      const current = await host.evaluate(async () => (await window.star.boot()).share.active.epoch)
      await page.evaluate(() => window.signal.close())
      await host.waitForFunction(
        async (e) => {
          const active = (await window.star.boot()).share.active
          return active && !active.paused && active.epoch > e
        },
        current,
        { timeout: 16000 },
      )
      await waitMedia(page, 20)
      const after = await metrics(page)
      await page.waitForFunction(
        (n) => document.querySelector('video')?.getVideoPlaybackQuality().totalVideoFrames > n + 4,
        after.frames,
      )
      record.resumed = true
      console.log('reconnected')
      await click(page, '网络统计')

      await page.getByText('加密连接 · WSS', { exact: true }).first().waitFor({ timeout: 9000 })
      await screenshot(page, 'stream-' + (compat ? 'jpeg' : 'vp8'))
      await click(page, '收起面板')
    }
    if (block) {
      // Leave the socket OPEN and the downlink busy. The uplink silently
      // disappears, as it may on a network handoff before a TCP timeout.
      const started = Date.now()
      const saved = await page.evaluate(() => {
        window.blackhole = window.signal
        return { ...window.trace }
      })
      await page.waitForFunction(
        (r) => window.trace.restores > r.restores && window.signal !== window.blackhole,
        saved,
        { timeout: 14500 },
      )
      const restored = await page.evaluate(() => window.trace.frames)
      await page.waitForFunction((n) => window.trace.frames >= n + 5, restored, { timeout: 7500 })
      await message(page, host, '单向静默断流后恢复')
      const final = await metrics(page)
      assert.ok(final.blackholed >= 3 && final.restores === saved.restores + 1)
      record.blackhole = {
        elapsed: Date.now() - started,
        dropped: final.blackholed,
        restores: final.restores - saved.restores,
        frames: final.received - restored,
      }
      console.log('blackhole', record.blackhole)
    }
    await click(host, '结束会话')
    await button(host, '复制邀请链接').waitFor()
    await page.waitForFunction(() => !document.querySelector('video'))
    await click(host, '关闭共享')
    await button(host, '开启共享').waitFor()
    await page.close()
    summary.push(record)
    writeFileSync(
      'test-results/stream-path.json',
      JSON.stringify(
        { scope: 'isolated approved WSS and synthetic capture', summary, errors },
        null,
        2,
      ),
    )
  }
  assert.deepEqual(errors, [])
  console.log('PASS all stream scenarios')
} catch (e) {
  if (page && !page.isClosed()) {
    console.log('viewer state', await metrics(page))
    for (const p of [page, host])
      console.log((await p.locator('body').innerText()).replace(/[A-Za-z0-9_-]{6,}/g, '…').slice(-280))
  }
  throw e
} finally {
  await browser.close()
  await pc.close()
}
