import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { parseLaunch } from '../src/shared/launch'
test('本机命令行预填仅接受单一入口，无凭证、无网络动作', () => {
  assert.equal(parseLaunch(['--disable-background-networking']), undefined)
  assert.deepEqual(parseLaunch(['--find', '演示机']), {
    kind: 'page',
    page: 'devices',
    search: '演示机',
  })
  assert.deepEqual(parseLaunch(['--page=activity']), { kind: 'page', page: 'activity' })
  assert.deepEqual(parseLaunch(['--practice']), { kind: 'practice' })
  assert.deepEqual(parseLaunch(['--connect', '123 456 789', '--mode=watch']), {
    kind: 'connect',
    address: '123456789',
    mode: 'watch',
  })
  assert.deepEqual(parseLaunch(['--connect=192.168.2.7', '--mode', 'files']), {
    kind: 'connect',
    address: 'https://192.168.2.7:43826',
    mode: 'files',
  })
  assert.deepEqual(parseLaunch(['--connect', 'https://example.org']), {
    kind: 'connect',
    address: 'https://example.org',
    mode: 'control',
  })
  for (const args of [
    ['--connect', 'https://example.org/#key=12345678'],
    ['--connect', 'file:///test'],
    ['--connect', 'http://127.0.0.1'],
    ['--connect', 'https://a:pw@host'],
    ['--connect', 'https://home.invalid/?p=123'],
    ['--connect', '--mode', 'watch'],
    ['--pin', '12345678'],
    ['--page', 'activity', '--practice'],
    ['--find', 'A', '--find=B'],
    ['--mode', 'files'],
    ['--share'],
    ['--connect', '127.0.0.1', '--mode', 'server'],
    ['--connect=192.168.1.1', '--unattended'],
  ]) {
    const r = parseLaunch(args)
    assert.equal(r?.kind, 'invalid', JSON.stringify(args))
    assert.ok(!JSON.stringify(r).includes('12345678'))
  }
})
