// Local packaging only. No private keys or server configuration enter the bundle.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { zipSync, unzipSync } from 'fflate'
import { decodeRelease, releasePath } from '../src/desktop/signed-release.ts'
import assert from 'node:assert/strict'
import { release, version } from './release-path.mjs'
import { openBrowser } from './browser.mjs'
import { createServer } from 'node:http'
const folder = 'packages/v' + version + '/'
const read = (n) => readFileSync(join(release, n))
const digest = (b) => createHash('sha256').update(b).digest('hex')
const signed = read('updates-v2.json')
const env = JSON.parse(signed)
const releaseInfo = decodeRelease(env)
const data = JSON.parse(Buffer.from(env.payload, 'base64'))
const artifacts = [data.windows, data.portable, data.android, data.private]
const files = { 'updates-v2.json': signed }
for (const item of artifacts) {
  const bytes = read(item.file)
  assert.equal(bytes.length, item.size)
  assert.equal(digest(bytes), item.sha)
  files[folder + item.file] = bytes
}
let guide = readFileSync('ios/first-use.html', 'utf8')
for (const [type, ext, link] of [
  ['style', 'css', '<link rel="stylesheet" href="ios-guide.css">'],
  ['script', 'js', '<script defer src="ios-guide.js"></script>'],
]) {
  const [chunk, code] = guide.match(new RegExp('<' + type + '>([\\s\\S]*?)</' + type + '>'))
  files['ios-guide.' + ext] = Buffer.from(code)
  guide = guide.replace(chunk, link)
}
files['ios-guide.html'] = Buffer.from(guide)
assert.equal(releaseInfo.installer.version, version)
const site = createServer((req, res) => {
  const name = req.url.slice(1)
  const bytes = Object.hasOwn(files, name) ? files[name] : undefined
  if (!bytes) {
    res.writeHead(404)
    res.end()
    return
  }
  const mime =
    {
      html: 'text/html; charset=utf-8',
      css: 'text/css',
      js: 'text/javascript',
      json: 'application/json',
    }[name.split('.').at(-1)] || 'application/octet-stream'
  res.writeHead(200, {
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    'Content-Type': mime,
    'Content-Length': bytes.length,
  })
  res.end(bytes)
})
await new Promise((r) => site.listen(0, '127.0.0.1', r))
const base = 'http://127.0.0.1:' + site.address().port
const browser = await openBrowser()
try {
  const p = await browser.newPage({ viewport: { width: 375, height: 812 } }),
    errors = []
  p.on('pageerror', (e) => errors.push(e))
  p.on('console', (m) => {
    if (/content security policy/i.test(m.text())) errors.push(m.text())
  })
  await p.goto(base + '/ios-guide.html')
  await p.locator('button[data-mode=alt]').click()
  assert.equal(await p.locator('[data-section]:visible').count(), 1)
  assert(await p.locator('[data-section=alt]').isVisible())
  assert(
    await p.evaluate(() => getComputedStyle(document.querySelector('.buttons')).display === 'grid'),
  )
  assert.deepEqual(errors, [])
  const archived = await fetch(base + '/updates-v2.json', { redirect: 'error' })
  const { installer, portable } = decodeRelease(await archived.json())
  for (const item of [installer, portable, ...artifacts.slice(2)]) {
    const response = await fetch(releasePath(base, { ...item, version }), { redirect: 'error' })
    assert.equal(response.status, 200)
    const check = createHash('sha256')
    let length = 0
    for await (const chunk of response.body) {
      check.update(chunk)
      length += chunk.byteLength
    }
    assert.equal(check.digest('hex'), item.sha)
    assert.equal(length, item.size)
    console.log(item.file, length, 'verified')
  }
} finally {
  await browser.close()
  site.close()
}
const output = 'Starferry-Website-Updates-' + version + '.zip'
const structure = {}
for (const [name, bytes] of Object.entries(files)) structure['www/' + name] = bytes
const sums = Object.entries(structure)
  .map(([name, b]) => digest(b) + '  ' + name + '\n')
  .join('')
structure['SHA256SUMS.txt'] = Buffer.from(sums)
structure['发布说明.md'] = Buffer.from(`# 更新资源与 iOS 教程

本包是静态增量资源，用于星渡下载站。没有账号、服务器配置或可执行的部署脚本。请保留现有首页和其他版本的下载资源。

1. 复制 www/packages/v${version}/ 下的四个文件到同一 HTTPS 下载域名的 /packages/v${version}/，按包内校验清单比对内容。需要直接返回原文件，不可要求登录或跳转到其他站点。
2. 将 www/ios-guide.html、ios-guide.css 和 ios-guide.js 放到站点根目录。在官网的 iOS 安装区加入指向 /ios-guide.html 的链接。应用内也有离线教程。
3. 确认四个资源均可下载后，最后发布 www/updates-v2.json 到 /updates-v2.json。保留旧 updates.json 的兼容用途。若需回滚，请先恢复原清单再处理下载文件。
4. 1.5.5 首次手动安装，只有更高版本才会弹出更新提示。未来更新请保留相同 MSI UpgradeCode、安卓签名和更新私钥。
5. 私有官网仓库不适合存放超限安装包。大文件放在阿里云的持久 packages 目录，清单和教程按现有官网发布流程同步。不要将此包整体覆盖官网目录。
`)
const target = join(release, output)
writeFileSync(target, zipSync(structure, { level: 0 }))
const unpack = unzipSync(readFileSync(target))
for (const [name, bytes] of Object.entries(structure)) assert.equal(digest(unpack[name]), digest(bytes))
console.log('Offline stage checked under strict CSP:', output)
