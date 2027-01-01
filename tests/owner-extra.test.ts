import { test } from 'node:test'
import assert from 'node:assert/strict'
import { viewerArgs } from '../src/shared/viewer'
import { sealBook, openBook } from '../src/client/book-vault'
test('viewer only accepts explicit targets and fixed options', () => {
  const r = { type: 'viewer', client: 'RDP', target: 'office.example' } as const
  assert.deepEqual(viewerArgs(r), ['/v:office.example:3389', '/prompt'])
  assert.deepEqual(viewerArgs({ ...r, client: 'TigerVNC', port: 5901 }), ['office.example::5901'])
  assert.deepEqual(viewerArgs({ ...r, client: 'RustDesk', target: '123456789' }), [
    '--connect',
    '123456789',
  ])
  for (const target of [
    '--help',
    'some host',
    'file.rdp /admin',
    '127.0.0.999',
    'a..b',
    'user@host',
    'host:22',
    'a&b',
    '/help',
  ])
    assert.throws(() => viewerArgs({ ...r, target }))
  assert.throws(() => viewerArgs({ ...r, port: 65536 }))
})
test('encrypted device list transport requires the right password and rejects damaged data', async () => {
  const password = 'demo-passphrase-long',
    text = '办公室电脑'
  const file = await sealBook(text, password)
  assert.equal(await openBook(file, password), text)
  await assert.rejects(openBook(file, password + '1'))
  await assert.rejects(openBook(file.slice(0, -1), password))
  await assert.rejects(sealBook(text, 'short'))
})
