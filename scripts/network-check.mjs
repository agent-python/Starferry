import { strict as assert } from 'node:assert'
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { desktop, click, button, screenshot } from './harness.mjs'
import { fixedProxy } from '../tests/fixed-proxy.ts'
import { identity } from '../src/service/certificate.ts'
import { listen } from '../src/service/gateway.ts'
const errors = []
const bind = '127.0.0.1'
const tls = await identity(bind),
  token = randomBytes(32).toString('base64url')
const server = await listen({ bind, port: 0, root: 'build/web', tls, relayToken: token })
const proxy = await fixedProxy(server.port)
process.env.STARFERRY_TEST_CA = tls.cert
let app
try {
  app = await desktop('network', errors)
  const p = app.page
  const { settings } = await p.evaluate(() => window.star.boot())
  settings.network.relay = server.origin
  settings.network.token = token
  settings.network.signalProxy = proxy.origin
  await p.evaluate((settings) => window.star.configure(settings), settings)
  await p.reload()
  await click(p, '设置')
  await click(p, '网络')
  await click(p, '检查连接')
  await p.getByText(/经代理连通信令服务/).waitFor()
  await screenshot(p, 'network-ready')
  assert.equal(proxy.seen.length, 1)
  await p.getByLabel('信令代理').fill('')
  await click(p, '检查连接')
  await p.getByText(/直接连通信令服务/).waitFor()
  assert.equal(proxy.seen.length, 1)
  await p.reload()
  await p.getByLabel('共享方式').selectOption('relay')
  await click(p, '开启共享')
  await button(p, '复制邀请链接').waitFor()
  assert.equal(proxy.seen.length, 2)
  assert.ok(!proxy.seen.some((row) => row.auth))
  await click(p, '关闭共享')
  await button(p, '开启共享').waitFor()
  assert.deepEqual(errors, [])
  const result = {
    state: 'passed',
    at: new Date().toISOString(),
    direct: true,
    viaProxy: true,
    registration: true,
    noProxyAuthLeak: true,
  }
  writeFileSync('test-results/network.json', JSON.stringify(result, null, 2))
  console.log(result)
} catch (e) {
  await screenshot(app.page, 'network-error').catch(() => {})
  console.log((await app.page.locator('body').innerText()).slice(-350))
  throw e
} finally {
  delete process.env.STARFERRY_TEST_CA
  await app?.close()
  await server.close()
  await proxy.close()
}
