import { strict as assert } from 'node:assert'
import { mkdirSync, writeFileSync } from 'node:fs'
import { build } from 'esbuild'
import { openBrowser, collect } from './browser.mjs'

// A fixture for the consent and cancellation UI. No desktop process,
// system settings, network account, or public certificate is used here.
const input = `
 import { createRoot } from 'react-dom/client'
 import {MobileSetup} from './src/ui/MobileSetup'
 import './src/ui/style.css'
 const root=createRoot(document.getElementById('root'))
 window.calls=[]
 window.star={mobile:async a=>{window.calls.push(a)},showPhoneKit:async a=>{window.calls.push('apk-'+a)}}
 window.mode=(mobile,browserName,error)=>{
   const share={status:mobile?'opening':'off',mobile,browserName,error}
   root.render(<MobileSetup info={{share,mobileAvailable:true,phoneKits:['private','standard']}} close={()=>window.calls.push('close')} start={browser=>window.calls.push(browser?'browser':'app')} notice={()=>{throw Error('notice')}}/>)
 }
 window.mode()
`
const assets = (
  await build({
    stdin: { contents: input, resolveDir: process.cwd(), loader: 'tsx' },
    bundle: true,
    jsx: 'automatic',
    format: 'iife',
    outdir: 'build/browser-wizard-test',
    write: false,
    define: { 'process.env.NODE_ENV': '"production"' },
    target: 'es2022',
  })
).outputFiles
const js = assets.find((a) => a.path.endsWith('.js')).text
const css = assets.find((a) => a.path.endsWith('.css')).text
const errors = [],
  network = []
const browser = await openBrowser()
mkdirSync('test-results', { recursive: true })
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 832 } })
  collect(page, 'wizard', errors)
  page.on('request', (req) => {
    if (!req.url().startsWith('data:')) network.push(new URL(req.url()).origin)
  })
  page.setDefaultTimeout(8000)
  await page.setContent(
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><div id="root"></div></html>',
  )
  await page.addStyleTag({ content: css })
  await page.addScriptTag({ content: js })
  const name = 'starferry.citrus.ts.net'
  const render = async (mobile, host) =>
    page.evaluate(({ mobile, host }) => window.mode(mobile, host), { mobile, host })
  const btn = (name) => page.getByRole('button', { name, exact: true })
  const click = (name) => btn(name).click()
  const snap = async (key) =>
    page.screenshot({ path: 'test-results/' + key + '.png', animations: 'disabled', timeout: 18000 })
  const measure = () =>
    page.locator('dialog').evaluate((e) => {
      const r = e.getBoundingClientRect()
      return {
        left: r.left,
        right: innerWidth - r.right,
        width: e.scrollWidth - e.clientWidth,
        height: e.scrollHeight - e.clientHeight,
        extra: document.documentElement.scrollWidth - innerWidth,
      }
    })
  const check = async () => {
    const m = await measure()
    assert.ok(m.left >= -1 && m.right >= -1 && m.width <= 1 && m.extra <= 1, JSON.stringify(m))
    return m
  }
  const calls = () => page.evaluate(() => window.calls)
  const report = []
  await btn('开启手机流量共享').waitFor()
  await page.getByText('在手机上打开「星渡专网」', { exact: true }).waitFor()
  assert.equal(await page.locator('.mobile-download').count(), 0)
  await check()
  await snap('site-private')
  await click('定位专网版 APK')
  await click('安卓标准版')
  await click('定位标准版 APK')
  await snap('site-standard')
  await page.getByAltText('Tailscale 官方下载二维码').waitFor()
  await check()
  await click('安卓专网版')
  await click('开启手机流量共享')
  await render('login')
  await click('登录 Tailscale')
  await render('approval')
  await click('打开设备管理')
  await click('取消连接')
  await render()
  await click('iPhone / 浏览器')
  assert.equal(await page.locator('.phone-kit').count(), 0)
  await click('打开专网 DNS 设置')
  await btn('连接专网并检查证书').waitFor()
  report.push(await check())
  await snap('site-setup')
  await click('连接专网并检查证书')
  await render('review', name)
  await page.getByText(name).waitFor()
  const submit = btn('申请证书并开启共享')
  assert.equal(await submit.isDisabled(), true)
  await click("阅读 Let's Encrypt 订户协议")
  await page.keyboard.press('Escape')
  assert.deepEqual(await calls(), [
    'apk-private',
    'apk-standard',
    'app',
    'login',
    'manage',
    'close',
    'dns',
    'browser',
    'terms',
    'close',
  ])
  await render()
  await click('连接专网并检查证书')
  const long = 'n'.repeat(63) + '.' + 'a'.repeat(62) + '.ts.net'
  await render('review', long)
  await page.getByText(long).waitFor()
  for (const [width, height] of [
    [320, 600],
    [420, 810],
    [850, 482],
    [1024, 640],
    [1024, 850],
  ]) {
    await page.setViewportSize({ width, height })
    report.push(await check())
  }
  await render('review', name)
  await page.getByText(name).waitFor()
  await snap('site-review')
  await page.getByRole('checkbox').check()
  assert.ok(await submit.isEnabled())
  await submit.click()
  assert.ok(await submit.isDisabled())
  await render('issuing', name)
  await page.getByRole('status').waitFor()
  await click('停止共享')
  assert.deepEqual((await calls()).slice(-3), ['browser', 'issue', 'close'])
  assert.deepEqual(network, [])
  assert.deepEqual(errors, [])
  const result = { approvedOnce: true, cancelled: true, linksStayLocalInFixture: true, layouts: report }
  writeFileSync('test-results/browser-setup.json', JSON.stringify(result, null, 2))
  console.log('PASS browser setup', result)
} finally {
  await browser.close()
}
