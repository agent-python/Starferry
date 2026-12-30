import test from 'node:test'
import assert from 'node:assert/strict'
import { ConnectionCheck } from '../src/client/connection-check'
import type { RtcSignal } from '../src/shared/protocol'
const lan = { route: 'lan' } as const
const relay = { route: 'relay', relayOnly: true } as const
const ice: RtcSignal = {
  kind: 'ice',
  candidate: 'candidate:1 1 UDP 1 local-test.local 5001 typ host',
  sdpMid: '0',
  sdpMLineIndex: 0,
}
const answer: RtcSignal = { kind: 'description', type: 'answer', sdp: 'v=0\r\n' }
test('waits for gathering to finish and distinguishes empty ICE markers from addresses', () => {
  const c = new ConnectionCheck()
  c.note({ ...ice, candidate: '' }, true)
  assert.equal(c.hint(lan, 'complete', 7999), undefined)
  assert.equal(c.hint(lan, 'gathering', 42000), undefined)
  assert.equal(c.hint(lan, 'new', 42000), undefined)
  assert.match(c.hint(lan, 'complete', 8000)!, /本机.+默认网关/)
  assert.match(c.hint({ route: 'demo' }, 'complete', 16000)!, /本机/)
  assert.match(c.hint(relay, 'complete', 8000)!, /TURN/)
  assert.match(c.hint({ route: 'relay' }, 'complete', 8000)!, /中继配置/)
})
test('does not diagnose the other computer before the answer, ignores end markers and clears on late ICE', () => {
  const c = new ConnectionCheck()
  c.note(ice, true)
  assert.equal(c.hint(lan, 'complete', 42000), undefined)
  c.note(answer, false)
  c.note({ ...ice, candidate: ' ' }, false)
  assert.equal(c.hint(lan, 'complete', 15999), undefined)
  assert.equal(c.hint({ route: 'demo' }, 'complete', 42000), undefined)
  assert.match(c.hint(lan, 'complete', 16000)!, /对方/)
  assert.match(c.hint(relay, 'complete', 16000)!, /对方.+TURN/)
  c.note(ice, false)
  assert.equal(c.hint(lan, 'complete', 42000), undefined)
  assert.ok(!JSON.stringify(c).includes('local-test'))
})
test('inline candidates work in both directions and are never retained', () => {
  const c = new ConnectionCheck()
  const sdp = 'v=0\r\na=candidate:451 1 UDP 100 private-demo.local 10003 typ host\r\n'
  c.note({ ...answer, sdp }, false)
  c.note({ ...answer, type: 'offer', sdp }, true)
  assert.equal(c.hint(lan, 'complete', 42000), undefined)
  assert.ok(!JSON.stringify(c).includes('private-demo'))
})
