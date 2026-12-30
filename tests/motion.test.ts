import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { MotionOrder, MotionQueue } from '../src/client/motion'
import { mouseCodes } from '../src/client/control'
import type { RemoteInput } from '../src/shared/protocol'

test('高频相对鼠标合并为不超过每秒约 250 份，角位移守恒且按键到来前刷新', () => {
  const sent: RemoteInput[] = []
  let now = 0
  const queue = new MotionQueue(
    (e) => sent.push(e),
    () => now,
  )
  for (let i = 0; i < 8000; i++) {
    now = i / 8
    queue.push({ t: 'relative', dx: 1, dy: -2 })
  }
  queue.push({ t: 'button', b: 0, down: true })
  assert.ok(sent.length <= 252)
  assert.equal(
    sent.reduce((sum, e) => sum + (e.t === 'relative' ? e.dx : 0), 0),
    8000,
  )
  assert.equal(
    sent.reduce((sum, e) => sum + (e.t === 'relative' ? e.dy : 0), 0),
    -16000,
  )
  assert.equal(sent.at(-1)?.t, 'button')
  assert.deepEqual(mouseCodes(3), ['Mouse0', 'Mouse2'])
  assert.deepEqual(mouseCodes(4), ['Mouse1'])
  assert.deepEqual(mouseCodes(24), ['Mouse3', 'Mouse4'])
})
test('绝对移动取最后坐标，松开所有按键时不会再发出旧位移', async () => {
  const sent: RemoteInput[] = []
  const queue = new MotionQueue(
    (e) => sent.push(e),
    () => 2,
  )
  for (let i = 0; i < 80; i++) queue.push({ t: 'move', x: i / 80, y: 0 })
  queue.push({ t: 'button', b: 2, down: true })
  queue.push({ t: 'move', x: 0, y: 1 })
  queue.push({ t: 'reset' })
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(sent.length, 4)
  assert.deepEqual(sent[1], { t: 'move', x: 79 / 80, y: 0 })
  assert.deepEqual(sent.at(-1), { t: 'reset' })
})
test('丢弃乱序回退和复位前的迟到位移，可靠按键抬起仍可生效', () => {
  const order = new MotionOrder()
  const move = { t: 'move', x: 0, y: 0.6 } as const
  assert.equal(order.accept(move, 2), true)
  assert.equal(order.accept(move, 1), false)
  assert.equal(order.accept({ t: 'button', x: 0.1, y: 0.7, b: 0, down: true }, 9), true)
  assert.equal(order.accept(move, 6), false)
  assert.equal(order.accept({ t: 'relative', dx: 1, dy: 1 }, 7), true)
  assert.equal(order.accept({ t: 'reset' }, 12), true)
  assert.equal(order.accept({ t: 'relative', dx: 1, dy: 1 }, 8), false)
  assert.equal(order.accept({ t: 'button', b: 0, down: false }, 10), true)
  assert.equal(order.accept(move, 13), true)
  assert.equal(order.accept(move), true)
})
