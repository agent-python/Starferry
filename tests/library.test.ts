import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import {
  backupLayouts,
  libraryLimit,
  mergeLibrary,
  parseBackup,
  storedLayouts,
} from '../src/client/layout-library'
import { templates, exportLayout, importLayout } from '../src/client/layouts'
import { KeyController } from '../src/client/control'
import type { RemoteInput } from '../src/shared/protocol'

const custom = (name: string, opacity = 0.85) => ({ ...templates[5], name, opacity })
test('批量备份遇到同名方案自动改名且导入可重复执行', () => {
  const a = custom('键盘'),
    b = custom('键盘', 0.38),
    c = custom('办公快捷键', 0.25)
  const backup = backupLayouts([a, b, c])
  const restored = parseBackup(backup)
  const merged = mergeLibrary([a], restored)
  assert.deepEqual(
    merged.added.map((v) => v.name),
    ['键盘 · 2', '办公快捷键 · 2'],
  )
  assert.equal(merged.duplicates, 1)
  assert.equal(merged.renamed, 2)
  assert.equal(merged.result[0].opacity, 0.85)
  assert.equal(merged.result[1].opacity, 0.38)
  const again = mergeLibrary(merged.result, parseBackup(backup))
  assert.equal(again.duplicates, 3)
  assert.equal(again.added.length, 0)
  assert.deepEqual(storedLayouts([null, 'x', a, a]), [a])
})
test('库满和异常备份不能静默替换任何已保存方案', () => {
  const full = Array.from({ length: libraryLimit }, (_, i) => custom('按键' + i))
  const saved = backupLayouts(full)
  assert.deepEqual(parseBackup(saved), full)
  assert.throws(() => mergeLibrary(full, [custom('第 49 套')]), /最多/)
  assert.equal(backupLayouts(full), saved)
  for (const data of [
    '[]',
    'x'.repeat(1025 * 1024),
    JSON.stringify({ format: 'unknown', layouts: full }),
    saved.replace('按键1', '\\u202E伪装'),
  ]) {
    assert.throws(() => parseBackup(data), /备份无效/)
  }
})
test('时间参数在分享码往返后不丢失，同时限制为单轮最多 12 步', () => {
  const base = custom('节奏')
  const key = {
    ...base.buttons[0],
    action: 'sequence' as const,
    keys: ['KeyA', 'KeyB'],
    holdMs: 100,
    gapMs: 260,
  }
  const valid = { ...base, buttons: [key] }
  assert.deepEqual(importLayout(exportLayout(valid)), valid)
  for (const patch of [
    { keys: Array(13).fill('KeyQ') },
    { holdMs: 10 },
    { gapMs: 710 },
    { gapMs: NaN },
    { label: '测试\u202e键' },
  ]) {
    assert.throws(() => exportLayout({ ...valid, buttons: [{ ...key, ...patch }] }))
  }
})
test('连按序列可中断，停止时不会松开同一实体按键或继续下一步', async () => {
  const events: RemoteInput[] = []
  const k = new KeyController({
    release: () => events.push({ t: 'reset' }),
    input: (e) => events.push(e),
  })
  k.set('physical', ['KeyA'])
  const started = new Promise<void>((resolve) =>
    k.watchSequence(() => {
      if (k.sequenceState()?.index === 1) resolve()
    }),
  )
  k.sequence(['KeyA', 'KeyB', 'KeyC'], 240, 90)
  await started
  assert.equal(k.sequenceState()?.count, 3)
  k.stopSequence()
  assert.equal(k.sequenceState(), undefined)
  await new Promise((resolve) => setTimeout(resolve, 380))
  assert.deepEqual(events, [{ t: 'key', code: 'KeyA', down: true }])
  k.set('physical', [])
  assert.equal(events.length, 2)
})
