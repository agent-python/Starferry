import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { announce, nearby, sameSubnet } from '../src/service/discovery'
const nic = {
  name: 'simulation',
  address: '127.0.0.1',
  netmask: '255.255.255.0',
  mac: '02:04:06:08:00:01',
  broadcast: '127.0.0.255',
}
test('局域网发现仅接受当前网段，拒绝公网和无效地址', () => {
  assert.equal(sameSubnet('127.0.0.2', nic), true)
  assert.equal(sameSubnet('127.0.1.2', nic), false)
  assert.equal(sameSubnet('garbage', nic), false)
  assert.equal(sameSubnet('192.168.1.9', nic), false)
  assert.equal(sameSubnet('127.0.0.1', { ...nic, netmask: '0.0.0.0' }), false)
})
test('发现协议仅回显匹配请求，只公开名称、设备码及地址', async (t) => {
  const speaker = await announce(nic, { name: '模拟电脑', id: '123456789', port: 43826 }, true)
  t.after(() => speaker.close())
  const devices = await nearby(nic, speaker.port, 230)
  assert.deepEqual(devices, [{ name: '模拟电脑', id: '123456789', origin: 'https://127.0.0.1:43826' }])
})
