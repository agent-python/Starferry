import { strict as assert } from 'node:assert'
import { writeFileSync, readFileSync } from 'node:fs'
import { desktop, startServer, click, screenshot, waitMedia } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'
const errors = []
const host = await desktop('stats', errors),
  h = host.page
const browser = await openBrowser()
const p = await browser.newPage({
  ignoreHTTPSErrors: true,
  viewport: { width: 1220, height: 780 },
  acceptDownloads: true,
})
p.setDefaultTimeout(14500)
collect(p, 'stats-viewer', errors)
try {
  const url = await startServer(h)
  await p.goto(url)
  await p.getByPlaceholder('输入用于本机确认的名称').fill('仅存在于会话的名称')
  await click(p, '申请连接')
  await click(h, '允许本次连接')
  await waitMedia(p, 20)
  await p.locator('.stats-link').click()
  await p.getByText('近期链路平稳').waitFor()
  await screenshot(p, 'diagnostics')
  for (const [tab, name] of [
    ['画面耗时', '采集至预计显示'],
    ['接收端', '收帧至预计显示'],
  ]) {
    await click(p, tab)
    await p.getByLabel('最近四十秒' + name).waitFor()
    await p.waitForFunction(() =>
      document.querySelector('.meter svg path[stroke-width="2"]')?.getAttribute('d')?.includes('L'),
    )
    await p.waitForFunction(() =>
      /\d+.*ms/.test(document.querySelector('.meter strong')?.textContent || ''),
    )
    if (tab === '画面耗时') await screenshot(p, 'frame-timing')
  }
  const file = p.waitForEvent('download')
  await click(p, '导出诊断报告')
  const download = await file
  const path = await download.path()
  const raw = readFileSync(path, 'utf8')
  const data = JSON.parse(raw)
  const state = await h.evaluate(() => window.star.boot())
  for (const sensitive of [
    '127.0.0.1',
    '仅存在于会话的名称',
    state.id,
    state.settings.name,
    state.share.active.id,
    new URLSearchParams(new URL(url).hash.slice(1)).get('key'),
  ]) {
    assert.ok(sensitive && !raw.includes(sensitive))
  }
  assert.ok(
    data.samples.some((s) => s.frames > 0 && s.processing != null && s.buffer != null && s.fps > 0),
  )
  assert.ok(data.samples.length >= 5)
  assert.ok(
    data.samples.some((s) => s.captureToDisplay > 0 && s.receiveToDisplay > 0 && s.timedFrames >= 2),
  )
  assert.ok(
    data.summary.medianCaptureMs > 0 && data.summary.p95CaptureMs >= data.summary.medianCaptureMs,
  )
  assert.ok(!/rtpTimestamp|captureTime"|receiveTime"|expectedDisplayTime/.test(raw))
  await click(p, '结束会话')
  assert.deepEqual(errors, [])
  const result = {
    at: new Date().toISOString(),
    state: 'passed',
    samples: data.samples.length,
    summary: data.summary,
    redacted: true,
    last: data.samples.at(-1),
  }
  writeFileSync('test-results/diagnostics.json', JSON.stringify(result, null, 2))
  console.log(result)
} catch (e) {
  await screenshot(p, 'diagnostic-error').catch(() => {})
  throw e
} finally {
  await browser.close()
  await host.close()
}
