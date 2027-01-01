import { strict as assert } from 'node:assert'
import { createServer, connect } from 'node:net'
import { once } from 'node:events'
import { createHash, X509Certificate } from 'node:crypto'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { PairingRoom } from '../src/service/room.ts'
import { identity } from '../src/service/certificate.ts'
import { listen } from '../src/service/gateway.ts'
import { suggestedGrant } from '../src/shared/protocol.ts'
import { openBrowser, eventually } from './browser.mjs'
import { waitMedia } from './harness.mjs'

// Private test hostname exists in this headless process only. Pin one
// temporary certificate and deny any other name in the process resolver.
const label = 'browser.citrus.ts.net',
  host = 'https://' + label + ':43826'
const deviceId = '670012432'
const display = {
  id: 'test',
  name: 'Test monitor',
  kind: 'screen',
  primary: true,
  width: 1280,
  height: 800,
  canInput: true,
}
const tls = await identity('100.80.1.28')
const spki = new X509Certificate(tls.cert).publicKey.export({ type: 'spki', format: 'der' })
const pin = createHash('sha256').update(spki).digest('base64')
const code = (
  await build({
    entryPoints: ['tests/embedded.fixture.ts'],
    bundle: true,
    write: false,
    format: 'iife',
    target: 'es2022',
  })
).outputFiles[0].text
const issues = []
let hostPage,
  active,
  pending = Promise.resolve()
const room = new PairingRoom({
  deviceId,
  name: 'Test desktop',
  route: 'lan',
  mobile: true,
  browserSite: true,
  stream: 'prefer',
  inputCheck: true,
  ice: [],
  onChange() {},
  onEnded() {
    active = undefined
  },
  async onReturn(approval) {
    room.command({ type: 'decide', approval }, [display], undefined, 'stream')
  },
  onEvent(e) {
    if (e.type === 'start') active = e.info.id
    pending = pending
      .then(() =>
        hostPage.evaluate(async (event) => {
          if (event.type === 'start') await window.fixture.start(event.info)
          if (event.type === 'signal') await window.fixture.signal(event.signal)
          if (event.type === 'state') window.fixture.change(event)
          if (event.type === 'end') window.fixture.stop()
        }, e),
      )
      .catch(() => issues.push('host handler'))
  },
})
const stats = {
  joins: 0,
  withCode: 0,
  returns: 0,
  resumes: 0,
  proofs: 0,
  heartbeats: 0,
  failuresBeforeOpen: 0,
}
const method = room.receive.bind(room)
room.receive = (c, raw) => {
  const m = JSON.parse(raw)
  if (m.type === 'join') {
    stats.joins++
    if (m.code) stats.withCode++
    if (m.returnTo) stats.returns++
  }
  if (m.type === 'resume') stats.resumes++
  if (m.type === 'travelProof') stats.proofs++
  if (m.type === 'heartbeat') stats.heartbeats++
  return method(c, raw)
}
const server = await listen({
  tls,
  root: resolve('build/web'),
  bind: '127.0.0.1',
  port: 43826,
  room,
  privateEntry: true,
  publicOrigin: host,
  media: (socket) => socket.destroy(),
})
const gateway = createServer((socket) => server.acceptPrivate(socket, '100.78.6.4'))
gateway.listen(0, '127.0.0.1')
await once(gateway, 'listening')
const local = gateway.address().port
const dropout = process.argv.includes('--slow-start') ? 4400 : 0
let failNext = false,
  unavailableUntil = 0
const pipes = new Set()
const edge = createServer({ allowHalfOpen: true }, (client) => {
  if (failNext || Date.now() < unavailableUntil) {
    failNext = false
    stats.failuresBeforeOpen++
    client.destroy()
    return
  }
  const upstream = connect(local, '127.0.0.1')
  const pipe = {
    broken: false,
    dispose: () => {
      pipes.delete(pipe)
      client.destroy()
      upstream.destroy()
    },
    interrupt: () => {
      pipe.broken = true
      upstream.unpipe(client)
      client.unpipe(upstream)
      upstream.resume()
      client.resume()
    },
  }
  client.on('error', () => {
    if (!pipe.broken) pipe.dispose()
  })
  client.on('close', () => {
    if (!pipe.broken) pipe.dispose()
  })
  upstream.on('error', pipe.dispose)
  upstream.on('close', pipe.dispose)
  pipes.add(pipe)
  client.pipe(upstream).pipe(client)
})
edge.listen(0, '127.0.0.1')
await once(edge, 'listening')
let browser
try {
  browser = await openBrowser([
    '--no-proxy-server',
    '--host-resolver-rules=MAP ' + label + ' 127.0.0.1:' + edge.address().port + ', MAP * ~NOTFOUND',
    '--ignore-certificate-errors-spki-list=' + pin,
  ])
  hostPage = await browser.newPage()
  hostPage.on('pageerror', () => issues.push('host page'))
  await hostPage.exposeBinding('relayPacket', (_, id, signal) => {
    if (active === id) room.command({ type: 'signal', id, signal })
  })
  await hostPage.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== 'https://localhost') return route.abort()
    return route.fulfill(
      url.pathname === '/host.js'
        ? { body: code, contentType: 'text/javascript' }
        : { body: '<!doctype html><script src="/host.js"></script>', contentType: 'text/html' },
    )
  })
  await hostPage.goto('https://localhost')
  const context = await browser.newContext({
    viewport: { width: 393, height: 852 },
    hasTouch: true,
    isMobile: true,
    serviceWorkers: 'block',
    locale: 'zh-CN',
  })
  const p = await context.newPage()
  p.setDefaultTimeout(10000)
  p.on('pageerror', () => issues.push('viewer page'))
  p.on('request', (r) => {
    if (![host, 'null'].includes(new URL(r.url()).origin)) issues.push('unexpected origin')
  })
  p.on('websocket', (w) => {
    if (w.url() !== 'wss://' + label + ':43826/v1/peer') issues.push('unexpected destination')
  })
  const button = (name) => p.getByRole('button', { name, exact: true })
  await p
    .goto(host + '/#id=' + deviceId + '&key=' + encodeURIComponent(room.credentials.secret))
    .catch(() => {
      throw Error('test navigation failed')
    })
  await button('申请连接').waitFor()
  assert.equal(await p.evaluate(() => location.hash), '')
  console.log('private HTTPS loaded')
  await button('申请连接').click()
  await eventually(() => room.pending?.canTravel, 'private browser request')
  room.command(
    {
      type: 'decide',
      approval: {
        id: room.pending.id,
        selected: display.id,
        displays: [display.id],
        grants: suggestedGrant('control'),
        travelMinutes: 60,
      },
    },
    [display],
    undefined,
    'stream',
  )
  const touch = async () => {
    await waitMedia(p, 4)
    const stage = p.locator('.stage.interactive')
    await stage.waitFor({ timeout: 16000 })
    const before = await hostPage.evaluate(() => window.fixture.state().inputs)
    const box = await stage.boundingBox()
    await p.touchscreen.tap(box.x + box.width * 0.49, box.y + box.height * 0.53)
    await eventually(
      () => hostPage.evaluate((n) => window.fixture.state().inputs > n, before),
      'touch verified on guest screen',
    )
    assert.equal(await hostPage.evaluate(() => window.fixture.state().issues.length), 0)
  }
  await touch()
  await eventually(() => !!room.travel, 'device grant saved')
  const expires = room.travel.expires
  const id = room.active.id
  console.log('authorized pixels and touch')
  await context.setOffline(true)
  for (const pipe of pipes) pipe.dispose()
  await eventually(() => !!room.active?.recoveringUntil, 'active reconnect')
  await p.waitForTimeout(3300)
  const resumeAt = Date.now()
  await context.setOffline(false)
  await eventually(
    () => room.active?.id === id && !room.active?.recoveringUntil && stats.resumes > 0,
    'in-session restore',
    21000,
  )
  await touch()
  const warmMs = Date.now() - resumeAt
  assert.equal(room.travel.expires, expires)
  console.log('recovered active stream, display and touch', warmMs)
  for (const pipe of pipes) pipe.interrupt()
  await p.locator('button[aria-label="结束会话"]:visible').first().click()
  await button('重新连接').waitFor()
  assert.ok(room.active && !room.active.recoveringUntil)
  const rejoinAt = Date.now()
  failNext = true
  unavailableUntil = Date.now() + dropout
  await button('重新连接').click()
  await eventually(() => stats.returns > 0, 'rejoin after failed TLS negotiation', 11500)
  assert.ok(stats.failuresBeforeOpen >= (dropout ? 3 : 1))
  if (Date.now() - rejoinAt < 10500)
    assert.ok(room.active?.id === id, 'previous channel must not be evicted')
  await eventually(
    () => room.active?.travel?.returning && room.active.id !== id,
    'original screen authorized again',
    23000,
  )
  const proofMs = Date.now() - rejoinAt
  await touch()
  const coldMs = Date.now() - rejoinAt
  assert.ok(proofMs < 25000)
  assert.equal(room.travel.expires, expires)
  assert.equal(stats.joins, 2)
  assert.equal(stats.withCode, 1)
  assert.equal(stats.returns, 1)
  assert.equal(stats.proofs, 1)
  assert.ok(stats.heartbeats > 0)
  assert.deepEqual(issues, [])
  await p.locator('button[aria-label="结束会话"]:visible').first().click()
  await eventually(() => !room.active, 'viewer exit')
  assert.ok(room.travel)
  await context.close()
  console.log(
    JSON.stringify({
      offlineMs: 3300,
      dropoutMs: dropout,
      warmMs,
      proofMs,
      coldMs,
      ...stats,
      originalExpiry: true,
      videoAndTouch: 3,
    }),
  )
} finally {
  room.dispose()
  for (const pipe of pipes) pipe.dispose()
  await server.close()
  edge.close()
  gateway.close()
  await browser?.close()
}
