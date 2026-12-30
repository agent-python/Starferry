import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { macLine, translate, windowsViewport } from '../src/desktop/input'
import { inputEvent } from '../src/shared/protocol'
const rect = { x: -1920, y: -500, width: 1920, height: 1080 }
test('屏幕坐标包含负起点、像素边界和同帧点击定位', () => {
  assert.equal(translate({ t: 'move', x: 0, y: 0 }, rect), 'A -1920 -500\n')
  assert.equal(translate({ t: 'button', x: 1, y: 1, down: true, b: 0 }, rect), 'A -1 579\nB 0 1\n')
  assert.equal(translate({ t: 'key', code: 'ControlRight', down: true }, rect), 'K 419 1\n')
  assert.equal(translate({ t: 'key', code: 'constructor', down: true }, rect), '')
  assert.equal(inputEvent.safeParse({ t: 'move', x: -1, y: 0 }).success, false)
  assert.equal(inputEvent.safeParse({ t: 'key', code: 'K\nR', down: true }).success, false)
})
test('macOS 控制包使用本机窗口和显示器范围，文本始终保持为单行 JSON', () => {
  const value = '星渡\n{"t":"pulse"}\r\n🌎'
  const evt = inputEvent.parse({
    t: 'text',
    value,
    focused: false,
    protected: [],
    bounds: { x: 0, y: 0, width: 1, height: 1 },
  })
  const context = { focused: true, protected: [{ x: -500, y: 0, width: 100, height: 100 }] }
  const line = macLine(evt, rect, context)
  assert.equal(line.split('\n').length, 2)
  assert.deepEqual(JSON.parse(line), { t: 'text', value, bounds: rect, ...context })
})
test('Mac 键盘只在开启交换选项时互换左右控制键', () => {
  for (const [raw, flipped] of [
    ['KeyC', 'KeyC'],
    ['MetaLeft', 'ControlLeft'],
    ['ControlRight', 'MetaRight'],
    ['constructor', 'constructor'],
  ]) {
    for (const down of [false, true])
      for (const swapCommand of [true, false]) {
        const line = macLine({ t: 'key', code: raw, down }, rect, {
          focused: false,
          protected: [],
          swapCommand,
        })
        assert.deepEqual(JSON.parse(line), {
          t: 'key',
          code: swapCommand ? flipped : raw,
          down,
          bounds: rect,
          focused: false,
          protected: [],
        })
      }
  }
})
const exe = 'build/native/StarInput.exe'
test(
  '原生输入组件在模拟模式下验证中文、滚轮、按键以及管道关闭后释放',
  { skip: !existsSync(exe) },
  () => {
    const input =
      'V 0 0 1280 720\nP\nA 100 200\nB 0 1\nK 65 1\nW 1 -120\n' +
      translate({ t: 'text', value: '测试' }, rect)
    const p = spawnSync(exe, ['--dry-run'], { input, encoding: 'utf8', windowsHide: true })
    assert.equal(p.status, 0, p.stderr)
    assert.match(p.stdout, /simulation 11/)
    assert.equal(spawnSync(exe, ['--dry-run'], { input: 'K 700 1\n', windowsHide: true }).status, 5)
  },
)
test('Windows 输入范围由本机屏幕参数构成，拒绝非法几何', () => {
  assert.equal(windowsViewport(rect), 'V -1920 -500 1920 1080\n')
  for (const bad of [
    { x: NaN },
    { y: -200_000 },
    { x: 0.25 },
    { width: 0 },
    { height: -1 },
    { width: 65537 },
  ])
    assert.equal(windowsViewport({ ...rect, ...bad }), '')
})
test(
  'Windows 多屏模拟限制移动目标，屏外键鼠、无授权输入被忽略，切换显示器释放旧按键',
  { skip: !existsSync(exe) },
  () => {
    const run = (input: string) => {
      const p = spawnSync(exe, ['--dry-run'], { input, encoding: 'utf8', windowsHide: true })
      assert.equal(p.status, 0, p.stderr)
      return p.stdout
    }
    const each = 'P\nB 0 1\nK 65 1\nW 0 45\nT 5rWL6K+V\nM 10 11\n'
    assert.match(run(each + 'A 10 60\n'), /simulation 0 cursor 0 0/)
    const area = windowsViewport(rect)
    assert.match(run(area + each), /simulation 0 cursor 0 0/)
    assert.match(run(area + 'A -22 0\nM 4000 -3000\nK 65 1\n'), /simulation 2 cursor -1 -500/)
    assert.match(run(area + 'A -1600 0\nM -4000 3000\nB 0 1\n'), /simulation 4 cursor -1920 579/)
    assert.match(run('V 0 0 1280 720\nK 89 1\nB 2 1\n' + area + each), /simulation 4 cursor 0 0/)
    assert.equal(spawnSync(exe, ['--dry-run'], { input: 'V 0 0 0 720\n', windowsHide: true }).status, 5)
  },
)
