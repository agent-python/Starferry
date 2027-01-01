import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { mkdirSync, existsSync, writeFileSync, appendFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { eventually } from './browser.mjs'

export const minutes = Number(process.argv.find((a) => a.startsWith('--minutes='))?.slice(10) || 0)
export const label = process.argv.find((a) => a.startsWith('--label='))?.slice(8) || 'private-duration'
assert.ok(Number.isFinite(minutes) && minutes >= 0 && minutes <= 200)
assert.match(label, /^[a-zA-Z0-9_-]{1,45}$/)
const root = resolve('test-results', label)
if (minutes) {
  assert.ok(!existsSync(root), 'Select a fresh duration label')
  mkdirSync(root, { recursive: true })
}
export async function exerciseEmbedded({
  page,
  host,
  tell,
  room,
  wires,
  privateState,
  stage,
  stall,
  errors,
  counters,
  apk,
}) {
  const at = Date.now()
  const deadline = at + 60000 * minutes
  const original = room.active.id
  const samples = []
  const counts = {
    touches: 0,
    suspensions: 0,
    changes: 0,
    background: 0,
    returns: 0,
    nodeChanges: 0,
    maxHeapMiB: 0,
    recoveries: [],
  }
  const log = (state, reason) => {
    const report = {
      state,
      reason,
      scope:
        'Loopback JVM channel, TLS, real APK website, simulated native status and desktop. Route events are synthetic.',
      at: new Date(at),
      last: new Date(),
      elapsedSec: Math.floor((Date.now() - at) / 1000),
      minutes,
      apk,
      samples: samples.length,
      lastSample: samples.at(-1),
      ...counts,
      errors: errors.length,
      counters,
    }
    writeFileSync(resolve(root, 'summary.json'), JSON.stringify(report, null, 2))
    return report
  }
  await page.evaluate(() => {
    const stats = (window.playbackTest = { views: 0, seen: 0, when: 0 })
    const attached = new WeakSet()
    function track() {
      const video = document.querySelector('.stage video')
      if (!video || attached.has(video)) return
      attached.add(video)
      stats.views++
      function frame() {
        stats.seen++
        stats.when = performance.now()
        if (video.isConnected) video.requestVideoFrameCallback(frame)
        else attached.delete(video)
      }
      video.requestVideoFrameCallback(frame)
    }
    track()
    window.longTick = setInterval(track, 400)
  })
  const observer = () =>
    page.evaluate(() => {
      const stats = window.playbackTest
      const v = document.querySelector('.stage video')
      return {
        views: stats.views,
        drawn: stats.seen,
        lastMs: Math.round(performance.now() - stats.when),
        width: v?.videoWidth,
        height: v?.videoHeight,
        active: !!document.querySelector('.stage.interactive'),
        heap: Math.ceil((performance.memory?.usedJSHeapSize || 0) / 1048576),
        rtc: window.createdRtc,
      }
    })
  const ready = async () => {
    await stage.waitFor({ timeout: 12200 })
    await eventually(
      async () => {
        const s = await observer()
        return s.active && s.lastMs < 1600 && s.drawn > 0
      },
      'fresh visible video',
      14500,
    )
    assert.equal(room.active.id, original)
    assert.ok(!room.active.recoveringUntil && !room.active.paused && room.travel)
    assert.equal(wires.size, 1)
  }
  const touch = async () => {
    const before = await host.evaluate(() => window.fixture.state().inputs)
    const rect = await stage.boundingBox()
    assert.ok(rect)
    await page.touchscreen.tap(
      rect.x + rect.width * (0.43 + 0.02 * (counts.touches % 6)),
      rect.y + rect.height * 0.52,
    )
    await eventually(
      () => host.evaluate((n) => window.fixture.state().inputs > n, before),
      'approved touch after route change',
      6400,
    )
    counts.touches++
  }
  const interrupted = async () => {
    const now = Date.now()
    const [[id, wire]] = wires
    stall(1520)
    const restarting = counts.returns % 2 === 0
    if (restarting) await privateState('starting')
    await tell({ type: 'private-route', raw: '0' })
    wire.close()
    wires.delete(id)
    await tell({ type: 'closed', id })
    await eventually(() => room.active?.recoveringUntil, 'suspension', 5000)
    await stage.waitFor({ state: 'detached', timeout: 4000 })
    await delay(610)
    if (restarting) {
      assert.equal(wires.size, 0)
      await privateState('online')
      counts.nodeChanges++
    }
    await tell({ type: 'private-route', raw: counts.returns % 2 ? '41' : '53' })
    await eventually(
      () => room.active?.id === original && !room.active.recoveringUntil,
      'resume approved visit',
      21000,
    )
    stall(0)
    await ready()
    counts.recoveries.push(Date.now() - now)
    counts.returns++
  }
  const cycle = async (i) => {
    switch (i % 6) {
      case 0:
      case 3:
        await tell({ type: 'private-route', raw: counts.changes % 2 ? '53' : '41' })
        counts.changes++
        await delay(500)
        break
      case 1: {
        room.command({ type: 'pause', id: original, paused: true })
        await stage.waitFor({ state: 'detached', timeout: 4000 })
        await delay(600)
        const snap = JSON.stringify(counters)
        await delay(840)
        assert.equal(JSON.stringify(counters), snap, 'Paused host must not transmit screen')
        assert.ok(room.active.paused)
        room.command({ type: 'pause', id: original, paused: false })
        counts.suspensions++
        break
      }
      case 4:
        await tell({ type: 'hidden' })
        await delay(1500)
        await tell({ type: 'visible' })
        counts.background++
        break
      default:
        await interrupted()
    }
    await ready()
    await touch()
  }
  try {
    await ready()
    let next = at + 9000
    const interval = Math.min(47000, Math.max(11000, (deadline - at) / 9))
    let round = 0
    while (Date.now() < deadline) {
      if (Date.now() >= next) {
        await cycle(round++)
        next = Date.now() + interval
      }
      await delay(Math.min(Math.max(next - Date.now(), 50), Math.max(0, deadline - Date.now()), 14000))
      await ready()
      const s = await observer()
      const row = { timeSec: Math.round((Date.now() - at) / 1000), ...s }
      assert.equal(s.rtc, 0)
      assert.equal(errors.length, 0)
      assert.ok(s.width && s.height)
      counts.maxHeapMiB = Math.max(counts.maxHeapMiB, s.heap)
      samples.push(row)
      appendFileSync(resolve(root, 'samples.ndjson'), JSON.stringify(row) + '\n')
      log('running')
    }
    if (minutes >= 2)
      assert.ok(
        counts.returns >= 1 &&
          counts.background &&
          counts.touches >= 4 &&
          counts.suspensions &&
          counts.changes,
      )
    return log('passed')
  } catch (e) {
    log('failed', e.name)
    throw e
  } finally {
    await page.evaluate(() => clearInterval(window.longTick)).catch(() => {})
  }
}
