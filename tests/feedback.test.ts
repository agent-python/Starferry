import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { LocalFeedback, PadEffect } from '../src/client/feedback'
test('local feedback is off by default and short simultaneous tap sequences are coalesced', () => {
  const state = new LocalFeedback()
  let hits = 0
  const feedback = () => hits++
  state.tap(50, feedback)
  assert.equal(hits, 0)
  state.touch = true
  for (const t of [100, 110, 112, 175, 176, NaN, Infinity]) state.tap(t, feedback)
  assert.equal(hits, 2)
  state.touch = false
  state.tap(1000, feedback)
  assert.equal(hits, 2)
})
test('device errors do not interrupt input and effects stop on release', async () => {
  const motor = new PadEffect()
  assert.equal(await motor.play({}, 10), false)
  let done!: (v: GamepadHapticsResult) => void
  let resets = 0
  const pad = {
    vibrationActuator: {
      playEffect: () =>
        new Promise<GamepadHapticsResult>((resolve) => {
          done = resolve
        }),
      reset: async () => {
        resets++
        throw Error('disconnected')
      },
    },
  }
  const running = motor.play(pad, 50)
  assert.equal(await motor.play(pad, 71), false)
  motor.stop()
  done('complete')
  assert.equal(await running, false)
  assert.equal(resets, 1)
  assert.equal(
    await motor.play(
      {
        vibrationActuator: {
          ...pad.vibrationActuator,
          playEffect: async () => {
            throw Error('not supported')
          },
        },
      },
      200,
    ),
    false,
  )
})
