import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdtemp, readFile, unlink, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unzipSync, zipSync } from 'fflate'
import { setupDomain } from '../src/shared/setup'
import { privateBundle, saveBundle } from '../src/desktop/setup'

const names = [
  'relay.cjs',
  'THIRD_PARTY_NOTICES.txt',
  'Dockerfile',
  'compose.yaml',
  'Caddyfile',
  '.dockerignore',
  '自托管说明.md',
  'web/index.html',
  'web/screen.html',
  'web/screen.js',
  'web/star.webmanifest',
  'web/star.svg',
  'web/assets/index-a1234.js',
]
const template = (files = names) =>
  zipSync(Object.fromEntries(files.map((name) => [name, Buffer.from(name)])))

test('personal server setup accepts canonical public hostnames including IDNs and rejects configuration syntax', () => {
  for (const name of ['desk.example.net', ' HTTPS://Desk.Example.NET/ ', 'Desk.Example.NET/'])
    assert.equal(setupDomain(name), 'desk.example.net')
  assert.equal(setupDomain('星渡.中国'), new URL('https://星渡.中国').hostname)
  for (const invalid of [
    1,
    {},
    null,
    '',
    'localhost',
    'test.lan',
    'office.internal',
    'desk.localhost',
    'a.com.',
    '-a.net',
    'b-.net',
    'c..net',
    '127.1',
    '127.0.0.1',
    '0x7f.1',
    '0.0.0.0',
    '[::1]',
    'a'.repeat(64) + '.org',
    ('a'.repeat(60) + '.').repeat(5) + 'net',
    'desk.com:443',
    'user@desk.com',
    'https://u:p@desk.com/',
    'http://desk.com/',
    'desk.com/index',
    'desk.com#id',
    'desk.com?key=1',
    'desk.com\n',
    'desk.com\r\nSTAR_TOKEN=x',
    'desk.com`id`',
    'desk.com\\',
    'desk.com%0A',
    '*.desk.com',
    'desk.com\u0000',
    'a\u200b.net',
    'desk$HOME.org',
    'a_b.cc',
    'desk.com//',
    'https:////desk.com',
    'a.123',
    'a.$(foo).com',
  ])
    assert.equal(setupDomain(invalid), undefined, String(invalid))
})

test('setup exports a private env, untouched server assets and independent random keys', () => {
  const base = template()
  const a = privateBundle(base, 'desk.example.net', false)
  const b = privateBundle(base, 'desk.example.net', true)
  assert.notEqual(a.draft.token, b.draft.token)
  for (const { data, draft } of [a, b]) {
    const entries = unzipSync(data)
    assert.equal(draft.relay, 'https://desk.example.net')
    assert.match(draft.token, /^[a-f0-9]{64}$/)
    const env = Buffer.from(entries['starferry-server/.env']).toString()
    assert.ok(env.includes('STAR_TOKEN=' + draft.token + '\n'))
    assert.ok(env.includes('STAR_WEB_HOST=' + (data === a.data ? '0' : '1') + '\n'))
    const files = Object.entries(entries).filter(([, bytes]) =>
      Buffer.from(bytes).includes(draft.token),
    )
    assert.deepEqual(
      files.map(([name]) => name),
      ['starferry-server/.env'],
    )
    for (const name of names)
      assert.equal(Buffer.from(entries['starferry-server/' + name]).toString(), name)
    const zip = Buffer.from(data)
    const central = zip.indexOf('starferry-server/.env', zip.indexOf(Buffer.from('PK\x01\x02'))) - 46
    assert.equal(zip.readUInt32LE(central), 0x02014b50)
    assert.equal(zip[central + 5], 3)
    assert.equal(zip.readUInt32LE(central + 38) >>> 16, 0o100600)
  }
})
test('setup rejects non-template content, missing assets, and unsafe input', () => {
  for (const name of [
    '../../config',
    '.env',
    'web/../.env',
    'file.exe',
    'web/bar.html',
    'web/assets/../../root.js',
    'web/layer.html',
    'server.pfx',
    'web/assets/t.js.map',
  ])
    assert.throws(() => privateBundle(template([...names, name]), 'desk.example.net', false))
  assert.throws(() => privateBundle(template(names.slice(1)), 'desk.example.net', false))
  assert.throws(() => privateBundle(template(), 'desk.example.net', '1'))
  assert.throws(() => privateBundle(template(), 'desk.example.net\nX=1', false))
})
test('saving a private ZIP refuses existing destinations and unsafe extensions', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'starferry-kit-'))
  const target = join(dir, 'secret.zip')
  try {
    await assert.rejects(saveBundle(target + '.txt', template(), 'desk.example.net', true), /ZIP/)
    const result = await saveBundle(target, template(), 'desk.example.net', true)
    assert.equal(result.relay, 'https://desk.example.net')
    const original = await readFile(target)
    await assert.rejects(saveBundle(target, template(), 'desk.example.net', true), /已存在/)
    assert.deepEqual(await readFile(target), original)
  } finally {
    await unlink(target).catch(() => {})
    await rmdir(dir)
  }
})
