import test from 'node:test'
import { strict as assert } from 'node:assert'
import { wakeAddress, wakeMac } from '../src/shared/lan-wake'

test('LAN wake never targets public, Tailscale, loopback or lookalike addresses', () => {
  assert.equal(wakeAddress('https://192.168.1.51:43826'), '192.168.1.51')
  assert.equal(wakeAddress('https://10.33.5.6'), '10.33.5.6')
  assert.equal(wakeAddress('https://172.30.1.15'), '172.30.1.15')
  for (const origin of [
    'https://127.0.0.1',
    'https://100.66.5.1',
    'https://203.0.113.1',
    'https://user@10.2.3.4',
    'https://10.2.3.4/x',
    'http://192.168.3.4',
    'https://home.example',
    'https://192.168.2.255',
    'https://192.168.01.1',
    '',
  ]) {
    assert.equal(wakeAddress(origin), undefined, origin)
  }
})

test('Saved Wi-Fi wake addresses accept a single unicast MAC in standard formats', () => {
  for (const mac of ['02AB0000CD11', '02:ab:00:00:Cd:11', ' 02-ab-00-00-cd-11 '])
    assert.equal(wakeMac(mac), '02:AB:00:00:CD:11')
  for (const bad of [
    null,
    123456780000,
    {},
    '',
    'zero',
    '0100000000dd',
    '000000000000',
    'ff:ff:ff:ff:ff:ff',
    '02::ab:00:00:cd11',
    '02:ab:00-00:cd:11',
    '02:ab:00:00:cd:11:ee',
  ])
    assert.equal(wakeMac(bad), undefined)
})
