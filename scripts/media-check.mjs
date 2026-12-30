import { createServer } from 'node:http'
import { build } from 'esbuild'
import { strict as assert } from 'node:assert'
import { openBrowser, collect } from './browser.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
const bundle = await build({
  entryPoints: ['tests/media.fixture.ts'],
  bundle: true,
  format: 'iife',
  write: false,
  target: 'es2022',
})
const server = createServer((req, res) => {
  if (req.url === '/test.js') {
    res.setHeader('Content-Type', 'text/javascript')
    res.end(bundle.outputFiles[0].contents)
  } else {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end('<!doctype html><body><script src="/test.js"></script></body>')
  }
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const browser = await openBrowser()
const errors = [],
  results = []
mkdirSync('test-results', { recursive: true })
try {
  const page = await browser.newPage()
  collect(page, 'media', errors)
  await page.goto('http://127.0.0.1:' + server.address().port)
  const state = () => page.evaluate(() => window.testMedia.state())
  const minutes = Number(process.argv[2] || 0)
  const start = Date.now()
  try {
    await page.waitForFunction(
      () => window.testMedia?.state().phase === 'ready' && window.testMedia.state().frames >= 3,
      null,
      { timeout: 12000 },
    )
    await page.waitForFunction(() => window.testMedia.state().stats.frames > 0)
    console.log('connected', await state())
    let i = 0
    do {
      i++
      const previous = await state()
      await page.evaluate((i) => window.testMedia.exercise(i, 2 * 1024 * 1024 + i), i)
      await page.waitForFunction(
        ({ i, previous }) => {
          const s = window.testMedia.state()
          return (
            s.frames > previous.frames + 4 &&
            s.chat >= Math.min(150, previous.chat + 2) &&
            s.draw === 0 &&
            s.transfers[0]?.[0] === 'completed' &&
            s.transfers[0]?.[1] === 2 * 1024 * 1024 + i &&
            s.w === (i % 2 ? 1440 : 1280)
          )
        },
        { i, previous },
        { timeout: 15000 },
      )
      if (i === 1) await page.screenshot({ path: 'test-results/media.png' })
      const s = await state()
      assert.equal(s.errors.length, 0)
      assert.equal(s.phase, 'ready')
      results.push({
        ts: new Date().toISOString(),
        i,
        frames: s.frames,
        latency: s.stats.latency,
        heap: s.heap,
        screen: s.display,
        bytes: s.transfers[0][1],
      })
      writeFileSync('test-results/media.json', JSON.stringify(results, null, 2))
      if (i % 10 === 1) console.log('media', results.at(-1))
      if (minutes) await page.waitForTimeout(12000)
    } while (i < 2 || Date.now() - start < minutes * 60_000)
    await page.evaluate(() => window.testMedia.unmount())
    assert.deepEqual(errors, [])
    console.log('media passed', i)
  } catch (e) {
    console.error(await state().catch(() => null))
    throw e
  }
} finally {
  await browser.close()
  server.close()
}
