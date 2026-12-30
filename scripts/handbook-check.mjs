import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdirSync } from 'node:fs'
import { openBrowser } from './browser.mjs'
import { handbook, hosting, review, buildManual, buildReview } from './handbook.mjs'
import { release } from './release-path.mjs'
const alsoReview = process.argv.includes('--review')
if (!process.argv.includes('--existing')) {
  buildManual()
  if (alsoReview) buildReview()
}
mkdirSync('test-results', { recursive: true })
const browser = await openBrowser()
const p = await browser.newPage({ viewport: { width: 1360, height: 855 } })
const errors = []
p.setDefaultTimeout(5500)
p.on('pageerror', (e) => errors.push(String(e)))
p.on('console', (e) => {
  if (e.type() === 'error') errors.push(e.text().slice(0, 150))
})
p.on('request', (req) => {
  if (/^https?:/i.test(req.url())) errors.push('External request')
})
await p.route(/^https?:/i, (route) => route.abort())
const text = p.getByRole('searchbox')
const shot = (name) => p.screenshot({ path: 'test-results/' + name + '.png', animations: 'disabled' })
const check = async (name) => {
  await p.goto(pathToFileURL(resolve(release, name)).href)
  await p.waitForSelector('nav [aria-current]')
  assert.ok(
    await p.evaluate(() =>
      [...document.images].every((img) => !img.src || (img.complete && img.naturalWidth > 0)),
    ),
  )
  assert.ok(
    await p.evaluate(() =>
      [...document.querySelectorAll('nav a')].every((a) => !!document.getElementById(a.hash.slice(1))),
    ),
  )
  assert.ok(
    await p.evaluate(() =>
      [...document.querySelectorAll('a[href^="https"]')].every((a) => a.rel.includes('noreferrer')),
    ),
  )
  assert.equal(await p.locator('section').count(), await p.locator('nav a').count())
  assert.deepEqual(errors, [])
}
const fit = () => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)
try {
  await check(handbook)
  assert.ok((await p.locator('.screen').count()) >= 8)
  await shot('handbook')
  await p.keyboard.press('/')
  await text.fill('原始尺寸')
  assert.equal(await p.locator('nav a:visible').count(), 1)
  await text.press('Enter')
  await p.waitForURL(/#use-\d+$/)
  assert.match(await p.locator('nav [aria-current]').innerText(), /画面/)
  await text.fill('这是一个无结果查询')
  assert.equal(await p.locator('nav a:visible').count(), 0)
  await text.press('Escape')
  assert.equal(await text.inputValue(), '')
  await p.locator('.screen').first().click()
  await p.locator('dialog[open]').waitFor()
  await p.getByText('原始大小', { exact: true }).click()
  assert.equal(await p.locator('.photo.actual').count(), 1)
  await p.keyboard.press('Escape')
  await p.locator('dialog').waitFor({ state: 'hidden' })
  await p.setViewportSize({ width: 390, height: 844 })
  await p.locator('.brand').click()
  assert.ok(await fit())
  await shot('handbook-phone')
  await p.getByText('目录', { exact: true }).click()
  await text.fill('STAR_TURN_SECRET')
  await shot('handbook-search')
  await text.press('Enter')
  await p.waitForURL(/#deploy-\d+$/)
  assert.equal(await p.locator('main[inert]').count(), 0)
  for (const width of [320, 375, 640, 820, 821, 960, 1200, 1600]) {
    await p.setViewportSize({ width, height: 720 })
    assert.ok(await fit(), 'Width overflow at ' + width)
  }
  await p.emulateMedia({ colorScheme: 'dark' })
  await p.setViewportSize({ width: 1270, height: 788 })
  await shot('handbook-dark')
  await p.emulateMedia({ media: 'print' })
  assert.equal(await p.locator('header:visible,aside:visible').count(), 0)
  assert.ok(
    await p.evaluate(() =>
      [...document.querySelectorAll('table')].every(
        (t) => t.offsetWidth > 0 && t.parentElement.scrollWidth <= t.parentElement.clientWidth + 1,
      ),
    ),
  )
  await p.emulateMedia({ media: 'screen', colorScheme: 'light' })
  await check(hosting)
  if (alsoReview) await check(review)
  assert.deepEqual(errors, [])
  console.log(
    'Local manuals passed. Contents, search, images, keyboard, 320–1600px, dark mode, print, zero external requests.',
  )
} catch (e) {
  console.error(errors)
  await shot('handbook-error')
  throw e
} finally {
  await browser.close()
}
