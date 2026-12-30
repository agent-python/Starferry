import { strict as assert } from 'node:assert'
import { writeFileSync, appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { button, click, screenshot } from './harness.mjs'
import { eventually } from './browser.mjs'

export async function turnDuration({ minutes, label, host, page, errors, proxy }) {
  const dir = resolve('test-results', label),
    h = host.page
  mkdirSync(dir, { recursive: true })
  const rows = []
  let pauses = 0,
    changes = 0,
    chats = 0,
    traffic = 0,
    files = 0,
    refreshed = 0,
    previous = 0,
    credentials
  const start = Date.now(),
    end = start + minutes * 60_000
  function summary(state, reason = '') {
    const sorted = rows.map((r) => r.rtt).sort((a, b) => a - b)
    const data = {
      label,
      state,
      reason,
      minutes,
      start: new Date(start),
      last: new Date(),
      elapsedSec: Math.round((Date.now() - start) / 1000),
      proxy,
      route: 'loopback relay → relay',
      samples: rows.length,
      refreshes: refreshed,
      frames: rows.at(-1)?.frames || 0,
      p95: sorted[Math.floor(0.95 * sorted.length)] || 0,
      pauses,
      changes,
      chats,
      files,
      traffic,
      errors,
      latest: rows.at(-1),
    }
    writeFileSync(join(dir, 'summary.json'), JSON.stringify(data, null, 2))
    return data
  }
  async function fileOne(i) {
    await click(page, '文件传输')
    const name = 'relay-' + i + '.dat'
    const buffer = Buffer.alloc(768 * 1024 + i, i % 251)
    await page
      .locator('input[type=file]')
      .first()
      .setInputFiles({ name, mimeType: 'application/octet-stream', buffer })
    await button(h, '接收').evaluate((el) => el.click())
    await page.locator('.transfer-card').first().getByText('校验通过').waitFor({ timeout: 20000 })
    const result = readFileSync(join(host.dir, name))
    const digest = (b) => createHash('sha256').update(b).digest('hex')
    assert.equal(digest(result), digest(buffer))
    files++
    traffic += result.length
    await click(page, '收起面板')
  }
  async function sendMessage(i) {
    await click(page, '聊天与剪贴板')
    const text = '中继链路检查 ' + i
    await page.getByLabel('发送消息').fill(text)
    await click(page, '发送')
    if (!(await h.locator('.panel-chat').count()))
      await button(h, '聊天与剪贴板').evaluate((el) => el.click())
    await h.getByText(text, { exact: true }).waitFor()
    await click(page, '收起面板')
    chats++
  }
  async function switchDisplay() {
    await click(page, '画面与声音')
    const select = page.getByLabel('切换显示器')
    const target = (await select.inputValue()) === 'test-1' ? 'test-2' : 'test-1'
    await select.selectOption(target)
    await page.waitForFunction(
      (id) => document.querySelector('select[aria-label="切换显示器"]')?.value === id,
      target,
    )
    await click(page, '收起面板')
    changes++
  }
  async function pause() {
    await button(h, '暂停').evaluate((el) => el.click())
    await page.getByText('对方已暂停共享').waitFor()
    await delay(900)
    await button(h, '继续').evaluate((el) => el.click())
    await page.getByText('对方已暂停共享').waitFor({ state: 'detached' })
    pauses++
  }
  async function sample() {
    const user = await h.evaluate(async () => (await window.star.boot()).share.active?.ice[0]?.username)
    assert.ok(user, 'Missing TURN credentials')
    await eventually(
      () =>
        page.evaluate(
          (u) => window.connection.getConfiguration().iceServers?.[0]?.username === u,
          user,
        ),
      'ICE credential update',
      10000,
    )
    if (credentials !== undefined && credentials !== user) refreshed++
    credentials = user
    const data = await page.evaluate(async () => {
      const pc = window.connection
      const stats = await pc.getStats()
      const transport = [...stats.values()].find(
        (s) => s.type === 'transport' && s.selectedCandidatePairId,
      )
      const pair = stats.get(transport?.selectedCandidatePairId)
      const path = pair
        ? [
            stats.get(pair.localCandidateId)?.candidateType,
            stats.get(pair.remoteCandidateId)?.candidateType,
          ]
        : []
      const video = document.querySelector('video')
      return {
        path,
        state: pc.connectionState,
        frames: video?.getVideoPlaybackQuality().totalVideoFrames || 0,
        size: [video?.videoWidth, video?.videoHeight],
        rtt: Math.round((pair?.currentRoundTripTime || 0) * 1000),
        received: pair?.bytesReceived || 0,
        heap: Math.round((performance.memory?.usedJSHeapSize || 0) / 1048576),
      }
    })
    assert.deepEqual(data.path, ['relay', 'relay'])
    assert.equal(data.state, 'connected')
    assert.ok(data.frames > previous && data.size.every((s) => s > 0), 'No frames decoded')
    const row = { at: new Date(), ...data, advanced: data.frames - previous, refresh: refreshed }
    rows.push(row)
    previous = data.frames
    appendFileSync(join(dir, 'measurements.jsonl'), JSON.stringify(row) + '\n')
    summary('running')
    if (rows.length % 10 === 1) console.log(JSON.stringify(row))
  }
  try {
    await click(page, '收起面板')
    await sample()
    let i = 0
    do {
      i++
      if (i % 5 === 1) await switchDisplay()
      if (i % 7 === 1) await sendMessage(i)
      if (i % 11 === 1) await fileOne(i)
      if (i % 15 === 1) await pause()
      await page.mouse.move(90 + ((i * 135) % 760), 110 + ((i * 193) % 360))
      if (i % 3 === 1) await page.keyboard.press('KeyR')
      await delay(Math.max(2400, Math.min(20000, end - Date.now())))
      await sample()
      assert.deepEqual(errors, [])
    } while (Date.now() < end)
    assert.ok(
      refreshed >= Math.floor(Math.max(0, minutes - 0.25) / 45),
      'Credentials did not refresh at expected intervals',
    )
    return summary('passed')
  } catch (error) {
    summary('failed', String(error).slice(0, 480))
    await screenshot(page, label + '-failure').catch(() => {})
    throw error
  }
}
