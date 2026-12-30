import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { attached, atRest, deviation, PadBinding, recommendedZone } from '../src/client/gamepads'
const pad = (index: number, id: string, pressed = false, x = 0) =>
  ({ index, id, connected: true, axes: [x, 0, 0, 0], buttons: [{ pressed }] }) as unknown as Gamepad

test('设备插拔不能将控制切到其他手柄，原设备重新连接需要按键与摇杆复位', () => {
  const bind = new PadBinding()
  const first = pad(0, 'pad'),
    other = pad(2, 'pad', true)
  assert.equal(bind.current(attached([first, null, other]), 0.2).pad, first)
  assert.equal(bind.current(attached([null, null, other]), 0.2).pad, undefined)
  assert.equal(bind.current(attached([pad(0, 'new'), null, other]), 0.2).pad, undefined)
  assert.equal(bind.current(attached([pad(0, 'pad', true), null, other]), 0.2).pad, undefined)
  assert.equal(bind.current(attached([pad(0, 'pad', false, 0.6), null, other]), 0.2).pad, undefined)
  assert.equal(bind.current(attached([first, null, other]), 0.2).pad, first)
  bind.choose({ id: other.id, index: 2 })
  assert.equal(bind.current(attached([first, null, other]), 0.2).pad, undefined)
  const idle = pad(2, 'pad')
  assert.equal(bind.current(attached([first, null, idle]), 0.2).pad, idle)
  assert.equal(bind.current(attached([first, null, other]), 0.2).pad, other)
})
test('漂移测量取两根摇杆的最大径向值，建议留有余量且不接受明显摇动', () => {
  assert.ok(atRest(pad(1, 'a'), 0.05))
  assert.equal(deviation([0.3, 0.4, 0.2, 0.1]), 0.5)
  assert.equal(deviation([0, 0, -0.3, 0.4]), 0.5)
  assert.equal(recommendedZone(0.09), 0.12)
  assert.equal(recommendedZone(0.005), 0.05)
  assert.equal(recommendedZone(0.6), undefined)
  assert.equal(recommendedZone(NaN), undefined)
})
