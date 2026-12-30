import { strict as assert } from 'node:assert'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { click, screenshot } from './harness.mjs'
import { openBrowser, collect } from './browser.mjs'
import { release } from './release-path.mjs'
import { pocketName, checkContents } from './pocket-package.mjs'

// Never open a real socket. Failure cases must not send a Join on an untrusted path.
const apk = join(release, pocketName)
const bundle = checkContents(apk)
const files = unzipSync(readFileSync(apk))
const home = 'https://appassets.androidplatform.net/site/index.html'
const errors = []
const browser = await openBrowser()
const phone = await browser.newPage({
  hasTouch: true,
  isMobile: true,
  userAgent: 'Mozilla/5.0 (Linux; Android 14; TestPhone; wv) AppleWebKit/537.36 Mobile Safari/537.36',
  viewport: { width: 360, height: 780 },
})
collect(phone, 'probe', errors)
phone.setDefaultTimeout(6400)
const report = { apk: bundle.sha256, errors, cases: [] }
const help = phone.getByLabel('上次连接排查')
const invite = async (origin) => {
  const hash = new URLSearchParams({ id: '123456789', key: 'a'.repeat(32), fp: 'c'.repeat(64) })
  await phone.evaluate((raw) => window.demoSend({ type: 'invite', raw }), origin + '/#' + hash)
  await phone.getByRole('button', { name: '申请连接', exact: true }).waitFor()
}
try {
  await phone.route('**/*', (r) => {
    const u = new URL(r.request().url())
    const body = files['assets' + u.pathname]
    if (!body || u.origin !== new URL(home).origin) {
      errors.push('unexpected request')
      return r.abort()
    }
    const type = {
      js: 'text/javascript',
      css: 'text/css',
      html: 'text/html',
      png: 'image/png',
      svg: 'image/svg+xml',
      webmanifest: 'application/manifest+json',
    }
    return r.fulfill({ contentType: type[u.pathname.split('.').at(-1)], body: Buffer.from(body) })
  })
  await phone.addInitScript(() => {
    window.caseLog = []
    window.WebSocket = class {
      constructor() {
        throw Error('unexpected socket')
      }
    }
    window.addEventListener(
      'load',
      () => {
        const wire = new MessageChannel()
        window.demoSend = (msg) => wire.port1.postMessage(JSON.stringify(msg))
        wire.port1.onmessage = (event) => {
          const msg = JSON.parse(event.data)
          if (msg.type === 'open') {
            window.caseLog.push('open')
            window.demoSend(
              window.demoFailure === 'waiting'
                ? { type: 'open', id: msg.id }
                : { type: 'fail', id: msg.id, message: window.demoFailure + ' PRIVATE' },
            )
          }
          if (msg.type === 'send') {
            window.caseLog.push(JSON.parse(msg.raw).type)
            window.demoSend({
              type: 'data',
              id: msg.id,
              raw: JSON.stringify({ type: 'end', message: '本机未在 60 秒内确认，请重新申请' }),
            })
          }
        }
        window.postMessage('starferry-pocket-v1', location.origin, [wire.port2])
      },
      { once: true },
    )
  })
  await phone.goto(home)
  await phone.waitForFunction(
    () => typeof window.demoSend === 'function' && !!document.querySelector('.pocket-frame'),
  )
  await phone.evaluate(() => window.demoSend({ type: 'route', raw: '55' }))
  const local = 'https://192.168.1.23:43826',
    mesh = 'https://100.69.80.42:43826'
  for (const [url, fail, title, key] of [
    [mesh, '共享端证书或指纹不符，请核对设备并重新获取邀请', '设备身份未通过核对', 'certificate'],
    [
      local,
      '电脑不可达。请检查局域网和共享状态，手机使用流量时请改用专网邀请',
      '先核对连接地址',
      'local',
    ],
    [
      mesh,
      '无法连通手机专网。请检查手机上的 Tailscale、两端账号及电脑共享状态',
      '还没有连通电脑专网',
      'cell',
    ],
    [mesh, 'waiting', '等待电脑确认超时', 'wait'],
  ]) {
    await phone.evaluate((fail) => {
      window.demoFailure = fail
      window.caseLog = []
    }, fail)
    if (report.cases.length) await click(phone, '更换设备')
    await invite(url)
    await click(phone, '申请连接')
    await help.getByText(title, { exact: true }).waitFor()
    if (key === 'cell') await phone.waitForTimeout(4500)
    const result = await help.innerText()
    assert.ok(!result.includes('PRIVATE') && !result.includes('123456789'))
    for (const [width, height] of [
      [320, 720],
      [852, 393],
      [393, 852],
    ]) {
      await phone.setViewportSize({ width, height })
      await help.scrollIntoViewIfNeeded()
      assert.ok(
        await help.evaluate(
          (el) =>
            el.clientWidth > 180 &&
            el.scrollWidth <= el.clientWidth + 1 &&
            el.closest('.pocket').scrollWidth <= el.closest('.pocket').clientWidth + 1,
        ),
      )
    }
    const trace = await phone.evaluate(() => window.caseLog)
    assert.deepEqual(trace, fail === 'waiting' ? ['open', 'join'] : ['open'])
    report.cases.push({ key, trace })
    if (key === 'cell') await screenshot(phone, 'android-trouble')
    await click(phone, '关闭排查提示')
    assert.equal(await help.count(), 0)
  }
  assert.deepEqual(errors, [])
  console.log(report)
} catch (err) {
  console.log('Test events', await phone.evaluate(() => window.caseLog))
  await screenshot(phone, 'trouble-failed').catch(() => {})
  throw err
} finally {
  writeFileSync('test-results/connect-help.json', JSON.stringify(report, null, 2))
  await browser.close()
}
