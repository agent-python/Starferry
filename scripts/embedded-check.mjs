import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { unzipSync } from 'fflate'
import { build } from 'esbuild'
import { privateName, checkContents } from './pocket-package.mjs'
import { loadPrivate } from './private-package.mjs'
import { release } from './release-path.mjs'
import { openBrowser, collect, eventually } from './browser.mjs'
import { click, button, screenshot, waitMedia } from './harness.mjs'
import { openTestWire } from './android-transport.mjs'
import { identity, fingerprint } from '../src/service/certificate.ts'
import { inviteUrl } from '../src/shared/config.ts'
import { suggestedGrant } from '../src/shared/protocol.ts'
import { PairingRoom } from '../src/service/room.ts'
import { listen } from '../src/service/gateway.ts'
import { minutes, label, exerciseEmbedded } from './embedded-duration.mjs'

mkdirSync('test-results', { recursive: true })
const scenario = process.argv.find((a) => a.startsWith('--video='))?.slice(8)
if (
  scenario &&
  !['avc', 'encode', 'decode', 'legacy', 'decline', 'motion', 'slow-motion'].includes(scenario)
)
  throw Error('Unknown video scenario')
const pointerRun = process.argv.includes('--pointer')
if (pointerRun && !['motion', 'slow-motion'].includes(scenario))
  throw Error('Pointer timing uses a moving test image')
const wake = process.argv.includes('--wake')
const saveProfile = process.argv.includes('--saved-profile')
const softwareDisplay = process.argv.includes('--software-display')
if (softwareDisplay && (minutes || (scenario && !['avc', 'decline', 'legacy'].includes(scenario))))
  throw Error('Use a short AVC or VP8 run for the software display check')
const counters = { key: 0, delta: 0, 'avc-key': 0, 'avc-delta': 0, jpeg: 0 }
const apk = join(release, privateName)
const binary = checkContents(apk, loadPrivate(process.env.STAR_ANDROID_TOOLS).parts)
const files = unzipSync(readFileSync(apk))
const home = 'https://appassets.androidplatform.net/site/index.html'
const js = (
  await build({
    entryPoints: ['tests/embedded.fixture.ts'],
    bundle: true,
    format: 'iife',
    target: 'es2022',
    write: false,
  })
).outputFiles[0].text
const errors = [],
  external = [],
  commands = [],
  types = [],
  connections = [],
  wires = new Map()
const browser = await openBrowser()
const p = await browser.newPage({
  viewport: { width: 390, height: 850 },
  hasTouch: true,
  userAgent:
    'Mozilla/5.0 (Linux; Android 15; Test) AppleWebKit/537.36 Chrome/142.0.0.0 Mobile Safari/537.36',
  isMobile: true,
  locale: 'zh-CN',
})
const h = await browser.newPage()
p.setDefaultTimeout(11000)
collect(p, 'private-phone', errors)
collect(h, 'private-computer', errors)
const tell = (msg) => p.evaluate((m) => window.tell(m), msg)
const generation = '8a'.repeat(16)
const privateState = async (raw, scope = generation) => {
  await tell({ type: 'private-state', raw, ...(['off', 'cleared'].includes(raw) ? {} : { id: scope }) })
}
const report = {
  scope:
    'APK resources, simulated Android login notifications, actual Java channel + TLS over loopback, actual PairingRoom, synthetic desktop. No device or live account.',
  apk: binary.sha256,
}
// Use the APK's normal bridge. In compatibility mode, check the moving
// synthetic desktop itself on every visit, including after the page reloads.
async function waitPicture(page, count) {
  if (!softwareDisplay) return waitMedia(page, count)
  const frames = new Set()
  await eventually(
    async () => {
      const frame = await page.evaluate(() => {
        const canvas = document.querySelector('.stage.interactive .stream-surface canvas')
        if (!canvas?.width || !canvas.height || document.querySelector('.stage-message')) return
        const thumb = document.createElement('canvas')
        thumb.width = 160
        thumb.height = 90
        const ctx = thumb.getContext('2d')
        ctx.drawImage(canvas, 0, 0, thumb.width, thumb.height)
        const { data } = ctx.getImageData(0, 0, thumb.width, thumb.height)
        // The fixture has light windows over a darker animated sky.
        let bright = 0,
          dark = 0,
          sum = 0
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] > 205) bright++
          if (data[i] < 115) dark++
          sum = (Math.imul(sum, 31) + data[i] + data[i + 1] + data[i + 2]) | 0
        }
        if (bright > 500 && dark > 500) return sum
      })
      if (frame !== undefined) frames.add(frame)
      return frames.size >= count
    },
    'changing pixels on the software display',
    18000,
  )
  assert.equal(await page.locator('.stage video').count(), 0)
  ;(report.canvasFrames ??= []).push(frames.size)
}
const tls = await identity('100.96.40.11')
const origin = 'https://100.96.40.11:43826',
  deviceId = '521698743'
const display = {
  id: saveProfile ? 'screen:157438:0' : 'demo-1',
  name: '屏幕 1',
  kind: 'screen',
  width: 1280,
  height: 720,
  primary: true,
  canInput: true,
}
let pending = Promise.resolve(),
  starts = 0,
  current
let mutedWire,
  ignoredDuringHandover = 0,
  fastProbe = 0,
  firstLostAt = 0,
  releasedAt = 0
let held = 0,
  initialOpens = 0
const departure = process.argv.includes('--departure')
const slow = process.argv.includes('--slow')
const direct = process.argv.includes('--pair')
const gap = direct && process.argv.includes('--route-gap')
let interruptedAt = 0,
  refusedBeforeOpen = 0
let handover = false,
  handoverInterrupted = 0,
  proving = false,
  restoredBeforeProof = false
const restart = process.argv.includes('--restart')
const delayedClose = process.argv.includes('--delayed-close')
const lostWait = process.argv.includes('--lost-wait')
const lostFirst = process.argv.includes('--lost-first')
let lostInitial = false
let abandoned,
  lostRotation = false,
  provedRelease = false
if (lostWait) assert.ok(process.argv.includes('--wait'))
const endpoint = (address) => ({
  urls: 'turn:' + address + '?transport=tcp',
  username: 'A'.repeat(24),
  credential: 'B'.repeat(43),
})
const plan = () =>
  direct
    ? {
        force: true,
        host: endpoint('127.0.0.1:' + local.address().port),
        viewer: endpoint('100.96.40.11:43826'),
      }
    : 'stream'
const room = new PairingRoom({
  deviceId,
  name: wake ? '客厅常开电脑' : '书房电脑',
  route: 'lan',
  mobile: true,
  inputCheck: departure,
  stream: direct ? 'allowed' : 'prefer',
  ice: [],
  onChange() {},
  onEnded() {
    current = undefined
  },
  async onReturn(approval) {
    room.command({ type: 'decide', approval }, [display], undefined, plan())
  },
  onEvent(event) {
    if (
      scenario === 'legacy' &&
      event.type === 'signal' &&
      event.signal.kind === 'stream' &&
      event.signal.packet.op === 'request'
    )
      delete event.signal.packet.avc
    if (event.type === 'start') {
      starts++
      current = event.info.id
    }
    pending = pending
      .then(() =>
        h.evaluate(async (e) => {
          if (e.type === 'start') await window.fixture.start(e.info)
          if (e.type === 'signal') await window.fixture.signal(e.signal)
          if (e.type === 'state') window.fixture.change(e)
          if (e.type === 'end') window.fixture.stop()
        }, event),
      )
      .catch((e) => {
        errors.push('desktop ' + e.message.slice(0, 140))
      })
  },
})
const server = await listen({
  tls,
  root: resolve('build/web'),
  bind: '127.0.0.1',
  port: 43826,
  room,
  privateEntry: true,
  publicOrigin: origin,
  media(socket) {
    socket.destroy()
  },
})
const local = createServer((socket) => server.acceptPrivate(socket, '100.77.6.8'))
local.listen(0, '127.0.0.1')
await once(local, 'listening')
const loop = 'https://127.0.0.1:' + local.address().port
const steps = []
const done = (s) => {
  steps.push(s)
  console.log('OK', s)
}
try {
  await h.exposeBinding('relayPacket', (_, id, signal) => {
    if (
      current === id &&
      signal.kind === 'stream' &&
      signal.packet.lane === 'screen' &&
      signal.packet.last
    ) {
      const format = signal.packet.format
      if (Object.hasOwn(counters, format)) counters[format]++
    }
    if (current === id) room.command({ type: 'signal', id, signal })
  })
  await h.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== 'https://localhost') return route.abort()
    if (url.pathname === '/host.js') return route.fulfill({ body: js, contentType: 'text/javascript' })
    return route.fulfill({
      body: '<!doctype html><script src="/host.js"></script>',
      contentType: 'text/html',
    })
  })
  if (scenario === 'motion' || scenario === 'slow-motion') {
    if (pointerRun)
      await h.addInitScript(() => {
        window.paintTestMarker = true
      })
    await h.addInitScript((decline) => {
      const capture = HTMLCanvasElement.prototype.captureStream
      const configure = VideoEncoder.prototype.configure
      window.videoProfiles = []
      window.captureConstraints = []
      const units = new WeakMap()
      window.VideoEncoder = class extends VideoEncoder {
        constructor(options) {
          super({
            ...options,
            output: (chunk, meta) => {
              const unit = units.get(this)
              if (unit) {
                const delay = Math.max(0, Math.round(performance.now() - chunk.timestamp / 1000))
                unit.samples++
                if (delay > 75) unit.slow++
                if (unit.first.length < 18) unit.first.push(delay)
                unit.duration = Math.round(performance.now() - unit.began)
              }
              options.output(chunk, meta)
            },
          })
        }
      }
      VideoEncoder.prototype.configure = function (config) {
        window.videoProfiles.push({
          codec: config.codec,
          rate: config.framerate,
          width: config.width,
          height: config.height,
          mbps: config.bitrate / 1e6,
        })
        const unit = window.videoProfiles.at(-1)
        Object.assign(unit, { began: Math.round(performance.now()), samples: 0, slow: 0, first: [] })
        units.set(this, unit)
        if (decline && config.framerate > 30)
          throw new DOMException('Simulated high FPS unavailable', 'OperationError')
        return configure.apply(this, arguments)
      }
      HTMLCanvasElement.prototype.captureStream = function (rate) {
        if (rate !== 24 || this.height !== 720) return capture.apply(this, arguments)
        // Keep the marker on an independent, fixed-rate simulated source.
        // The 24 Hz practice redraw must not erase it between 60 Hz ticks.
        const screen = window.paintTestMarker ? document.createElement('canvas') : this
        if (screen !== this) {
          screen.width = this.width
          screen.height = this.height
        }
        const stream = capture.call(screen, 60)
        const [track] = stream.getVideoTracks()
        const read = track.getSettings.bind(track)
        track.getSettings = () => ({ ...read(), displaySurface: 'monitor' })
        track.applyConstraints = async (c) => {
          window.captureConstraints.push(c?.frameRate?.max)
        }
        const ctx = screen.getContext('2d')
        const render = () => {
          if (!stream.active) return
          if (window.paintTestMarker) {
            ctx.drawImage(this, 0, 0)
            const { index } = window.fixture.pointerSamples()
            for (let i = 0; i < 10; i++) {
              ctx.fillStyle = i === 0 || (i < 9 && index & (1 << (i - 1))) ? '#ffffff' : '#000000'
              ctx.fillRect(i * 32, 12, 32, 42)
            }
          }
          ctx.fillStyle = '#ff9532'
          ctx.fillRect(50 + (Math.floor(performance.now() / 16) % 510), 88, 2, 137)
          requestAnimationFrame(render)
        }
        requestAnimationFrame(render)
        return stream
      }
    }, scenario === 'slow-motion')
    await p.addInitScript(() => {
      const capture = HTMLCanvasElement.prototype.captureStream
      window.outputRates = []
      HTMLCanvasElement.prototype.captureStream = function (rate) {
        window.outputRates.push(rate)
        window.lastOutput = this
        return capture.apply(this, arguments)
      }
    })
  }
  if (scenario === 'decline')
    await p.addInitScript(() => {
      const original = VideoDecoder.isConfigSupported.bind(VideoDecoder)
      VideoDecoder.isConfigSupported = async (config) =>
        config.codec.startsWith('avc') ? { supported: false, config } : original(config)
    })
  if (scenario === 'encode' || scenario === 'decode') {
    await (scenario === 'encode' ? h : p).addInitScript((method) => {
      const codecs = new WeakSet()
      const base = method === 'encode' ? VideoEncoder.prototype : VideoDecoder.prototype
      const original = base[method],
        configure = base.configure
      base.configure = function (config) {
        if (config.codec.startsWith('avc')) codecs.add(this)
        return configure.apply(this, arguments)
      }
      base[method] = function () {
        if (window.dropCompressed && codecs.has(this)) {
          window.dropCompressed = false
          throw new DOMException('Simulated codec error', 'OperationError')
        }
        return original.apply(this, arguments)
      }
    }, scenario)
  }
  await h.goto('https://localhost')
  await p.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.protocol === 'blob:') return route.continue()
    const body = files['assets' + url.pathname]
    if (!body || url.origin !== new URL(home).origin) {
      external.push('external')
      return route.abort()
    }
    const mime = {
      js: 'text/javascript',
      css: 'text/css',
      html: 'text/html',
      png: 'image/png',
      svg: 'image/svg+xml',
      webmanifest: 'application/manifest+json',
    }
    return route.fulfill({ contentType: mime[url.pathname.split('.').at(-1)], body: Buffer.from(body) })
  })

  await p.exposeBinding('phonePort', async (_, msg) => {
    const { type, id } = msg
    try {
      if (type === 'pair-check' && saveProfile) {
        assert.equal(msg.origin, origin)
        assert.equal(msg.target, deviceId)
        assert.deepEqual(Object.keys(msg).sort(), ['fp', 'id', 'origin', 'target', 'type'])
        await tell({ id, type: 'pair-status', offset: 0 })
      } else if (type === 'screen-mode') {
        assert.deepEqual(Object.keys(msg).sort(), ['id', 'type'])
        await tell({ id, type, raw: '1080 2400 120' })
      } else if (type === 'ready' && softwareDisplay) {
        await tell({ type: 'software-display' })
      } else if (type === 'private-action') {
        assert.deepEqual(Object.keys(msg).sort(), ['command', 'type'])
        commands.push(msg.command)
      } else if (type === 'open') {
        assert.equal(msg.origin, origin)
        assert.equal(msg.internal, true)
        assert.equal(interruptedAt, 0, 'unexpected native open before cellular network is ready')
        if (handover) {
          handover = false
          handoverInterrupted++
          if (gap && handoverInterrupted === 2) {
            await tell({ type: 'private-route', raw: '41' })
            interruptedAt = Date.now()
            await tell({ type: 'private-route', raw: '0' })
            // The old native channel reports success before its delayed close.
            await tell({ id, type: 'open' })
            await tell({ type: 'route', raw: '55' })
            await p.waitForTimeout(3200)
            await tell({ type: 'private-route', raw: '21' })
            await p.waitForTimeout(300)
            await tell({ id, type: 'closed' })
            report.routeGapMs = Date.now() - interruptedAt
            interruptedAt = 0
            await tell({ type: 'private-route', raw: '53' })
            return
          }
          await tell({ id, type: 'closed', message: 'handover before WSS confirmation' })
          // A late event from the old connection must not send credentials.
          await tell({ id, type: 'open' })
          return
        }
        if (gap && handoverInterrupted === 2 && refusedBeforeOpen < 2) {
          refusedBeforeOpen++
          await tell({ id, type: 'closed', message: 'route not forwarding yet' })
          return
        }
        const wire = openTestWire(
          loop,
          msg.fp,
          (kind, raw) => {
            if (kind === 'open' && held) {
              initialOpens++
              setTimeout(() => {
                if (wires.has(id)) void tell({ type: 'open', id }).catch(() => {})
              }, held).unref()
              return
            }
            if (id === abandoned) return
            if (kind === 'data' && raw.includes('"waiting"') && JSON.parse(raw).type === 'waiting') {
              const status = JSON.parse(raw)
              if (lostFirst && !lostInitial && status.hold) {
                lostInitial = true
                wires.get(id)?.close()
                wires.delete(id)
                void tell({ id, type: 'closed' }).catch(() => {})
                return
              }
              if (lostWait && !lostRotation && status.hold && types.includes('continueRequest')) {
                lostRotation = true
                assert.ok(status.holdReceipt)
                // Server consumed the old token; the replacement never reaches the phone.
                wires.get(id)?.close()
                wires.delete(id)
                void tell({ id, type: 'closed' }).catch(() => {})
                return
              }
              if (delayedClose && status.previous) {
                assert.ok(abandoned && wires.get(abandoned))
                void (async () => {
                  await tell({ id, type: kind, raw })
                  await p.getByText('等待上次连接结束', { exact: true }).waitFor()
                  assert.ok(room.active && !room.active.recoveringUntil && starts === 1)
                  assert.equal(types.includes('travelProof'), false)
                  provedRelease = true
                  wires.get(abandoned)?.close()
                  wires.delete(abandoned)
                })().catch((e) => errors.push(e.message))
                return
              }
            }
            if (
              restart &&
              kind === 'data' &&
              raw.includes('"travelChallenge"') &&
              JSON.parse(raw).type === 'travelChallenge'
            ) {
              assert.equal(proving, false)
              proving = true
              void (async () => {
                await privateState('starting')
                await tell({ id, type: kind, raw })
                await p.waitForTimeout(830)
                assert.equal(types.includes('travelProof'), false)
                restoredBeforeProof = true
                await privateState('online')
              })().catch((e) => errors.push(e.message))
              return
            }
            if (kind === 'fail' || kind === 'closed') wires.delete(id)
            void tell({ id, type: kind, raw, message: kind === 'fail' ? '证书不符' : undefined }).catch(
              () => {},
            )
          },
          { ...msg, channel: true, seconds: Math.ceil(minutes * 60) + 210 },
        )
        connections.push(wire)
        wires.set(id, wire)
      } else if (type === 'send') {
        if (gap && interruptedAt && id !== abandoned)
          throw Error('stale route tried to send before cellular validation')
        assert.ok(!msg.raw.includes(generation), 'No local identity label on the wire')
        if (id === abandoned) return
        const typeName = JSON.parse(msg.raw).type
        if (id === mutedWire) {
          if (typeName === 'heartbeat') {
            if (!firstLostAt) firstLostAt = Date.now()
            fastProbe++
          }
          ignoredDuringHandover++
          return
        }
        if (typeName !== 'signal' && typeName !== 'heartbeat') types.push(typeName)
        wires.get(id)?.send(msg.raw)
      } else if (type === 'close') {
        if (id === abandoned) return
        if (id === mutedWire) releasedAt = Date.now()
        wires.get(id)?.close()
        wires.delete(id)
      } else if (
        !['ready', 'session', 'awake', 'tap', 'landscape', 'fullscreen', 'camera', 'dispose'].includes(
          type,
        )
      )
        errors.push('Unexpected ' + type)
    } catch (e) {
      errors.push(e.name + ' phone')
    }
  })
  await p.addInitScript(() => {
    window.createdRtc = 0
    const RTC = window.RTCPeerConnection
    if (RTC)
      window.RTCPeerConnection = class {
        constructor() {
          window.createdRtc++
          throw Error('The embedded path must stay on WSS')
        }
      }
    window.addEventListener(
      'load',
      () => {
        const pair = new MessageChannel()
        window.tell = (msg) => pair.port1.postMessage(JSON.stringify(msg))
        pair.port1.onmessage = (e) => void window.phonePort(JSON.parse(e.data))
        window.postMessage('starferry-pocket-v1', location.origin, [pair.port2])
      },
      { once: true },
    )
  })

  await p.goto(home)
  await p.getByText('连接我的电脑', { exact: true }).waitFor()
  await tell({ type: 'route', raw: '43' })
  await privateState('off')
  const action = async (label, id) => {
    const n = commands.length
    await click(p, label)
    await eventually(() => commands.length > n, 'phone command ' + id)
    assert.equal(commands.at(-1), id)
  }
  const panel = p.locator('.phone-private')
  await panel.waitFor()
  await screenshot(p, 'embedded-welcome')
  const invitation = inviteUrl(origin, deviceId, room.credentials.secret, fingerprint(tls.cert))
  if (direct) {
    await tell({ type: 'route', raw: '55' })
    await tell({ type: 'invite', raw: invitation })
    await button(p, '连接内置专网并保留邀请').waitFor()
    assert.equal(await p.getByText(/系统未报告 VPN/).count(), 0)
    await screenshot(p, 'embedded-invite-first')
    await action('连接内置专网并保留邀请', 'start')
    assert.ok(await panel.evaluate((e) => document.activeElement === e))
    assert.equal(wires.size, 0)
    done('invitation preserved without an implicit connection')
  } else await action('启用内置专网', 'start')
  await privateState('starting')
  await privateState('login')
  await action('登录 Tailscale', 'browser')
  await privateState('approval')
  await p.getByText('等待设备批准', { exact: true }).waitFor()
  assert.equal(wires.size, 0)
  done('manual login and approval')
  if (!direct) await tell({ type: 'invite', raw: invitation })
  await button(p, '测试连接').waitFor()
  assert.ok(await button(p, '测试连接').isDisabled())
  assert.ok(await button(p, '申请连接').isDisabled())
  await tell({ type: 'private-route', raw: direct ? '41' : '53' })
  await privateState('online')
  await p.getByText('内置专网已连接', { exact: true }).waitFor()
  for (const [width, height] of [
    [320, 720],
    [852, 393],
    [390, 850],
  ]) {
    await p.setViewportSize({ width, height })
    assert.ok(await p.locator('.pocket').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
  }
  await click(p, '测试连接')
  await p.locator('.probe-ok').waitFor()
  if (direct) {
    await p.getByText(/本次检测到 Wi-Fi/).waitFor()
    await tell({ type: 'route', raw: '47' })
    await p.getByText(/本次检测到 Wi-Fi/).waitFor()
    await tell({ type: 'private-route', raw: '53' })
    await p.locator('.probe-ok,.probe-proof').waitFor({ state: 'detached' })
    await click(p, '测试连接')
    await p.locator('.probe-ok').waitFor()
  }
  await p.getByText(/本次检测到蜂窝网络/).waitFor()
  assert.equal(room.pending, undefined)
  assert.equal(types.length, 0)
  assert.equal(wires.size, 0)
  assert.equal(await p.getByText(/系统未报告 VPN/).count(), 0)
  await screenshot(p, 'embedded-probe')
  done('APK preflight without credentials')
  await privateState('starting')
  await p.locator('.probe-ok').waitFor({ state: 'detached' })
  await privateState('online')
  handover = direct
  const favorites = () => p.evaluate(() => JSON.parse(localStorage.getItem('star.pocket.book') || '[]'))
  if (saveProfile) {
    const remember = p.getByRole('switch', { name: '记住这台电脑', exact: true })
    assert.equal(await remember.isChecked(), false)
    await remember.click()
  }
  await click(p, '申请连接')
  if (direct) {
    await p.getByText(/正在重新连接手机专网/).waitFor()
    assert.equal(handoverInterrupted, 1)
    assert.equal(types.length, 0)
    assert.equal(room.pending, undefined)
  }
  await eventually(() => !!room.pending, 'receive mobile request')
  assert.equal(types.filter((t) => t === 'join').length, 1)
  if (direct) {
    const prompt = p.getByRole('dialog', { name: '发起连接' })
    await prompt.waitFor()
    assert.equal(
      await prompt.evaluate((dialog) => getComputedStyle(dialog, '::backdrop').backdropFilter),
      'none',
    )
    assert.ok(await button(p, '取消连接').isEnabled())
    done('initial route handover without resending a join or blurring the connection dialog')
  }
  if (saveProfile) assert.deepEqual(await favorites(), [])
  assert.equal(room.pending.canTravel, true)
  assert.equal(room.pending.travelMax, 720)
  assert.equal(room.pending.travelDay, true)
  if (lostFirst) {
    const id = room.pending.id,
      until = room.pending.until
    await p.getByText('等待对方确认', { exact: true }).waitFor()
    assert.equal(lostInitial, true)
    assert.equal(room.pending.id, id)
    assert.equal(room.pending.until, until)
    assert.equal(room.pending.recoveringUntil, undefined)
    assert.equal(types.filter((t) => t === 'join').length, 1)
    assert.equal(types.filter((t) => t === 'recoverRequest').length, 1)
    done('first waiting reply lost, original approval restored without resending code')
  }
  const day = process.argv.includes('--day')
  if (process.argv.includes('--wait')) {
    const requestId = room.pending.id
    const expires = room.pending.until
    await p.getByText('等待对方确认', { exact: true }).waitFor()
    assert.equal(wires.size, 1)
    const [[key, owner]] = wires
    await privateState('starting')
    owner.close()
    wires.delete(key)
    await tell({ type: 'closed', id: key })
    await p.getByText('正在恢复原申请', { exact: true }).waitFor()
    await eventually(() => room.pending?.recoveringUntil, 'detached approval')
    await p.waitForTimeout(650)
    assert.equal(wires.size, 0)
    assert.equal(room.active, undefined)
    assert.throws(() =>
      room.command(
        {
          type: 'decide',
          approval: {
            id: requestId,
            selected: display.id,
            displays: [display.id],
            grants: suggestedGrant('control'),
          },
        },
        [display],
      ),
    )
    await privateState('online')
    await p.getByText('等待对方确认', { exact: true }).waitFor()
    assert.equal(room.pending.id, requestId)
    assert.equal(room.pending.until, expires)
    assert.equal(room.pending.recoveringUntil, undefined)
    assert.equal(room.active, undefined)
    assert.equal(types.filter((t) => t === 'join').length, 1)
    assert.equal(types.filter((t) => t === 'continueRequest').length, lostWait ? 2 : 1)
    if (lostWait) {
      assert.equal(lostRotation, true)
      done('lost approval rotation recovered with one receipt and no new join')
    }
    done('one outstanding approval, input unavailable while offline')
  }
  room.command(
    {
      type: 'decide',
      approval: {
        id: room.pending.id,
        selected: display.id,
        displays: [display.id],
        grants: suggestedGrant('control'),
        travelMinutes: day ? 1440 : 720,
      },
    },
    [display],
    undefined,
    plan(),
  )
  await waitPicture(p, 6)
  await eventually(() => types.includes('travelSaved'), 'phone stored grant')
  assert.equal(await p.evaluate(() => window.createdRtc), 0)
  await eventually(() => h.evaluate(() => window.fixture.state().stream), 'approved stream')
  assert.ok(room.travel.expires > Date.now() + (day ? 23 : 11) * 3600000)
  await screenshot(p, 'embedded-video')
  done((day ? '24' : '12') + ' hour approval and private video')
  if (saveProfile) {
    const items = await favorites()
    assert.equal(items.length, 1)
    assert.deepEqual(Object.keys(items[0]).sort(), ['fingerprint', 'id', 'label', 'origin'])
    assert.equal(items[0].origin, origin)
    await click(p, '画面与声音')
    await click(p, '放大')
    await click(p, '仅为这台设备保存')
    const item = (await favorites())[0]
    assert.equal(item.profile.screen.id, display.id)
    assert.equal(item.profile.screen.zoom, 1.25)
    assert.equal(item.profile.screen.touch, 'safe')
    await click(p, '收起面板')
  }
  const verifyDeparture = async (returning) => {
    const before = await h.evaluate(() => window.fixture.state())
    await click(p, '画面与声音')
    await click(p, '出门检查')
    const base = p.locator('.departure')
    const summary = base.locator('.departure-results')
    await summary.waitFor()
    await summary.scrollIntoViewIfNeeded()
    await screenshot(p, returning ? 'embedded-departure-return' : 'embedded-departure')
    const rows = await summary
      .locator('[data-result]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-result')))
    assert.deepEqual(
      rows,
      ['ok', 'ok', 'ok', returning ? 'ok' : 'attention'],
      await summary.textContent(),
    )
    assert.equal(await base.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true)
    const after = await h.evaluate(() => window.fixture.state())
    assert.equal(after.inputChecks, before.inputChecks + 1)
    assert.equal(after.inputs, before.inputs)
    if (!returning) {
      await tell({ type: 'private-route', raw: '45' })
      await base.getByText(/上次结果已失效/).waitFor()
      await tell({ type: 'private-route', raw: '53' })
      await summary.waitFor({ state: 'detached' })
    }
    await click(p, '收起面板')
    done(
      'departure checks ' +
        (returning ? 'after verified rejoin' : 'before rejoin, expired on transport change'),
    )
  }
  if (departure) await verifyDeparture(false)
  if (scenario) {
    if (scenario === 'decline' || scenario === 'legacy') {
      assert.ok(
        counters.key >= 1 && counters['avc-key'] === 0 && counters.delta >= 2,
        JSON.stringify(counters),
      )
      done('VP8 if partner is older or cannot play AVC')
    } else {
      assert.ok(
        counters['avc-key'] >= 1 && counters['avc-delta'] >= 2 && counters.jpeg === 0,
        JSON.stringify(counters),
      )
      done('AVC playback')
      if (scenario === 'motion' || scenario === 'slow-motion') {
        await click(p, '画面与声音')
        const smooth = p.getByRole('switch', { name: '稳定时尝试 60 帧' })
        await smooth.waitFor({ state: 'visible' })
        await p.getByText('1080 × 2400 · 120 Hz', { exact: true }).waitFor()
        assert.equal(await smooth.getAttribute('aria-checked'), 'true')
        if (!pointerRun) {
          await smooth.click()
          assert.equal(await p.getByLabel('帧率上限').inputValue(), '30')
          await smooth.click()
        }
        assert.equal(await p.getByLabel('分辨率上限').inputValue(), '720')
        assert.equal(await p.getByLabel('帧率上限').inputValue(), '60')
        await click(p, '收起面板')
        const profiles = () => h.evaluate(() => window.videoProfiles)
        await eventually(
          async () => (await profiles()).some((v) => v.rate === 60),
          '60 FPS request',
          16000,
        )
        if (scenario === 'slow-motion') {
          await eventually(async () => (await profiles()).at(-1)?.rate === 30, 'return to baseline fps')
        }
        const measure = async () => {
          const value = await p.evaluate(
            () => document.querySelector('video').getVideoPlaybackQuality().totalVideoFrames,
          )
          return { drawn: value, at: Date.now(), sent: counters['avc-key'] + counters['avc-delta'] }
        }
        const before = await measure()
        if (pointerRun)
          report.pointerTiming = await (await import('./pointer-timing.mjs')).measurePointer(p, h)
        else await p.waitForTimeout(5800)
        const after = await measure()
        report.profiles = await profiles()
        report.capture = await h.evaluate(() => window.captureConstraints)
        report.render = await p.evaluate(() => window.outputRates)
        assert.ok(report.capture.includes(60), JSON.stringify(report.capture))
        assert.ok(report.render.includes(60), JSON.stringify(report.render))
        report.motion = {
          span: after.at - before.at,
          received: after.drawn - before.drawn,
          sent: after.sent - before.sent,
        }
        assert.ok(report.motion.received >= 35 && counters.key === 0 && counters.jpeg === 0)
        assert.ok(report.profiles.every((c) => c.width <= 1280 && c.height <= 720 && c.mbps <= 4))
        assert.equal(starts, 1)
        console.log(
          report.motion,
          report.profiles.map((p) => p.rate),
        )
        done('bounded 60 FPS negotiation, playback, no extra grants')
      } else if (scenario !== 'avc') {
        const before = await p.evaluate(
          () => document.querySelector('video').getVideoPlaybackQuality().totalVideoFrames,
        )
        const fault = Date.now()
        await (scenario === 'encode' ? h : p).evaluate(() => {
          window.dropCompressed = true
        })
        await eventually(() => counters.key >= 1 && counters.delta >= 3, 'fallback to VP8', 6500)
        await waitPicture(p, before + 4)
        report.downgradeMs = Date.now() - fault
        assert.equal(counters.jpeg, 0)
        assert.equal(starts, 1)
        done('VP8 playback after ' + scenario + ' fault within the same session')
      }
    }
  }

  const leave = async (stale = false) => {
    if (stale) {
      assert.equal(wires.size, 1)
      ;[abandoned] = wires.keys()
    }
    await p.locator('button[aria-label="结束会话"]:visible').first().click()
    await button(p, '重新连接').waitFor()
    if (stale) assert.ok(room.active && !room.active.recoveringUntil)
    else await eventually(() => !room.active, 'waiting for previous grant')
    assert.ok(room.travel)
  }
  const stage = p.locator('.stage.interactive')
  await stage.waitFor()
  const box = await stage.boundingBox()
  await p.touchscreen.tap(box.x + box.width * 0.49, box.y + box.height * 0.52)
  await eventually(() => h.evaluate(() => window.fixture.state().inputs > 0), 'simulation input')
  if (slow) {
    const first = room.active.id
    assert.equal(wires.size, 1)
    const [[key, owner]] = wires
    held = 8200
    const at = Date.now()
    // Simulate a temporary tsnet STARTING state with the same local identity.
    // Going into the background must not create an outgoing channel.
    await privateState('starting')
    await tell({ type: 'hidden' })
    owner.close()
    wires.delete(key)
    await tell({ type: 'closed', id: key })
    await eventually(() => room.active?.recoveringUntil, 'wait for suspension')
    await stage.waitFor({ state: 'detached', timeout: 2000 })
    await new Promise((resolve) => setTimeout(resolve, 950))
    assert.equal(wires.size, 0)
    await privateState('online')
    await new Promise((resolve) => setTimeout(resolve, 350))
    assert.equal(wires.size, 0)
    assert.equal(initialOpens, 0)
    await tell({ type: 'visible' })
    done('same private identity through STARTING, no background dial')
    await eventually(
      () => types.includes('resume') && room.active?.id === first && !room.active.recoveringUntil,
      'late mobile handshake',
      13800,
    )
    held = 0
    await stage.waitFor({ timeout: 6000 })
    report.resumeMs = Date.now() - at
    assert.equal(starts, 1)
    assert.equal(initialOpens, 1)
    assert.equal(types.filter((t) => t === 'join').length, 1)
    assert.equal(types.filter((t) => t === 'resume').length, 1)
    done('8.2s delayed mobile route: ' + report.resumeMs + ' ms')
  }
  if (process.argv.includes('--switch')) {
    const active = room.active,
      previous = types.filter((t) => t === 'resume').length
    assert.ok(active && !active.paused && wires.size === 1)
    const since = active.since,
      expiry = room.travel.expires
    ;[mutedWire] = wires.keys()
    const started = Date.now()
    // The Android default VPN still reports multiple transports. It is the
    // independent, validated network selection which actually changes.
    await tell({ type: 'route', raw: '47' })
    await tell({ type: 'private-route', raw: '0' })
    await tell({ type: 'private-route', raw: '9' })
    await tell({ type: 'private-route', raw: '41' })
    await eventually(() => fastProbe >= 1, 'probe a changed underlying radio', 1800)
    await eventually(() => releasedAt > 0, 'discard unresponsive uplink', 5400)
    assert.ok(releasedAt - firstLostAt >= 2100, 'late packet should have a chance to arrive')
    assert.ok(releasedAt - started < 5900, 'must preempt ordinary heartbeat timeout')
    await eventually(
      () =>
        types.filter((t) => t === 'resume').length > previous &&
        room.active?.id === active.id &&
        !room.active?.recoveringUntil,
      'same session over new route',
      12000,
    )
    await stage.waitFor({ timeout: 11000 })
    await waitPicture(p, 4)
    assert.equal(starts, 1)
    assert.equal(room.active.since, since)
    assert.equal(room.travel.expires, expiry)
    assert.equal(types.filter((t) => t === 'join').length, 1)
    assert.equal(types.filter((t) => t === 'resume').length, previous + 1)
    assert.equal(wires.size, 1)
    const saved = connections.length
    await tell({ type: 'private-route', raw: '53' })
    await new Promise((r) => setTimeout(r, 3400))
    assert.equal(connections.length, saved, 'do not close a still responsive connection')
    report.switch = {
      checkMs: releasedAt - started,
      firstProbeMs: firstLostAt - started,
      fastProbe,
      ignoredDuringHandover,
      retained: true,
    }
    done(
      'recovered after a silent uplink failure and Android handover ' + JSON.stringify(report.switch),
    )
  }
  if (minutes) {
    report.longRun = await exerciseEmbedded({
      page: p,
      host: h,
      tell,
      room,
      wires,
      privateState,
      stage,
      stall: (ms) => {
        held = ms
      },
      errors,
      counters,
      apk: binary.sha256,
    })
    done('duration ' + report.longRun.elapsedSec + ' s with ' + report.longRun.returns + ' recoveries')
  }
  await leave(delayedClose)
  if (wake && delayedClose) throw Error('Wake approval requires idle standby')
  const verifyWake = wake ? await (await import('./embedded-wake.mjs')).prepareWake(h, room) : undefined
  const count = connections.length
  await action('断开专网', 'stop')
  await privateState('saved')
  if (restart) {
    await p.reload()
    await p.getByText('连接我的电脑', { exact: true }).waitFor()
    await privateState('saved')
    await tell({ type: 'route', raw: '43' })
    await p.setViewportSize({ width: 320, height: 700 })
  }
  await button(p, '连接内置专网').waitFor()
  await button(p, '连接专网并重连').waitFor()
  await screenshot(p, 'embedded-return')
  await p.setViewportSize({ width: 390, height: 850 })
  assert.ok(await p.locator('.travel-list').evaluate((e) => e.clientWidth + 1 >= e.scrollWidth))
  assert.equal(connections.length, count)
  if (direct) {
    await action('连接专网并重连', 'start')
    await privateState('starting')
    await click(p, '取消重连')
    await privateState('online')
    await p.getByText('内置专网已连接', { exact: true }).waitFor()
    assert.equal(connections.length, count)
    await action('断开专网', 'stop')
    await privateState('saved')
    await action('连接专网并重连', 'start')
    await privateState('starting')
    await p.getByRole('dialog', { name: '正在接入内置专网' }).waitFor()
    assert.equal(connections.length, count)
    handover = true
    await privateState('online')
    done('saved node: cancelled attempt does not dial, explicit rejoin waits for same identity')
  } else {
    await action('连接内置专网', 'start')
    await privateState('online')
    await click(p, '重新连接')
  }
  await waitPicture(p, 4)
  if (saveProfile) {
    await p.locator('.fit-key').filter({ hasText: '125%' }).waitFor()
    await p.getByRole('button', { name: '仅移动，选择触控方式' }).waitFor()
    report.savedProfile = { approvedOnly: true, zoom: 1.25, touch: 'safe', matchedDisplay: true }
    done('Restored favorite, screen and controls after private return')
  }
  if (delayedClose) {
    assert.ok(provedRelease)
    done('new socket parked until old channel release, then freshly authenticated')
  }
  if (restart) {
    assert.ok(proving && restoredBeforeProof)
    done('cold start and transport restart between challenge and proof')
  }
  if (gap) {
    assert.ok(report.routeGapMs >= 3300 && !interruptedAt)
    assert.equal(refusedBeforeOpen, 2)
    report.temporaryFailures = refusedBeforeOpen
    done('ignored late open on lost Wi-Fi and survived two further transport failures')
  }
  report.handoverInterrupted = handoverInterrupted
  assert.equal(handoverInterrupted, direct ? 2 : 0)
  assert.equal(types.filter((t) => t === 'join').length, 2)
  assert.equal(starts, 2)
  assert.equal(types.filter((t) => t === 'travelProof').length, 1)
  assert.equal(await p.evaluate(() => window.createdRtc), 0)
  done('input, identity mismatch block, challenge and rejoin')
  if (departure) {
    await tell({ type: 'private-route', raw: '53' })
    await verifyDeparture(true)
  }
  if (verifyWake) {
    report.travelWake = await verifyWake(p)
    done('One pre-approved wake after a verified return, no UDP')
  }
  await leave()
  const visitCount = () =>
    p.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const op = indexedDB.open('starferry-private-visits-v1')
          op.onerror = () => reject(Error('visit database unavailable'))
          op.onsuccess = () => {
            const db = op.result
            const tx = db.transaction('visits', 'readonly')
            const query = tx.objectStore('visits').count()
            tx.oncomplete = () => {
              db.close()
              resolve(query.result)
            }
            tx.onabort = () => {
              db.close()
              reject(Error('visit count failed'))
            }
          }
        }),
    )
  assert.equal(await visitCount(), 1)
  await panel.locator('summary').click()
  await action('退出专网账号', 'logout')
  await privateState('ending')
  // Deliver replacement and obsolete status together. No UI frame or
  // completed IndexedDB operation is guaranteed between native reports.
  await p.evaluate(
    ({ direct, generation }) => {
      window.tell(
        direct
          ? { type: 'private-state', raw: 'cleared' }
          : { type: 'private-state', raw: 'saved', id: '3c'.repeat(16) },
      )
      window.tell({ type: 'private-state', raw: 'saved', id: generation })
    },
    { direct, generation },
  )
  await button(p, '重新连接').waitFor({ state: 'detached' })
  await button(p, '连接内置专网').waitFor()
  assert.equal(await button(p, '重新连接').count(), 0)
  await button(p, '连接专网并重连').waitFor({ state: 'detached' })
  await eventually(
    async () => (await visitCount()) === 0,
    'retired visit deleted from local storage',
    6500,
  )
  await p.reload()
  await p.getByText('连接我的电脑', { exact: true }).waitFor()
  await privateState('saved')
  await button(p, '连接内置专网').waitFor()
  assert.equal(await visitCount(), 0)
  assert.equal(await button(p, '连接专网并重连').count(), 0)
  report.retiredOnDisk = true
  done(direct ? 'remove embedded identity' : 'retire old authorization after interrupted logout')
  assert.deepEqual(await h.evaluate(() => window.fixture.state().issues), [])
  assert.deepEqual(external, [])
  assert.deepEqual(errors, [])
  Object.assign(report, {
    state: 'passed',
    direct,
    starts,
    steps,
    commands,
    external,
    scenario,
    counters,
  })
  console.log('Video packets', counters)
} catch (e) {
  report.state = 'failed'
  await screenshot(p, 'embedded-failure').catch(() => {})
  console.log(
    'Failed after',
    await h
      .evaluate(() => ({
        profiles: window.videoProfiles?.slice(-6),
        quality: window.fixture?.state().quality,
      }))
      .catch(() => ({})),
    counters,
    initialOpens,
    'delayed route attempts',
    steps.at(-1),
    errors.slice(0, 4),
    {
      starts,
      requests: types.filter((t) => t === 'join').length,
      storage: types.includes('travelSaved'),
    },
  )
  throw e
} finally {
  for (const wire of wires.values()) wire.close()
  room.dispose()
  local.close()
  await server.close()
  await pending
  await browser.close()
  await Promise.all(connections.map((c) => c.finished))
  writeFileSync(
    minutes
      ? 'test-results/' + label + '/final.json'
      : saveProfile
        ? 'test-results/embedded-saved-profile.json'
        : wake
          ? 'test-results/embedded-wake.json'
          : softwareDisplay
            ? 'test-results/embedded-software-' + (scenario || 'auto') + '.json'
            : scenario
              ? 'test-results/embedded-video-' + scenario + '.json'
              : direct
                ? 'test-results/embedded-pair.json'
                : 'test-results/embedded.json',
    JSON.stringify(report, null, 2),
  )
}
