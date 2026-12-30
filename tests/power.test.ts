import test from 'node:test'
import assert from 'node:assert/strict'
import { TravelPower } from '../src/desktop/travel-power'

function fake() {
  let next = 0
  const calls: string[] = []
  const open = new Set<number>()
  const state = { battery: false, unknown: false, cannot: false, denied: false, stopFails: false }
  const manager = new TravelPower({
    onBattery: () => {
      if (state.unknown) throw Error('unavailable')
      return state.battery
    },
    start: (type) => {
      if (state.cannot) throw Error('unavailable')
      calls.push(type)
      const id = next++
      if (!state.denied) open.add(id)
      return id
    },
    stop: (id) => {
      if (state.stopFails) throw Error('stop failed')
      calls.push('stop ' + id)
      open.delete(id)
    },
    isStarted: (id) => open.has(id),
  })
  return { manager, calls, state, open }
}
test('travel power is idempotent, permits display sleep, releases on battery, teardown and lost system state', () => {
  const { manager, calls, state, open } = fake()
  assert.equal(manager.sync(undefined), undefined)
  assert.equal(manager.sync('confirming'), 'confirming')
  assert.equal(calls.length, 0)
  for (let n = 0; n < 4; n++) assert.equal(manager.sync('enabled'), 'requested')
  assert.deepEqual(calls, ['prevent-app-suspension'])
  assert.equal(manager.holding, true)
  state.battery = true
  assert.equal(manager.sync('enabled'), 'battery')
  assert.deepEqual(calls, ['prevent-app-suspension', 'stop 0'])
  assert.equal(manager.holding, false)
  state.battery = false
  assert.equal(manager.sync('enabled'), 'requested')
  open.clear()
  assert.equal(manager.sync('enabled'), 'requested')
  assert.deepEqual([...open], [2])
  state.unknown = true
  assert.equal(manager.sync('enabled'), 'unavailable')
  assert.equal(open.size, 0)
  state.unknown = false
  manager.sync('enabled')
  assert.equal(manager.sync(undefined), undefined)
  assert.equal(manager.holding, false)
  assert.equal(open.size, 0)
})
test('failure to inhibit or release does not claim success or lose the blocker handle', () => {
  const { manager, state, open } = fake()
  state.cannot = true
  assert.equal(manager.sync('enabled'), 'unavailable')
  state.cannot = false
  state.denied = true
  assert.equal(manager.sync('enabled'), 'unavailable')
  assert.equal(manager.holding, false)
  state.denied = false
  assert.equal(manager.sync('enabled'), 'requested')
  state.stopFails = true
  assert.equal(manager.sync(undefined), 'unavailable')
  assert.equal(manager.holding, true)
  state.stopFails = false
  manager.sync(undefined)
  assert.equal(open.size, 0)
})
