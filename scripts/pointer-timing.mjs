import { strict as assert } from 'node:assert'
import { button } from './harness.mjs'

// A synthetic touch sweep uses consecutive coordinates as a small sequence.
// The test source writes the last received index as black/white blocks. Only
// the local test page is sampled. Both clocks below run in the same viewer.
export async function measurePointer(page, host) {
  await button(page, '鼠标左键').waitFor()
  const before = await host.evaluate(() => window.fixture.pointerSamples())
  const measured = await page.evaluate(async () => {
    const surface = document.querySelector('.stage.interactive .video-frame')
    const dot = document.querySelector('.aim-point')
    const v = document.querySelector('.stage video')
    const box = surface.getBoundingClientRect()
    const c = document.createElement('canvas')
    c.width = 320
    c.height = 1
    const ctx = c.getContext('2d', { willReadFrequently: true })
    const move = (kind, index) => {
      const x = (128 + 3 * index) / 1024
      const y = 0.48 + Math.sin(index * 0.065) * 0.22
      const clientX = box.left + x * box.width,
        clientY = box.top + y * box.height
      surface.dispatchEvent(
        new PointerEvent(kind, {
          pointerId: 88,
          pointerType: 'touch',
          isPrimary: true,
          bubbles: true,
          cancelable: true,
          buttons: kind === 'pointerup' ? 0 : 1,
          button: kind === 'pointermove' ? -1 : 0,
          clientX,
          clientY,
        }),
      )
      return { x: x * box.width, y: y * box.height }
    }
    const at = [],
      local = [],
      lag = [],
      intervals = [],
      gap = [],
      seen = []
    let finished = false,
      read = 0,
      last = 0,
      lastVideo = 0,
      callback
    const sample = (ts, frame) => {
      if (finished) return
      const now = performance.now()
      if (lastVideo) intervals.push(now - lastVideo)
      lastVideo = now
      ctx.drawImage(v, 0, (v.videoHeight * 32) / 720, (v.videoWidth * 320) / 1280, 2, 0, 0, 320, 1)
      const row = ctx.getImageData(0, 0, 320, 1).data
      const white = (i) => row[(i * 32 + 16) * 4] > 150
      if (white(0) && !white(9)) {
        let index = 0
        for (let i = 1; i <= 8; i++) if (white(i)) index |= 1 << (i - 1)
        if (index > read && index < at.length && at[index] != null) {
          const visible = Math.max(now, frame.expectedDisplayTime)
          lag.push(visible - at[index])
          if (last) gap.push(visible - last)
          seen.push(index)
          last = visible
          read = index
        }
      }
      callback = v.requestVideoFrameCallback(sample)
    }
    callback = v.requestVideoFrameCallback(sample)
    const raf = () => new Promise((r) => requestAnimationFrame(r))
    const paired = { decoded: [], video: [] }
    const previous = { decoded: 0, video: 0 }
    function scan(kind, source) {
      if (!source) return
      const width = source.videoWidth ?? source.width,
        height = source.videoHeight ?? source.height
      if (!width || !height) return
      ctx.drawImage(source, 0, (height * 32) / 720, (width * 320) / 1280, 2, 0, 0, 320, 1)
      const data = ctx.getImageData(0, 0, 320, 1).data
      const bit = (i) => data[(i * 32 + 16) * 4] > 150
      if (!bit(0) || bit(9)) return
      let number = 0
      for (let i = 1; i <= 8; i++) if (bit(i)) number |= 1 << (i - 1)
      if (number > previous[kind] && at[number]) {
        paired[kind].push(performance.now() - at[number])
        previous[kind] = number
      }
    }
    const sensor = () => {
      if (finished) return
      scan('decoded', window.lastOutput)
      scan('video', v)
      requestAnimationFrame(sensor)
    }
    requestAnimationFrame(sensor)
    const start = performance.now()
    move('pointerdown', 0)
    for (let i = 1; i <= 216; i++) {
      await raf()
      at[i] = performance.now()
      const point = move('pointermove', i)
      if (dot.hidden) continue
      const transform = new DOMMatrixReadOnly(dot.style.transform)
      const dist = Math.hypot(point.x - transform.m41, point.y - transform.m42)
      if (dist < 1.1) local.push(performance.now() - at[i])
    }
    move('pointerup', 216)
    const stop = performance.now()
    await new Promise((r) => setTimeout(r, 600))
    finished = true
    v.cancelVideoFrameCallback(callback)
    const quantile = (values, p) =>
      Math.round([...values].sort((a, b) => a - b)[Math.floor((values.length - 1) * p)] * 10) / 10
    const stats = (values) => ({
      samples: values.length,
      median: quantile(values, 0.5),
      p95: quantile(values, 0.95),
    })
    return {
      events: 216,
      spanMs: Math.round(stop - start),
      sourceWidth: v.videoWidth,
      sourceHeight: v.videoHeight,
      localUpdateMs: stats(local),
      sampledDecodedMs: stats(paired.decoded),
      sampledVideoMs: stats(paired.video),
      directVisible: !!document.querySelector('.instant-picture canvas'),
      videoFeedbackMs: stats(lag),
      videoIntervalMs: stats(intervals),
      pointerIntervalMs: stats(gap),
      last: last && seen.at(-1),
    }
  })
  const after = await host.evaluate(() => window.fixture.pointerSamples())
  measured.registeredMoves = after.moves - before.moves
  measured.unintendedButtons = after.buttons - before.buttons
  console.log('Pointer timing', JSON.stringify(measured))
  assert.ok(measured.localUpdateMs.samples >= 212)
  assert.ok(measured.registeredMoves >= 145)
  assert.equal(measured.unintendedButtons, 0)
  assert.ok(measured.videoFeedbackMs.samples >= 20)
  assert.ok(measured.last >= 210)
  return measured
}
