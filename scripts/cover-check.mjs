import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop, click, button, startServer, waitMedia, screenshot } from './harness.mjs'
import { openBrowser, collect, eventually } from './browser.mjs'
const errors = []
const host = await desktop('cover', errors),
  h = host.page
const browser = await openBrowser()
const viewer = await browser.newPage({
  ignoreHTTPSErrors: true,
  viewport: { width: 1096, height: 740 },
})
collect(viewer, 'cover-peer', errors)
viewer.setDefaultTimeout(13000)
const elapsed = process.argv.includes('--timer')
const state = () =>
  h.evaluate(async () => {
    const s = (await window.star.boot()).share
    return { mode: s.layer, active: !!s.active, paused: s.active?.paused }
  })
const getPane = () =>
  host.instance.windows().find((w) => !w.isClosed() && w.url().endsWith('/layer.html'))
try {
  await viewer.goto(await startServer(h))
  await click(viewer, '申请连接')
  await click(h, '允许本次连接')
  await waitMedia(viewer, 15)
  await assert.rejects(
    h.evaluate(async () =>
      window.star.layer((await window.star.boot()).share.active.id, 'sea', {
        note: 's'.repeat(49),
        minutes: 1,
      }),
    ),
    /本机留言/,
  )
  await h.getByLabel('遮挡样式').selectOption('sea')
  await h.getByText('自定义提示与时长').click()
  const note = '远程会议中 · 请稍候'
  await h.getByLabel('本机留言').fill(note)
  await h.getByLabel('自动恢复显示').selectOption('1')
  const start = Date.now()
  await click(h, '遮挡本机屏幕')
  await eventually(async () => (await state()).mode === 'sea' && !!getPane(), 'status cover')
  const pane = getPane()
  await pane.locator('#note').waitFor()
  assert.equal(await pane.locator('#note').innerText(), note)
  assert.equal(await pane.locator('h1').innerText(), '本机屏幕已遮挡')
  assert.ok((await pane.locator('footer').innerText()).includes('F12'))
  assert.ok(await pane.locator('#timer').isVisible())
  assert.ok(!(await pane.evaluate(() => !!window.star)))
  assert.equal(
    await host.instance.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((w) => w.isVisible()),
    ),
    false,
  )
  assert.equal((await viewer.locator('body').innerText()).includes(note), false)
  const first = await pane.locator('#timer').innerText()
  await delay(1550)
  assert.notEqual(first, await pane.locator('#timer').innerText())
  await screenshot(pane, 'custom-cover')
  if (elapsed) {
    console.log('Verifying one real minute', new Date())
    await eventually(
      async () => (await state()).mode === 'off',
      'one minute automatic restoration',
      68000,
    )
  } else await click(h, '恢复本机显示')
  await eventually(() => pane.isClosed(), 'cover closed')
  const duration = Date.now() - start
  if (elapsed) assert.ok(duration >= 59500 && duration < 68000)
  assert.deepEqual(await state(), { mode: 'off', active: true, paused: false })
  await waitMedia(viewer)
  await h.getByLabel('遮挡样式').selectOption('violet')
  if (!(await h.getByLabel('本机留言').isVisible())) await h.getByText('自定义提示与时长').click()
  const literal = '<i>仅显示纯文字</i>'
  await h.getByLabel('本机留言').fill(literal)
  await click(h, '遮挡本机屏幕')
  await eventually(async () => (await state()).mode === 'violet' && !!getPane(), 'custom status')
  await getPane().locator('#note').waitFor()
  assert.equal(await getPane().locator('#note').innerText(), literal)
  assert.equal(await getPane().locator('#note i').count(), 0)
  await button(h, '暂停').evaluate((el) => el.click())
  await eventually(() => !getPane(), 'removed on pause')
  assert.deepEqual(await state(), { mode: 'off', active: true, paused: true })
  assert.deepEqual(errors, [])
  const result = {
    at: new Date(),
    state: 'passed',
    countdown: true,
    localOnly: true,
    bridge: false,
    simulationOnly: true,
    sessionContinued: true,
    earlyClose: true,
    literalText: true,
    autoRestore: elapsed,
    durationMs: duration,
  }
  writeFileSync(
    'test-results/' + (elapsed ? 'cover-duration' : 'cover') + '.json',
    JSON.stringify(result, null, 2),
  )
  console.log(result)
} catch (e) {
  await screenshot(h, 'cover-error').catch(() => {})
  console.log(await state().catch(() => {}))
  throw e
} finally {
  await browser.close()
  await host.close()
}
