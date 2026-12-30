import { _electron as electron } from 'playwright'
import { join, resolve } from 'node:path'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { collect } from './browser.mjs'

mkdirSync('test-results', { recursive: true })
mkdirSync('.scratch', { recursive: true })
export async function desktop(label = 'host', errors = [], userData, fixtureApp = '.', args = []) {
  const dir = userData || mkdtempSync(resolve('.scratch', label + '-'))
  const instance = await electron.launch({
    args: [
      fixtureApp,
      '--disable-background-networking',
      '--no-first-run',
      '--mute-audio',
      '--use-fake-device-for-media-stream',
      ...args,
    ],
    cwd: process.cwd(),
    env: { ...process.env, STARFERRY_SIMULATE: '1', STARFERRY_DATA: dir },
    timeout: 48000,
  })
  instance.process().stderr?.on('data', (buf) => {
    if (process.env.VERBOSE || /error|failed/i.test(String(buf)))
      console.log('[' + label + ' stderr]', String(buf).slice(-440))
  })
  const page = await instance.firstWindow({ timeout: 15000 })
  collect(page, label, errors)
  page.setDefaultTimeout(9000)
  const close = async () => await instance.close().catch(() => {})
  try {
    await page.waitForFunction(
      () => Boolean(window.star?.testOnly) && !!document.querySelector('.shell,.lock-card'),
    )
    const result = await page.evaluate(() => ({
      url: location.href,
      simulation: window.star?.testOnly,
    }))
    if (!result.simulation || !result.url.startsWith('starapp://client/'))
      throw Error('Test mode required.')
  } catch (e) {
    console.log(
      await page
        .locator('body')
        .innerText()
        .catch(() => ''),
    )
    await close()
    throw e
  }
  return { page, instance, dir, close }
}
export const screenshot = async (page, name) =>
  page.screenshot({ path: 'test-results/' + name + '.png', animations: 'disabled', timeout: 16000 })
export const button = (page, name) => page.getByRole('button', { name, exact: true })
export const click = (page, name) => button(page, name).click({ timeout: 10000 })
export async function invitation(page) {
  const state = await page.evaluate(() => window.star.boot())
  const { addresses, secret, fingerprint } = state.share
  if (!addresses[0]?.startsWith('https://127.0.0.1:')) throw Error('Test must use loopback')
  return addresses[0] + '/#' + new URLSearchParams({ id: state.id, key: secret, fp: fingerprint })
}
export async function startServer(page) {
  await click(page, '开启共享')
  await button(page, '复制邀请链接').waitFor()
  return invitation(page)
}
export async function waitMedia(page, minFrames = 2) {
  await page.waitForFunction(
    (n) => {
      const video = document.querySelector('video')
      return (
        video?.videoWidth &&
        video.getVideoPlaybackQuality().totalVideoFrames >= n &&
        !document.querySelector('.stage-message')
      )
    },
    minFrames,
    { timeout: 18000 },
  )
}
