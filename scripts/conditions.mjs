import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { click, screenshot } from './harness.mjs'

// The fixture delays encrypted UDP datagrams on its own loopback listener only.
// Both WebRTC endpoints provide the unmodified statistics reported by Chromium.
export async function exerciseConditions({ fixture, page, host, errors, proxy }) {
  const start = Date.now(),
    rows = [],
    events = []
  async function apply(mode) {
    const stop = AbortSignal.timeout(4000)
    const result = once(fixture.stdout, 'data', { signal: stop })
    fixture.stdin.write(mode + '\n')
    const data = JSON.parse(String((await result)[0]))
    assert.equal(data.overflow, 0)
    events.push({ at: Date.now() - start, mode, ...data, label: mode })
    console.log('network', mode, data.total, 'packets', data.lost, 'discarded')
    return data
  }
  function report(state, message) {
    const last = events.at(-1) || {}
    const slow = rows
      .filter((r) => r.mode === 'distance')
      .map((r) => r.ping)
      .filter((n) => n > 0)
      .sort((a, b) => a - b)
    const summary = {
      state,
      message,
      start: new Date(start),
      at: new Date(),
      proxy,
      scope: 'loopback-only relay to relay, no changes to WebRTC statistics',
      samples: rows.length,
      datagrams: last.total,
      delayed: last.delayed,
      discarded: last.lost,
      decoded: rows.at(-1)?.frames,
      baseline: rows[0]?.cap,
      protected: rows.find((r) => r.cap < 16)?.cap,
      medianSlowPing: slow[Math.floor(slow.length / 2)],
      restored: rows.at(-1)?.cap,
      events,
      rows,
    }
    writeFileSync('test-results/conditions.json', JSON.stringify(summary, null, 2))
  }
  async function sample(mode) {
    const [current, encoder] = await Promise.all([
      page.evaluate(async () => {
        const stats = [...(await window.connection.getStats())].map((entry) => entry[1])
        const video = stats.find((s) => s.type === 'inbound-rtp' && s.kind === 'video')
        const alert = document.querySelector('[data-protection]')
        return {
          frames: video.framesDecoded,
          width: video.frameWidth,
          height: video.frameHeight,
          lost: video.packetsLost,
          packets: video.packetsReceived,
          jitter: Math.round(video.jitter * 1000),
          nacks: video.nackCount || 0,
          rtx: video.retransmittedPacketsReceived || 0,
          freezes: video.freezeCount || 0,
          dropped: video.framesDropped,
          ping: parseInt(document.querySelector('.stats-link').innerText, 10),
          protection: alert?.innerText || '',
          reason: alert?.dataset.protection || '',
        }
      }),
      host.evaluate(() => {
        const v = window.senderConnection.getSenders().find((v) => v.track?.kind === 'video')
        const p = v.getParameters().encodings[0]
        return { cap: p.maxBitrate / 1e6, fps: p.maxFramerate }
      }),
    ])
    assert.deepEqual(errors, [])
    const last = rows.at(-1) || current
    const row = {
      mode,
      ms: Date.now() - start,
      ...current,
      ...encoder,
      newLoss: current.lost - last.lost,
      newPackets: current.packets - last.packets,
      newFrames: current.frames - last.frames,
    }
    rows.push(row)
    console.log(
      'sample',
      mode,
      row.ping + 'ms',
      row.newFrames,
      'frames',
      row.newLoss,
      'missing',
      row.newPackets,
      'received',
      row.cap + 'Mbps',
    )
    report('running')
    return row
  }
  async function series(mode, seconds, until = () => false) {
    const deadline = Date.now() + seconds * 1000
    do {
      await delay(1000)
      const r = await sample(mode)
      if (until(r)) return r
    } while (Date.now() < deadline)
  }
  try {
    await click(page, '画面与声音')
    await apply('clean')
    await series('clean', 4)
    assert.equal(rows.at(-1).cap, 16)
    await apply('distance')
    await series('distance', 10)
    const stable = rows.filter((r) => r.mode === 'distance')
    assert.ok(
      stable.filter((r) => r.ping >= 75).length >= 6,
      'round trip should include both directions',
    )
    assert.ok(
      stable.every((r) => r.cap === 16),
      'stable latency must not reduce the target',
    )
    const before = await apply('loss')
    // Check the guard's actual reason and match the visible rate to the
    // negotiated sender settings. The help sentence can change independently.
    const reduced = await series(
      'loss',
      27,
      (r) =>
        r.reason === 'network' &&
        r.cap < 16 &&
        r.protection.includes(r.cap + ' Mbps') &&
        r.protection.includes(r.fps + ' FPS'),
    )
    const after = await apply('clean')
    assert.ok(after.lost > before.lost + 15, 'TURN packets need to have actually been dropped')
    assert.equal(reduced?.cap, 11, 'waited for the sender to follow the protective cap')
    assert.equal(reduced?.fps, 45)
    await screenshot(page, 'protection-conditions')
    const restored = await series('recovery', 68, (r) => r.cap === 16 && !r.reason && !r.protection)
    assert.equal(restored?.fps, 60)
    assert.ok(restored.frames > reduced.frames + 75)
    assert.ok(restored.ms - reduced.ms > 21000, 'avoid oscillation')
    await apply('read')
    await click(page, '收起面板')
    assert.deepEqual(errors, [])
    report('passed')
  } catch (e) {
    report('failed', String(e).slice(0, 200))
    await screenshot(page, 'conditions-error').catch(() => {})
    throw e
  }
}
