import { strict as assert } from 'node:assert'
import test from 'node:test'
import { parsePhoneRoute, routeText, routeProof } from '../src/client/network-route'

test('a metered or mixed VPN does not prove Wi-Fi was disabled during preflight', () => {
  for (const raw of ['43', '47', '63']) assert.match(routeProof(parsePhoneRoute(raw)), /检测到 Wi-Fi/)
  for (const raw of ['55', '53']) assert.match(routeProof(parsePhoneRoute(raw)), /检测到蜂窝网络/)
  for (const raw of ['51', '35', '17']) assert.match(routeProof(parsePhoneRoute(raw)), /没有提供/)
  for (const raw of ['0', undefined]) assert.match(routeProof(parsePhoneRoute(raw)), /未能确认/)
})

test('网络提示仅显示系统给出的能力，不将 VPN 直接等同于某个服务', () => {
  const mobile = parsePhoneRoute('55')
  assert.deepEqual(mobile, {
    active: true,
    vpn: true,
    cell: true,
    wifi: false,
    metered: true,
    validated: true,
  })
  assert.equal(routeText(mobile), '蜂窝网络 · VPN · 系统标记为按量计费')
  assert.equal(routeText(parsePhoneRoute('0')), '暂时没有默认网络')
  assert.equal(routeText(parsePhoneRoute('43')), 'Wi-Fi · VPN')
  assert.equal(routeText(parsePhoneRoute('47')), 'Wi-Fi 与蜂窝 · VPN')
  assert.equal(routeText(parsePhoneRoute('3')), 'VPN')
  assert.equal(routeText(undefined), '')
  for (const invalid of [1, '2', '33.3', '64', '65', '001', '-1', 'vpn', '55\n', null, [], {}])
    assert.equal(parsePhoneRoute(invalid), undefined)
})
