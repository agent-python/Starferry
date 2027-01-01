import test from 'node:test'
import assert from 'node:assert/strict'
import { routerWakePage } from '../src/shared/router-wake'
test('LuCI links only address private IPv4 or shared address space', () => {
  for (const ip of [
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.5',
    '192.168.1.1',
    '100.64.0.1',
    '100.127.0.1',
  ])
    assert.equal(routerWakePage(ip), 'https://' + ip + '/cgi-bin/luci/admin/services/wol')
  for (const ip of [
    '127.0.0.1',
    '172.32.1.1',
    '100.128.0.1',
    '169.254.169.254',
    '192.168.1.256',
    '10.1.1.01',
    '10.1.1.1@host',
    '10.1.1.1:80',
    'https://10.1.1.1',
    '10.1.1.1/a',
  ])
    assert.equal(routerWakePage(ip), '')
})
