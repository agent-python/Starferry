import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { generate } from 'selfsigned'
import { mobileEvent, termsURL, validateSite } from '../src/service/mobile'
import { isBrowserOrigin, isMeshName, inviteUrl, parseDestination } from '../src/shared/config'
import { PairingRoom, type Channel } from '../src/service/room'
import { validMediaEndpoint } from '../src/shared/link'
import { suggestedGrant, type ServerMessage } from '../src/shared/protocol'

const name = 'starferry.citrus.ts.net',
  origin = 'https://' + name + ':43826'
const terms = 'https://letsencrypt.org/documents/LE-SA-fixture.pdf'
test('浏览器证书确认只接受当前专网主机及受支持的官方条款链接', () => {
  assert.ok(isMeshName(name) && isBrowserOrigin(origin))
  const event = { type: 'review', domain: name, nonce: 'a'.repeat(32), terms }
  assert.ok(mobileEvent.safeParse(event).success)
  assert.ok(termsURL.safeParse(terms).success)
  for (const url of [
    terms + '?x',
    terms + '#x',
    terms.replace('https', 'http'),
    terms.replace('.org', '.org.evil'),
    terms.replace('.org', '.org@else'),
    terms.replace('LE-SA-', '../../'),
  ]) {
    assert.equal(mobileEvent.safeParse({ ...event, terms: url }).success, false)
  }
  for (const host of [
    '*.name.ts.net',
    '-x.name.ts.net',
    'a.b.c.ts.net',
    name + '.invalid',
    'starferry.ts.net',
    name + '/',
    '100.64.0.1',
    '',
    'node..ts.net',
    'https://1',
    'a.'.repeat(80) + 'ts.net',
  ]) {
    assert.ok(!isMeshName(host))
    assert.ok(!mobileEvent.safeParse({ ...event, domain: host }).success)
  }
  for (const address of [
    origin + '/',
    origin.replace('43826', '443'),
    origin.replace('https', 'http'),
    origin + '#id=123456789',
    origin.replace('://', '://user@'),
  ]) {
    assert.equal(isBrowserOrigin(address), false)
  }
  const secret = 'a'.repeat(32)
  const link = inviteUrl(origin, '123456789', secret, '')
  assert.equal(new URLSearchParams(new URL(link).hash.slice(1)).has('fp'), false)
  assert.deepEqual(parseDestination(link), { origin, id: '123456789', pin: secret, fingerprint: '' })
})
test('证书必须与域名、密钥和当前有效期一致', async () => {
  const issue = async (host: string) =>
    generate([{ name: 'commonName', value: host }], {
      keyType: 'ec',
      curve: 'P-256',
      algorithm: 'sha256',
      notBeforeDate: new Date(Date.now() - 60000),
      notAfterDate: new Date(Date.now() + 10 * 86400000),
      extensions: [
        { name: 'basicConstraints', cA: false, critical: true },
        { name: 'subjectAltName', altNames: [{ type: 2, value: host }] },
      ],
    })
  const p = await issue(name),
    wildcard = await issue('*.citrus.ts.net')
  const value = { cert: p.cert, key: p.private, domain: name }
  assert.equal(validateSite(value), true)
  for (const change of [
    { domain: 'other.citrus.ts.net' },
    { domain: '_bad' },
    { cert: 'bad' },
    { key: wildcard.private },
    { cert: wildcard.cert, key: wildcard.private },
  ])
    assert.equal(validateSite({ ...value, ...change }), false)
})
test('专网域名只启用经批准的同源 WSS，会话不能附加第三方媒体中继', (t) => {
  const target = '338371918'
  const room = new PairingRoom({
    deviceId: target,
    name: 'Home',
    route: 'lan',
    ice: [],
    mobile: true,
    browserSite: true,
    stream: 'prefer',
    onEvent() {},
    onEnded() {},
    onChange() {},
  })
  t.after(() => room.dispose())
  const list: ServerMessage[] = []
  const peer = (): Channel => ({ source: '100.64.2.3', send: (event) => list.push(event), close() {} })
  const invite = {
    type: 'join',
    target,
    version: 1,
    name: 'Tablet',
    mode: 'watch',
    code: room.credentials.pin,
  }
  for (const additional of [{}, { stream: true, remember: true }]) {
    room.receive(peer(), JSON.stringify({ ...invite, ...additional }))
    assert.equal(list.at(-1)?.type, 'end')
    assert.equal(room.pending, undefined)
  }
  const c = peer()
  room.receive(c, JSON.stringify({ ...invite, stream: true }))
  const id = room.pending!.id
  const display = {
    id: 'x',
    name: 'Office',
    width: 800,
    height: 450,
    primary: true,
    canInput: true,
    kind: 'screen' as const,
  }
  room.command(
    {
      type: 'decide',
      approval: { id, grants: suggestedGrant('watch'), selected: 'x', displays: ['x'] },
    },
    [display],
  )
  const start = list.at(-1)
  assert.ok(start?.type === 'start')
  const { info } = start
  assert.ok(validMediaEndpoint(info, origin))
  const ice = {
    urls: 'turn:' + name + ':43826?transport=tcp',
    username: 'x'.repeat(24),
    credential: 'y'.repeat(43),
  }
  for (const change of [
    { pair: ice, ice: [ice], relayOnly: true },
    { stream: 'allowed' as const },
    { mobile: false },
    { ice: [ice] },
    { relayOnly: true },
  ]) {
    assert.equal(validMediaEndpoint({ ...info, ...change }, origin), false)
  }
  for (const o of [
    origin + '/',
    origin + '.invalid',
    'https://example.com:43826',
    origin.replace('43826', '443'),
  ]) {
    assert.equal(validMediaEndpoint(info, o), false)
  }
})
