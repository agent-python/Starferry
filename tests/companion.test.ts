import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { Monitor } from '../src/service/monitor'
import { release, moonArgs, action, updateURL, newer } from '../src/shared/companion'
import { verifiedFile } from '../src/desktop/download'
import { listen } from '../src/service/gateway'
import { WebSocket } from 'ws'

test('version, source, named artifact and no arbitrary launch argument', () => {
  assert.ok(newer('1.9.9', '1.10.0'))
  assert.ok(!newer('1.9.9', '1.9.9'))
  assert.ok(!newer('2.0.0', '1.10.0'))
  assert.equal(updateURL('https://www.example.org/'), 'https://www.example.org')
  for (const u of [
    'file:///tmp',
    'https://127.0.0.1',
    'http://example.org',
    'https://user@example.org/',
    'https://example.org/?x=1',
  ])
    assert.throws(() => updateURL(u))
  assert(
    !release.safeParse({ version: '1.3.0', file: '../x.exe', size: 1, sha: '0'.repeat(64) }).success,
  )
  assert(!action.safeParse({ type: 'pair', host: '--help' }).success)
  assert(!action.safeParse({ type: 'pair', host: 'pc', program: 'other.exe' }).success)
  assert.deepEqual(moonArgs({ host: 'gaming-pc', title: 'My game', preset: 'fast' }), [
    'stream',
    'gaming-pc',
    'My game',
    '--resolution',
    '1920x1080',
    '--fps',
    '120',
    '--bitrate',
    '30000',
  ])
})
test('verified package rejects truncation, tampering and existing file', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'update-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'x.zip')
  const item = release.parse({
    version: '1.3.1',
    file: 'Starferry-Windows-x64-1.3.1.zip',
    size: 4,
    sha: createHash('sha256').update('test').digest('hex'),
  })
  for (const body of ['bad', 'evil', 'oversize']) {
    await assert.rejects(verifiedFile(new Response(body), item, file))
    await assert.rejects(readFile(file))
  }
  await verifiedFile(new Response('test'), item, file)
  await assert.rejects(verifiedFile(new Response('evil'), item, file))
  assert.equal(await readFile(file, 'utf8'), 'test')
})
test('admin defaults off, requires independent token, enforces burst budget per connection', () => {
  const key = '1'.repeat(64)
  assert.throws(() => new Monitor({ STAR_ADMIN_TOKEN: key, STAR_TOKEN: key }))
  const m = new Monitor({ STAR_LIMIT_KIB: '64' })
  assert.equal(
    m.serve(() => ({ hosts: 0, guests: 0, open: 0 })),
    undefined,
  )
  const s = {}
  assert(m.transfer(Buffer.alloc(128 * 1024), s, 0))
  assert(!m.transfer(Buffer.alloc(1), s, 0))
  assert(m.transfer(Buffer.alloc(1), {}, 0))
  assert(m.transfer(Buffer.alloc(100), s, 1000))
})
test('real signal registration, admission policy and authenticated stats', async (t) => {
  const token = 'a'.repeat(64),
    admin = 'b'.repeat(64),
    origin = 'https://relay.example.org'
  const monitor = new Monitor({ STAR_ADMIN_TOKEN: admin, STAR_TOKEN: token })
  const relay = await listen({
    monitor,
    root: '.',
    bind: '127.0.0.1',
    port: 0,
    relayToken: token,
    publicOrigin: origin,
  })
  const server = monitor.serve(relay.counts, 0)!
  t.after(async () => {
    monitor.close()
    await relay.close()
  })
  await once(server, 'listening')
  const addr = server.address()
  assert(addr && typeof addr !== 'string')
  const url = 'http://127.0.0.1:' + addr.port + '/status'
  const headers = { authorization: 'Bearer ' + admin, 'content-type': 'application/json' }
  const save = (v: unknown) => fetch(url, { method: 'POST', headers, body: JSON.stringify(v) })
  assert.equal((await fetch(url)).status, 403)
  assert.equal((await fetch(url, { headers: { authorization: 'Bearer ' + token } })).status, 403)
  assert.equal((await save({ hosts: 0, guests: 0, kib: -1 })).status, 400)
  assert.equal((await save({ hosts: 1, guests: 0, kib: 512 })).status, 200)
  const join = async (id: string) => {
    const socket = new WebSocket('ws://127.0.0.1:' + relay.port + '/v1/host/' + id, {
      headers: { authorization: 'Bearer ' + token },
    })
    const [data] = await once(socket, 'message')
    return { socket, data: JSON.parse(data.toString()) }
  }
  const first = await join('123456789')
  assert.equal(first.data.op, 'ready')
  const second = await join('234567890')
  assert.notEqual(second.data.op, 'ready')
  const response = await fetch(url, { headers })
  const value = JSON.parse(await response.text())
  assert.equal(value.hosts, 1)
  assert.equal(value.rejected, 1)
  assert(!JSON.stringify(value).includes('123456789'))
  first.socket.close()
  second.socket.close()
})
