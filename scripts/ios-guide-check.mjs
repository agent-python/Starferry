import assert from 'node:assert/strict'
import { openBrowser } from './browser.mjs'
import { webkit } from 'playwright'
import { pathToFileURL } from 'node:url'
import { readFileSync, mkdirSync } from 'node:fs'
const url = pathToFileURL('ios/first-use.html').href
const dir = 'test-results'
mkdirSync(dir, { recursive: true })
assert.ok(readFileSync('ios/build.sh', 'utf8').includes('first-use.html'))
assert.ok(readFileSync('ios/Starferry.swift', 'utf8').includes('FirstUseGuide()'))
for (const [engine, launch] of [
  ['Chromium', () => openBrowser()],
  ['WebKit', () => webkit.launch()],
]) {
  const browser = await launch()
  try {
    for (const width of [320, 390, 768, 1280]) {
      const page = await browser.newPage({
        viewport: { width, height: 844 },
        colorScheme: width === 768 ? 'dark' : 'light',
      })
      const errors = []
      page.on('pageerror', (e) => errors.push(e))
      page.on('request', (r) => {
        if (!r.url().startsWith('file:')) errors.push('External request')
      })
      await page.goto(url)
      await page.locator('h1').waitFor()
      if (width === 390 || width === 1280)
        await page.screenshot({ path: dir + '/ios-' + engine + '-' + width + '.png' })
      assert.equal(await page.locator('article').count(), 6)
      for (const key of ['side', 'alt', 'sideload']) {
        await page.locator('[data-mode="' + key + '"]').click()
        assert(await page.locator('[data-section="' + key + '"]').isVisible())
        assert.equal(await page.locator('[data-section]:visible').count(), 1)
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      }
      await page.locator('a[href="#renew"]').click()
      assert(page.url().endsWith('#renew'))
      await page.locator('summary').first().click()
      await page.locator('details[open] p').first().waitFor()
      for (const box of await page.getByRole('checkbox').all()) await box.check()
      assert.equal(await page.locator('progress').getAttribute('value'), '5')
      await page.getByRole('button', { name: '重新检查' }).click()
      assert.equal(await page.locator('progress').getAttribute('value'), '0')
      assert.deepEqual(errors, [])
      console.log(engine, width, 'passed')
      await page.close()
    }
  } finally {
    await browser.close()
  }
}
