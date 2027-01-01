import { strict as assert } from 'node:assert'
import { join } from 'node:path'
import { build } from 'esbuild'
import { firefox, webkit } from 'playwright'
import { PairingRoom } from '../src/service/room.ts'
import { suggestedGrant, serverMessage } from '../src/shared/protocol.ts'
import { openBrowser, eventually } from './browser.mjs'

// Exercise the built browser UI and a real room. Only the network edge and
// initial route availability are synthetic. Never contact a real tailnet.
const engine = process.argv[2] || 'chromium'
assert.ok(['chromium', 'webkit', 'firefox'].includes(engine))
const host = 'https://starferry.citrus.ts.net:43826'
const target = '572951004'
const display = {
  id: 'test',
  name: 'Fixture',
  kind: 'screen',
  primary: true,
  width: 1280,
  height: 800,
  canInput: true,
}
const enrollment = (
  await build({
    entryPoints: ['src/client/travel.ts'],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'T',
    target: 'es2022',
  })
).outputFiles[0].text
const room = new PairingRoom({
  deviceId: target,
  name: 'Bench',
  route: 'lan',
  mobile: true,
  browserSite: true,
  stream: 'prefer',
  ice: [],
  onChange() {},
  onEvent() {},
  onEnded() {},
  onReturn: async (approval) => room.command({ type: 'decide', approval }, [display]),
})
const browser =
  engine === 'chromium'
    ? await openBrowser()
    : await { firefox, webkit }[engine].launch({ headless: true })
try {
  const errors = []
  const context = await browser.newContext({
    viewport: { width: 390, height: 805 },
    serviceWorkers: 'block',
  })
  await context.route('**/*', (route) => {
    const { origin, pathname } = new URL(route.request().url())
    if (origin !== host) {
      errors.push('unexpected origin')
      return route.abort()
    }
    if (pathname === '/enroll')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><script src="/setup.js"></script>',
      })
    if (pathname === '/setup.js')
      return route.fulfill({ contentType: 'application/javascript', body: enrollment })
    const asset = pathname === '/' ? 'index.html' : pathname.slice(1)
    if (!/^(index\.html|assets\/[a-zA-Z0-9_.-]+|star[0-9a-z.-]+)$/.test(asset)) return route.abort()
    return route.fulfill({ path: join('build/web', asset) })
  })
  const setup = await context.newPage()
  await setup.goto(host + '/enroll')
  const device = await setup.evaluate(async (id) => {
    const phone = await T.enrollPhone({ origin: location.origin, id, fingerprint: '' })
    window.saveVisit = phone.save
    return phone.device
  }, target)
  let last
  const seeder = {
    source: '100.112.5.14',
    send: (m) => {
      last = serverMessage.parse(m)
    },
    close() {},
  }
  const send = (m) => room.receive(seeder, JSON.stringify(m))
  send({
    type: 'join',
    target,
    version: 1,
    name: 'Test phone',
    stream: true,
    mode: 'control',
    code: room.credentials.secret,
    travelDevice: device,
    travelMax: 720,
    travelDay: true,
  })
  assert.equal(last.type, 'waiting')
  room.command(
    {
      type: 'decide',
      approval: {
        id: room.pending.id,
        grants: suggestedGrant('control'),
        selected: display.id,
        displays: [display.id],
        travelMinutes: 60,
      },
    },
    [display],
  )
  assert.equal(last.type, 'start')
  const expiry = last.info.travel.expires
  assert.ok(await setup.evaluate((info) => window.saveVisit(info), last.info))
  send({ type: 'travelSaved', id: device.id, ok: true })
  send({ type: 'leave' })
  assert.ok(!room.authorized && room.travel)
  await setup.close()

  const page = await context.newPage()
  page.setDefaultTimeout(7500)
  page.on('pageerror', () => errors.push('page error'))
  let returned,
    joins = 0,
    proofs = 0,
    heartbeats = 0
  const frames = []
  const channel = {
    source: seeder.source,
    send: (m) => {
      frames.push(JSON.stringify(serverMessage.parse(m)))
      if (m.type === 'start') returned = m.info
    },
    close() {},
  }
  await page.exposeFunction('exchange', async (raw) => {
    const packet = JSON.parse(raw)
    if (packet.type === 'join') {
      joins++
      if (packet.code || packet.paired || packet.returnTo !== device.id) errors.push('invalid join')
    }
    if (packet.type === 'travelProof') proofs++
    if (packet.type === 'heartbeat') heartbeats++
    room.receive(channel, raw)
    await new Promise((resolve) => setImmediate(resolve))
    return frames.splice(0)
  })
  await page.addInitScript(() => {
    const qa = (window.qa = {
      online: false,
      opens: 0,
      sends: 0,
      network(connected) {
        this.online = connected
        window.dispatchEvent(new Event(connected ? 'online' : 'offline'))
      },
    })
    Object.defineProperty(navigator, 'onLine', { get: () => qa.online })
    window.WebSocket = class {
      static OPEN = 1
      readyState = 0
      constructor(url) {
        if (url !== 'wss://' + location.host + '/v1/peer') throw Error('unexpected endpoint')
        const n = ++qa.opens
        setTimeout(() => {
          if (this.readyState !== 0) return
          if (n === 1 || !qa.online) {
            this.readyState = 3
            this.onclose?.({ code: 1006 })
          } else {
            this.readyState = 1
            this.onopen?.()
          }
        }, 30)
      }
      send(raw) {
        qa.sends++
        window.exchange(raw).then((frames) => {
          if (this.readyState === 1) for (const data of frames) this.onmessage?.({ data })
        })
      }
      close() {
        this.readyState = 3
      }
    }
  })
  await page.goto(host)
  const connect = page.getByRole('button', { name: '重新连接', exact: true })
  const cancel = page.getByRole('button', { name: '取消连接', exact: true })
  const counts = () => page.evaluate(() => [window.qa.opens, window.qa.sends])
  const network = (on) => page.evaluate((on) => window.qa.network(on), on)
  await connect.click()
  await page.waitForTimeout(320)
  assert.deepEqual(await counts(), [0, 0], 'offline click must wait for network without dialing')
  await cancel.click()
  await network(true)
  await page.waitForTimeout(1000)
  assert.deepEqual(await counts(), [0, 0], 'cancellation must remove the offline listener')
  await network(false)
  await connect.click()
  await cancel.waitFor({ state: 'visible' })
  await page.waitForTimeout(3300)
  assert.deepEqual(await counts(), [0, 0], 'offline interval must not spend retries')
  const ready = Date.now()
  await network(true)
  await eventually(() => !!returned, 'automatic retry and proof after network recovery', 7500)
  const elapsed = Date.now() - ready
  assert.equal((await counts())[0], 2)
  assert.equal(joins, 1)
  assert.equal(proofs, 1)
  assert.ok(returned.travel.returning && returned.grants.control)
  assert.equal(returned.travel.expires, expiry)
  await eventually(() => heartbeats > 0, 'rejoined page heartbeat', 5000)
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  await eventually(() => !room.authorized, 'leave after navigation', 4000)
  await context.close()
  assert.ok(room.travel)
  assert.deepEqual(errors, [])
  console.log(
    JSON.stringify({
      engine,
      offlineMs: 3300,
      cancelled: true,
      failedBeforeOpen: 1,
      joins,
      proofs,
      heartbeats,
      disconnected: true,
      recoveryMs: elapsed,
      expiryUnchanged: true,
      externalRequests: 0,
    }),
  )
} finally {
  room.dispose()
  await browser.close()
}
