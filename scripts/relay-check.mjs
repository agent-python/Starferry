import { makeScratch } from './scratch.mjs'
import { strict as assert } from 'node:assert'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { get } from 'node:https'
import { resolve, join } from 'node:path'
import { cpSync, writeFileSync, readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { turnDuration } from './turn-duration.mjs'
import { exerciseConditions } from './conditions.mjs'
import { identity } from '../src/service/certificate.ts'
import { desktop, click, button, waitMedia, invitation } from './harness.mjs'
import { collect, openBrowser, eventually } from './browser.mjs'

const dir = makeScratch('relay-test')
const opt = (name) => process.argv.find((v) => v.startsWith('--' + name + '='))?.split('=')[1]
const minutes = Number(opt('minutes') || 0),
  label = opt('label') || 'turn-duration'
const supplied = process.argv.slice(2).find((i) => !i.startsWith('--'))
let app = '.',
  service = resolve(supplied || 'build/relay.cjs')
if (!Number.isFinite(minutes) || minutes < 0 || minutes > 360 || !/^[\w-]{1,40}$/.test(label))
  throw Error('Invalid run')
if (minutes) {
  if (supplied || !process.argv.includes('--turn'))
    throw Error('Duration test uses the current development build and --turn')
  app = join(dir, 'frozen')
  for (const path of ['desktop', 'native', 'web', 'star.png', 'relay.cjs'])
    cpSync(join('build', path), join(app, 'build', path), { recursive: true })
  writeFileSync(
    join(app, 'package.json'),
    JSON.stringify({ name: 'starferry-turn-test', version: '1.0.0', main: 'build/desktop/main.cjs' }),
  )
  service = join(app, 'build', 'relay.cjs')
}
const bind = '127.0.0.1'
const tls = await identity(bind)
const token = randomBytes(32).toString('base64url')
const reserve = createServer()
reserve.listen(0, bind)
await once(reserve, 'listening')
const port = reserve.address().port
const origin = 'https://' + bind + ':' + port
reserve.close()
await once(reserve, 'close')
const cert = join(dir, 'tls.pem'),
  key = join(dir, 'tls.key')
writeFileSync(cert, tls.cert)
writeFileSync(key, tls.key)
const useProxy = process.argv.includes('--proxy')
let proxy,
  backendPort = port
if (useProxy) {
  const other = createServer()
  other.listen(0, bind)
  await once(other, 'listening')
  backendPort = other.address().port
  other.close()
  await once(other, 'close')
}
const turn = process.argv.includes('--turn')
const conditions = process.argv.includes('--conditions')
if (conditions && (!turn || minutes || supplied))
  throw Error('Conditions tests require --turn on the development build')
const turnSecret = turn ? randomBytes(36).toString('base64url') : ''
let turnPort,
  fixture,
  turnUrl = ''
if (turn) {
  fixture = spawn(
    resolve('build', process.platform === 'win32' ? 'turn-fixture.exe' : 'turn-fixture'),
    [],
    {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'inherit'],
      env: {
        ...process.env,
        STAR_TURN_SECRET: turnSecret,
        STAR_TEST_CONDITIONS: conditions ? 'loopback' : '',
        STAR_TEST_LIFETIME: conditions ? '230' : String(Math.ceil(minutes * 60) + 120),
      },
    },
  )
  const [line] = await Promise.race([once(fixture.stdout, 'data'), once(fixture, 'exit')])
  turnPort = String(line)
    .trim()
    .match(/^127\.0\.0\.1:(\d+)$/)?.[1]
  if (!turnPort) {
    fixture.kill()
    throw Error('TURN test fixture did not bind to loopback')
  }
  turnUrl = 'turn:127.0.0.1:' + turnPort + '?transport=udp'
  process.env.STARFERRY_TURN_TEST = turnPort
}
const server = spawn(process.execPath, [service], {
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    STAR_TOKEN: token,
    STAR_ORIGIN: origin,
    STAR_BIND: bind,
    STAR_PORT: String(backendPort),
    STAR_KEY: useProxy ? '' : key,
    STAR_CERT: useProxy ? '' : cert,
    STAR_TURN_SECRET: turnSecret,
    STAR_TURN_URLS: turnUrl,
  },
})
const errors = []
let host, browser
try {
  const entry = await Promise.race([
    once(server.stdout, 'data'),
    once(server.stderr, 'data'),
    once(server, 'exit'),
  ])
  if (!String(entry[0]).includes(origin))
    throw Error('Relay startup failed: ' + String(entry[0]).slice(0, 180))
  const request = async (path) =>
    new Promise((resolve, reject) => {
      const req = get(origin + path, { ca: tls.cert, timeout: 4000 }, (res) => {
        let data = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => (data += chunk))
        res.once('end', () => resolve({ code: res.statusCode, headers: res.headers, data }))
      })
      req.on('error', reject)
      req.on('timeout', () => req.destroy(Error('timeout')))
    })
  if (useProxy) {
    const template = readFileSync('deploy/Caddyfile', 'utf8')
    const config = template
      .replace(
        'admin off',
        'admin off\n\tauto_https off\n\tskip_install_trust\n\tpersist_config off\n\tservers {\n\t\tprotocols h1 h2\n\t}',
      )
      .replace('{$STAR_DOMAIN} {', origin + ' {\n\tbind 127.0.0.1\n\ttls tls.pem tls.key')
      .replace('127.0.0.1:43827', '127.0.0.1:' + backendPort)
    writeFileSync(join(dir, 'Caddyfile'), config)
    proxy = spawn(
      resolve(process.env.CADDY_PATH || '.scratch/proxy-lab/caddy.exe'),
      ['run', '--config', 'Caddyfile'],
      {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        cwd: dir,
        env: {
          ...process.env,
          APPDATA: dir,
          LOCALAPPDATA: dir,
          HOME: dir,
          XDG_DATA_HOME: dir,
          XDG_CONFIG_HOME: dir,
        },
      },
    )
    proxy.stderr.on('data', (data) => {
      if (process.env.VERBOSE || String(data).includes('Error:'))
        console.error(String(data).slice(0, 400))
    })
    let started = false
    for (let i = 0; i < 60 && !started && proxy.exitCode === null; i++) {
      await delay(100)
      started = await request('/healthz').then(
        (r) => r.code === 200,
        () => false,
      )
    }
    assert.ok(started, 'Caddy did not start correctly on loopback')
  }
  const health = await request('/healthz')
  assert.equal(health.data, 'starferry/1')
  assert.equal(health.headers['referrer-policy'], 'no-referrer')
  assert.equal((await request('/.env')).code, 404)
  assert.equal((await request('/relay.cjs')).code, 404)
  assert.equal((await request('/%2e%2e/tls.key')).code, 404)
  assert.match((await request('/')).headers['content-security-policy'], /frame-ancestors 'none'/)
  process.env.STARFERRY_TEST_CA = tls.cert
  host = await desktop('relay-host', errors, undefined, app)
  delete process.env.STARFERRY_TEST_CA
  const h = host.page
  await h.evaluate(
    async ({ origin, token, turn }) => {
      const { settings } = await window.star.boot()
      settings.name = '协作工作站'
      settings.network.relay = origin
      settings.network.token = token
      settings.network.managedTurn = turn
      settings.network.relayOnly = turn
      await window.star.configure(settings)
    },
    { origin, token, turn },
  )
  await h.reload()
  if (conditions)
    await h.evaluate(() => {
      if (!window.star?.testOnly) throw Error('Synthetic test host required')
      window.RTCPeerConnection = class extends RTCPeerConnection {
        constructor(...args) {
          super(...args)
          window.senderConnection = this
        }
      }
    })
  await h.getByLabel('共享方式').selectOption('relay')
  await click(h, '开启共享')
  await button(h, '复制邀请链接').waitFor()
  const url = await invitation(h)
  assert.equal(new URL(url).origin, origin)
  assert.ok(!url.includes(token))
  browser = await openBrowser()
  const page = await browser.newPage({ ignoreHTTPSErrors: true })
  page.setDefaultTimeout(11000)
  collect(page, 'relay-viewer', errors)
  if (turn)
    await page.addInitScript(() => {
      const Base = window.RTCPeerConnection
      window.RTCPeerConnection = class extends Base {
        constructor(config) {
          super(config)
          window.connection = this
          this.addEventListener('icecandidateerror', (event) =>
            console.warn('ICE', event.errorCode, event.errorText),
          )
        }
      }
    })
  await page.goto(url)
  await click(page, '申请连接')
  assert.equal(await page.evaluate(() => location.hash), '')
  if (minutes) {
    await h.getByRole('switch', { name: '允许切屏' }).click()
    await h.getByRole('checkbox', { name: '收发文件' }).check()
  }
  await click(h, '允许本次连接')
  await waitMedia(page, 12)
  const info = await h.evaluate(async () => (await window.star.boot()).share.active)
  assert.equal(info.route, 'relay')
  if (turn) {
    assert.equal(info.ice[0].urls, turnUrl)
    assert.equal(info.relayOnly, true)
    assert.ok(!JSON.stringify(info).includes(turnSecret))
    const path = await page.evaluate(async () => {
      const stats = await window.connection.getStats()
      const pair = [...stats.values()].find(
        (c) => c.type === 'candidate-pair' && c.nominated && c.state === 'succeeded',
      )
      return [
        stats.get(pair.localCandidateId).candidateType,
        stats.get(pair.remoteCandidateId).candidateType,
      ]
    })
    assert.deepEqual(path, ['relay', 'relay'])
  } else assert.deepEqual(info.ice, [])
  await click(page, '聊天与剪贴板')
  await page.getByLabel('发送消息').fill('通过独立信令服务协商成功')
  await click(page, '发送')
  await button(h, '聊天与剪贴板').evaluate((el) => el.click())
  await h.getByText('通过独立信令服务协商成功').waitFor()
  if (conditions) await exerciseConditions({ fixture, host: h, page, errors, proxy: useProxy })
  if (minutes) console.log(await turnDuration({ minutes, label, host, page, errors, proxy: useProxy }))
  await click(page, '结束会话')
  await button(h, '复制邀请链接').waitFor()
  const rotated = await invitation(h)
  assert.notEqual(url, rotated)
  server.kill()
  await eventually(
    () => h.evaluate(async () => (await window.star.boot()).share.status === 'off'),
    'shutdown',
  )
  assert.deepEqual(errors, [])
  const report = {
    at: new Date().toISOString(),
    state: 'passed',
    https: true,
    hostAuth: true,
    approvedRTC: true,
    chat: true,
    rotation: true,
    relayLossStopsHost: true,
    scope: turn
      ? 'Loopback HTTPS/WSS and Pion TURN, relay to relay'
      : 'Loopback HTTPS/WSS service and direct WebRTC, no external TURN',
  }
  report.reverseProxy = useProxy
  writeFileSync(
    'test-results/' +
      (conditions
        ? 'conditions-finish'
        : minutes
          ? label + '-finish'
          : (turn ? 'turn' : 'relay') + (useProxy ? '-proxy' : '')) +
      '.json',
    JSON.stringify(report, null, 2),
  )
  console.log(report)
} finally {
  await browser?.close()
  await host?.close()
  if (server.exitCode === null && !server.killed) server.kill()
  fixture?.stdin.end()
  if (proxy?.exitCode === null) proxy.kill()
}
