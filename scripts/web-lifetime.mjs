import { makeScratch } from './scratch.mjs'
import { strict as assert } from 'node:assert'
import { cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { WEB_ROOM_MS } from '../src/shared/web-host.ts'
import { listen } from '../src/service/gateway.ts'
import { issueWebLink } from '../src/service/web-link.ts'
import { identity } from '../src/service/certificate.ts'
import { openBrowser, collect, eventually } from './browser.mjs'
import { button, click, waitMedia } from './harness.mjs'

if (process.argv[2] !== '--ttl') throw Error('This test takes two hours. Run with --ttl to execute it.')
const label = process.argv[3] || 'web-lifetime'
if (!/^[A-Za-z0-9_-]{1,32}$/.test(label)) throw Error('Invalid report folder')
const dir = resolve('test-results', label)
mkdirSync(dir, { recursive: false })
const root = makeScratch('frozen-web')
cpSync('build/web', root, { recursive: true })
const errors = []
const bind = '127.0.0.1',
  tls = await identity(bind),
  token = randomBytes(32).toString('hex')
const server = await listen({ root, bind, port: 0, tls, webHosting: true, relayToken: token })
const browser = await openBrowser(['--mute-audio'])
const h = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 1024, height: 700 } })
const v = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 1080, height: 720 } })
for (const p of [h, v]) {
  p.setDefaultTimeout(14000)
  collect(p, 'lifetime', errors)
}
await h.addInitScript(() => {
  window.sources = []
  Object.defineProperty(navigator, 'clipboard', {
    value: {
      writeText: async (link) => {
        window.visitor = link
      },
    },
  })
  Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
    value: async (opts) => {
      if (!navigator.userActivation.isActive || opts.audio !== false)
        throw Error('Expected explicit silent capture')
      const canvas = document.createElement('canvas')
      canvas.width = 960
      canvas.height = 540
      const draw = canvas.getContext('2d')
      const stream = canvas.captureStream(16),
        track = stream.getVideoTracks()[0]
      window.sources.push(track)
      let frame = 0
      const loop = setInterval(() => {
        if (track.readyState === 'ended') {
          clearInterval(loop)
          canvas.width = canvas.height = 0
          return
        }
        draw.fillStyle = '#102449'
        draw.fillRect(0, 0, 960, 540)
        draw.fillStyle = '#e0eaff'
        draw.font = 'bold 26px sans-serif'
        draw.fillText('网页共享安全时限测试  ' + ++frame, 90, 220)
        draw.fillStyle = '#58e4bb'
        draw.fillRect(90, 275, (frame * 5) % 700, 16)
      }, 63)
      return stream
    },
  })
})
await v.addInitScript(() => {
  window.WebSocket = class extends WebSocket {
    constructor(...args) {
      super(...args)
      window.activeChannel = this
    }
  }
})
let start = 0,
  elapsedSec = 0,
  totalFrames = 0,
  previous = 0,
  samples = 0,
  pauses = 0,
  recoveries = 0,
  messages = 0,
  latest
const report = (state, detail = {}) => {
  elapsedSec = Math.round((Date.now() - start) / 1000)
  const summary = {
    state,
    started: new Date(start),
    at: new Date(),
    expectedSeconds: WEB_ROOM_MS / 1000,
    elapsedSec,
    samples,
    totalFrames,
    pauses,
    recoveries,
    messages,
    errors,
    latest,
    ...detail,
  }
  writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary, null, 2))
  if (state !== 'running' || samples % 20 === 0)
    console.log(
      state,
      elapsedSec,
      'seconds',
      samples,
      'samples',
      totalFrames,
      'frames',
      pauses,
      'pauses',
      recoveries,
      'reconnects',
    )
}
const live = () => h.evaluate(() => window.sources.filter((t) => t.readyState === 'live').length)
async function pause(recover) {
  if (recover) {
    await v.evaluate(() => window.activeChannel.close())
    recoveries++
  } else {
    await click(h, '暂停')
    pauses++
  }
  const resume = button(h, '重新选取画面')
  await resume.waitFor()
  await eventually(() => resume.isEnabled(), 'resume enabled')
  assert.equal(await live(), 0)
  await delay(520)
  assert.equal(await live(), 0)
  await resume.click()
  await waitMedia(v, 3)
  assert.equal(await live(), 1)
}
async function chat() {
  const mark = '访客消息-' + ++messages
  await click(v, '聊天与剪贴板')
  await v.getByLabel('发送消息').fill(mark)
  await click(v, '发送')
  await click(v, '收起面板')
  await click(h, '聊天与剪贴板')
  await h.getByText(mark, { exact: true }).waitFor()
  await click(h, '收起面板')
}
try {
  const pass = await issueWebLink(server.origin, token, undefined, tls.cert)
  await h.goto(pass.url)
  start = Date.now()
  await click(h, '开启临时共享')
  await click(h, '复制访客邀请')
  await v.goto(await h.evaluate(() => window.visitor))
  await click(v, '申请连接')
  await click(h, '允许并选择画面')
  await waitMedia(v, 8)
  assert.equal(await live(), 1)
  report('running')
  while (Date.now() - start < WEB_ROOM_MS - 30000) {
    await delay(Math.min(20000, Math.max(1000, WEB_ROOM_MS - 26000 - (Date.now() - start))))
    const frame = await v.evaluate(() => {
      const video = document.querySelector('video')
      const quality = video?.getVideoPlaybackQuality()
      return {
        frames: quality?.totalVideoFrames || 0,
        dropped: quality?.droppedVideoFrames || 0,
        width: video?.videoWidth,
        height: video?.videoHeight,
        heapMiB: Math.round((performance.memory?.usedJSHeapSize || 0) / 1048576),
      }
    })
    latest = { at: new Date(), ...frame, delta: frame.frames - previous }
    assert.deepEqual(errors, [])
    assert.ok(frame.width && frame.height && frame.frames > previous, 'video stopped')
    previous = frame.frames
    totalFrames = frame.frames
    assert.equal(await live(), 1)
    samples++
    if (Date.now() - start < WEB_ROOM_MS - 60000) {
      if (samples % 41 === 0) await pause(true)
      else if (samples % 17 === 0) await pause(false)
      if (samples % 13 === 0) await chat()
    }
    report('running')
  }
  await h.getByText('网页共享达到两小时时限', { exact: true }).waitFor({ timeout: 65000 })
  const endedMs = Date.now() - start
  await button(v, '申请连接').waitFor()
  const opened = await h.evaluate(() => window.sources.length)
  assert.ok(endedMs >= WEB_ROOM_MS - 1000 && endedMs < WEB_ROOM_MS + 20000)
  assert.equal(await live(), 0)
  assert.equal(server.counts().hosts, 0)
  assert.equal(opened, pauses + recoveries + 1)
  assert.deepEqual(errors, [])
  report('passed', {
    endedMs,
    captures: opened,
    liveTracks: 0,
    roomsRemaining: server.counts().hosts,
    shutdown: 'server TTL',
  })
} catch (e) {
  report('failed', { reason: String(e).slice(0, 400) })
  throw e
} finally {
  await browser.close()
  await server.close()
}
