import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { get } from 'node:https'
import { WebSocket } from 'ws'
import { randomBytes } from 'node:crypto'
import { identity } from '../src/service/certificate'
import { listen } from '../src/service/gateway'
import { HostPasses } from '../src/service/web-host'
import { issueWebLink } from '../src/service/web-link'
import { limitWebGrants, WEB_TICKET_MS, webHostEvent } from '../src/shared/web-host'
import { noGrants } from '../src/shared/protocol'

const bind = '127.0.0.1',
  relayToken = randomBytes(32).toString('hex'),
  tls = await identity(bind)
const config = { bind, port: 0, tls, relayToken, root: 'build/web' }
async function open(origin: string, path = '/v1/web-host', requestedOrigin = origin) {
  const sock = new WebSocket(origin.replace(/^https:/, 'wss:') + path, {
    ca: tls.cert,
    allowPartialTrustChain: true,
    origin: requestedOrigin,
  })
  await once(sock, 'open')
  return {
    sock,
    send: (m: unknown) => sock.send(JSON.stringify(m)),
    read: async () => JSON.parse(String((await once(sock, 'message'))[0])),
  }
}
async function headers(url: string) {
  return new Promise<{ code?: number; permissions?: string | string[] }>((resolve, reject) => {
    const req = get(url, { ca: tls.cert, allowPartialTrustChain: true }, (res) => {
      res.resume()
      resolve({ code: res.statusCode, permissions: res.headers['permissions-policy'] })
    })
    req.on('error', reject)
  })
}
test('网页共享领取码有期限、数量上限且不能重复领取', () => {
  const passes = new HostPasses()
  const first = passes.issue(1)!
  assert.equal(passes.redeem(first.ticket, 2), true)
  assert.equal(passes.redeem(first.ticket, 3), false)
  for (let i = 0; i < 64; i++) assert.ok(passes.issue(5))
  assert.equal(passes.issue(6), undefined)
  const fresh = passes.issue(5 + WEB_TICKET_MS)!
  assert.equal(passes.redeem(fresh.ticket, fresh.expires), false)
})
test('网页共享在服务端默认关闭，普通访客页面没有屏幕采集权限', { timeout: 16000 }, async (t) => {
  const server = await listen(config)
  t.after(() => server.close())
  assert.equal((await headers(server.origin + '/host')).code, 404)
  assert.match(String((await headers(server.origin + '/')).permissions), /display-capture=\(\)/)
  await assert.rejects(issueWebLink(server.origin, relayToken, undefined, tls.cert), /未启用/)
  await assert.rejects(open(server.origin), /403/)
})
test(
  '仅授权管理员签发链接，网页端不能获取键鼠或系统音频，结束即注销',
  { timeout: 20000 },
  async (t) => {
    const server = await listen({ ...config, webHosting: true })
    t.after(() => server.close())
    const origin = server.origin
    const hostPage = await headers(origin + '/host')
    assert.equal(hostPage.code, 200)
    assert.match(String(hostPage.permissions), /display-capture=\(self\)/)
    assert.match(String((await headers(origin + '/')).permissions), /display-capture=\(\)/)
    await assert.rejects(issueWebLink(origin, 'a'.repeat(36), undefined, tls.cert), /密钥/)
    await assert.rejects(open(origin, '/v1/web-host', 'https://another.example.test'), /403/)
    const link = await issueWebLink(origin, relayToken, undefined, tls.cert)
    assert.equal(link.url.includes(relayToken), false)
    const packet = {
      op: 'open',
      name: '浏览器共享',
      relayOnly: false,
      ticket: new URLSearchParams(new URL(link.url).hash.slice(1)).get('ticket'),
    }
    const h = await open(origin)
    h.send(packet)
    const listing = await h.read()
    assert.equal(listing.op, 'listing')
    assert.ok(webHostEvent.safeParse(listing).success)
    const replay = await open(origin)
    replay.send(packet)
    assert.equal((await replay.read()).op, 'closed')
    const v = await open(origin, '/v1/peer')
    const pending = h.read()
    v.send({
      type: 'join',
      target: listing.id,
      name: '控制端',
      code: listing.secret,
      mode: 'control',
      version: 1,
    })
    assert.equal((await v.read()).type, 'waiting')
    const request = (await pending).pending
    assert.equal(request.mode, 'watch')
    const id = request.id
    const hostEvent = h.read()
    const all = { ...noGrants(), control: true, systemAudio: true, record: true }
    assert.deepEqual(limitWebGrants(all, noGrants()), noGrants())
    h.send({ op: 'decide', id, source: { width: 1280, height: 720 }, grants: all })
    const view = (await v.read()).info
    assert.equal(view.grants.control, false)
    assert.equal(view.grants.systemAudio, false)
    assert.equal(view.grants.record, true)
    assert.equal(view.displays[0].canInput, false)
    assert.equal(view.mode, 'watch')
    assert.equal((await hostEvent).message.info.id, id)
    const changed = h.read()
    h.send({ op: 'grant', id, grants: { ...all, record: false } })
    assert.deepEqual((await v.read()).grants, noGrants())
    assert.deepEqual((await changed).message.grants, noGrants())
    const ended = h.read()
    v.send({ type: 'leave' })
    assert.equal((await v.read()).type, 'end')
    assert.equal((await ended).op, 'closed')
    assert.equal(server.counts().hosts, 0)
    const expired = await open(origin, '/v1/peer')
    const response = expired.read()
    expired.send({
      type: 'join',
      target: listing.id,
      name: '旧访客邀请',
      code: listing.secret,
      mode: 'watch',
      version: 1,
    })
    assert.deepEqual(await response, { type: 'end', message: '设备不在线或设备码不正确' })
  },
)
