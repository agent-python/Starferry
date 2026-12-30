import { strict as assert } from 'node:assert'
import test from 'node:test'
import { DeliveryBudget } from '../src/client/delivery'

const ack = (p: DeliveryBudget, at: number, rtt: number, bytes = 12000, backlog = 48000) =>
  p.feedback(at - rtt, at, bytes, backlog)

test('兼容模式不把长距离、稀疏操作和单个大帧当成持续拥堵', () => {
  const p = new DeliveryBudget()
  for (let i = 0; i < 100; i++) ack(p, 1000 + i * 60, 290 + (i % 13))
  assert.equal(p.step, 0)
  ack(p, 8000, 1220)
  for (let i = 0; i < 100; i++) ack(p, 8200 + i * 60, 320)
  assert.equal(p.step, 0)
  for (let i = 0; i < 100; i++) ack(p, 14300 + i * 60, 880, 112, 0)
  assert.equal(p.step, 0)
  p.reset()
  assert.equal(p.delay, undefined)
})
test('重复积压会降低发送上限，旧档位的积压不能重复触发，长期稳定后恢复', () => {
  const p = new DeliveryBudget()
  ack(p, 1000, 70)
  for (let i = 0; i < 6; i++) ack(p, 2000 + i * 63, 620)
  assert.equal(p.step, 2)
  const mid = p.caps
  assert.ok(mid.height <= 540 && mid.screen <= 50)
  for (let i = 0; i < 6; i++) p.feedback(2100, 4000 + i * 100, 11000, 40000)
  assert.equal(p.step, 2)
  for (let i = 0; i < 7; i++) ack(p, 5400 + i * 60, 350)
  assert.ok(p.step >= 3)
  for (let i = 0; i < 12; i++) ack(p, 7000 + i * 200, 75)
  assert.ok(p.step >= 3)
  for (let i = 0; i < 260; i++) ack(p, 9500 + i * 100, 71)
  assert.equal(p.step, 0)
})
test('反馈无效或标签页停顿时不误调发送速率，恢复新连接清零', () => {
  const p = new DeliveryBudget()
  ack(p, 100, 45)
  for (const value of [NaN, Infinity, -1]) p.feedback(value, value, 40000, 8000)
  for (let i = 0; i < 8; i++) ack(p, 20000 + i * 200, 7900)
  assert.equal(p.step, 0)
  for (let i = 0; i < 15; i++) ack(p, 26000 + i * 200, 850)
  assert.ok(p.step > 0)
  p.reset()
  assert.equal(p.step, 0)
  assert.equal(p.caps.mbps, 6)
})
test('JPEG 只可在应答及时且队列短时提高帧速，严重积压时立即收回余量', () => {
  const p = new DeliveryBudget()
  ack(p, 1000, 90)
  for (let i = 0; i < 100; i++) ack(p, 2000 + i * 90, 700)
  assert.equal(p.step, 5)
  for (let i = 0; i < 7; i++) p.feedback(13000 + i * 280 - 190, 13000 + i * 280, 15500, 280, true)
  assert.ok(p.jpegMbps > p.caps.mbps && p.jpegMbps <= 1.05)
  p.feedback(15000, 15900, 15500, 100000, true)
  assert.equal(p.jpegMbps, p.caps.mbps)
})
