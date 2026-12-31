import { makeScratch } from './scratch.mjs'
import { writeFileSync, appendFileSync, mkdirSync, cpSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop, button, click, invitation, startServer, waitMedia, screenshot } from './harness.mjs'
import { openBrowser, collect, eventually } from './browser.mjs'

const extended = process.argv.includes('--extended')
const minutes = Number(process.argv[2] || 2)
const label = process.argv[3] || 'soak'
if (!/^[\w-]+$/.test(label) || !Number.isFinite(minutes) || minutes <= 0 || minutes > 720)
  throw Error('Invalid run')
const dir = resolve('test-results', label)
mkdirSync(dir, { recursive: true })
const temp = makeScratch('run')
for (const path of ['desktop', 'native', 'web', 'star.png'])
  cpSync(join('build', path), join(temp, 'build', path), { recursive: true })
writeFileSync(
  join(temp, 'package.json'),
  JSON.stringify({ name: 'starferry-soak', version: '1.0.0', main: 'build/desktop/main.cjs' }),
)
const errors = []
const host = await desktop('soak-host', errors, undefined, temp)
const h = host.page
const browser = await openBrowser(['--enable-precise-memory-info'])
const context = await browser.newContext({
  ignoreHTTPSErrors: true,
  viewport: { width: 1100, height: 710 },
})
const viewer = await context.newPage()
collect(viewer, 'soak-viewer', errors)
if (extended)
  await viewer.addInitScript(() => {
    window.attempts = 0
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args)
        window.latestSocket = this
        window.attempts++
        if (window.interruptOnce) super.addEventListener('open', () => this.close())
      }
      send(data) {
        if (!window.interruptOnce) super.send(data)
      }
    }
  })
let reconnects = 0,
  traffic = 0,
  pauses = 0,
  changes = 0,
  restored = 0,
  regions = 0,
  regionBytes = 0,
  chats = 0,
  transfers = 0
const rows = []
const started = Date.now(),
  deadline = started + minutes * 60_000
const json = (value) => JSON.stringify(value, null, 2)
const summary = (state, reason = '') => {
  const values = rows
    .map((v) => v.latency)
    .filter((v) => v >= 0)
    .sort((a, b) => a - b)
  const pct = (p) => values[Math.min(values.length - 1, Math.floor(values.length * p))] || 0
  const total = rows.reduce((s, v) => s + v.advanced, 0)
  const res = {
    label,
    state,
    reason,
    minutes,
    start: new Date(started),
    last: new Date(),
    elapsedSec: Math.round((Date.now() - started) / 1000),
    samples: rows.length,
    frames: total,
    p50: pct(0.5),
    p95: pct(0.95),
    max: pct(1),
    reconnects,
    traffic,
    pauses,
    changes,
    extended,
    restored,
    regions,
    regionBytes,
    chats,
    transfers,
    errors,
    latest: rows.at(-1),
  }
  writeFileSync(join(dir, 'summary.json'), json(res))
  return res
}
async function connect() {
  await viewer.goto('about:blank')
  await viewer.goto(await invitation(h))
  await click(viewer, '申请连接')
  for (const key of ['允许切屏', '收发文件', '交换剪贴板', ...(extended ? ['截图与录制'] : [])]) {
    const ctl =
      key === '允许切屏' ? h.getByRole('switch', { name: key }) : h.getByRole('checkbox', { name: key })
    await ctl.waitFor()
    await ctl.evaluate((el) => el.click())
  }
  await button(h, '允许本次连接').evaluate((el) => el.click())
  await waitMedia(viewer)
  await viewer.waitForFunction(
    () => document.querySelector('.stats-link')?.innerText.includes('ms'),
    null,
    { timeout: 20000 },
  )
}
async function files(idx) {
  if (!(await viewer.locator('.panel-files').count())) await click(viewer, '文件传输')
  const name = 'round-' + idx + '.dat'
  const bytes = Buffer.alloc(512 * 1024 + idx, idx % 241)
  await viewer
    .locator('input[type=file]')
    .setInputFiles({ name, mimeType: 'application/octet-stream', buffer: bytes })
  await button(h, '接收').evaluate((el) => el.click())
  await viewer.locator('.transfer-card').first().getByText('校验通过').waitFor({ timeout: 15000 })
  const got = readFileSync(join(host.dir, name))
  assert.equal(
    createHash('sha256').update(got).digest('hex'),
    createHash('sha256').update(bytes).digest('hex'),
  )
  traffic += got.length
  transfers++
  await click(viewer, '收起面板')
}
async function switchScreen() {
  await click(viewer, '画面与声音')
  const select = viewer.getByLabel('切换显示器')
  const next = (await select.inputValue()) === 'test-1' ? 'test-2' : 'test-1'
  await select.selectOption(next)
  await viewer.waitForFunction(
    (id) => document.querySelector('select[aria-label="切换显示器"]')?.value === id,
    next,
  )
  await click(viewer, '收起面板')
  changes++
}
async function pause() {
  await button(h, '暂停').evaluate((el) => el.click())
  await viewer.getByText('对方已暂停共享').waitFor()
  await delay(1000)
  await button(h, '继续').evaluate((el) => el.click())
  await viewer.getByText('对方已暂停共享').waitFor({ state: 'detached' })
  pauses++
}
async function message(idx) {
  await click(viewer, '聊天与剪贴板')
  const text = '会话探测 ' + idx
  await viewer.getByLabel('发送消息').fill(text)
  await click(viewer, '发送')
  if (!(await h.locator('.panel-chat').count()))
    await button(h, '聊天与剪贴板').evaluate((el) => el.click())
  await h.getByText(text, { exact: true }).waitFor()
  chats++
  await click(viewer, '收起面板')
}
async function restore() {
  const before = await h.evaluate(async () => (await window.star.boot()).share.active.id)
  const attempts = await viewer.evaluate(() => {
    window.interruptOnce = true
    window.latestSocket.close()
    return window.attempts
  })
  await h.getByText('正在恢复原会话').waitFor({ timeout: 8500 })
  await viewer.waitForFunction((n) => window.attempts >= n + 2, attempts, { timeout: 11000 })
  await viewer.evaluate(() => {
    window.interruptOnce = false
  })
  await viewer.getByText('正在恢复原会话').waitFor({ state: 'detached', timeout: 14000 })
  await h.getByText('正在恢复原会话').waitFor({ state: 'detached', timeout: 14000 })
  await waitMedia(viewer, 5)
  const after = await h.evaluate(async () => (await window.star.boot()).share.active)
  assert.equal(after.id, before)
  assert.equal(after.grants.record, true)
  restored++
}
async function region() {
  const selected = await h.evaluate(async () => (await window.star.boot()).share.active.selected)
  const [width, height] = selected === 'test-1' ? [640, 360] : [720, 450]
  await viewer.waitForFunction(
    (ratio) => {
      const v = document.querySelector('.video-frame video')
      return v?.videoHeight && Math.abs(v.videoWidth / v.videoHeight - ratio) < 0.02
    },
    width / height,
    { timeout: 15000 },
  )
  await click(viewer, '会话工具')
  await click(viewer, '截取指定区域')
  await click(viewer, '获取选区原图')
  const preview = viewer.getByAltText('采集端 PNG 预览')
  await preview.waitFor({ timeout: 20000 })
  const [w, t] = await preview.evaluate(async (img) => {
    await img.decode()
    return [img.naturalWidth, img.naturalHeight]
  })
  assert.deepEqual([w, t], [width, height])
  const [download] = await Promise.all([viewer.waitForEvent('download'), click(viewer, '保存原图')])
  const data = readFileSync(await download.path())
  assert.deepEqual([data.readUInt32BE(16), data.readUInt32BE(20)], [width, height])
  assert.ok(data.length > 3000)
  regionBytes += data.length
  regions++
  await download.delete()
  await click(viewer, '丢弃')
  await preview.waitFor({ state: 'detached' })
  await click(viewer, '收起面板')
}
async function sample(previous) {
  const data = await viewer.evaluate(() => {
    const v = document.querySelector('video')
    return {
      latency: parseInt(document.querySelector('.stats-link')?.innerText || '-1', 10),
      frames: v?.getVideoPlaybackQuality()?.totalVideoFrames || 0,
      width: v?.videoWidth || 0,
      height: v?.videoHeight || 0,
      clock: v?.currentTime || 0,
      heap: Math.round((performance.memory?.usedJSHeapSize || 0) / 1048576),
      state: document.querySelector('.stage-message')?.innerText || 'ready',
    }
  })
  const processMiB = await host.instance.evaluate(({ app }) => {
    const all = app.getAppMetrics()
    return Math.round(all.reduce((s, v) => s + v.memory.workingSetSize, 0) / 1024)
  })
  assert.equal(data.state, 'ready')
  assert.ok(
    data.frames > previous && data.width > 0 && data.height > 0,
    'frame stream stalled ' + JSON.stringify(data),
  )
  const row = {
    ts: new Date(),
    ...data,
    advanced: data.frames - previous,
    hostWorkingSetMiB: processMiB,
  }
  rows.push(row)
  appendFileSync(join(dir, 'measurements.jsonl'), JSON.stringify(row) + '\n')
  summary('running')
  if (rows.length % 12 === 1) console.log(JSON.stringify(row))
  return data.frames
}
try {
  await startServer(h)
  await connect()
  let prior = 0,
    i = 0
  do {
    i++
    if (i % 3 === 1) await switchScreen()
    if (i % 7 === 1) await message(i)
    if (i % 9 === 1) await files(i)
    if (i % 13 === 1) await pause()
    if (extended && i % 19 === 1) await region()
    if (extended && i % 17 === 1) await restore()
    if (i % 24 === 0) {
      await viewer.context().setOffline(true)
      await delay(1000)
      await viewer.context().setOffline(false)
      await viewer.goto('about:blank')
      await button(h, '复制邀请链接').waitFor({ timeout: 35000 })
      await connect()
      prior = 0
      reconnects++
    }
    if (i % 2 === 0) await viewer.keyboard.press('Space')
    await viewer.mouse.move(160 + ((i * 193) % 670), 160 + ((i * 97) % 300))
    await delay(Math.max(2200, Math.min(15000, deadline - Date.now())))
    prior = await sample(prior)
    assert.deepEqual(errors, [])
  } while (Date.now() < deadline)
  await click(viewer, '结束会话')
  await button(h, '复制邀请链接').waitFor({ timeout: 15000 })
  await button(h, '关闭共享').evaluate((el) => el.click())
  await button(h, '开启共享').waitFor()
  await eventually(
    () => h.evaluate(async () => (await window.star.boot()).share.status === 'off'),
    'shutdown',
  )
  console.log(json(summary('passed')))
} catch (e) {
  console.error(String(e))
  console.error(json(summary('failed', String(e).slice(0, 600))))
  await screenshot(viewer, label + '-error').catch(() => {})
  await screenshot(h, label + '-host-error').catch(() => {})
  process.exitCode = 1
} finally {
  await browser.close()
  await host.close()
}
