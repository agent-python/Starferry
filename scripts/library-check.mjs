import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openBrowser } from './browser.mjs'
import { downloads, libraryHTML, libraries, startPage } from './library.mjs'
import { pocketName, privateName } from './pocket-package.mjs'

const folder = resolve('test-results')
mkdirSync(folder, { recursive: true })
const existing = process.argv.includes('--existing')
const full = process.argv.includes('--all')
import { release, version } from './release-path.mjs'
const windowsAndroid = process.argv.includes('--windows-android')
if (windowsAndroid)
  assert.ok(existing && !full, 'Select only the Windows and Android kit using --existing')
const path = join(existing ? release : folder, startPage)
const mock = Buffer.alloc(1_048_721, 37)
const sum = (data) => createHash('sha256').update(data).digest('hex')
if (!existing) {
  const rows = downloads.map((name, i) => [
    name,
    name === pocketName
      ? { size: mock.length, sha256: sum(mock) }
      : { size: 25_000_000 + i, sha256: sum('test-' + i) },
  ])
  writeFileSync(path, await libraryHTML(new Map(rows), true))
}
const browser = await openBrowser()
const p = await browser.newPage({ viewport: { width: 1360, height: 922 } })
const errors = []
p.setDefaultTimeout(6000)
p.on('pageerror', (e) => errors.push(String(e)))
p.on('console', (e) => {
  if (e.type() === 'error') errors.push(e.text().slice(0, 180))
})
p.on('request', (req) => {
  if (/^https?:/i.test(req.url())) errors.push('External request')
})
await p.route(/^https?:/i, (route) => route.abort())
const check = async (kind, buffer, name = 'test.zip') => {
  await p.locator('#file').setInputFiles({ name, mimeType: 'application/octet-stream', buffer })
  await p.locator('#result[data-kind="' + kind + '"]').waitFor()
}
const shot = (name) =>
  p.screenshot({ path: join(folder, name + '.png'), animations: 'disabled', fullPage: true })
try {
  await p.goto(pathToFileURL(path).href)
  await p.getByRole('button', { name: 'Windows', exact: true, pressed: true }).waitFor()
  assert.ok(await p.locator('.devices-art').isVisible())
  const hrefs = await p.locator('a').evaluateAll((all) =>
    all.map((a) => ({
      url: a.href,
      hash: a.dataset.hash,
      size: a.dataset.bytes,
      download: a.download,
    })),
  )
  if (full || !existing) assert.equal(hrefs.filter((a) => a.download).length, downloads.length)
  if (windowsAndroid) {
    const expected = [
      pocketName,
      privateName,
      'Starferry-Windows-x64-' + version + '.zip',
      'Starferry-Windows-x64-' + version + '.msi',
      'Starferry-Windows-x64-' + version + '.7z',
      'Starferry-Upgrade-x64-to-' + version + '.exe',
      'Starferry-Relay-' + version + '.zip',
      'Starferry-Source-' + version + '.zip',
    ]
    assert.deepEqual(
      hrefs
        .map((a) => a.download)
        .filter(Boolean)
        .sort(),
      expected.sort(),
    )
  }
  for (const a of hrefs) {
    const local = fileURLToPath(a.url)
    if (existing) {
      assert.ok(local.startsWith(realpathSync(release) + sep))
      assert.equal(realpathSync(local), local)
      assert.ok(existsSync(local))
      if (a.download) {
        const bytes = readFileSync(local)
        assert.equal(sum(bytes), a.hash)
        assert.equal(bytes.length, Number(a.size))
      }
    }
  }
  const views = [
    [1360, 922],
    [320, 568],
    [376, 812],
    [430, 932],
    [580, 800],
    [768, 990],
    [820, 700],
    [1440, 900],
  ]
  for (const group of libraries) {
    const button = p.getByRole('button', { name: group.name, exact: true })
    if (!(await button.count())) continue
    await button.click()
    assert.equal(await p.locator('[data-panel]:visible').count(), 1)
    assert.equal(await p.locator('[data-panel]:visible').getAttribute('data-panel'), group.id)
    for (const [width, height] of views) {
      await p.setViewportSize({ width, height })
      assert.ok(
        await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        'overflow ' + group.id + ' ' + width,
      )
      if (group.id === 'windows' && width === 1360) await shot('library-wide')
      if (group.id === 'android' && width === 376) await shot('library-phone')
    }
    const details = p.locator('article:visible details').first()
    await details.locator('summary').click()
    assert.match(await details.locator('code').innerText(), /^[a-f0-9]{64}$/)
    await details.locator('summary').click()
  }
  if (!existing || full || windowsAndroid) {
    const apks = hrefs.filter((a) => a.download.endsWith('.apk')).map((a) => a.download)
    assert.deepEqual(apks, [privateName, pocketName])
  }
  const entry = hrefs.find((a) => a.download === pocketName) || hrefs.find((a) => a.download)
  const bytes = existing ? readFileSync(fileURLToPath(entry.url)) : mock
  await check('ok', bytes, 'renamed.apk')
  assert.ok((await p.getByRole('status').innerText()).includes(entry.download))
  const changed = Buffer.from(bytes)
  changed[changed.length - 1] ^= 1
  await check('bad', changed)
  assert.ok((await p.getByRole('status').innerText()).includes('摘要不匹配'))
  await check('bad', bytes.subarray(0, 100))
  assert.ok((await p.getByRole('status').innerText()).includes('大小不符'))
  if (existing && (full || windowsAndroid)) {
    const original = fileURLToPath(hrefs.find((a) => a.download?.includes('Windows-x64')).url)
    await p.locator('#file').setInputFiles(original)
    await p.locator('#stop').click()
    await p.getByText(/已停止校验/).waitFor()
    await p.locator('#file').setInputFiles(original)
    await p.locator('#result[data-kind="ok"]').waitFor({ timeout: 30000 })
    if (windowsAndroid) {
      for (const item of hrefs.filter((a) => /\.7z$|\.exe$|\.msi$/.test(a.download))) {
        await p.locator('#file').setInputFiles(fileURLToPath(item.url))
        await p
          .locator('#result[data-kind="ok"]')
          .filter({ hasText: item.download })
          .waitFor({ timeout: 30000 })
      }
    }
  }
  await p.emulateMedia({ colorScheme: 'dark' })
  await shot('library-dark')
  assert.deepEqual(errors, [])
  const report = {
    state: 'passed',
    at: new Date(),
    scope: existing ? 'packaged' : 'fixture',
    packages: hrefs.filter((a) => a.download).length,
    views: views.length,
    fullSize: existing && (full || windowsAndroid),
    windowsAndroid,
    checks: ['valid', 'modified', 'truncated'],
    externalRequests: 0,
  }
  writeFileSync(join(folder, 'library-' + report.scope + '.json'), JSON.stringify(report, null, 2))
  console.log(report)
} catch (e) {
  console.error(errors)
  await shot('library-error')
  throw e
} finally {
  await browser.close()
}
