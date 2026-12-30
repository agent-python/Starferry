import { strict as assert } from 'node:assert'
import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { desktop, startServer, button, click, waitMedia, screenshot } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'

// Redact all direct candidates at the receiver in the blocked scenarios.
// ICE, SCTP, DTLS, TLS, statistics, frame decoding and the application run unchanged.
function observe({ drop = false, miss = false } = {}) {
  const Original = window.RTCPeerConnection
  window.blocked = drop
  window.cuts = 0
  window.answers = 0
  window.attempts = []
  window.RTCPeerConnection = class extends Original {
    constructor(...params) {
      super(...params)
      window.rtc = this
    }
    async setRemoteDescription(desc) {
      window.attempts.push(desc.type)
      if (!window.blocked) return super.setRemoteDescription(desc)
      const sdp = desc.sdp.replace(/^a=candidate:[^\n]*? typ (?!relay)[^\n]*\n/gm, '')
      return super.setRemoteDescription({ type: desc.type, sdp })
    }
    async addIceCandidate(c) {
      if (window.blocked && c?.candidate && !c.candidate.includes(' typ relay ')) {
        window.cuts++
        return
      }
      return super.addIceCandidate(c)
    }
  }
  const WS = window.WebSocket
  window.WebSocket = class extends WS {
    constructor(...a) {
      super(...a)
      window.signal = this
    }
    send(value) {
      const p = JSON.parse(value)
      if (p.type === 'signal' && p.signal?.type === 'answer') {
        window.answers++
        if (miss && window.answers === 1) return
      }
      return super.send(value)
    }
  }
}
async function metrics(p) {
  return p.evaluate(async () => {
    const s = await window.rtc.getStats()
    const rows = [...s.values()]
    const tr = rows.find((r) => r.type === 'transport' && r.selectedCandidatePairId)
    const pair =
      s.get(tr?.selectedCandidatePairId) || rows.find((v) => v.type === 'candidate-pair' && v.nominated)
    const local = s.get(pair?.localCandidateId)
    const remote = s.get(pair?.remoteCandidateId)
    return {
      local: local?.candidateType,
      remote: remote?.candidateType,
      proto: local?.relayProtocol || local?.protocol,
      frames: rows.find((r) => r.type === 'inbound-rtp' && r.kind === 'video')?.framesDecoded,
      cuts: window.cuts,
      answers: window.answers,
      rounds: window.attempts.length,
      dtls: tr?.dtlsState,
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
const pc = await desktop('paired-path', errors)
const host = pc.page
const browser = await openBrowser()
try {
  await host.evaluate(observe, {})
  for (const [path, drop, miss] of [
    ['auto', false, false],
    ['auto', true, false],
    ['tcp', false, false],
    ['auto', true, true],
  ]) {
    const page = await browser.newPage({
      viewport: { width: 393, height: 852 },
      isMobile: true,
      hasTouch: true,
      ignoreHTTPSErrors: true,
    })
    collect(page, 'phone', errors)
    await page.addInitScript(observe, { drop, miss })
    await host.evaluate(
      async ({ path, drop }) => {
        window.cuts = 0
        window.attempts = []
        window.blocked = drop
        const { settings } = await window.star.boot()
        settings.network.mediaPath = path
        await window.star.configure(settings)
      },
      { path, drop },
    )
    const url = await startServer(host)
    await page.goto(url)
    await click(page, '申请连接')
    await host.getByRole('checkbox', { name: '收发文件', exact: true }).check()
    const before = Date.now()
    await click(host, '允许本次连接')
    await waitMedia(page, 7)
    const elapsed = Date.now() - before
    const data = await metrics(page),
      sender = await metrics(host)
    const record = { path, drop, miss, elapsed, data, sender }
    console.log('paired path', JSON.stringify(record))
    assert.ok(data.frames >= 7)
    assert.equal(data.dtls, 'connected')
    for (const { local, remote, proto } of [data, sender]) {
      if (drop || path === 'tcp') {
        assert.equal(local, 'relay')
        assert.equal(remote, 'relay')
        assert.equal(proto, 'tcp')
      } else assert.notEqual(local, 'relay')
    }
    if (drop) assert.ok(data.cuts + sender.cuts > 0)
    if (miss) assert.ok(data.answers >= 3)
    if (path === 'tcp' || (drop && !miss)) {
      await message(page, host, '手机到电脑 · 兼容通道')
      await message(host, page, '电脑到手机 · 已收到')
      const bytes = randomBytes(1024 * 1024 + 167)
      const file = 'tcp-' + path + '.bin'
      await click(page, '文件传输')
      await page
        .locator('.file-tools input[type=file]')
        .setInputFiles({ name: file, mimeType: 'application/octet-stream', buffer: bytes })
      await click(host, '接收')
      await host.getByText('校验通过', { exact: true }).waitFor({ timeout: 28000 })
      assert.ok(bytes.equals(readFileSync(join(pc.dir, file))))
      record.file = bytes.length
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
      await click(page, '网络统计')
      await page.getByText('兼容通道 · TCP', { exact: true }).first().waitFor({ timeout: 6500 })
      await screenshot(page, 'paired-stats')
    }
    await click(host, '结束会话')
    await button(host, '复制邀请链接').waitFor()
    await page.waitForFunction(() => !document.querySelector('video'))
    await click(host, '关闭共享')
    await button(host, '开启共享').waitFor()
    await page.close()
    summary.push(record)
    writeFileSync(
      'test-results/paired-path.json',
      JSON.stringify(
        { scope: 'isolated loopback TLS, mobile viewport and synthetic desktop', summary, errors },
        null,
        2,
      ),
    )
  }
  assert.deepEqual(errors, [])
  console.log('PASS all paired path scenarios')
} finally {
  await browser.close()
  await pc.close()
}
