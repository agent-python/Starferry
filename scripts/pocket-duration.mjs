import { makeScratch } from './scratch.mjs'
import { strict as assert } from 'node:assert'
import { randomBytes, createHash } from 'node:crypto'
import { mkdirSync, cpSync, writeFileSync, appendFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { button, click, waitMedia, screenshot } from './harness.mjs'
import { eventually } from './browser.mjs'

export const durationMinutes = Number(
  process.argv.find((s) => s.startsWith('--minutes='))?.slice(10) || 0,
)
if (!Number.isFinite(durationMinutes) || durationMinutes < 0 || durationMinutes > 220)
  throw Error('Invalid test duration')
export const durationLabel =
  process.argv.find((s) => s.startsWith('--label='))?.slice(8) || 'pocket-duration'
if (!/^[\w-]{1,42}$/.test(durationLabel)) throw Error('Invalid run label')
export function freezePocket() {
  if (!durationMinutes) return '.'
  const dir = makeScratch('pocket-duration')
  for (const name of ['desktop', 'native', 'web', 'star.png', 'setup.zip'])
    cpSync(join('build', name), join(dir, 'build', name), { recursive: true })
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'pocket-duration', version: '1.0.0', main: 'build/desktop/main.cjs' }),
  )
  return dir
}
export async function approvePocket(h) {
  for (const candidate of [
    h.getByRole('switch', { name: '允许切屏' }),
    h.getByRole('checkbox', { name: '收发文件', exact: true }),
  ]) {
    await candidate.waitFor()
    if (!(await candidate.isChecked())) await candidate.click()
  }
  await click(h, '允许本次连接')
}
const digest = (data) => createHash('sha256').update(data).digest('hex')
export async function exercisePocket({ h, p, emit, wires, sent, errors, unexpected, apk, output }) {
  const root = resolve('test-results', durationLabel)
  if (existsSync(root)) throw Error('Use a different --label')
  mkdirSync(root, { recursive: true })
  const started = Date.now(),
    until = started + durationMinutes * 60000
  let frames = 0,
    changes = 0,
    pauses = 0,
    restored = 0,
    rejoins = 0,
    groups = 0,
    files = 0,
    bytes = 0,
    chats = 0,
    maxHeap = 0
  const samples = []
  const report = (state, reason = '') => {
    const data = {
      state,
      reason,
      scope:
        'APK site on Chromium, Java WSS/cache and local pairing with a JVM test key, synthetic desktop',
      apk,
      durationMinutes,
      start: new Date(started),
      last: new Date(),
      elapsedSec: Math.round((Date.now() - started) / 1000),
      samples: samples.length,
      frames,
      changes,
      pauses,
      restored,
      rejoins,
      groups,
      files,
      bytes,
      chats,
      maxHeapMiB: maxHeap,
      unexpected: unexpected.length,
      errors: errors.length,
      latest: samples.at(-1),
    }
    writeFileSync(join(root, 'summary.json'), JSON.stringify(data, null, 2))
    return data
  }
  const live = () => h.evaluate(async () => (await window.star.boot()).share.active)
  const screen = async () => {
    await click(p, '画面与声音')
    const field = p.getByLabel('切换显示器')
    const target = (await field.inputValue()) === 'test-1' ? 'test-2' : 'test-1'
    await field.selectOption(target)
    await eventually(async () => (await field.inputValue()) === target, 'switch')
    await click(p, '收起面板')
    changes++
  }
  const pause = async () => {
    await button(h, '暂停').evaluate((el) => el.click())
    await p.getByText('对方已暂停共享').waitFor()
    await delay(800)
    await button(h, '继续').evaluate((el) => el.click())
    await p.getByText('对方已暂停共享').waitFor({ state: 'detached' })
    pauses++
  }
  const restore = async () => {
    const before = await live()
    const [id] = wires.keys(),
      socket = wires.get(id)
    assert.ok(id && socket)
    const n = sent.filter((k) => k === 'resume').length
    socket.close()
    wires.delete(id)
    await socket.finished
    await emit({ type: 'closed', id })
    await eventually(() => sent.filter((k) => k === 'resume').length > n, 'JVM socket resume', 19000)
    await eventually(async () => {
      const info = await live()
      return info?.id === before.id && !info.recoveringUntil
    }, 'restore original session')
    await waitMedia(p, 6)
    restored++
  }
  const rejoin = async () => {
    const before = await live()
    await button(h, '结束会话').evaluate((el) => el.click())
    const active = p.getByRole('switch', { name: '使用已保存的配对' })
    await active.waitFor()
    assert.equal(await active.isChecked(), true)
    await click(p, '仅观看')
    await click(p, '申请连接')
    await h.getByText(/配对时名称/).waitFor()
    assert.ok(!(await live()))
    assert.ok(!(await p.locator('video').count()))
    await approvePocket(h)
    await waitMedia(p, 6)
    const current = await live()
    assert.ok(current.id !== before.id && !current.grants.control)
    rejoins++
  }
  const message = async (n) => {
    const text = '手机联调 ' + n + ' · ✅'
    await click(p, '聊天与剪贴板')
    await p.getByLabel('发送消息').fill(text)
    await click(p, '发送')
    if (!(await h.locator('.panel-chat').count()))
      await button(h, '聊天与剪贴板').evaluate((el) => el.click())
    await h.getByText(text, { exact: true }).waitFor()
    await click(p, '收起面板')
    chats++
  }
  const group = async (n) => {
    if (!(await h.locator('.panel-files').count()))
      await button(h, '文件传输').evaluate((el) => el.click())
    await click(p, '文件传输')
    const items = [
      { name: '图纸 ' + n + '.bin', buffer: randomBytes(262145 + n) },
      { name: '记录 ' + n + '.txt', buffer: Buffer.from('🌐 文件校验 ' + n) },
    ]
    for (const item of items) {
      await h
        .locator('.file-tools input[type=file]')
        .setInputFiles({ ...item, mimeType: 'application/octet-stream' })
      await p.getByText(item.name, { exact: true }).waitFor()
    }
    await click(p, '批量接收 · 2 项待选')
    const modal = p.getByRole('dialog', { name: '批量接收' })
    await click(modal, '全选可接收项')
    if (!groups) await screenshot(p, durationLabel + '-batch')
    await click(modal, '确认暂存')
    for (const item of items) {
      const row = p.locator('.transfer-card').filter({ hasText: item.name })
      await button(row, '校验通过').waitFor()
      await click(row, '保存到设备')
      await button(row, '再次保存').waitFor()
      const received = output()
      assert.equal(received.name, item.name)
      assert.equal(digest(received.bytes), digest(item.buffer))
      files++
      bytes += received.bytes.length
    }
    await p.locator('.web-inbox').click()
    await click(p, '清空暂存')
    await click(p, '确认移除')
    await p.locator('.web-inbox').waitFor({ state: 'detached' })
    await click(p, '收起面板')
    groups++
  }
  const read = () =>
    p.evaluate(() => {
      const v = document.querySelector('video')
      return {
        frames: v?.getVideoPlaybackQuality().totalVideoFrames || 0,
        width: v?.videoWidth,
        height: v?.videoHeight,
        heap: Math.round((performance.memory?.usedJSHeapSize || 0) / 1048576),
        status: document.querySelector('.session-head')?.textContent.includes('仅观看') || false,
      }
    })
  try {
    report('running')
    let n = 0
    while (Date.now() < until) {
      const quick = durationMinutes <= 3
      const every = (step, first) => n === first || (!quick && n > first && (n - first) % step === 0)
      if (every(21, 4)) await rejoin()
      if (every(5, 1)) await screen()
      if (every(13, 2)) await pause()
      if (every(10, 3)) await restore()
      if (every(11, 1)) await message(n)
      if (every(14, 0)) await group(n)
      if (n % 8 === 2) await p.setViewportSize({ width: 855, height: 395 })
      if (n % 8 === 4) await p.setViewportSize({ width: 390, height: 850 })
      await waitMedia(p, 4)
      const before = await read()
      await delay(Math.max(400, Math.min(quick ? 1800 : 20000, until - Date.now())))
      const after = await read()
      await eventually(
        async () => {
          const next = await read()
          return next.status && next.frames > before.frames && next.width > 0
        },
        'decoded mobile content',
        12000,
      )
      const current = await read()
      const advanced = Math.max(0, current.frames - before.frames)
      assert.ok(advanced > 0)
      assert.ok(!errors.length && !unexpected.length)
      frames += advanced
      maxHeap = Math.max(maxHeap, after.heap)
      const sample = {
        at: new Date(),
        n,
        advanced,
        width: current.width,
        height: current.height,
        heap: after.heap,
      }
      samples.push(sample)
      appendFileSync(join(root, 'samples.ndjson'), JSON.stringify(sample) + '\n')
      report('running')
      if (n % 9 === 0) console.log(sample)
      n++
    }
    await p.setViewportSize({ width: 390, height: 850 })
    console.log(report('passed'))
    return rejoins
  } catch (e) {
    report('failed', String(e.message).slice(0, 150))
    throw e
  }
}
