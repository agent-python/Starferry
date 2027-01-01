import { strict as assert } from 'node:assert'
import { test, type TestContext } from 'node:test'
import { firstDial } from '../src/client/first-dial'
import type { ViewerWire, WireListener } from '../src/shared/link'

async function demo(
  t: TestContext,
  budget = 25000,
  synchronous = false,
  purpose: 'connect' | 'return' = 'connect',
) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 150000 })
  const attempts: WireListener[] = [],
    sends: string[] = [],
    events: string[] = [],
    retries: number[] = [],
    closed: number[] = []
  const active = { same: true }
  const wire: ViewerWire = firstDial(
    {
      opened: () => {
        events.push('open')
        wire.send('join')
      },
      closed: (reason) => events.push('closed:' + reason),
      fail: (reason) => events.push('fail:' + reason),
      message: (raw) => events.push('message:' + raw),
    },
    (events) => {
      const id = attempts.push(events)
      if (synchronous) events.opened()
      return {
        send: (s) => sends.push(id + ':' + s),
        close() {
          closed.push(id)
          events.closed('reentrant close')
        },
      }
    },
    Date.now() + budget,
    () => active.same,
    (n) => retries.push(n),
    purpose,
  )
  t.after(wire.close)
  await Promise.resolve()
  return {
    attempts,
    events,
    sends,
    retries,
    wire,
    active,
    closed,
    tick: (n: number) => t.mock.timers.tick(n),
  }
}
test('private dial retries a lost route before Join, with just one verified request', async (t) => {
  const d = await demo(t)
  const a = d.attempts[0]
  a.message('stale')
  a.closed('no route')
  d.tick(799)
  assert.deepEqual(d.retries, [2])
  assert.equal(d.attempts.length, 1)
  a.opened()
  a.fail('stale')
  d.tick(1)
  assert.equal(d.attempts.length, 2)
  const b = d.attempts[1]
  b.opened()
  b.opened()
  b.message('waiting')
  a.message('late')
  d.tick(80000)
  assert.deepEqual(d.events, ['open', 'message:waiting'])
  assert.deepEqual(d.sends, ['2:join'])
  b.closed('handover')
  d.tick(10000)
  assert.equal(d.attempts.length, 2)
  assert.deepEqual(d.events, ['open', 'message:waiting', 'closed:handover'])
  assert.deepEqual(d.closed, [1, 2])
})
test('certificate or other permanent failures never retry the route', async (t) => {
  const d = await demo(t)
  d.attempts[0].fail('fingerprint mismatch')
  d.tick(60000)
  d.attempts[0].opened()
  assert.deepEqual(d.events, ['fail:fingerprint mismatch'])
  assert.deepEqual(d.retries, [])
  assert.deepEqual(d.sends, [])
})
test('mobile first dial has a bounded silent timeout and a single absolute deadline', async (t) => {
  const d = await demo(t)
  d.tick(12500)
  d.tick(800)
  assert.equal(d.attempts.length, 2)
  d.tick(11699)
  assert.equal(d.events.length, 0)
  d.tick(1)
  assert.match(d.events[0], /^closed:.*超时/)
  d.attempts[0].opened()
  d.attempts[1].opened()
  assert.deepEqual(d.sends, [])
  assert.deepEqual(d.closed, [1, 2])
})
test('a rapid failure is capped and keeps the last actionable error', async (t) => {
  const d = await demo(t)
  d.attempts[0].closed('offline')
  d.tick(800)
  d.attempts[1].closed('unavailable')
  d.tick(2100)
  d.attempts[2].closed('check account')
  d.tick(25000)
  assert.deepEqual(d.retries, [2, 3])
  assert.deepEqual(d.events, ['closed:check account'])
  assert.equal(d.attempts.length, 3)
  assert.deepEqual(d.sends, [])
})
test('saved return survives a route that reports online but refuses the first three handshakes', async (t) => {
  const d = await demo(t, 25000, false, 'return')
  for (const [i, ms] of [800, 2100, 3600].entries()) {
    d.attempts[i].closed('temporary')
    d.tick(ms)
  }
  assert.equal(d.attempts.length, 4)
  assert.deepEqual(d.events, [])
  for (const stale of d.attempts.slice(0, 3)) stale.opened()
  d.attempts[3].opened()
  d.attempts[3].closed('disconnect')
  d.tick(30000)
  assert.deepEqual(d.events, ['open', 'closed:disconnect'])
  assert.deepEqual(d.sends, ['4:join'])
  assert.deepEqual(d.retries, [2, 3, 4])
})
test('return backoff stays bounded and ends immediately on explicit rejection', async (t) => {
  const d = await demo(t, 25000, false, 'return')
  for (const [i, ms] of [800, 2100, 3600, 4500, 5000, 5000].entries()) {
    d.attempts[i].closed('temporary')
    d.tick(ms)
    assert.equal(d.attempts.length, i + 2)
  }
  d.attempts[6].fail('policy')
  d.tick(60000)
  assert.equal(d.attempts.length, 7)
  assert.deepEqual(d.events, ['fail:policy'])
  assert.deepEqual(d.sends, [])
})
test('return backoff never extends an almost expired request', async (t) => {
  const d = await demo(t, 7000, false, 'return')
  for (const [i, ms] of [800, 2100, 3600].entries()) {
    d.attempts[i].closed('temporary')
    d.tick(ms)
  }
  assert.equal(d.attempts.length, 3)
  assert.deepEqual(d.events, ['closed:temporary'])
  assert.deepEqual(d.sends, [])
})
test('cancel immediately withdraws a scheduled retry', async (t) => {
  const d = await demo(t)
  d.attempts[0].closed('interrupted')
  d.wire.close()
  d.tick(50000)
  assert.equal(d.attempts.length, 1)
  assert.deepEqual(d.events, [])
  assert.deepEqual(d.sends, [])
})
test('a route identity change during a dial cannot expose the invitation on the new path', async (t) => {
  const d = await demo(t)
  d.active.same = false
  d.attempts[0].opened()
  d.tick(6000)
  assert.match(d.events[0], /^fail:.*改变/)
  assert.deepEqual(d.sends, [])
  assert.deepEqual(d.closed, [1])
})
test('a route identity change between attempts stops before the next dial', async (t) => {
  const d = await demo(t)
  d.attempts[0].closed('switching')
  d.active.same = false
  d.tick(5000)
  assert.match(d.events[0], /^fail:.*改变/)
  assert.equal(d.attempts.length, 1)
})
test('a synchronous connector cannot lose or replay the initial message', async (t) => {
  const d = await demo(t, 25000, true)
  d.tick(30000)
  assert.deepEqual(d.events, ['open'])
  assert.deepEqual(d.sends, ['1:join'])
})
