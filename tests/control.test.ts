import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { KeyController, StickMotion } from '../src/client/control'
import { axisKeys, exportLayout, importLayout, layout, templates } from '../src/client/layouts'
import type { RemoteInput } from '../src/shared/protocol'

const create = () => {
  const log: RemoteInput[] = []
  const keys = new KeyController({
    input: (e) => {
      log.push(e)
    },
    release: () => {
      log.push({ t: 'reset' })
    },
  })
  return { keys, log }
}
test('全部预设可分享，旧版 SF1 会补齐摇杆参数并拦截异常按键', () => {
  assert.equal(templates.length, 16)
  assert.equal(new Set(templates.map((e) => e.name)).size, templates.length)
  for (const v of templates) assert.deepEqual(importLayout(exportLayout(v)), v)
  const old = { ...templates[0], sticks: undefined }
  assert.equal(
    importLayout('SF1.' + Buffer.from(JSON.stringify(old)).toString('base64url')).sticks.look,
    false,
  )
  assert.throws(() => importLayout('SF1.' + 'a'.repeat(24000)))
  assert.equal(layout.safeParse({ ...old, sticks: { sensitivity: Infinity } }).success, false)
  assert.equal(
    layout.safeParse({ ...old, physical: ['__proto__', ...old.physical.slice(1)] }).success,
    false,
  )
  assert.equal(layout.safeParse({ ...old, buttons: [old.buttons[0], old.buttons[0]] }).success, false)
})
test('摇杆按角度选择八向移动，中心死区和断开时不移动', () => {
  assert.deepEqual(axisKeys(0.13, 0.13, 0.2), [])
  assert.deepEqual(axisKeys(0.18, -0.18, 0.2), ['KeyD', 'KeyW'])
  assert.deepEqual(axisKeys(-1, 0.31, 0.2, 'arrows'), ['ArrowLeft'])
  assert.deepEqual(axisKeys(NaN, 1), [])
  const { keys, log } = create()
  const pad = { connected: true, axes: [-1, 0.5, 0, 0], buttons: [{ pressed: true }] }
  keys.acceptGamepad(pad, templates[0], 30)
  keys.acceptGamepad(pad, templates[0], 50)
  keys.acceptGamepad(null, templates[0], 100)
  assert.deepEqual(
    log.map((e) => (e.t === 'key' ? [e.code, e.down] : null)),
    [
      ['KeyA', true],
      ['KeyS', true],
      ['Space', true],
      ['KeyS', false],
      ['KeyA', false],
      ['Space', false],
    ],
  )
})
test('30–144 Hz 的视角位移一致，低帧率下不积攒突变', () => {
  const profile = templates[1].sticks
  for (const hz of [30, 60, 90, 120, 144]) {
    const motion = new StickMotion()
    let sum = 0
    for (let i = 0; i <= hz; i++) sum += motion.step(1, 0, (i * 1000) / hz, profile)?.dx || 0
    assert.ok(Math.abs(sum - 1320) < 2, hz + ' Hz ' + sum)
    assert.ok((motion.step(1, 0, 9000, profile)?.dx || 0) < 50)
    assert.equal(motion.step(0.01, 0.01, 10000, profile), undefined)
    assert.ok((motion.step(0, 1, 10016, { ...profile, invertY: true })?.dy || 0) < 0)
  }
})
test('键盘、触摸与手柄共同按住同一键时，最后一个来源松开才发送抬起', () => {
  const { keys, log } = create()
  keys.set('kb:KeyW', ['KeyW'])
  keys.set('touch:stick', ['KeyW', 'KeyA'])
  keys.set('pad:1', ['KeyW'])
  keys.set('kb:KeyW', [])
  keys.clearGroup('touch:')
  assert.equal(log.length, 3)
  keys.stopPad()
  assert.deepEqual(log[3], { t: 'key', code: 'KeyW', down: false })
  keys.set('touch:multi', ['ControlLeft', 'Mouse0'])
  keys.set('touch:multi', [])
  assert.deepEqual(log.slice(-2), [
    { t: 'button', b: 0, down: false },
    { t: 'key', code: 'ControlLeft', down: false },
  ])
})
test('失焦时取消未执行的连按并通知摇杆归中', async () => {
  const { keys, log } = create()
  let resets = 0
  const unsub = keys.onReset(() => {
    resets++
  })
  keys.sequence(['KeyA', 'KeyB', 'KeyC'])
  keys.release()
  unsub()
  await new Promise((resolve) => setTimeout(resolve, 270))
  assert.deepEqual(log, [{ t: 'reset' }])
  assert.equal(resets, 1)
})
