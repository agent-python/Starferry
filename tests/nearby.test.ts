import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { parseNearby } from '../src/shared/nearby'
import { announce, nearby } from '../src/service/discovery'
import { createSocket } from 'node:dgram'

const one = {
  id: '123456789',
  name: '书房',
  origin: 'https://192.168.0.23:43826',
  fingerprint: '8'.repeat(64),
}
test('安卓发现只允许本地地址、明确端口和完整公开指纹，遇到冲突时隐藏设备', () => {
  assert.deepEqual(parseNearby(JSON.stringify([one, one])), [one])
  const bad = [
    { origin: 'https://example.com:43826' },
    { origin: 'https://127.0.0.1:80' },
    { origin: 'http://10.0.0.1:43826' },
    { origin: 'https://10.0.0.2:43826/' },
    { origin: 'https://u@10.0.0.2:43826' },
    { origin: 'https://192.168.1.1:41334/b' },
    { name: 'hello\u202e' },
    { fingerprint: '0' },
    { pin: '87654321' },
    { pairId: 'not-allowed' },
    { id: '1234' },
  ]
  assert.deepEqual(parseNearby(JSON.stringify(bad.map((b) => ({ ...one, ...b })))), [])
  assert.deepEqual(parseNearby(JSON.stringify([one, { ...one, fingerprint: '9'.repeat(64) }, one])), [])
  assert.throws(() => parseNearby(JSON.stringify(Array(41).fill(one))))
  assert.throws(() => parseNearby('invalid'))
})
test('手机发现回显当前随机数和公开指纹，旧的桌面协议保持原样', async (t) => {
  const nic = {
    name: '模拟',
    address: '127.0.0.1',
    netmask: '255.255.255.0',
    mac: '02:04:06:08:00:01',
    broadcast: '127.0.0.255',
  }
  const { name, id, fingerprint } = one
  const params = { id, name, port: 43826, secret: 'not-for-discovery' }
  const ad = await announce(nic, params, true, fingerprint)
  const s = createSocket('udp4')
  t.after(() => {
    ad.close()
    s.close()
  })
  const nonce = '88'.repeat(12)
  const answer = await new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('missing response')), 1800)
    s.once('message', (data) => {
      clearTimeout(timer)
      resolve(JSON.parse(data.toString()))
    })
    s.send(JSON.stringify({ nonce, event: 'starferry.find/2' }), ad.port, '127.0.0.1')
  })
  assert.deepEqual(answer, { nonce, event: 'starferry.here/2', name, id, port: 43826, fingerprint })
  assert.deepEqual(await nearby(nic, ad.port, 170), [{ id, name, origin: 'https://127.0.0.1:43826' }])
})
