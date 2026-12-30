import { build } from 'esbuild'
import { strict as assert } from 'node:assert'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { join } from 'node:path'
import { openBrowser, collect, eventually } from './browser.mjs'
const js = (
  await build({
    entryPoints: ['tests/audio.fixture.ts'],
    format: 'iife',
    bundle: true,
    write: false,
    target: 'es2022',
  })
).outputFiles[0].contents
const server = createServer((req, res) => {
  if (req.url === '/fixture.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript' })
    res.end(js)
  } else
    res.end('<!doctype html><meta charset="utf-8"><body><script src="/fixture.js"></script></body>')
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const browser = await openBrowser(['--autoplay-policy=no-user-gesture-required', '--mute-audio'])
const page = await browser.newPage({ acceptDownloads: true })
const errors = collect(page, 'media-fixture')
const state = () => page.evaluate(() => window.tools.state())
const report = []
mkdirSync('test-results', { recursive: true })
page.setDefaultTimeout(15000)
const pass = (title) => {
  report.push(title)
  console.log('✓', title)
}
const wait = (fn) => page.waitForFunction(fn, null, { polling: 100 })
try {
  await page.goto('http://127.0.0.1:' + server.address().port)
  await wait(() => window.tools?.state().phase === 'ready' && window.tools.state().frames > 6)
  assert.ok((await state()).notices.some((n) => n.includes('未能采集电脑声音')))
  pass('Audio-device failure falls back to live video')
  await page.evaluate(() => window.tools.late())
  assert.equal((await state()).active, 0)
  assert.equal((await state()).terminated, 1)
  assert.deepEqual((await state()).voice, [false, false])
  pass('Late microphone permission is discarded after revocation')
  await page.evaluate(() => window.tools.change({ voice: true }, true))
  await page.evaluate(() => window.tools.change({ voice: true }))
  await wait(() => window.tools.state().active === 1)
  await eventually(
    () => page.evaluate(() => window.tools.samples()[1] > 0.001),
    'decoded system audio samples',
  )
  await page.evaluate(() => window.tools.talk())
  await wait(() => window.tools.state().remoteVoice.every(Boolean))
  assert.equal((await state()).active, 3)
  await eventually(
    () => page.evaluate(() => window.tools.samples().every((e) => e > 0.001)),
    'two-way decoded audio',
  )
  const levels = await page.evaluate(() => window.tools.samples())
  assert.ok(levels.every((e) => e > 0.001))
  console.log('Decoded RMS', levels)
  pass('Synthetic system audio, two-way voice and sender mixing')
  await wait(() => !window.tools.state().waitingFrame && window.tools.state().ready >= 2)
  await page.evaluate(() => window.tools.sendKeys())
  await wait(() => window.tools.state().keys.length >= 2)
  assert.deepEqual((await state()).keys, ['KeyA', 'KeyA'])
  pass('Old control epoch discarded, current key pair delivered')
  assert.equal(await page.evaluate(() => window.tools.send()), true)
  await wait(() => window.tools.state().received)
  assert.equal((await state()).clipLength, 65536)
  pass('65,536 UTF-16 code units transferred over ordered data channel')
  const downloads = []
  const save = async (action) => {
    const promise = page.waitForEvent('download')
    await action()
    const download = await promise
    const path = join('test-results', 'verified.' + download.suggestedFilename().split('.').at(-1))
    await download.saveAs(path)
    assert.ok(statSync(path).size > 1500)
    downloads.push(path)
  }
  await save(() => page.evaluate(() => window.tools.capture()))
  const png = readFileSync(downloads[0])
  assert.equal(png.readUInt32BE(0), 0x89504e47)
  assert.ok(png.readUInt32BE(16) >= 320 && png.readUInt32BE(20) >= 180)
  pass('PNG download contains the actual video frame')
  await page.evaluate(() => window.tools.start())
  await wait(() => window.tools.state().recording)
  await page.waitForTimeout(2500)
  await save(() => page.evaluate(() => window.tools.stop()))
  await wait(() => !window.tools.state().recording)
  const decoded = await page.evaluate(
    (data) =>
      new Promise((resolve, reject) => {
        const v = document.createElement('video')
        v.muted = true
        const uri = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]))
        v.onerror = () => reject(Error('Saved recording did not decode'))
        v.onloadeddata = () => {
          resolve([v.videoWidth, v.videoHeight])
          URL.revokeObjectURL(uri)
        }
        v.src = uri
        setTimeout(() => reject(Error('Decoder timeout')), 6000)
      }),
    readFileSync(downloads[1]).toString('base64'),
  )
  assert.ok(decoded[0] >= 320 && decoded[1] >= 180)
  pass('Recording is signaled to the host, downloaded and decoded')
  await page.evaluate(() => window.tools.change({ voice: false, systemAudio: false }))
  await wait(() => window.tools.state().active === 0 && window.tools.state().voice.every((v) => !v))
  assert.equal((await state()).terminated, 4)
  await eventually(
    () => page.evaluate(() => window.tools.samples().every((e) => e < 0.001)),
    'silence after permission revocation',
  )
  await page.evaluate(() => window.tools.change({ voice: true, systemAudio: true }))
  await wait(() => window.tools.state().active === 1)
  await page.evaluate(() => window.tools.talk())
  await page.evaluate(() => window.tools.change({}, true))
  await wait(() => window.tools.state().active === 0)
  assert.deepEqual((await state()).errors, [])
  assert.deepEqual(errors, [])
  pass('Revocation and pause release all audio sources')
  writeFileSync(
    'test-results/audio.json',
    JSON.stringify(
      {
        time: new Date(),
        checks: report,
        levels,
        decoded,
        bytes: downloads.map((path) => statSync(path).size),
      },
      null,
      2,
    ),
  )
} catch (e) {
  console.error(await state().catch(() => null))
  console.error(await page.evaluate(() => window.tools.diagnostics()).catch(() => null))
  throw e
} finally {
  await page.evaluate(() => window.tools?.teardown()).catch(() => {})
  await browser.close()
  server.close()
}
